package providers

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/binary"
	"errors"
	"log/slog"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/AHMEDxHAGAG/Shelf/internal/auth"
	"github.com/AHMEDxHAGAG/Shelf/internal/httpx"
	"github.com/AHMEDxHAGAG/Shelf/internal/policy"
	"github.com/google/uuid"
)

const (
	pageSize  = 40
	maxOffset = 10000
)

var langPattern = regexp.MustCompile(`^[a-z]{2,3}$`)

func Register(mux policy.Registrar, client *Client) {
	mux.HandleFunc("GET /api/v1/spaces/{spaceId}/search", client.HandleSearch)
	mux.HandleFunc("GET /api/v1/spaces/{spaceId}/providers/{provider}/{providerId}", client.HandlePrefill)
	mux.HandleFunc("GET /api/v1/spaces/{spaceId}/chapters/suggest", client.HandleSuggestChapters)
}

func (c *Client) HandleSearch(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := context.WithTimeout(r.Context(), 25*time.Second)
	defer cancel()
	spaceID, err := c.requireAccess(ctx, r)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	params, err := url.ParseQuery(r.URL.RawQuery)
	if err != nil {
		httpx.WriteError(w, r, httpx.Malformed)
		return
	}
	input := params.Get("q")
	if len(params["q"]) != 1 || !utf8.ValidString(input) || !httpx.ValidText(input, 200) {
		httpx.WriteError(w, r, httpx.Invalid("q"))
		return
	}
	query := strings.Join(strings.Fields(input), " ")
	code, valid := searchISBN(query)
	if !valid {
		httpx.WriteError(w, r, httpx.Invalid("q"))
		return
	}
	// Open Library rejects queries under 3 characters with HTTP 422, which
	// would otherwise surface as a cryptic provider failure. Fail fast with
	// a clear client error instead (ISBN lookups are exempt).
	if code == "" && utf8.RuneCountInString(query) < 3 {
		httpx.WriteError(w, r, &httpx.Error{
			Status:  http.StatusBadRequest,
			Code:    "query_too_short",
			Message: "Search queries need at least 3 characters. Try a longer title, author, or ISBN.",
		})
		return
	}
	if code != "" {
		query = "isbn:" + code
	}
	lang := ""
	if params.Has("lang") {
		if len(params["lang"]) != 1 {
			httpx.WriteError(w, r, httpx.Invalid("lang"))
			return
		}
		candidate := strings.ToLower(strings.TrimSpace(params.Get("lang")))
		if candidate != "" && candidate != "all" {
			if !langPattern.MatchString(candidate) {
				httpx.WriteError(w, r, httpx.Invalid("lang"))
				return
			}
			lang = candidate
		}
	}
	cursorQuery := query
	if lang != "" {
		cursorQuery += ":lang:" + lang
	}
	offset := 0
	if params.Has("cursor") {
		offset, valid = readCursor(spaceID, cursorQuery, params.Get("cursor"))
		if len(params["cursor"]) != 1 || !valid {
			httpx.WriteError(w, r, httpx.Invalid("cursor"))
			return
		}
	}
	page, nextOffset, err := c.search(ctx, query, code, lang, offset)
	if err != nil {
		var upstream *upstreamError
		if errors.As(err, &upstream) && upstream.reason != "" && !upstream.rateLimited {
			slog.WarnContext(ctx, "book catalog search failed",
				"request_id", w.Header().Get("X-Request-ID"), "provider", upstream.provider,
				"reason", upstream.reason, "upstream_status", upstream.status)
		}
		writeProviderError(w, r, err)
		return
	}
	if nextOffset > 0 && nextOffset <= maxOffset {
		value := encodeCursor(spaceID, cursorQuery, nextOffset)
		page.NextCursor = &value
	}
	httpx.JSON(w, http.StatusOK, page)
}

func (c *Client) HandlePrefill(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := context.WithTimeout(r.Context(), 25*time.Second)
	defer cancel()
	if _, err := c.requireAccess(ctx, r); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	params, err := url.ParseQuery(r.URL.RawQuery)
	if err != nil {
		httpx.WriteError(w, r, httpx.Malformed)
		return
	}
	provider, id := r.PathValue("provider"), r.PathValue("providerId")
	edition := params.Get("edition_id")
	if params.Has("edition_id") && (provider != openLibrary || len(params["edition_id"]) != 1 || !editionIDPattern.MatchString(edition)) {
		httpx.WriteError(w, r, httpx.Invalid("edition_id"))
		return
	}
	reqISBN := ""
	if params.Has("isbn13") {
		if len(params["isbn13"]) != 1 {
			httpx.WriteError(w, r, httpx.Invalid("isbn13"))
			return
		}
		if raw := strings.TrimSpace(params.Get("isbn13")); raw != "" {
			reqISBN = isbn13(raw)
			if reqISBN == "" {
				httpx.WriteError(w, r, httpx.Invalid("isbn13"))
				return
			}
		}
	}
	var prefill Prefill
	switch provider {
	case openLibrary:
		if !workIDPattern.MatchString(id) {
			httpx.WriteError(w, r, httpx.Invalid("providerId"))
			return
		}
		prefill, err = c.olPrefill(ctx, id, edition, reqISBN)
	case googleBooks:
		if !googleIDPattern.MatchString(id) {
			httpx.WriteError(w, r, httpx.Invalid("providerId"))
			return
		}
		prefill, err = c.googlePrefill(ctx, id, reqISBN)
	default:
		httpx.WriteError(w, r, httpx.Invalid("provider"))
		return
	}
	if err != nil {
		writeProviderError(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, prefill)
}

func (c *Client) HandleSuggestChapters(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()
	if _, err := c.requireAccess(ctx, r); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	params, err := url.ParseQuery(r.URL.RawQuery)
	if err != nil {
		httpx.WriteError(w, r, httpx.Malformed)
		return
	}
	title := params.Get("title")
	if len(params["title"]) != 1 || !utf8.ValidString(title) || !httpx.ValidText(title, 300) {
		httpx.WriteError(w, r, httpx.Invalid("title"))
		return
	}
	author := params.Get("author")
	if params.Has("author") && (len(params["author"]) != 1 || !utf8.ValidString(author) || utf8.RuneCountInString(author) > 300) {
		httpx.WriteError(w, r, httpx.Invalid("author"))
		return
	}
	workID := ""
	if params.Has("ol_work_id") {
		rawWork := strings.TrimSpace(params.Get("ol_work_id"))
		if len(params["ol_work_id"]) != 1 {
			httpx.WriteError(w, r, httpx.Invalid("ol_work_id"))
			return
		}
		if rawWork != "" {
			workID = olID(rawWork, "/works/", workIDPattern)
			if workID == "" {
				httpx.WriteError(w, r, httpx.Invalid("ol_work_id"))
				return
			}
		}
	}
	editionID := ""
	if params.Has("ol_edition_id") {
		rawEd := strings.TrimSpace(params.Get("ol_edition_id"))
		if len(params["ol_edition_id"]) != 1 {
			httpx.WriteError(w, r, httpx.Invalid("ol_edition_id"))
			return
		}
		if rawEd != "" {
			editionID = olID(rawEd, "/books/", editionIDPattern)
			if editionID == "" {
				httpx.WriteError(w, r, httpx.Invalid("ol_edition_id"))
				return
			}
		}
	}
	reqISBN := ""
	if params.Has("isbn13") {
		rawISBN := strings.TrimSpace(params.Get("isbn13"))
		if len(params["isbn13"]) != 1 {
			httpx.WriteError(w, r, httpx.Invalid("isbn13"))
			return
		}
		if rawISBN != "" {
			reqISBN = isbn13(rawISBN)
			if reqISBN == "" {
				httpx.WriteError(w, r, httpx.Invalid("isbn13"))
				return
			}
		}
	}
	suggestion := c.SuggestChapters(ctx, ChapterQuery{
		Title:       strings.TrimSpace(title),
		Author:      strings.TrimSpace(author),
		ISBN13:      reqISBN,
		OLWorkID:    workID,
		OLEditionID: editionID,
	})
	httpx.JSON(w, http.StatusOK, suggestion)
}

func (c *Client) requireAccess(ctx context.Context, r *http.Request) (uuid.UUID, error) {
	spaceID, err := httpx.PathUUID(r, "spaceId")
	if err != nil {
		return uuid.Nil, err
	}
	sub := auth.Subject(ctx)
	if member, ok := policy.MemberFromContext(ctx, spaceID); ok && member.Profile.ID == sub {
		if !member.Flags.Add && !member.Flags.Edit {
			return uuid.Nil, httpx.Forbidden
		}
		return spaceID, nil
	}
	member, err := policy.Require(ctx, c.database, spaceID, sub, policy.Membership)
	if err != nil {
		return uuid.Nil, err
	}
	if !member.Flags.Add && !member.Flags.Edit {
		return uuid.Nil, httpx.Forbidden
	}
	return spaceID, nil
}

func writeProviderError(w http.ResponseWriter, r *http.Request, err error) {
	var upstream *upstreamError
	switch {
	case errors.Is(err, errNotFound):
		err = httpx.Unavailable
	case errors.As(err, &upstream):
		err = &httpx.Error{Status: http.StatusBadGateway, Code: "provider_failure", Message: "The book provider failed to respond."}
		if upstream.retryAfter > 0 {
			seconds := (upstream.retryAfter + time.Second - 1) / time.Second
			w.Header().Set("Retry-After", strconv.FormatInt(int64(seconds), 10))
		}
		if upstream.rateLimited {
			err = &httpx.Error{Status: http.StatusTooManyRequests, Code: "rate_limited", Message: "The book provider is busy. Try again shortly."}
		}
	}
	httpx.WriteError(w, r, err)
}

func searchISBN(query string) (string, bool) {
	lower := strings.ToLower(query)
	for _, prefix := range []string{"isbn-13:", "isbn-10:", "isbn:", "isbn "} {
		if strings.HasPrefix(lower, prefix) {
			code := isbn13(strings.TrimSpace(query[len(prefix):]))
			return code, code != ""
		}
	}
	// An unprefixed identifier is an ISBN only when its entire value passes the checksum.
	return isbn13(query), true
}

func encodeCursor(spaceID uuid.UUID, query string, offset int) string {
	digest := cursorDigest(spaceID, query)
	var data [36]byte
	copy(data[:32], digest[:])
	binary.BigEndian.PutUint32(data[32:], uint32(offset))
	return base64.RawURLEncoding.EncodeToString(data[:])
}

func readCursor(spaceID uuid.UUID, query, cursor string) (int, bool) {
	if len(cursor) != 48 {
		return 0, false
	}
	data, err := base64.RawURLEncoding.Strict().DecodeString(cursor)
	if err != nil || [32]byte(data[:32]) != cursorDigest(spaceID, query) {
		return 0, false
	}
	offset := int(binary.BigEndian.Uint32(data[32:]))
	return offset, offset > 0 && offset <= maxOffset
}

func cursorDigest(spaceID uuid.UUID, query string) [32]byte {
	return sha256.Sum256([]byte("shelf-provider-search-v1:" + spaceID.String() + ":" + query))
}

func (c *Client) search(ctx context.Context, query, code, lang string, offset int) (PageHit, int, error) {
	olPage := func(offset int) (olSearch, error) {
		params := url.Values{"fields": {olFields},
			"limit": {strconv.Itoa(pageSize)}, "offset": {strconv.Itoa(offset)}}
		if lang != "" {
			params.Set("lang", lang)
		}
		if code != "" {
			params.Set("isbn", code)
		} else {
			params.Set("q", query)
		}
		result, _, err := get[olSearch](ctx, c, openLibrary, "/search.json", params, searchTTL)
		if errors.Is(err, errNotFound) {
			err = nil
		}
		return result, err
	}
	toHits := func(docs []olHit) []Hit {
		items := make([]Hit, 0, len(docs))
		for _, doc := range docs {
			hit := doc.hit()
			if hit.Title != "" && hit.ProviderID != "" {
				if code != "" {
					hit.ISBN13 = &code
				}
				items = append(items, hit)
			}
		}
		return items
	}

	ol, olErr := olPage(offset)
	items := toHits(ol.Docs)
	if olErr == nil {
		if len(items) > 0 || c.googleKey == "" || (offset > 0 && ol.total() > 0) {
			return PageHit{Items: items}, nextOffset(offset, len(ol.Docs), ol.total()), nil
		}
	} else if c.googleKey == "" || ctx.Err() != nil {
		return PageHit{}, 0, olErr
	} else {
		slog.WarnContext(ctx, "Open Library search failed; falling back to Google Books", "err", olErr)
	}

	google, stale, err := c.googleSearch(ctx, query, lang, offset, pageSize)
	if errors.Is(err, errNotFound) {
		if olErr != nil {
			return PageHit{}, 0, olErr
		}
		return PageHit{Items: items}, 0, nil
	}
	if err != nil {
		if olErr != nil {
			return PageHit{}, 0, olErr
		}
		return PageHit{}, 0, err
	}
	if err := c.rememberGoogleCovers(ctx, google.Items); err != nil {
		slog.WarnContext(ctx, "failed to cache Google Books thumbnails", "stale", stale, "err", err)
	}
	for _, volume := range google.Items {
		hit := volume.hit()
		if hit.Title != "" && googleIDPattern.MatchString(hit.ProviderID) {
			items = append(items, hit)
		}
	}
	return PageHit{Items: items}, nextOffset(offset, len(google.Items), google.Total), nil
}

func nextOffset(offset, count, total int) int {
	if count > 0 && offset+count < total {
		return offset + count
	}
	return 0
}
