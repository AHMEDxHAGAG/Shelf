package providers

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"time"
	"unicode"

	"github.com/AHMEDxHAGAG/Shelf/internal/db"
	"github.com/jackc/pgx/v5"
)

const chapterPipelineTimeout = 13 * time.Second

// ChapterQuery identifies a book/edition for authoritative Table of Contents lookup.
type ChapterQuery struct {
	Title          string
	Author         string
	ISBN13         string
	OLWorkID       string
	OLEditionID    string
	LCCNs          []string
	skipOLWorkScan bool
}

// ChapterSuggestion is returned by GET /spaces/{spaceId}/chapters/suggest and
// reused by prefill and backfill tooling.
type ChapterSuggestion struct {
	Source      *string   `json:"source"`
	MatchLevel  *string   `json:"match_level,omitempty"`
	SourceLabel *string   `json:"source_label,omitempty"`
	Chapters    []Chapter `json:"chapters"`
}

var (
	editionNumRe  = regexp.MustCompile(`\b(\d+)(?:st|nd|rd|th)\s+edition\b|\bedition\s+(\d+)\b`)
	boilerplateRe = regexp.MustCompile(`(?i)^(opening\s+credits?|end\s+credits?|closing\s+credits?|credits?|intro|outro|this\s+is\s+audible|audible\s+intro|audible\s+outro|title\s+page|half\s+title|copyright(?:\s+page|\s+notice)?|dedication|limit\s+of\s+liability.*|disclaimer.*|o[’']?reilly\s+online\s+learning|how\s+to\s+contact\s+us|about\s+the\s+authors?|colophon|also\s+by\b.*|praise\s+for\b.*|table\s+of\s+contents|contents|cover|front\s+cover|back\s+cover|front\s+matter|back\s+matter|acknowledg(?:e)?ments?|index|bibliography|notes|references\s+and\s+further\s+reading|further\s+reading)$`)
	topLevelRe    = regexp.MustCompile(`(?i)^(?:(?:chapter|ch\.?)\s+[0-9ivxlcdm]+\b|part\s+(?:[0-9ivxlcdm]+|one|two|three|four|five|six|seven|eight|nine|ten)\b|book\s+(?:[0-9ivxlcdm]+|one|two|three|four|five|six)\b|[ivxlcdm]+\.\s+\S|\d{1,3}[.:]\s+\S|preface\b|prologue\b|introduction\b|foreword\b|epilogue\b|afterword\b|conclusion\b|appendix\b)`)
)

func sourceDisplayLabel(source string) string {
	switch source {
	case openLibrary:
		return "Open Library"
	case harvardSource:
		return "Harvard LibraryCloud"
	case locSource:
		return "Library of Congress"
	case crossrefSource:
		return "Crossref"
	default:
		return ""
	}
}

func makeSuggestion(source, matchLevel string, chapters []Chapter) ChapterSuggestion {
	if len(chapters) == 0 {
		return ChapterSuggestion{Source: nil, Chapters: []Chapter{}}
	}
	src := source
	level := matchLevel
	label := sourceDisplayLabel(source)
	out := ChapterSuggestion{
		Source:     &src,
		MatchLevel: &level,
		Chapters:   chapters,
	}
	if label != "" {
		out.SourceLabel = &label
	}
	return out
}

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

func chapterSuggestCacheKey(q ChapterQuery) string {
	parts := []string{
		strings.ToUpper(strings.TrimSpace(q.OLEditionID)),
		isbn13(q.ISBN13),
		strings.ToUpper(strings.TrimSpace(q.OLWorkID)),
		strings.ToLower(strings.TrimSpace(q.Title)),
		strings.ToLower(strings.TrimSpace(q.Author)),
	}
	// The resolver also consults Library of Congress identifiers. Preserve
	// lookup order and do not share a cached miss across different editions.
	for _, lccn := range appendUniqueLCCNs(nil, make(map[string]bool), q.LCCNs...) {
		parts = append(parts, "lccn:"+lccn)
	}
	sum := sha256.Sum256([]byte(strings.Join(parts, "\x00")))
	return "v4:toc:suggest:" + hex.EncodeToString(sum[:16])
}

func appendUniqueLCCNs(dst []string, seen map[string]bool, raw ...string) []string {
	for _, r := range raw {
		if clean := cleanLCCN(r); clean != "" && !seen[clean] {
			seen[clean] = true
			dst = append(dst, clean)
		}
	}
	return dst
}

// SuggestChapters resolves an authoritative Table of Contents using edition/ISBN
// matches first, then permitted public bibliographic catalogs (Open Library,
// Harvard LibraryCloud CC0, Library of Congress MODS/catdir, Crossref).
func (c *Client) SuggestChapters(ctx context.Context, q ChapterQuery) ChapterSuggestion {
	q.Title = textValue(q.Title, 300)
	q.Author = textValue(q.Author, 300)
	q.ISBN13 = isbn13(q.ISBN13)
	q.OLWorkID = olID(q.OLWorkID, "/works/", workIDPattern)
	q.OLEditionID = olID(q.OLEditionID, "/books/", editionIDPattern)

	if q.Title == "" && q.ISBN13 == "" && q.OLWorkID == "" && q.OLEditionID == "" {
		return ChapterSuggestion{Source: nil, Chapters: []Chapter{}}
	}
	if ctx.Err() != nil {
		return ChapterSuggestion{Source: nil, Chapters: []Chapter{}}
	}

	key := chapterSuggestCacheKey(q)
	ch := c.flights.DoChan("toc:"+key, func() (any, error) {
		flightCtx, flightCancel := context.WithTimeout(context.WithoutCancel(ctx), chapterPipelineTimeout+db.Timeout)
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
					return ChapterSuggestion{Source: nil, Chapters: []Chapter{}}, nil
				}
				var cached ChapterSuggestion
				if json.Unmarshal(payload, &cached) == nil {
					if cached.Chapters == nil {
						cached.Chapters = []Chapter{}
					}
					return cached, nil
				}
			} else if !errors.Is(err, pgx.ErrNoRows) {
				return ChapterSuggestion{Source: nil, Chapters: []Chapter{}}, nil
			}
		}

		subCtx, cancel := context.WithTimeout(flightCtx, chapterPipelineTimeout)
		defer cancel()

		suggestion, hadTransient := c.resolveAuthoritativeTOC(subCtx, q)

		// Cache positive results (7d) and confirmed empty results (1h); never cache transient outages.
		if c.database != nil && (len(suggestion.Chapters) > 0 || (!hadTransient && subCtx.Err() == nil)) {
			status := http.StatusNotFound
			ttl := missTTL
			payload := json.RawMessage(`{"source":null,"chapters":[]}`)
			if len(suggestion.Chapters) > 0 {
				if encoded, err := json.Marshal(suggestion); err == nil {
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
		return suggestion, nil
	})

	select {
	case <-ctx.Done():
		return ChapterSuggestion{Source: nil, Chapters: []Chapter{}}
	case res := <-ch:
		if res.Err != nil || res.Val == nil {
			return ChapterSuggestion{Source: nil, Chapters: []Chapter{}}
		}
		return res.Val.(ChapterSuggestion)
	}
}

func (c *Client) resolveAuthoritativeTOC(ctx context.Context, q ChapterQuery) (ChapterSuggestion, bool) {
	hadTransient := false
	seenLCCN := make(map[string]bool)
	lccns := appendUniqueLCCNs(nil, seenLCCN, q.LCCNs...)
	var expectedLangs []string
	workID := q.OLWorkID
	isbnVal := q.ISBN13

	// Tier 1a: Exact Open Library edition ID (/books/OL...M.json)
	if q.OLEditionID != "" && c.olURL != "" && ctx.Err() == nil {
		olCtx, cancel := context.WithTimeout(ctx, sourceTimeout)
		ed, _, err := get[olEdition](olCtx, c, openLibrary, "/books/"+q.OLEditionID+".json", nil, detailTTL)
		cancel()
		if err == nil {
			lccns = appendUniqueLCCNs(lccns, seenLCCN, ed.LCCN...)
			for _, l := range ed.Languages {
				if l.Key != "" {
					expectedLangs = append(expectedLangs, l.Key)
				}
			}
			if isbnVal == "" {
				if found := firstISBN(ed.ISBN13, ed.ISBN10); found != nil {
					isbnVal = *found
				}
			}
			if workID == "" && len(ed.Works) > 0 {
				workID = olID(ed.Works[0].Key, "/works/", workIDPattern)
			}
			if chs, _ := parseTOC(ed.TOC); len(chs) > 0 {
				return makeSuggestion(openLibrary, "edition", chs), hadTransient
			}
		} else if !errors.Is(err, errNotFound) {
			hadTransient = true
		}
	}

	// Tier 1b: Exact Open Library ISBN (/isbn/{isbn13}.json -> exact edition)
	if isbnVal != "" && c.olURL != "" && ctx.Err() == nil {
		olCtx, cancel := context.WithTimeout(ctx, sourceTimeout)
		ed, _, err := get[olEdition](olCtx, c, openLibrary, "/isbn/"+isbnVal+".json", nil, detailTTL)
		cancel()
		if err == nil {
			lccns = appendUniqueLCCNs(lccns, seenLCCN, ed.LCCN...)
			if len(expectedLangs) == 0 {
				for _, l := range ed.Languages {
					if l.Key != "" {
						expectedLangs = append(expectedLangs, l.Key)
					}
				}
			}
			if workID == "" && len(ed.Works) > 0 {
				workID = olID(ed.Works[0].Key, "/works/", workIDPattern)
			}
			if chs, _ := parseTOC(ed.TOC); len(chs) > 0 {
				return makeSuggestion(openLibrary, "isbn", chs), hadTransient
			}
		} else if !errors.Is(err, errNotFound) {
			hadTransient = true
		}
	}

	// Tier 1c: Harvard LibraryCloud CC0 exact identifier (ISBN-13, ISBN-10, LCCN)
	var harvardTocURLs []string
	identifiers := make([]string, 0, 4)
	if isbnVal != "" {
		identifiers = append(identifiers, isbnVal)
		if isbn10 := isbn13To10(isbnVal); isbn10 != "" {
			identifiers = append(identifiers, isbn10)
		}
	}
	if len(lccns) > 0 {
		identifiers = append(identifiers, lccns[0])
	}
	if len(identifiers) > 0 && ctx.Err() == nil {
		harv, transient := c.fetchHarvardByIdentifier(ctx, identifiers)
		hadTransient = hadTransient || transient
		lccns = appendUniqueLCCNs(lccns, seenLCCN, harv.LCCNs...)
		harvardTocURLs = append(harvardTocURLs, harv.TocURLs...)
		if len(harv.Chapters) > 0 {
			level := "isbn"
			if isbnVal == "" {
				level = "lccn"
			}
			return makeSuggestion(harvardSource, level, harv.Chapters), hadTransient
		}
	}

	// Tier 1d: Library of Congress MODS + allowlisted catdir/toc by LCCN
	triedLCCNs := make(map[string]bool)
	if (len(lccns) > 0 || len(harvardTocURLs) > 0) && ctx.Err() == nil {
		for _, l := range lccns {
			triedLCCNs[l] = true
		}
		if chs, transient := c.fetchLoCByLCCN(ctx, lccns, harvardTocURLs); len(chs) > 0 {
			return makeSuggestion(locSource, "lccn", chs), hadTransient || transient
		} else if transient {
			hadTransient = true
		}
	}

	// Tier 1e: Crossref Polite Pool exact ISBN book chapters (academic/technical books)
	if isbnVal != "" && ctx.Err() == nil {
		if chs, transient := c.fetchCrossrefByISBN(ctx, isbnVal); len(chs) > 0 {
			return makeSuggestion(crossrefSource, "isbn", chs), hadTransient || transient
		} else if transient {
			hadTransient = true
		}
	}

	// Tier 2a: Open Library work editions (resolves work via strict OL search if needed)
	if !q.skipOLWorkScan && c.olURL != "" && ctx.Err() == nil {
		if workID == "" && q.Title != "" {
			resolved, transient := c.resolveVerifiedOLWorkID(ctx, q.Title, q.Author, isbnVal)
			hadTransient = hadTransient || transient
			workID = resolved
		}
		if workID != "" && ctx.Err() == nil {
			olCtx, cancel := context.WithTimeout(ctx, sourceTimeout)
			list, _, err := get[struct {
				Entries []olEdition `json:"entries"`
			}](olCtx, c, openLibrary, "/works/"+workID+"/editions.json", url.Values{"limit": {"100"}}, detailTTL)
			cancel()
			if err == nil {
				if best, _ := bestOpenLibraryTOC(list.Entries, q.Title, isbnVal, expectedLangs); len(best) > 0 {
					return makeSuggestion(openLibrary, "work", best), hadTransient
				}
				// Harvest LCCNs from matching work editions for Library of Congress fallback.
				var extraLCCNs []string
				for _, ed := range list.Entries {
					if len(extraLCCNs) >= 2 {
						break
					}
					for _, raw := range ed.LCCN {
						if clean := cleanLCCN(raw); clean != "" && !triedLCCNs[clean] {
							triedLCCNs[clean] = true
							extraLCCNs = append(extraLCCNs, clean)
							break
						}
					}
				}
				if len(extraLCCNs) > 0 && ctx.Err() == nil {
					if chs, transient := c.fetchLoCByLCCN(ctx, extraLCCNs, nil); len(chs) > 0 {
						return makeSuggestion(locSource, "lccn", chs), hadTransient || transient
					} else if transient {
						hadTransient = true
					}
				}
			} else if !errors.Is(err, errNotFound) {
				hadTransient = true
			}
		}
	}

	// Tier 2b: Harvard LibraryCloud strictly verified title + creator author match
	if q.Title != "" && q.Author != "" && ctx.Err() == nil {
		if chs, transient := c.fetchHarvardByTitleAuthor(ctx, q.Title, q.Author); len(chs) > 0 {
			return makeSuggestion(harvardSource, "title_author", chs), hadTransient || transient
		} else if transient {
			hadTransient = true
		}
	}

	return ChapterSuggestion{Source: nil, Chapters: []Chapter{}}, hadTransient
}

func (c *Client) resolveVerifiedOLWorkID(ctx context.Context, title, author, isbnVal string) (string, bool) {
	olCtx, cancel := context.WithTimeout(ctx, sourceTimeout)
	defer cancel()

	params := url.Values{
		"fields": {"key,title,author_name,isbn"},
		"limit":  {"5"},
	}
	if isbnVal != "" {
		params.Set("isbn", isbnVal)
	} else {
		q := primaryTitle(title)
		if surname := authorLastName(author); surname != "" {
			q += " " + surname
		}
		params.Set("q", q)
	}
	res, _, err := get[olSearch](olCtx, c, openLibrary, "/search.json", params, searchTTL)
	if err != nil {
		return "", !errors.Is(err, errNotFound)
	}
	bestID := ""
	bestScore := -1
	for _, doc := range res.Docs {
		id := olID(doc.Key, "/works/", workIDPattern)
		if id == "" || doc.Title == "" {
			continue
		}
		if isbnVal != "" {
			return id, false
		}
		score, ok := matchBookTitleScore(doc.Title, title)
		if !ok {
			continue
		}
		if !matchesAuthorSurname(doc.Authors, author) {
			continue
		}
		if score > bestScore {
			bestScore = score
			bestID = id
		}
	}
	return bestID, false
}

func inferExpectedLanguage(title, isbnVal string, explicit []string) string {
	for _, lang := range explicit {
		if trimmed := strings.TrimSpace(lang); trimmed != "" {
			return strings.ToLower(trimmed)
		}
	}
	canonical := isbn13(isbnVal)
	switch {
	case strings.HasPrefix(canonical, "9780"), strings.HasPrefix(canonical, "9781"):
		return "/languages/eng"
	case strings.HasPrefix(canonical, "9782"):
		return "/languages/fre"
	case strings.HasPrefix(canonical, "9783"):
		return "/languages/ger"
	case strings.HasPrefix(canonical, "9784"):
		return "/languages/jpn"
	}
	// If the title contains non-Latin script characters, do not force English.
	for _, r := range title {
		if unicode.IsLetter(r) && !unicode.In(r, unicode.Latin) {
			return ""
		}
	}
	if strings.TrimSpace(title) != "" {
		return "/languages/eng"
	}
	return ""
}

func bestOpenLibraryTOC(entries []olEdition, requestedTitle, isbnVal string, explicitLangs []string) ([]Chapter, bool) {
	wantEdition := editionMarker(requestedTitle)
	wantLang := inferExpectedLanguage(requestedTitle, isbnVal, explicitLangs)

	var best []Chapter
	bestScore := -1
	audioSkipped := false
	for _, edition := range entries {
		if wantLang != "" {
			// Require matching language tag (or untagged edition whose title matches language expectations).
			if len(edition.Languages) > 0 && !edition.hasLanguage(wantLang) {
				continue
			}
		}
		chapters, audio := parseTOC(edition.TOC)
		audioSkipped = audioSkipped || audio
		if len(chapters) == 0 {
			continue
		}
		candEdition := editionMarker(edition.Title)
		if wantEdition != "" && candEdition != "" && candEdition != wantEdition {
			continue
		}
		score := len(chapters)
		if wantEdition != "" && candEdition == wantEdition {
			score += 1000
		}
		if wantLang != "" && len(edition.Languages) > 0 && edition.hasLanguage(wantLang) {
			score += 50
		}
		if score > bestScore {
			bestScore = score
			best = chapters
		}
	}
	return best, audioSkipped
}
