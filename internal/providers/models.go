package providers

import (
	"regexp"
	"strings"
	"unicode/utf8"
)

type Hit struct {
	Provider   string  `json:"provider"`
	ProviderID string  `json:"provider_id"`
	Title      string  `json:"title"`
	Author     *string `json:"author"`
	OLWorkID   *string `json:"ol_work_id"`
	ISBN13     *string `json:"isbn13"`
	CoverRef   *string `json:"cover_ref"`
	Pages      *int    `json:"pages"`
}

type PageHit struct {
	Items      []Hit   `json:"items"`
	NextCursor *string `json:"next_cursor"`
}

type Prefill struct {
	Hit
	Description *string        `json:"description"`
	Editions    []EditionDraft `json:"editions"`
	Warnings    []string       `json:"warnings"`
}

type EditionDraft struct {
	Label       string    `json:"label"`
	ISBN13      *string   `json:"isbn13"`
	OLEditionID *string   `json:"ol_edition_id"`
	Pages       *int      `json:"pages"`
	TOCSource   string    `json:"toc_source"`
	Chapters    []Chapter `json:"chapters"`
}

type Chapter struct {
	Title     string `json:"title"`
	StartPage *int   `json:"start_page,omitempty"`
	EndPage   *int   `json:"end_page,omitempty"`
	// The provider hierarchy is preserved here. Shelf's NewChapterInput exposes titles and optional pages.
	Level *int `json:"-"`
}

var (
	workIDPattern    = regexp.MustCompile(`^OL[0-9]{1,20}W$`)
	editionIDPattern = regexp.MustCompile(`^OL[0-9]{1,20}M$`)
	authorIDPattern  = regexp.MustCompile(`^OL[0-9]{1,20}A$`)
	googleIDPattern  = regexp.MustCompile(`^[A-Za-z0-9_-]{1,128}$`)
	lccnPattern      = regexp.MustCompile(`^[a-z]{0,3}[0-9]{6,10}$`)
)

func olID(input, prefix string, pattern *regexp.Regexp) string {
	id := strings.ToUpper(strings.TrimPrefix(input, prefix))
	if pattern.MatchString(id) {
		return id
	}
	return ""
}

func textValue(input string, maxRunes int) string {
	input = strings.TrimSpace(strings.ReplaceAll(input, "\x00", ""))
	if utf8.RuneCountInString(input) > maxRunes {
		input = strings.TrimSpace(string([]rune(input)[:maxRunes]))
	}
	return input
}

func nullable(input string) *string {
	if input == "" {
		return nil
	}
	return &input
}

func pages(n int) *int {
	if n < 1 || n > 100000 {
		return nil
	}
	return &n
}

func isbn13(value string) string {
	value = strings.ToUpper(strings.NewReplacer(" ", "", "-", "").Replace(value))
	if len(value) == 10 {
		sum := 0
		for i := range len(value) {
			digit := value[i] - '0'
			if i == 9 && value[i] == 'X' {
				digit = 10
			} else if digit > 9 {
				return ""
			}
			sum += (10 - i) * int(digit)
		}
		if sum%11 != 0 {
			return ""
		}
		value = "978" + value[:9]
		return value + string('0'+byte(isbnCheckDigit(value)))
	}
	if len(value) != 13 || !strings.HasPrefix(value, "978") && !strings.HasPrefix(value, "979") {
		return ""
	}
	if isbnCheckDigit(value[:12]) != int(value[12]-'0') {
		return ""
	}
	return value
}

func isbnCheckDigit(digits string) int {
	sum := 0
	for i := range len(digits) {
		digit := digits[i] - '0'
		if digit > 9 {
			return -1
		}
		sum += int(digit) * (1 + 2*(i%2))
	}
	return (10 - sum%10) % 10
}

func firstISBN(values ...[]string) *string {
	for _, set := range values {
		for _, value := range set {
			if canonical := isbn13(value); canonical != "" {
				return &canonical
			}
		}
	}
	return nil
}

func isbn13To10(code string) string {
	canonical := isbn13(code)
	if len(canonical) != 13 || !strings.HasPrefix(canonical, "978") {
		return ""
	}
	body := canonical[3:12]
	sum := 0
	for i := range 9 {
		sum += (10 - i) * int(body[i]-'0')
	}
	rem := (11 - sum%11) % 11
	if rem == 10 {
		return body + "X"
	}
	return body + string('0'+byte(rem))
}

func cleanLCCN(raw string) string {
	cleaned := strings.ToLower(strings.NewReplacer(" ", "", "-", "").Replace(strings.TrimSpace(raw)))
	if idx := strings.IndexByte(cleaned, '/'); idx > 0 {
		cleaned = cleaned[:idx]
	}
	if !lccnPattern.MatchString(cleaned) {
		return ""
	}
	return cleaned
}
