package providers

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/url"
	"strconv"
	"strings"

	"github.com/jackc/pgx/v5"
)

type googleSearch struct {
	Total int            `json:"totalItems"`
	Items []googleVolume `json:"items"`
}

type googleVolume struct {
	ID   string `json:"id"`
	Info struct {
		Title       string   `json:"title"`
		Authors     []string `json:"authors"`
		Description string   `json:"description"`
		PageCount   int      `json:"pageCount"`
		Identifiers []struct {
			Type  string `json:"type"`
			Value string `json:"identifier"`
		} `json:"industryIdentifiers"`
		Images map[string]string `json:"imageLinks"`
	} `json:"volumeInfo"`
}

func (v googleVolume) hit() Hit {
	var isbn *string
	for _, id := range v.Info.Identifiers {
		if id.Type == "ISBN_13" || id.Type == "ISBN_10" {
			if normalized := isbn13(id.Value); normalized != "" {
				isbn = &normalized
				break
			}
		}
	}
	var cover *string
	if v.thumbnail() != "" {
		cover = &v.ID
	}
	return Hit{Provider: googleBooks, ProviderID: v.ID, Title: textValue(v.Info.Title, 300),
		Author: primaryAuthor(v.Info.Authors), CoverRef: cover, ISBN13: isbn, Pages: pages(v.Info.PageCount)}
}

func (v googleVolume) thumbnail() string {
	if !googleIDPattern.MatchString(v.ID) {
		return ""
	}
	for _, size := range []string{"extraLarge", "large", "medium", "small", "thumbnail", "smallThumbnail"} {
		u, err := url.Parse(v.Info.Images[size])
		if err != nil || u.User != nil || u.Opaque != "" || u.Fragment != "" ||
			(u.Scheme != "https" && u.Scheme != "http") ||
			(u.Host != "books.google.com" && u.Host != "books.googleusercontent.com") ||
			(u.Path != "/books/content" && u.Path != "/books/publisher/content") || u.RawPath != "" {
			continue
		}
		u.Scheme = "https"
		return u.String()
	}
	return ""
}

func (c *Client) googleSearch(ctx context.Context, query, lang string, offset, limit int) (googleSearch, bool, error) {
	params := url.Values{"q": {query}, "startIndex": {strconv.Itoa(offset)}, "maxResults": {strconv.Itoa(limit)}}
	if lang != "" {
		params.Set("langRestrict", lang)
	}
	return get[googleSearch](ctx, c, googleBooks, "/books/v1/volumes", params, searchTTL)
}

func (c *Client) rememberGoogleCovers(ctx context.Context, volumes []googleVolume) error {
	links := make(map[string]string)
	for _, volume := range volumes {
		if thumbnail := volume.thumbnail(); thumbnail != "" {
			links[volume.ID] = thumbnail
		}
	}
	if len(links) == 0 {
		return nil
	}
	payload, err := json.Marshal(links)
	if err != nil {
		return err
	}
	_, err = c.database.Exec(ctx, `INSERT INTO shelf.provider_cache (provider,cache_key,status,payload,fetched_at,expires_at)
		SELECT 'google','v1:en:thumbnail:'||key,200,value,now(),now()+$2::interval FROM jsonb_each($1::jsonb)
		ORDER BY key
		ON CONFLICT (provider,cache_key) DO UPDATE
		SET payload=EXCLUDED.payload,fetched_at=EXCLUDED.fetched_at,expires_at=EXCLUDED.expires_at`,
		string(payload), detailTTL)
	return err
}

// CachedGoogleThumbnail resolves a volume ID from previously fetched Google Books metadata.
func (c *Client) CachedGoogleThumbnail(ctx context.Context, id string) (string, error) {
	if c.googleKey == "" || !googleIDPattern.MatchString(id) {
		return "", nil
	}
	var link string
	err := c.database.QueryRow(ctx, `SELECT payload #>> '{}' FROM shelf.provider_cache
		WHERE provider='google' AND cache_key=$1 AND status=200 AND expires_at > now()`,
		"v1:en:thumbnail:"+id).Scan(&link)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", nil
	}
	return link, err
}

func (c *Client) googlePrefill(ctx context.Context, id, requestedISBN string) (Prefill, error) {
	volume, stale, err := get[googleVolume](ctx, c, googleBooks, "/books/v1/volumes/"+id, nil, detailTTL)
	if err != nil {
		return Prefill{}, err
	}
	hit := volume.hit()
	if hit.ProviderID != id || hit.Title == "" {
		return Prefill{}, &upstreamError{}
	}
	if hit.ISBN13 == nil {
		if normalized := isbn13(requestedISBN); normalized != "" {
			hit.ISBN13 = &normalized
		}
	}
	prefill := Prefill{Hit: hit, Description: nullable(textValue(volume.Info.Description, 10000)),
		Editions: []EditionDraft{}, Warnings: []string{}}
	if stale {
		prefill.Warnings = append(prefill.Warnings, "Google Books is temporarily unavailable. Some details are from a recent cached result.")
	}
	if err := c.rememberGoogleCovers(ctx, []googleVolume{volume}); err != nil {
		slog.WarnContext(ctx, "failed to cache Google Books thumbnail", "stale", stale, "err", err)
	}
	authorName := ""
	if prefill.Author != nil {
		authorName = *prefill.Author
	}
	isbnVal := ""
	if prefill.ISBN13 != nil {
		isbnVal = *prefill.ISBN13
	}
	suggestion := c.SuggestChapters(ctx, ChapterQuery{
		Title:  prefill.Title,
		Author: authorName,
		ISBN13: isbnVal,
	})
	if len(suggestion.Chapters) > 0 {
		prefill.Editions = append(prefill.Editions, EditionDraft{
			Label:     "Default Edition",
			ISBN13:    prefill.ISBN13,
			Pages:     prefill.Pages,
			TOCSource: "ol",
			Chapters:  suggestion.Chapters,
		})
	}
	return prefill, nil
}

func (c *Client) fillFromGoogle(ctx context.Context, prefill *Prefill) {
	var query string
	if prefill.ISBN13 != nil {
		query = "isbn:" + *prefill.ISBN13
	} else if prefill.Title != "" {
		query = prefill.Title
		if prefill.Author != nil {
			query += " " + *prefill.Author
		}
	} else {
		return
	}

	results, stale, err := c.googleSearch(ctx, query, "", 0, 5)
	if err != nil {
		if !errors.Is(err, errNotFound) {
			prefill.Warnings = append(prefill.Warnings, "Google Books could not check for missing book details.")
		}
		return
	}
	for _, volume := range results.Items {
		hit := volume.hit()
		if hit.Title == "" || !googleIDPattern.MatchString(hit.ProviderID) {
			continue
		}
		if prefill.ISBN13 != nil {
			if hit.ISBN13 == nil || *hit.ISBN13 != *prefill.ISBN13 {
				continue
			}
		} else if !strings.EqualFold(prefill.Title, hit.Title) ||
			(prefill.Author != nil && (hit.Author == nil || !strings.EqualFold(*prefill.Author, *hit.Author))) {
			continue
		}
		if prefill.Title == "" {
			prefill.Title = hit.Title
		}
		if prefill.ISBN13 == nil && hit.ISBN13 != nil {
			prefill.ISBN13 = hit.ISBN13
		}
		if prefill.CoverRef == nil && hit.CoverRef != nil {
			if !stale && c.rememberGoogleCovers(ctx, []googleVolume{volume}) == nil {
				// The cover-copy contract uses the same provider discriminator as the cover reference.
				prefill.Provider, prefill.ProviderID, prefill.CoverRef = hit.Provider, hit.ProviderID, hit.CoverRef
			} else if link, err := c.CachedGoogleThumbnail(ctx, hit.ProviderID); err == nil && link != "" {
				prefill.Provider, prefill.ProviderID, prefill.CoverRef = hit.Provider, hit.ProviderID, hit.CoverRef
			}
		}
		if stale {
			prefill.Warnings = append(prefill.Warnings, "Google Books is temporarily unavailable. Some details are from a recent cached result.")
		}
		return
	}
}
