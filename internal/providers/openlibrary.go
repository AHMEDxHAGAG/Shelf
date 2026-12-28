package providers

import (
	"context"
	"encoding/json"
	"errors"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"sync"
)

const olFields = "key,title,author_name,cover_i,cover_edition_key,isbn,number_of_pages_median"

type olSearch struct {
	NumFound       *int            `json:"numFound"`
	LegacyNumFound *int            `json:"num_found"`
	Docs           []olHit         `json:"docs"`
	Error          json.RawMessage `json:"error"`
}

func (s olSearch) valid() bool {
	return s.Docs != nil && (len(s.Error) == 0 || string(s.Error) == "null")
}

func (s olSearch) total() int {
	if s.NumFound != nil {
		return *s.NumFound
	}
	if s.LegacyNumFound != nil {
		return *s.LegacyNumFound
	}
	return len(s.Docs)
}

type olHit struct {
	Key          string   `json:"key"`
	Title        string   `json:"title"`
	Authors      []string `json:"author_name"`
	ISBN         []string `json:"isbn"`
	Cover        int64    `json:"cover_i"`
	CoverEdition string   `json:"cover_edition_key"`
	MedianPages  int      `json:"number_of_pages_median"`
}

func (h olHit) hit() Hit {
	id := olID(h.Key, "/works/", workIDPattern)
	return Hit{
		Provider: openLibrary, ProviderID: id, OLWorkID: nullable(id),
		Title: textValue(h.Title, 300), Author: primaryAuthor(h.Authors),
		ISBN13: firstISBN(h.ISBN), CoverRef: coverID(h.Cover), Pages: pages(h.MedianPages),
	}
}

type olKey struct {
	Key string `json:"key"`
}

type olWork struct {
	Title       string          `json:"title"`
	Description json.RawMessage `json:"description"`
	Covers      []int64         `json:"covers"`
	Authors     []struct {
		Author olKey `json:"author"`
	} `json:"authors"`
}

type olEdition struct {
	Key         string          `json:"key"`
	Title       string          `json:"title"`
	Publishers  []string        `json:"publishers"`
	PublishDate string          `json:"publish_date"`
	Pages       int             `json:"number_of_pages"`
	ISBN10      []string        `json:"isbn_10"`
	ISBN13      []string        `json:"isbn_13"`
	LCCN        []string        `json:"lccn"`
	Covers      []int64         `json:"covers"`
	Languages   []olKey         `json:"languages"`
	Works       []olKey         `json:"works"`
	TOC         json.RawMessage `json:"table_of_contents"`
}

func primaryAuthor(names []string) *string {
	for _, name := range names {
		if normalized := textValue(name, 300); normalized != "" {
			return &normalized
		}
	}
	return nil
}

func coverID(ids ...int64) *string {
	for _, id := range ids {
		if id > 0 {
			value := strconv.FormatInt(id, 10)
			return &value
		}
	}
	return nil
}

func description(raw json.RawMessage) *string {
	var plain string
	if json.Unmarshal(raw, &plain) == nil {
		return nullable(textValue(plain, 10000))
	}
	var object struct {
		Value string `json:"value"`
	}
	if json.Unmarshal(raw, &object) == nil {
		return nullable(textValue(object.Value, 10000))
	}
	return nil
}

func (e olEdition) hasLanguage(want string) bool {
	if len(e.Languages) == 0 {
		return true
	}
	for _, lang := range e.Languages {
		if strings.EqualFold(lang.Key, want) {
			return true
		}
	}
	return false
}

func (e olEdition) english() bool {
	return e.hasLanguage("/languages/eng")
}

func (e olEdition) linkedTo(workID string) bool {
	for _, work := range e.Works {
		if olID(work.Key, "/works/", workIDPattern) == workID {
			return true
		}
	}
	return false
}

var audioTime = regexp.MustCompile(`^\s*\d{1,4}:\d{2}:\d{2}(?:\D|$)`)
var numberedLabel = regexp.MustCompile(`^[0-9]+[.]?$`)

func parseOLPageNum(raw json.RawMessage) *int {
	if len(raw) == 0 {
		return nil
	}
	var num int
	if json.Unmarshal(raw, &num) == nil {
		if num >= 1 && num <= 100000 {
			return &num
		}
		return nil
	}
	var str string
	if json.Unmarshal(raw, &str) == nil {
		return parsePageInt(str)
	}
	return nil
}

func parseTOC(raw json.RawMessage) ([]Chapter, bool) {
	chapters := make([]Chapter, 0)
	var entries []json.RawMessage
	if json.Unmarshal(raw, &entries) != nil {
		return chapters, false
	}
	audio := false
	for _, entry := range entries {
		if len(chapters) == 1000 {
			break
		}
		var title string
		var level *int
		var startPage *int
		if json.Unmarshal(entry, &title) != nil {
			var item struct {
				Title string          `json:"title"`
				Label string          `json:"label"`
				Page  json.RawMessage `json:"pagenum"`
				Level json.RawMessage `json:"level"`
			}
			if json.Unmarshal(entry, &item) != nil {
				continue
			}
			var page string
			_ = json.Unmarshal(item.Page, &page)
			if audioTime.MatchString(page) {
				audio = true
				continue
			}
			startPage = parseOLPageNum(item.Page)
			title = textValue(item.Title, 500)
			if title == "" && !numberedLabel.MatchString(strings.TrimSpace(item.Label)) {
				title = item.Label
			}
			_ = json.Unmarshal(item.Level, &level)
		}
		if normalized := textValue(title, 500); normalized != "" {
			chapters = append(chapters, Chapter{Title: normalized, StartPage: startPage, Level: level})
		}
	}

	// Open Library records imported from MARC 505 sometimes pack the entire ToC into 1-2
	// entries separated by " -- ". Expand those deterministically.
	if len(chapters) >= 1 && len(chapters) <= 3 {
		hasDelim := false
		parts := make([]string, 0, len(chapters))
		for _, ch := range chapters {
			if strings.Contains(ch.Title, " -- ") {
				hasDelim = true
			}
			parts = append(parts, ch.Title)
		}
		if hasDelim {
			if expanded := parseStructuredTOCText(strings.Join(parts, " -- ")); len(expanded) >= 2 {
				return expanded, audio
			}
		}
	}

	// Collapse deeply nested Open Library TOCs (>40 entries) to top-level chapters when levels exist.
	if len(chapters) > 40 {
		minLevel := 0
		hasLevels := false
		hasNested := false
		for _, ch := range chapters {
			if ch.Level == nil {
				continue
			}
			if !hasLevels || *ch.Level < minLevel {
				minLevel = *ch.Level
				hasLevels = true
			}
		}
		if hasLevels {
			for _, ch := range chapters {
				if ch.Level != nil && *ch.Level > minLevel {
					hasNested = true
					break
				}
			}
		}
		if hasNested {
			topLevel := make([]Chapter, 0, 32)
			for _, ch := range chapters {
				if ch.Level != nil && *ch.Level == minLevel {
					topLevel = append(topLevel, ch)
				}
			}
			if len(topLevel) >= 3 && len(chapters) > len(topLevel)*2 {
				chapters = topLevel
			}
		} else {
			chapters = collapseChapters(chapters)
		}
	}

	return chapters, audio
}

func (e olEdition) draft() (EditionDraft, bool) {
	id := olID(e.Key, "/books/", editionIDPattern)
	var parts []string
	for _, part := range append([]string{e.Title, e.PublishDate}, e.Publishers...) {
		if normalized := textValue(part, 70); normalized != "" {
			parts = append(parts, normalized)
		}
	}
	label := id
	if details := textValue(strings.Join(parts, " · "), 200-len(id)-3); details != "" {
		label = details + " · " + id
	}
	chapters, audio := parseTOC(e.TOC)
	source := "manual"
	if len(chapters) > 0 {
		source = "ol"
	}
	return EditionDraft{Label: label, OLEditionID: &id, ISBN13: firstISBN(e.ISBN13, e.ISBN10),
		Pages: pages(e.Pages), TOCSource: source, Chapters: chapters}, audio
}

func (c *Client) olPrefill(ctx context.Context, workID, requested, requestedISBN string) (Prefill, error) {
	workPath := "/works/" + workID
	requestedISBN = isbn13(requestedISBN)
	type editionsResp struct {
		Entries []olEdition `json:"entries"`
	}

	var (
		work          olWork
		workStale     bool
		workErr       error
		search        olSearch
		searchStale   bool
		searchErr     error
		list          editionsResp
		listStale     bool
		listErr       error
		reqEdition    olEdition
		reqStale      bool
		reqErr        error
		isbnEdition   olEdition
		isbnStale     bool
		isbnErr       error
	)

	// Fetch independent Open Library resources concurrently with bounded concurrency.
	sem := make(chan struct{}, 3)
	var wg sync.WaitGroup
	run := func(fn func()) {
		wg.Add(1)
		go func() {
			defer wg.Done()
			select {
			case sem <- struct{}{}:
				defer func() { <-sem }()
			case <-ctx.Done():
				return
			}
			fn()
		}()
	}

	run(func() {
		work, workStale, workErr = get[olWork](ctx, c, openLibrary, workPath+".json", nil, detailTTL)
	})
	run(func() {
		search, searchStale, searchErr = get[olSearch](ctx, c, openLibrary, "/search.json",
			url.Values{"q": {"key:" + workPath}, "fields": {olFields}, "limit": {"1"}}, detailTTL)
	})
	run(func() {
		list, listStale, listErr = get[editionsResp](ctx, c, openLibrary,
			workPath+"/editions.json", url.Values{"limit": {"100"}}, detailTTL)
	})
	if requested != "" {
		run(func() {
			reqEdition, reqStale, reqErr = get[olEdition](ctx, c, openLibrary, "/books/"+requested+".json", nil, detailTTL)
		})
	} else if requestedISBN != "" {
		run(func() {
			isbnEdition, isbnStale, isbnErr = get[olEdition](ctx, c, openLibrary, "/isbn/"+requestedISBN+".json", nil, detailTTL)
		})
	}
	wg.Wait()

	if ctx.Err() != nil {
		return Prefill{}, ctx.Err()
	}
	if workErr != nil {
		return Prefill{}, workErr
	}

	stale := workStale || searchStale || listStale || reqStale || isbnStale
	prefill := Prefill{
		Hit: Hit{Provider: openLibrary, ProviderID: workID, OLWorkID: &workID, Title: textValue(work.Title, 300),
			CoverRef: coverID(work.Covers...)},
		Description: description(work.Description), Editions: []EditionDraft{}, Warnings: []string{},
	}
	if searchErr != nil && !errors.Is(searchErr, errNotFound) {
		prefill.Warnings = append(prefill.Warnings, "Some Open Library book metadata is temporarily unavailable.")
	}
	var coverEdition string
	var searchISBN *string
	for _, doc := range search.Docs {
		hit := doc.hit()
		if hit.ProviderID != workID {
			continue
		}
		prefill.Author = hit.Author
		prefill.Pages = hit.Pages
		searchISBN = hit.ISBN13
		if prefill.Title == "" {
			prefill.Title = hit.Title
		}
		if prefill.CoverRef == nil {
			prefill.CoverRef = hit.CoverRef
		}
		coverEdition = olID(doc.CoverEdition, "/books/", editionIDPattern)
		break
	}

	type editionResult struct {
		id      string
		edition olEdition
		err     error
	}
	var detailResults []editionResult
	if requested != "" {
		detailResults = append(detailResults, editionResult{id: requested, edition: reqEdition, err: reqErr})
	} else if requestedISBN != "" && isbnErr == nil {
		if isbnEdID := olID(isbnEdition.Key, "/books/", editionIDPattern); isbnEdID != "" {
			detailResults = append(detailResults, editionResult{id: isbnEdID, edition: isbnEdition, err: nil})
		}
	}
	if coverEdition != "" && coverEdition != requested &&
		(len(detailResults) == 0 || detailResults[0].id != coverEdition) {
		edition, editionStale, err := get[olEdition](ctx, c, openLibrary, "/books/"+coverEdition+".json", nil, detailTTL)
		stale = stale || editionStale
		detailResults = append(detailResults, editionResult{id: coverEdition, edition: edition, err: err})
	}
	if listErr != nil {
		prefill.Warnings = append(prefill.Warnings, "Some Open Library edition choices are temporarily unavailable.")
	}
	allEntries := list.Entries[:min(len(list.Entries), 100)]
	bestWorkTOC, extraAudio := bestOpenLibraryTOC(allEntries, prefill.Title, requestedISBN, []string{"/languages/eng"})
	englishEntries := make([]olEdition, 0, min(len(allEntries), 20))
	for _, edition := range allEntries {
		if edition.english() {
			englishEntries = append(englishEntries, edition)
			if len(englishEntries) == 20 {
				break
			}
		}
	}
	list.Entries = englishEntries
	linked := make(map[string]bool, len(allEntries))
	for _, edition := range allEntries {
		linked[olID(edition.Key, "/books/", editionIDPattern)] = true
	}
	seen := make(map[string]bool)
	seenLCCN := make(map[string]bool)
	var collectedLCCNs []string
	audioSkipped := false
	add := func(edition olEdition) {
		id := olID(edition.Key, "/books/", editionIDPattern)
		if id == "" || seen[id] || !edition.english() {
			return
		}
		seen[id] = true
		collectedLCCNs = appendUniqueLCCNs(collectedLCCNs, seenLCCN, edition.LCCN...)
		draft, audio := edition.draft()
		audioSkipped = audioSkipped || audio
		prefill.Editions = append(prefill.Editions, draft)
		if prefill.ISBN13 == nil && draft.ISBN13 != nil {
			prefill.ISBN13 = draft.ISBN13
		}
		if prefill.Pages == nil && len(prefill.Editions) == 1 {
			prefill.Pages = draft.Pages
		}
		if prefill.Title == "" {
			prefill.Title = textValue(edition.Title, 300)
		}
		if prefill.CoverRef == nil {
			prefill.CoverRef = coverID(edition.Covers...)
		}
	}
	for _, detail := range detailResults {
		id, edition := detail.id, detail.edition
		if detail.err == nil && olID(edition.Key, "/books/", editionIDPattern) == id &&
			(edition.linkedTo(workID) || len(edition.Works) == 0 && (linked[id] || id == coverEdition || requestedISBN != "")) {
			add(edition)
		}
		if id == requested && !seen[id] {
			for _, candidate := range allEntries {
				if olID(candidate.Key, "/books/", editionIDPattern) == id {
					add(candidate)
					break
				}
			}
			if !seen[id] {
				prefill.Warnings = append(prefill.Warnings, "The requested Open Library edition could not be used. Review the available editions.")
			}
		}
	}
	for _, edition := range list.Entries {
		add(edition)
	}
	if prefill.ISBN13 == nil && requestedISBN != "" {
		prefill.ISBN13 = &requestedISBN
	}
	if prefill.ISBN13 == nil {
		for _, edition := range allEntries {
			if !edition.english() {
				continue
			}
			if found := firstISBN(edition.ISBN13, edition.ISBN10); found != nil {
				prefill.ISBN13 = found
				break
			}
		}
	}
	if prefill.ISBN13 == nil {
		for _, edition := range allEntries {
			if found := firstISBN(edition.ISBN13, edition.ISBN10); found != nil {
				prefill.ISBN13 = found
				break
			}
		}
	}
	if prefill.ISBN13 == nil && searchISBN != nil {
		prefill.ISBN13 = searchISBN
	}
	if prefill.Author == nil && len(work.Authors) > 0 {
		if authorID := olID(work.Authors[0].Author.Key, "/authors/", authorIDPattern); authorID != "" {
			author, authorStale, _ := get[struct {
				Name string `json:"name"`
			}](ctx, c, openLibrary, "/authors/"+authorID+".json", nil, detailTTL)
			stale = stale || authorStale
			prefill.Author = nullable(textValue(author.Name, 300))
		}
	}
	// If the primary edition has no chapters, adopt the best matching Open Library TOC
	// or resolve via authoritative public bibliographic sources (Harvard, LoC, Crossref).
	hasPrimaryTOC := len(prefill.Editions) > 0 && len(prefill.Editions[0].Chapters) > 0
	if !hasPrimaryTOC {
		suggested := bestWorkTOC
		if len(suggested) > 0 {
			audioSkipped = audioSkipped || extraAudio
		}
		if len(suggested) == 0 && prefill.Title != "" {
			authorName := ""
			if prefill.Author != nil {
				authorName = *prefill.Author
			}
			primaryISBN := ""
			if len(prefill.Editions) > 0 && prefill.Editions[0].ISBN13 != nil {
				primaryISBN = *prefill.Editions[0].ISBN13
			} else if prefill.ISBN13 != nil {
				primaryISBN = *prefill.ISBN13
			}
			primaryEdID := ""
			if len(prefill.Editions) > 0 && prefill.Editions[0].OLEditionID != nil {
				primaryEdID = *prefill.Editions[0].OLEditionID
			}
			res := c.SuggestChapters(ctx, ChapterQuery{
				Title:          prefill.Title,
				Author:         authorName,
				ISBN13:         primaryISBN,
				OLWorkID:       workID,
				OLEditionID:    primaryEdID,
				LCCNs:          collectedLCCNs,
				skipOLWorkScan: true,
			})
			suggested = res.Chapters
		}
		if len(suggested) > 0 {
			if len(prefill.Editions) > 0 {
				prefill.Editions[0].Chapters = suggested
				prefill.Editions[0].TOCSource = "ol"
			} else {
				prefill.Editions = append(prefill.Editions, EditionDraft{
					Label:     "Default Edition",
					ISBN13:    prefill.ISBN13,
					Pages:     prefill.Pages,
					TOCSource: "ol",
					Chapters:  suggested,
				})
			}
		}
	}
	if stale {
		prefill.Warnings = append(prefill.Warnings, "Open Library is temporarily unavailable. Some details are from a recent cached result.")
	}
	if audioSkipped {
		prefill.Warnings = append(prefill.Warnings, "Audiobook timestamps were omitted from the suggested chapters.")
	}
	if c.googleKey != "" && (prefill.Title == "" || prefill.CoverRef == nil) {
		c.fillFromGoogle(ctx, &prefill)
	}
	if prefill.Title == "" {
		return Prefill{}, &upstreamError{}
	}
	return prefill, nil
}
