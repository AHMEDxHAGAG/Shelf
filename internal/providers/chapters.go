package providers

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"time"
	"unicode"

	"github.com/AHMEDxHAGAG/Shelf/internal/db"
	"github.com/jackc/pgx/v5"
)

const (
	defaultAudibleURL = "https://api.audible.com"
	defaultAudnexURL  = "https://api.audnex.us"
	chapterFallbackTimeout = 6 * time.Second
)

type audibleSearchResponse struct {
	Products []audibleProduct `json:"products"`
}

type audibleProduct struct {
	ASIN    string `json:"asin"`
	Title   string `json:"title"`
	Authors []struct {
		Name string `json:"name"`
	} `json:"authors"`
	FormatType string `json:"format_type"`
}

type audnexChaptersResponse struct {
	Chapters []struct {
		Title string `json:"title"`
	} `json:"chapters"`
}

type ChapterSuggestion struct {
	Source   *string   `json:"source"`
	Chapters []Chapter `json:"chapters"`
}

var (
	asinPattern     = regexp.MustCompile(`^[A-Z0-9]{10}$`)
	editionNumRe    = regexp.MustCompile(`\b(\d+)(?:st|nd|rd|th)\s+edition\b|\bedition\s+(\d+)\b`)
	summaryPrefixRe = regexp.MustCompile(`(?i)^(summary\s+of|study\s+guide|workbook\s+for|key\s+takeaways|analysis\s+of|quick\s+summary)\b`)
	boilerplateRe   = regexp.MustCompile(`(?i)^(opening\s+credits?|end\s+credits?|closing\s+credits?|credits?|intro|outro|this\s+is\s+audible|audible\s+intro|audible\s+outro|title\s+page|copyright(?:\s+page|\s+notice)?|dedication|limit\s+of\s+liability.*|disclaimer.*|o[’']?reilly\s+online\s+learning|how\s+to\s+contact\s+us|about\s+the\s+authors?|colophon|also\s+by\b.*|praise\s+for\b.*|table\s+of\s+contents|contents|cover|front\s+matter|back\s+matter|acknowledg(?:e)?ments?|index|bibliography|notes|references\s+and\s+further\s+reading)$`)
	topLevelRe      = regexp.MustCompile(`(?i)^(?:(?:chapter|ch\.?)\s+[0-9ivxlcdm]+\b|part\s+(?:[0-9ivxlcdm]+|one|two|three|four|five|six|seven|eight|nine|ten)\b|book\s+(?:[0-9ivxlcdm]+|one|two|three|four|five|six)\b|[ivxlcdm]+\.\s+\S|\d{1,3}[.:]\s+\S|preface\b|prologue\b|introduction\b|foreword\b|epilogue\b|afterword\b|conclusion\b|appendix\b)`)
)

func normalizeTokens(input string) []string {
	cleaned := strings.Map(func(r rune) rune {
		if unicode.IsLetter(r) || unicode.IsNumber(r) {
			return unicode.ToLower(r)
		}
		return ' '
	}, input)
	fields := strings.Fields(cleaned)
	stop := map[string]bool{"the": true, "a": true, "an": true, "of": true, "and": true, "in": true, "to": true, "for": true, "on": true}
	out := make([]string, 0, len(fields))
	for _, f := range fields {
		if !stop[f] {
			out = append(out, f)
		}
	}
	if len(out) == 0 {
		return fields
	}
	return out
}

func primaryTitle(title string) string {
	for _, sep := range []string{":", " - ", " — ", " (", " ["} {
		if idx := strings.Index(title, sep); idx > 2 {
			title = title[:idx]
		}
	}
	return strings.TrimSpace(title)
}

func editionMarker(title string) string {
	m := editionNumRe.FindStringSubmatch(strings.ToLower(title))
	if len(m) == 3 {
		if m[1] != "" {
			return m[1]
		}
		return m[2]
	}
	return ""
}

func authorLastName(author string) string {
	first := strings.TrimSpace(author)
	for _, sep := range []string{";", " & ", " and ", "/"} {
		if idx := strings.Index(strings.ToLower(first), sep); idx >= 0 {
			first = first[:idx]
		}
	}
	if idx := strings.Index(first, ","); idx >= 0 {
		first = first[:idx]
	}
	parts := normalizeTokens(first)
	if len(parts) == 0 {
		return ""
	}
	return parts[len(parts)-1]
}

func selectAudibleMatch(products []audibleProduct, title, author string) string {
	wantPrimary := primaryTitle(title)
	wantTokens := normalizeTokens(wantPrimary)
	if len(wantTokens) == 0 {
		return ""
	}
	wantSet := make(map[string]bool, len(wantTokens))
	for _, tok := range wantTokens {
		wantSet[tok] = true
	}
	wantSummary := summaryPrefixRe.MatchString(strings.TrimSpace(title))
	wantEdition := editionMarker(title)
	wantSurname := authorLastName(author)

	bestASIN := ""
	bestScore := -1
	for _, product := range products {
		asin := strings.TrimSpace(product.ASIN)
		if !asinPattern.MatchString(asin) || strings.TrimSpace(product.Title) == "" {
			continue
		}
		if !wantSummary && summaryPrefixRe.MatchString(strings.TrimSpace(product.Title)) {
			continue
		}
		candPrimary := primaryTitle(product.Title)
		candTokens := normalizeTokens(candPrimary)
		if len(candTokens) == 0 {
			continue
		}
		candSet := make(map[string]bool, len(candTokens))
		for _, tok := range candTokens {
			candSet[tok] = true
		}
		overlap := 0
		for tok := range candSet {
			if wantSet[tok] {
				overlap++
			}
		}
		// Require both recall and precision so short titles do not match sequels
		// (e.g., "Dune" must not match "Dune Messiah").
		if overlap*100 < len(wantSet)*60 || overlap*100 < len(candSet)*60 {
			continue
		}
		if wantSurname != "" {
			authorMatch := false
			for _, a := range product.Authors {
				for _, tok := range normalizeTokens(a.Name) {
					if tok == wantSurname {
						authorMatch = true
						break
					}
				}
				if authorMatch {
					break
				}
			}
			if !authorMatch {
				continue
			}
		}
		score := overlap * 10
		if strings.EqualFold(candPrimary, wantPrimary) {
			score += 40
		}
		candEdition := editionMarker(product.Title)
		if candEdition == wantEdition {
			score += 20
		} else if wantEdition == "" && candEdition != "" {
			score -= 15
		}
		if strings.EqualFold(product.FormatType, "unabridged") {
			score += 5
		}
		if score > bestScore {
			bestScore = score
			bestASIN = asin
		}
	}
	return bestASIN
}

func cleanAudibleChapters(rawTitles []string) []Chapter {
	cleaned := make([]string, 0, len(rawTitles))
	for _, raw := range rawTitles {
		title := strings.Join(strings.Fields(strings.ReplaceAll(raw, "\x00", "")), " ")
		title = textValue(title, 500)
		if title == "" || boilerplateRe.MatchString(title) {
			continue
		}
		cleaned = append(cleaned, title)
	}
	if len(cleaned) == 0 {
		return nil
	}

	selected := cleaned
	if len(cleaned) > 40 {
		topLevel := make([]string, 0, 32)
		for _, title := range cleaned {
			if topLevelRe.MatchString(title) {
				topLevel = append(topLevel, title)
			}
		}
		if len(topLevel) >= 3 && len(cleaned) > len(topLevel)*2 {
			selected = topLevel
		}
	}

	if len(selected) > 1000 {
		selected = selected[:1000]
	}
	chapters := make([]Chapter, 0, len(selected))
	for _, title := range selected {
		chapters = append(chapters, Chapter{Title: title})
	}
	return chapters
}

func chapterCacheKey(title, author string) string {
	sum := sha256.Sum256([]byte(strings.ToLower(strings.TrimSpace(title)) + "\x00" + strings.ToLower(strings.TrimSpace(author))))
	return "v1:toc:audible:" + hex.EncodeToString(sum[:16])
}

func (c *Client) fetchJSON(ctx context.Context, endpoint string) ([]byte, int, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return nil, 0, err
	}
	req.Header.Set("Accept", "application/json")
	req.Header.Set("User-Agent", c.userAgent)
	res, err := c.http.Do(req)
	if err != nil {
		return nil, 0, err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		_, _ = io.Copy(io.Discard, io.LimitReader(res.Body, 16<<10))
		return nil, res.StatusCode, nil
	}
	body, err := io.ReadAll(io.LimitReader(res.Body, maxJSON+1))
	body = bytes.TrimSpace(body)
	if err != nil || len(body) == 0 || len(body) > maxJSON || !json.Valid(body) {
		return nil, res.StatusCode, errors.New("invalid chapter catalog JSON")
	}
	return body, res.StatusCode, nil
}

func (c *Client) fetchAudibleChapters(ctx context.Context, title, author string) []Chapter {
	title = textValue(title, 300)
	author = textValue(author, 300)
	if title == "" || c.audibleURL == "" || c.audnexURL == "" || ctx.Err() != nil {
		return nil
	}
	key := chapterCacheKey(title, author)
	ch := c.flights.DoChan("toc:"+key, func() (any, error) {
		flightCtx, flightCancel := context.WithTimeout(context.WithoutCancel(ctx), chapterFallbackTimeout+db.Timeout)
		defer flightCancel()

		if c.database != nil {
			readCtx, readCancel := context.WithTimeout(flightCtx, db.Timeout)
			var status int
			var payload json.RawMessage
			err := c.database.QueryRow(readCtx, `SELECT status, payload FROM shelf.provider_cache
				WHERE provider = 'ol' AND cache_key = $1 AND expires_at > now()`, key).Scan(&status, &payload)
			readCancel()
			if err == nil {
				if status != http.StatusOK {
					return ([]Chapter)(nil), nil
				}
				var cached []Chapter
				if json.Unmarshal(payload, &cached) == nil {
					return cached, nil
				}
			} else if !errors.Is(err, pgx.ErrNoRows) {
				return ([]Chapter)(nil), nil
			}
		}

		subCtx, cancel := context.WithTimeout(flightCtx, chapterFallbackTimeout)
		defer cancel()

		hadTransientError := false
		queryAudible := func(params url.Values) string {
			params.Set("num_results", "6")
			params.Set("response_groups", "contributors,product_desc,product_attrs")
			endpoint := c.audibleURL + "/1.0/catalog/products?" + params.Encode()
			body, status, err := c.fetchJSON(subCtx, endpoint)
			if err != nil {
				hadTransientError = true
				return ""
			}
			if status != http.StatusOK {
				if status != http.StatusNotFound {
					hadTransientError = true
				}
				return ""
			}
			var result audibleSearchResponse
			if json.Unmarshal(body, &result) != nil {
				hadTransientError = true
				return ""
			}
			return selectAudibleMatch(result.Products, title, author)
		}

		primary := primaryTitle(title)
		params := url.Values{"title": {title}}
		if author != "" {
			params.Set("author", author)
		}
		asin := queryAudible(params)
		if asin == "" && author != "" {
			asin = queryAudible(url.Values{"keywords": {primary + " " + author}})
		}
		if asin == "" && (author != "" || primary != title) {
			asin = queryAudible(url.Values{"title": {primary}})
		}

		var chapters []Chapter
		if asin != "" {
			body, status, err := c.fetchJSON(subCtx, c.audnexURL+"/books/"+asin+"/chapters")
			if err != nil {
				hadTransientError = true
			} else if status != http.StatusOK {
				if status != http.StatusNotFound {
					hadTransientError = true
				}
			} else {
				var decoded audnexChaptersResponse
				if json.Unmarshal(body, &decoded) != nil {
					hadTransientError = true
				} else {
					rawTitles := make([]string, 0, len(decoded.Chapters))
					for _, item := range decoded.Chapters {
						rawTitles = append(rawTitles, item.Title)
					}
					chapters = cleanAudibleChapters(rawTitles)
				}
			}
		}

		// Only cache positive results or confirmed empty/not-found responses.
		if c.database != nil && (len(chapters) > 0 || (!hadTransientError && subCtx.Err() == nil)) {
			status := http.StatusNotFound
			ttl := missTTL
			payload := json.RawMessage("[]")
			if len(chapters) > 0 {
				if encoded, err := json.Marshal(chapters); err == nil {
					status = http.StatusOK
					ttl = detailTTL
					payload = encoded
				}
			}
			writeCtx, writeCancel := context.WithTimeout(context.WithoutCancel(flightCtx), db.Timeout)
			_, _ = c.database.Exec(writeCtx, `INSERT INTO shelf.provider_cache (provider, cache_key, status, payload, fetched_at, expires_at)
				VALUES ('ol', $1, $2, $3, now(), now()+$4::interval)
				ON CONFLICT (provider, cache_key) DO UPDATE
				SET status=EXCLUDED.status, payload=EXCLUDED.payload, fetched_at=EXCLUDED.fetched_at, expires_at=EXCLUDED.expires_at`,
				key, status, payload, ttl)
			writeCancel()
		}
		return chapters, nil
	})
	select {
	case <-ctx.Done():
		return nil
	case result := <-ch:
		if result.Err != nil || result.Val == nil {
			return nil
		}
		return result.Val.([]Chapter)
	}
}

func (c *Client) suggestChapters(ctx context.Context, title, author, workID string) ChapterSuggestion {
	if workID != "" {
		list, _, err := get[struct {
			Entries []olEdition `json:"entries"`
		}](ctx, c, openLibrary, "/works/"+workID+"/editions.json", url.Values{"limit": {"100"}}, detailTTL)
		if err == nil {
			if best, _ := bestOpenLibraryTOC(list.Entries); len(best) > 0 {
				src := "ol"
				return ChapterSuggestion{Source: &src, Chapters: best}
			}
		}
	}
	if chapters := c.fetchAudibleChapters(ctx, title, author); len(chapters) > 0 {
		src := "catalog"
		return ChapterSuggestion{Source: &src, Chapters: chapters}
	}
	return ChapterSuggestion{Source: nil, Chapters: []Chapter{}}
}

func bestOpenLibraryTOC(entries []olEdition) ([]Chapter, bool) {
	var best []Chapter
	audioSkipped := false
	for _, edition := range entries {
		if !edition.english() {
			continue
		}
		chapters, audio := parseTOC(edition.TOC)
		audioSkipped = audioSkipped || audio
		if len(chapters) > len(best) {
			best = chapters
		}
	}
	return best, audioSkipped
}
