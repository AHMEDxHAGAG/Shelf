package providers

import (
	"bytes"
	"context"
	"encoding/json"
	"encoding/xml"
	"errors"
	"html"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"
)

const (
	defaultHarvardURL  = "https://api.lib.harvard.edu"
	defaultLoCURL      = "https://lccn.loc.gov"
	defaultLoCTocURL   = "https://www.loc.gov"
	defaultCrossrefURL = "https://api.crossref.org"
	sourceTimeout      = 4 * time.Second
)

var (
	derivativeTitleRe  = regexp.MustCompile(`(?i)\b(?:summary\s+of|study\s+guide|workbook\s+for|key\s+takeaways|analysis\s+of|quick\s+summary|cambridge\s+companion|companion\s+to|reader['’]?s\s+guide|cliff\s*notes|sparknotes|casebook|essays\s+on|criticism\s+of|critical\s+insights)\b`)
	proseNoteRe        = regexp.MustCompile(`(?i)^(?:includes?\s+(?:bibliographical|index|references|a\s+postscript|illustrations|appendices|glossary)|previously\s+published|originally\s+published|translated\s+from|cover\s+title|title\s+from|description\s+based\s+on|"[^"]+"\s*--)`)
	volumeNumRe        = regexp.MustCompile(`(?i)\b(?:volume|vol\.?)\s+(\d+|[ivx]+)\b`)
	marcAuthorSuffixRe = regexp.MustCompile(`\s+/\s+[^/]{2,80}$`)
	leaderPageRe       = regexp.MustCompile(`(?i)(?:\s*(?:…|\.{2,}|(?:\.\s+){2,}|_{2,}|-{2,})\s*|\t+)(?:(?:pp?\.?|page)\s*)?(\d{1,5})(?:\s*[-–—]\s*(\d{1,5}))?$`)
	explicitPageEndRe  = regexp.MustCompile(`(?i)[,\s]+(?:pp?\.?|pages?)\s*(\d{1,5})(?:\s*[-–—]\s*(\d{1,5}))?$`)
	bareTrailingNumRe  = regexp.MustCompile(`^(.*\S)\s+(\d{1,5})$`)
	bareRomanTrailRe   = regexp.MustCompile(`(?i)^(.*\S)\s+(?:[ivxlc]{1,6})\s*$`)
	subSectionNumRe    = regexp.MustCompile(`^\d+\.\d+(?:\.\d+)*\b`)
	crossrefPageRe     = regexp.MustCompile(`^(\d{1,5})(?:\s*[-–—]\s*(\d{1,5}))?$`)
	doiChapterNumRe    = regexp.MustCompile(`(?i)(?:_|/|\.)(?:ch(?:apter)?|c)?(\d{1,4})$`)
	preBlockRe         = regexp.MustCompile(`(?is)<pre[^>]*>([\s\S]*?)</pre>`)
	htmlTagRe          = regexp.MustCompile(`<[^>]+>`)
	crossrefNoiseRe    = regexp.MustCompile(`(?i)^(?:front\s*matter|back\s*matter|cover|title\s*page|copyright|table\s+of\s+contents|contents|index|erratum|errata|correction|correction\s+to:.*|about\s+the\s+authors?|acknowledg(?:e)?ments?|bibliography|references)$`)
)

func isLoCTocHost(host string) bool {
	h := strings.ToLower(strings.TrimSpace(host))
	return h == "www.loc.gov" || h == "catdir.loc.gov"
}

func safeLoCTocURL(rawURL, locTocBase string) string {
	u, err := url.Parse(strings.TrimSpace(rawURL))
	if err != nil || u.User != nil || u.Opaque != "" || u.RawPath != "" || u.Fragment != "" {
		return ""
	}
	if u.Scheme != "http" && u.Scheme != "https" {
		return ""
	}
	if strings.Contains(u.Path, "..") || !strings.HasPrefix(u.Path, "/catdir/toc/") {
		return ""
	}
	base, err := url.Parse(strings.TrimSpace(locTocBase))
	if err != nil || base.Host == "" {
		return ""
	}
	if isLoCTocHost(base.Host) {
		if !isLoCTocHost(u.Host) {
			return ""
		}
		u.Scheme = "https"
		u.Host = "www.loc.gov"
		u.RawQuery = ""
		return u.String()
	}
	// Test-server override: strictly require matching origin.
	if u.Scheme != base.Scheme || !strings.EqualFold(u.Host, base.Host) {
		return ""
	}
	u.RawQuery = ""
	return u.String()
}

func (c *Client) fetchPublicBytes(ctx context.Context, provider, endpoint, accept string, limit int64) ([]byte, int, error) {
	if err := c.waitForSource(ctx, provider, publicSourceSpacing); err != nil {
		return nil, 0, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return nil, 0, err
	}
	if accept != "" {
		req.Header.Set("Accept", accept)
	}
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
	body, err := io.ReadAll(io.LimitReader(res.Body, limit+1))
	body = bytes.TrimSpace(body)
	if err != nil || len(body) == 0 || int64(len(body)) > limit {
		return nil, res.StatusCode, errors.New("invalid upstream body size")
	}
	return body, res.StatusCode, nil
}

func volumeMarker(title string) string {
	m := volumeNumRe.FindStringSubmatch(strings.ToLower(title))
	if len(m) == 2 {
		return m[1]
	}
	return ""
}

func isDerivativeTitle(title string) bool {
	return derivativeTitleRe.MatchString(strings.TrimSpace(title))
}

func matchBookTitleScore(candTitle, wantTitle string) (int, bool) {
	if !isDerivativeTitle(wantTitle) && isDerivativeTitle(candTitle) {
		return 0, false
	}
	wantEd := editionMarker(wantTitle)
	candEd := editionMarker(candTitle)
	if wantEd != "" && candEd != "" && wantEd != candEd {
		return 0, false
	}
	wantVol := volumeMarker(wantTitle)
	candVol := volumeMarker(candTitle)
	if wantVol != "" && candVol != "" && wantVol != candVol {
		return 0, false
	}

	wantPrimary := primaryTitle(wantTitle)
	candPrimary := primaryTitle(candTitle)
	wantTokens := normalizeTokens(wantPrimary)
	candTokens := normalizeTokens(candPrimary)
	if len(wantTokens) == 0 || len(candTokens) == 0 {
		return 0, false
	}
	wantSet := make(map[string]bool, len(wantTokens))
	for _, t := range wantTokens {
		wantSet[t] = true
	}
	candSet := make(map[string]bool, len(candTokens))
	for _, t := range candTokens {
		candSet[t] = true
	}
	overlap := 0
	for t := range candSet {
		if wantSet[t] {
			overlap++
		}
	}
	// Single-word titles (e.g., "Dune", "1984") require exact normalized token equality.
	if len(wantSet) == 1 || len(candSet) == 1 {
		if overlap != len(wantSet) || overlap != len(candSet) {
			return 0, false
		}
	} else if overlap*100 < len(wantSet)*75 || overlap*100 < len(candSet)*75 {
		return 0, false
	}

	score := overlap * 10
	if strings.EqualFold(candPrimary, wantPrimary) {
		score += 40
	}
	if wantEd != "" && candEd == wantEd {
		score += 20
	} else if wantEd == "" && candEd != "" {
		score -= 10
	}
	return score, true
}

func matchesAuthorSurname(candNames []string, wantAuthor string) bool {
	wantSurname := authorLastName(wantAuthor)
	if wantSurname == "" {
		return true
	}
	for _, name := range candNames {
		for _, tok := range normalizeTokens(name) {
			if tok == wantSurname {
				return true
			}
		}
	}
	return false
}

func parsePageInt(raw string) *int {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return nil
	}
	n, err := strconv.Atoi(raw)
	if err != nil || n < 1 || n > 100000 {
		return nil
	}
	return &n
}

func parseStructuredTOCText(raw string) []Chapter {
	raw = strings.TrimSpace(strings.ReplaceAll(raw, "\x00", ""))
	if raw == "" || proseNoteRe.MatchString(raw) {
		return nil
	}

	var segments []string
	switch {
	case strings.Contains(raw, " -- "):
		segments = strings.Split(raw, " -- ")
	case strings.Contains(raw, "--"):
		parts := strings.Split(raw, "--")
		if len(parts) >= 2 {
			segments = parts
		}
	case strings.Contains(raw, "\n"):
		segments = strings.Split(raw, "\n")
	case strings.Contains(raw, "; "):
		parts := strings.Split(raw, "; ")
		markers := 0
		for _, p := range parts {
			if topLevelRe.MatchString(strings.TrimSpace(p)) {
				markers++
			}
		}
		if len(parts) >= 3 && markers >= 2 {
			segments = parts
		}
	}
	if len(segments) < 2 {
		return nil
	}

	// Expand any sub-segments separated by newlines inside a "--" chunk.
	expanded := make([]string, 0, len(segments))
	for _, seg := range segments {
		for _, line := range strings.Split(strings.ReplaceAll(seg, "\r\n", "\n"), "\n") {
			line = strings.Join(strings.Fields(line), " ")
			if line != "" {
				expanded = append(expanded, line)
			}
		}
	}

	// Detect whether trailing bare Arabic numbers look like page numbers across the list
	// (e.g. "1 Building Abstractions 1 -- 2 Building Data 79"), never touching titles like "1984".
	bareNumericMatches := 0
	bareNonDecreasing := 0
	prevPage := 0
	for _, seg := range expanded {
		if m := bareTrailingNumRe.FindStringSubmatch(seg); len(m) == 3 {
			if p := parsePageInt(m[2]); p != nil && *p < 2000 {
				bareNumericMatches++
				if *p >= prevPage {
					bareNonDecreasing++
					prevPage = *p
				}
			}
		}
	}
	stripBarePages := len(expanded) >= 3 && bareNumericMatches*100 >= len(expanded)*60 && bareNonDecreasing*100 >= bareNumericMatches*75

	parsed := make([]Chapter, 0, len(expanded))
	for _, seg := range expanded {
		seg = strings.TrimSpace(strings.TrimPrefix(seg, "•"))
		seg = strings.TrimSpace(strings.TrimSuffix(seg, "."))
		if seg == "" || proseNoteRe.MatchString(seg) {
			continue
		}
		// Strip trailing MARC author attributions ("Chapter Title / Author Name").
		seg = strings.TrimSpace(marcAuthorSuffixRe.ReplaceAllString(seg, ""))

		var startPage, endPage *int
		if m := leaderPageRe.FindStringSubmatchIndex(seg); m != nil {
			titlePart := strings.TrimSpace(seg[:m[0]])
			if titlePart != "" {
				startPage = parsePageInt(seg[m[2]:m[3]])
				if m[4] >= 0 && m[5] >= 0 {
					endPage = parsePageInt(seg[m[4]:m[5]])
				}
				seg = titlePart
			}
		} else if m := explicitPageEndRe.FindStringSubmatchIndex(seg); m != nil {
			titlePart := strings.TrimSpace(seg[:m[0]])
			if titlePart != "" {
				startPage = parsePageInt(seg[m[2]:m[3]])
				if m[4] >= 0 && m[5] >= 0 {
					endPage = parsePageInt(seg[m[4]:m[5]])
				}
				seg = titlePart
			}
		} else if stripBarePages {
			if m := bareTrailingNumRe.FindStringSubmatch(seg); len(m) == 3 {
				if p := parsePageInt(m[2]); p != nil && *p < 2000 && strings.TrimSpace(m[1]) != "" {
					startPage = p
					seg = strings.TrimSpace(m[1])
				}
			} else if m := bareRomanTrailRe.FindStringSubmatch(seg); len(m) == 2 && strings.TrimSpace(m[1]) != "" {
				seg = strings.TrimSpace(m[1])
			}
		}

		if startPage != nil && endPage != nil && *endPage < *startPage {
			endPage = nil
		}
		title := textValue(strings.Join(strings.Fields(seg), " "), 500)
		if title == "" || boilerplateRe.MatchString(title) {
			continue
		}
		parsed = append(parsed, Chapter{Title: title, StartPage: startPage, EndPage: endPage})
	}

	parsed = collapseChapters(parsed)
	if len(parsed) < 2 {
		return nil
	}
	if len(parsed) > 1000 {
		parsed = parsed[:1000]
	}
	return parsed
}

func collapseChapters(chapters []Chapter) []Chapter {
	if len(chapters) <= 40 {
		return chapters
	}
	topLevel := make([]Chapter, 0, 32)
	for _, ch := range chapters {
		if subSectionNumRe.MatchString(ch.Title) {
			continue
		}
		if topLevelRe.MatchString(ch.Title) {
			topLevel = append(topLevel, ch)
		}
	}
	if len(topLevel) >= 3 && len(chapters) > len(topLevel)*2 {
		return topLevel
	}
	return chapters
}

// --- Harvard LibraryCloud (CC0 public bibliographic API) ---

type harvardResponse struct {
	Items struct {
		Mods json.RawMessage `json:"mods"`
	} `json:"items"`
}

type harvardMods struct {
	TitleInfo       json.RawMessage `json:"titleInfo"`
	Name            json.RawMessage `json:"name"`
	Identifier      json.RawMessage `json:"identifier"`
	TableOfContents json.RawMessage `json:"tableOfContents"`
	Location        json.RawMessage `json:"location"`
}

type harvardResult struct {
	Chapters []Chapter
	LCCNs    []string
	TocURLs  []string
}

func unmarshalOneOrMany[T any](raw json.RawMessage) []T {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 || bytes.Equal(trimmed, []byte("null")) {
		return nil
	}
	if trimmed[0] == '[' {
		var list []T
		if json.Unmarshal(trimmed, &list) == nil {
			return list
		}
		return nil
	}
	var single T
	if json.Unmarshal(trimmed, &single) == nil {
		return []T{single}
	}
	return nil
}

func extractJSONStrings(raw json.RawMessage) []string {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 || bytes.Equal(trimmed, []byte("null")) {
		return nil
	}
	var single string
	if json.Unmarshal(trimmed, &single) == nil {
		if s := strings.TrimSpace(single); s != "" {
			return []string{s}
		}
		return nil
	}
	var obj struct {
		Text string `json:"#text"`
	}
	if json.Unmarshal(trimmed, &obj) == nil {
		if s := strings.TrimSpace(obj.Text); s != "" {
			return []string{s}
		}
		return nil
	}
	if trimmed[0] == '[' {
		var elems []json.RawMessage
		if json.Unmarshal(trimmed, &elems) == nil {
			var out []string
			for _, elem := range elems {
				out = append(out, extractJSONStrings(elem)...)
			}
			return out
		}
	}
	return nil
}

func (m harvardMods) primaryTitleString() string {
	type titleObj struct {
		Title    json.RawMessage `json:"title"`
		SubTitle json.RawMessage `json:"subTitle"`
	}
	infos := unmarshalOneOrMany[titleObj](m.TitleInfo)
	for _, info := range infos {
		titles := extractJSONStrings(info.Title)
		if len(titles) == 0 {
			continue
		}
		t := strings.TrimSpace(titles[0])
		subs := extractJSONStrings(info.SubTitle)
		if len(subs) > 0 && strings.TrimSpace(subs[0]) != "" {
			return t + ": " + strings.TrimSpace(subs[0])
		}
		return t
	}
	return ""
}

func (m harvardMods) creatorNames() []string {
	type nameObj struct {
		NamePart json.RawMessage `json:"namePart"`
	}
	names := unmarshalOneOrMany[nameObj](m.Name)
	var out []string
	for _, n := range names {
		out = append(out, extractJSONStrings(n.NamePart)...)
	}
	return out
}

func (m harvardMods) extractLCCNs() []string {
	type idObj struct {
		Type string `json:"@type"`
		Text string `json:"#text"`
	}
	ids := unmarshalOneOrMany[idObj](m.Identifier)
	var out []string
	for _, id := range ids {
		if strings.EqualFold(id.Type, "lccn") {
			if clean := cleanLCCN(id.Text); clean != "" {
				out = append(out, clean)
			}
		}
	}
	return out
}

func (m harvardMods) extractTocURLs(locTocBase string) []string {
	type locObj struct {
		URL json.RawMessage `json:"url"`
	}
	locs := unmarshalOneOrMany[locObj](m.Location)
	var out []string
	for _, loc := range locs {
		for _, raw := range extractJSONStrings(loc.URL) {
			if safe := safeLoCTocURL(raw, locTocBase); safe != "" {
				out = append(out, safe)
			}
		}
	}
	return out
}

func (m harvardMods) chapters() []Chapter {
	tocs := extractJSONStrings(m.TableOfContents)
	if len(tocs) == 0 {
		return nil
	}
	joined := strings.Join(tocs, " -- ")
	return parseStructuredTOCText(joined)
}

func (c *Client) fetchHarvardByIdentifier(ctx context.Context, identifiers []string) (harvardResult, bool) {
	if c.harvardURL == "" || len(identifiers) == 0 || ctx.Err() != nil {
		return harvardResult{}, false
	}
	var out harvardResult
	seenLCCN := make(map[string]bool)
	seenURL := make(map[string]bool)
	hadTransient := false

	for _, id := range identifiers {
		if id == "" || ctx.Err() != nil {
			break
		}
		subCtx, cancel := context.WithTimeout(ctx, sourceTimeout)
		params := url.Values{"identifier": {id}, "limit": {"5"}}
		body, status, err := c.fetchPublicBytes(subCtx, harvardSource, c.harvardURL+"/v2/items.json?"+params.Encode(), "application/json", maxJSON)
		cancel()
		if err != nil {
			hadTransient = true
			continue
		}
		if status != http.StatusOK {
			if status != http.StatusNotFound {
				hadTransient = true
			}
			continue
		}
		var resp harvardResponse
		if json.Unmarshal(body, &resp) != nil {
			hadTransient = true
			continue
		}
		records := unmarshalOneOrMany[harvardMods](resp.Items.Mods)
		for _, rec := range records {
			for _, l := range rec.extractLCCNs() {
				if !seenLCCN[l] {
					seenLCCN[l] = true
					out.LCCNs = append(out.LCCNs, l)
				}
			}
			for _, u := range rec.extractTocURLs(c.locTocURL) {
				if !seenURL[u] {
					seenURL[u] = true
					out.TocURLs = append(out.TocURLs, u)
				}
			}
			if chs := rec.chapters(); len(chs) > len(out.Chapters) {
				out.Chapters = chs
			}
		}
		if len(out.Chapters) > 0 {
			return out, hadTransient
		}
	}
	return out, hadTransient
}

func (c *Client) fetchHarvardByTitleAuthor(ctx context.Context, title, author string) ([]Chapter, bool) {
	if c.harvardURL == "" || title == "" || author == "" || ctx.Err() != nil {
		return nil, false
	}
	surname := authorLastName(author)
	if surname == "" {
		return nil, false
	}
	subCtx, cancel := context.WithTimeout(ctx, sourceTimeout)
	defer cancel()

	params := url.Values{
		"title": {primaryTitle(title)},
		"name":  {surname},
		"limit": {"10"},
	}
	body, status, err := c.fetchPublicBytes(subCtx, harvardSource, c.harvardURL+"/v2/items.json?"+params.Encode(), "application/json", maxJSON)
	if err != nil {
		return nil, true
	}
	if status != http.StatusOK {
		return nil, status != http.StatusNotFound
	}
	var resp harvardResponse
	if json.Unmarshal(body, &resp) != nil {
		return nil, true
	}
	records := unmarshalOneOrMany[harvardMods](resp.Items.Mods)
	var bestChapters []Chapter
	bestScore := -1
	for _, rec := range records {
		candTitle := rec.primaryTitleString()
		if candTitle == "" {
			continue
		}
		score, ok := matchBookTitleScore(candTitle, title)
		if !ok {
			continue
		}
		if !matchesAuthorSurname(rec.creatorNames(), author) {
			continue
		}
		chs := rec.chapters()
		if len(chs) < 2 {
			continue
		}
		if score > bestScore || (score == bestScore && len(chs) > len(bestChapters)) {
			bestScore = score
			bestChapters = chs
		}
	}
	return bestChapters, false
}

// --- Library of Congress MODS + catdir/toc (US Federal public domain) ---

type locModsDoc struct {
	TableOfContents []string `xml:"tableOfContents"`
	Locations       []struct {
		URLs []string `xml:"url"`
	} `xml:"location"`
}

func (c *Client) fetchLoCByLCCN(ctx context.Context, lccns, extraTocURLs []string) ([]Chapter, bool) {
	if (c.locURL == "" && c.locTocURL == "") || ctx.Err() != nil {
		return nil, false
	}
	hadTransient := false
	tocURLs := make([]string, 0, len(extraTocURLs)+2)
	seenURL := make(map[string]bool)
	for _, raw := range extraTocURLs {
		if safe := safeLoCTocURL(raw, c.locTocURL); safe != "" && !seenURL[safe] {
			seenURL[safe] = true
			tocURLs = append(tocURLs, safe)
		}
	}

	tried := 0
	seenLCCN := make(map[string]bool)
	for _, raw := range lccns {
		lccn := cleanLCCN(raw)
		if lccn == "" || seenLCCN[lccn] || c.locURL == "" || ctx.Err() != nil {
			continue
		}
		seenLCCN[lccn] = true
		tried++
		if tried > 2 {
			break
		}
		subCtx, cancel := context.WithTimeout(ctx, sourceTimeout)
		body, status, err := c.fetchPublicBytes(subCtx, locSource, c.locURL+"/"+url.PathEscape(lccn)+"/mods", "application/xml, text/xml", maxXML)
		cancel()
		if err != nil {
			hadTransient = true
			continue
		}
		if status != http.StatusOK {
			if status != http.StatusNotFound {
				hadTransient = true
			}
			continue
		}
		var doc locModsDoc
		if xml.Unmarshal(body, &doc) != nil {
			continue
		}
		if len(doc.TableOfContents) > 0 {
			joined := strings.Join(doc.TableOfContents, " -- ")
			if chs := parseStructuredTOCText(joined); len(chs) >= 2 {
				return chs, hadTransient
			}
		}
		for _, loc := range doc.Locations {
			for _, u := range loc.URLs {
				if safe := safeLoCTocURL(u, c.locTocURL); safe != "" && !seenURL[safe] {
					seenURL[safe] = true
					tocURLs = append(tocURLs, safe)
				}
			}
		}
	}

	for i, tocURL := range tocURLs {
		if i >= 2 || ctx.Err() != nil {
			break
		}
		subCtx, cancel := context.WithTimeout(ctx, sourceTimeout)
		body, status, err := c.fetchPublicBytes(subCtx, locSource, tocURL, "text/html, text/plain", maxHTML)
		cancel()
		if err != nil {
			hadTransient = true
			continue
		}
		if status != http.StatusOK {
			if status != http.StatusNotFound {
				hadTransient = true
			}
			continue
		}
		if chs := parseLoCCatdirHTML(string(body)); len(chs) >= 2 {
			return chs, hadTransient
		}
	}
	return nil, hadTransient
}

func parseLoCCatdirHTML(doc string) []Chapter {
	matches := preBlockRe.FindAllStringSubmatch(doc, -1)
	if len(matches) == 0 {
		return nil
	}
	var combined strings.Builder
	for _, m := range matches {
		if len(m) < 2 {
			continue
		}
		plain := html.UnescapeString(htmlTagRe.ReplaceAllString(m[1], ""))
		combined.WriteString(plain)
		combined.WriteByte('\n')
	}
	return parseStructuredTOCText(combined.String())
}

// --- Crossref Polite Pool API (exact ISBN academic book chapters) ---

type crossrefResponse struct {
	Message struct {
		Items []struct {
			Title []string `json:"title"`
			DOI   string   `json:"DOI"`
			Page  string   `json:"page"`
		} `json:"items"`
	} `json:"message"`
}

func (c *Client) fetchCrossrefByISBN(ctx context.Context, isbn string) ([]Chapter, bool) {
	canonical := isbn13(isbn)
	if c.crossrefURL == "" || canonical == "" || ctx.Err() != nil {
		return nil, false
	}
	subCtx, cancel := context.WithTimeout(ctx, sourceTimeout)
	defer cancel()

	params := url.Values{
		"filter": {"isbn:" + canonical + ",type:book-chapter"},
		"rows":   {"100"},
		"select": {"title,DOI,page"},
	}
	body, status, err := c.fetchPublicBytes(subCtx, crossrefSource, c.crossrefURL+"/works?"+params.Encode(), "application/json", maxJSON)
	if err != nil {
		return nil, true
	}
	if status != http.StatusOK {
		return nil, status != http.StatusNotFound
	}
	var resp crossrefResponse
	if json.Unmarshal(body, &resp) != nil {
		return nil, true
	}

	type crossrefItem struct {
		title     string
		startPage *int
		endPage   *int
		doiNum    int
		hasDOINum bool
		origIdx   int
	}
	items := make([]crossrefItem, 0, len(resp.Message.Items))
	for i, raw := range resp.Message.Items {
		if len(raw.Title) == 0 {
			continue
		}
		title := textValue(strings.Join(strings.Fields(html.UnescapeString(htmlTagRe.ReplaceAllString(raw.Title[0], ""))), " "), 500)
		if title == "" || crossrefNoiseRe.MatchString(title) {
			continue
		}
		var sp, ep *int
		if m := crossrefPageRe.FindStringSubmatch(strings.TrimSpace(raw.Page)); len(m) == 3 {
			sp = parsePageInt(m[1])
			ep = parsePageInt(m[2])
			if sp != nil && ep != nil && *ep < *sp {
				ep = nil
			}
		}
		doiNum, hasDOINum := 0, false
		if m := doiChapterNumRe.FindStringSubmatch(strings.TrimSpace(raw.DOI)); len(m) == 2 {
			if n, err := strconv.Atoi(m[1]); err == nil && n >= 0 {
				doiNum = n
				hasDOINum = true
			}
		}
		items = append(items, crossrefItem{
			title:     title,
			startPage: sp,
			endPage:   ep,
			doiNum:    doiNum,
			hasDOINum: hasDOINum,
			origIdx:   i,
		})
	}
	if len(items) < 2 {
		return nil, false
	}

	sort.SliceStable(items, func(i, j int) bool {
		a, b := items[i], items[j]
		if a.startPage != nil && b.startPage != nil && *a.startPage != *b.startPage {
			return *a.startPage < *b.startPage
		}
		if a.hasDOINum && b.hasDOINum && a.doiNum != b.doiNum {
			return a.doiNum < b.doiNum
		}
		if (a.startPage != nil) != (b.startPage != nil) {
			return a.startPage != nil
		}
		return a.origIdx < b.origIdx
	})

	chapters := make([]Chapter, 0, len(items))
	for _, item := range items {
		chapters = append(chapters, Chapter{
			Title:     item.title,
			StartPage: item.startPage,
			EndPage:   item.endPage,
		})
	}
	return chapters, false
}
