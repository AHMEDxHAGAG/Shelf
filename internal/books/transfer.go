package books

import (
	"bytes"
	"context"
	"encoding/csv"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/AHMEDxHAGAG/Shelf/internal/auth"
	"github.com/AHMEDxHAGAG/Shelf/internal/db"
	"github.com/AHMEDxHAGAG/Shelf/internal/httpx"
	"github.com/AHMEDxHAGAG/Shelf/internal/policy"
	"github.com/AHMEDxHAGAG/Shelf/internal/progress"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

const MaxImportBatchSize = 100

// ExportEdition represents a single edition in a full space catalog export.
type ExportEdition struct {
	ID           uuid.UUID `json:"id"`
	Label        string    `json:"label"`
	ISBN13       *string   `json:"isbn13"`
	OLEditionID  *string   `json:"ol_edition_id"`
	Pages        *int      `json:"pages"`
	TOCSource    string    `json:"toc_source"`
	ChapterCount int       `json:"chapter_count"`
}

// ExportReader represents an active member's reading progress on an exported book.
type ExportReader struct {
	UserID      string                 `json:"user_id"`
	DisplayName string                 `json:"display_name"`
	EditionID   uuid.UUID              `json:"edition_id"`
	Status      progress.ReadingStatus `json:"status,omitempty"`
	Done        int                    `json:"done"`
	Total       int                    `json:"total"`
	Percent     *int                   `json:"percent"`
	CurrentPage *int                   `json:"current_page,omitempty"`
}

// ExportBook represents a single active book in a full space catalog export.
type ExportBook struct {
	ID          uuid.UUID       `json:"id"`
	Title       string          `json:"title"`
	Author      string          `json:"author"`
	Description *string         `json:"description"`
	OLWorkID    *string         `json:"ol_work_id"`
	Version     string          `json:"version"`
	CreatedAt   time.Time       `json:"created_at"`
	Editions    []ExportEdition `json:"editions"`
	Readers     []ExportReader  `json:"readers"`
}

// CatalogExport is the full JSON payload returned by GET /spaces/{spaceId}/export.
type CatalogExport struct {
	SpaceID    uuid.UUID    `json:"space_id"`
	SpaceName  string       `json:"space_name"`
	Revision   string       `json:"revision"`
	ExportedAt time.Time    `json:"exported_at"`
	Books      []ExportBook `json:"books"`
}

func safeCSVCell(value string) string {
	if value == "" {
		return ""
	}
	first := value[0]
	if first == '=' || first == '+' || first == '-' || first == '@' || first == '\t' || first == '\r' {
		return "'" + value
	}
	trimmed := strings.TrimLeft(value, " \t\r\n")
	if trimmed != "" {
		tf := trimmed[0]
		if tf == '=' || tf == '+' || tf == '-' || tf == '@' {
			return "'" + value
		}
	}
	return value
}

func exportFilename(spaceName, ext string) string {
	var b strings.Builder
	prevDash := false
	for _, r := range strings.ToLower(spaceName) {
		switch {
		case r >= 'a' && r <= 'z', r >= '0' && r <= '9':
			b.WriteRune(r)
			prevDash = false
		case !prevDash && b.Len() > 0 && (unicode.IsSpace(r) || r == '-' || r == '_'):
			b.WriteByte('-')
			prevDash = true
		}
		if b.Len() >= 48 {
			break
		}
	}
	slug := strings.Trim(b.String(), "-")
	if slug == "" {
		slug = "shelf"
	}
	return slug + "-catalog." + ext
}

func formatReaderSummary(readers []ExportReader) string {
	if len(readers) == 0 {
		return ""
	}
	parts := make([]string, 0, len(readers))
	for _, rd := range readers {
		name := rd.DisplayName
		if name == "" {
			name = rd.UserID
		}
		status := string(rd.Status)
		if status == "" {
			status = string(progress.StatusWantToRead)
		}
		var detail []string
		if rd.Total > 0 {
			detail = append(detail, fmt.Sprintf("%d/%d chapters", rd.Done, rd.Total))
		} else if rd.CurrentPage != nil {
			detail = append(detail, fmt.Sprintf("p.%d", *rd.CurrentPage))
		}
		if rd.Percent != nil {
			detail = append(detail, fmt.Sprintf("%d%%", *rd.Percent))
		}
		if len(detail) > 0 {
			parts = append(parts, fmt.Sprintf("%s: %s (%s)", name, status, strings.Join(detail, ", ")))
		} else {
			parts = append(parts, fmt.Sprintf("%s: %s", name, status))
		}
	}
	return strings.Join(parts, "; ")
}

func encodeCatalogCSV(export CatalogExport) ([]byte, error) {
	var buf bytes.Buffer
	writer := csv.NewWriter(&buf)
	header := []string{
		"book_id",
		"title",
		"author",
		"description",
		"ol_work_id",
		"edition_id",
		"edition_label",
		"isbn13",
		"ol_edition_id",
		"pages",
		"toc_source",
		"chapter_count",
		"member_progress",
		"created_at",
	}
	if err := writer.Write(header); err != nil {
		return nil, err
	}
	for _, book := range export.Books {
		progressText := formatReaderSummary(book.Readers)
		desc := derefString(book.Description)
		workID := derefString(book.OLWorkID)
		createdAt := book.CreatedAt.UTC().Format(time.RFC3339)

		if len(book.Editions) == 0 {
			row := []string{
				book.ID.String(),
				safeCSVCell(book.Title),
				safeCSVCell(book.Author),
				safeCSVCell(desc),
				safeCSVCell(workID),
				"",
				"",
				"",
				"",
				"",
				"",
				"0",
				safeCSVCell(progressText),
				createdAt,
			}
			if err := writer.Write(row); err != nil {
				return nil, err
			}
			continue
		}

		for _, ed := range book.Editions {
			pages := ""
			if ed.Pages != nil {
				pages = strconv.Itoa(*ed.Pages)
			}
			row := []string{
				book.ID.String(),
				safeCSVCell(book.Title),
				safeCSVCell(book.Author),
				safeCSVCell(desc),
				safeCSVCell(workID),
				ed.ID.String(),
				safeCSVCell(ed.Label),
				safeCSVCell(derefString(ed.ISBN13)),
				safeCSVCell(derefString(ed.OLEditionID)),
				pages,
				safeCSVCell(ed.TOCSource),
				strconv.Itoa(ed.ChapterCount),
				safeCSVCell(progressText),
				createdAt,
			}
			if err := writer.Write(row); err != nil {
				return nil, err
			}
		}
	}
	writer.Flush()
	if err := writer.Error(); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

func derefString(s *string) string {
	if s == nil {
		return ""
	}
	return *s
}

func (r routes) exportCatalog(w http.ResponseWriter, req *http.Request) {
	spaceID, err := httpx.PathUUID(req, "spaceId")
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	values, parseErr := url.ParseQuery(req.URL.RawQuery)
	if parseErr != nil {
		httpx.WriteError(w, req, httpx.Malformed)
		return
	}
	format := "json"
	if values.Has("format") {
		if len(values["format"]) != 1 {
			httpx.WriteError(w, req, httpx.Invalid("format"))
			return
		}
		format = values.Get("format")
		if format != "json" && format != "csv" {
			httpx.WriteError(w, req, httpx.Invalid("format"))
			return
		}
	}

	sub := auth.Subject(req.Context())
	var export CatalogExport
	err = r.database.Snapshot(req.Context(), func(ctx context.Context, tx pgx.Tx) error {
		if _, err := policy.RequireRoute(ctx, tx, spaceID, sub, req); err != nil {
			return err
		}
		export.SpaceID = spaceID
		export.ExportedAt = time.Now().UTC()
		if err := tx.QueryRow(ctx, `SELECT name, revision::text FROM shelf.spaces WHERE id = $1`, spaceID).
			Scan(&export.SpaceName, &export.Revision); err != nil {
			return err
		}

		bookRows, err := tx.Query(ctx, `SELECT b.id, b.title, b.author, b.description, b.ol_work_id, b.version::text, b.created_at
			FROM shelf.books b
			WHERE b.space_id = $1 AND b.active
			ORDER BY b.created_at, b.id`, spaceID)
		if err != nil {
			return err
		}
		export.Books, err = pgx.CollectRows(bookRows, func(row pgx.CollectableRow) (ExportBook, error) {
			var b ExportBook
			err := row.Scan(&b.ID, &b.Title, &b.Author, &b.Description, &b.OLWorkID, &b.Version, &b.CreatedAt)
			b.CreatedAt = b.CreatedAt.UTC()
			b.Editions = []ExportEdition{}
			b.Readers = []ExportReader{}
			return b, err
		})
		if err != nil || len(export.Books) == 0 {
			return err
		}

		bookIndex := make(map[uuid.UUID]int, len(export.Books))
		for i := range export.Books {
			bookIndex[export.Books[i].ID] = i
		}

		edRows, err := tx.Query(ctx, `SELECT e.book_id, e.id, e.label, e.isbn13, e.ol_edition_id, e.pages, e.toc_source,
				(SELECT count(*)::int FROM shelf.chapters c WHERE c.edition_id = e.id AND c.retired_at IS NULL)
			FROM shelf.editions e
			JOIN shelf.books b ON (b.space_id, b.id) = (e.space_id, e.book_id)
			WHERE e.space_id = $1 AND b.active
			ORDER BY e.book_id, e.created_at, e.id`, spaceID)
		if err != nil {
			return err
		}
		defer edRows.Close()
		for edRows.Next() {
			var bookID uuid.UUID
			var ed ExportEdition
			if err := edRows.Scan(&bookID, &ed.ID, &ed.Label, &ed.ISBN13, &ed.OLEditionID, &ed.Pages, &ed.TOCSource, &ed.ChapterCount); err != nil {
				return err
			}
			if idx, ok := bookIndex[bookID]; ok {
				export.Books[idx].Editions = append(export.Books[idx].Editions, ed)
			}
		}
		if err := edRows.Err(); err != nil {
			return err
		}

		names := make(map[string]string)
		nameRows, err := tx.Query(ctx, `SELECT p.id, p.display_name
			FROM shelf.members m
			JOIN shelf.profiles p ON p.id = m.user_id
			WHERE m.space_id = $1 AND m.left_at IS NULL`, spaceID)
		if err != nil {
			return err
		}
		defer nameRows.Close()
		for nameRows.Next() {
			var userID, displayName string
			if err := nameRows.Scan(&userID, &displayName); err != nil {
				return err
			}
			names[userID] = displayName
		}
		if err := nameRows.Err(); err != nil {
			return err
		}

		readers, err := progress.ListReaders(ctx, tx, spaceID, nil)
		if err != nil {
			return err
		}
		for bookID, list := range readers {
			idx, ok := bookIndex[bookID]
			if !ok {
				continue
			}
			for _, rd := range list {
				export.Books[idx].Readers = append(export.Books[idx].Readers, ExportReader{
					UserID:      rd.UserID,
					DisplayName: names[rd.UserID],
					EditionID:   rd.EditionID,
					Status:      rd.Status,
					Done:        rd.Done,
					Total:       rd.Total,
					Percent:     rd.Percent,
					CurrentPage: rd.CurrentPage,
				})
			}
		}
		return nil
	})
	if err != nil {
		httpx.WriteError(w, req, policy.Missing(err))
		return
	}

	w.Header().Set("Cache-Control", "private, no-store")
	w.Header().Add("Vary", "Authorization")
	if format == "csv" {
		data, err := encodeCatalogCSV(export)
		if err != nil {
			httpx.WriteError(w, req, httpx.Internal)
			return
		}
		w.Header().Set("Content-Type", "text/csv; charset=utf-8")
		w.Header().Set("Content-Disposition", `attachment; filename="`+exportFilename(export.SpaceName, "csv")+`"`)
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write(data)
		return
	}
	w.Header().Set("Content-Disposition", `attachment; filename="`+exportFilename(export.SpaceName, "json")+`"`)
	httpx.JSON(w, http.StatusOK, export)
}

// ImportBookInput defines a single row in a bulk import request.
type ImportBookInput struct {
	Title       string  `json:"title"`
	Author      string  `json:"author"`
	ISBN13      *string `json:"isbn13,omitempty"`
	Pages       *int    `json:"pages,omitempty"`
	Label       *string `json:"label,omitempty"`
	Description *string `json:"description,omitempty"`
	OLWorkID    *string `json:"ol_work_id,omitempty"`
	OLEditionID *string `json:"ol_edition_id,omitempty"`
	Status      *string `json:"status,omitempty"`
}

// ImportBooksRequest is the body of POST /spaces/{spaceId}/books/import.
type ImportBooksRequest struct {
	DryRun bool              `json:"dry_run"`
	Books  []ImportBookInput `json:"books"`
}

// ImportRowResult captures the outcome of validating/importing one row.
type ImportRowResult struct {
	Index          int        `json:"index"`
	Title          string     `json:"title"`
	Author         string     `json:"author"`
	Outcome        string     `json:"outcome"`
	BookID         *uuid.UUID `json:"book_id,omitempty"`
	StatusApplied  *bool      `json:"status_applied,omitempty"`
	MatchedBy      string     `json:"matched_by,omitempty"`
	ExistingBookID *uuid.UUID `json:"existing_book_id,omitempty"`
	ExistingTitle  string     `json:"existing_title,omitempty"`
	ExistingAuthor string     `json:"existing_author,omitempty"`
	ExistingRow    *int       `json:"existing_row,omitempty"`
	Code           string     `json:"code,omitempty"`
	Fields         []string   `json:"fields,omitempty"`
	Message        string     `json:"message,omitempty"`
}

// ImportBooksResponse summarizes a dry-run preview or committed bulk import.
type ImportBooksResponse struct {
	DryRun   bool              `json:"dry_run"`
	Total    int               `json:"total"`
	Added    int               `json:"added"`
	Skipped  int               `json:"skipped"`
	Failed   int               `json:"failed"`
	Revision string            `json:"revision"`
	Results  []ImportRowResult `json:"results"`
}

type validatedImportRow struct {
	title       string
	author      string
	normTitle   string
	normAuthor  string
	description *string
	olWorkID    *string
	olEditionID *string
	isbn13      *string
	pages       *int
	label       string
	status      *progress.ReadingStatus
}

func trimOptionalString(raw *string) *string {
	if raw == nil {
		return nil
	}
	trimmed := strings.TrimSpace(*raw)
	if trimmed == "" {
		return nil
	}
	return &trimmed
}

func validateImportRow(row ImportBookInput) (validatedImportRow, []string, string) {
	var fields []string
	var messages []string
	title := strings.TrimSpace(row.Title)
	author := strings.TrimSpace(row.Author)
	normTitle := identityKey(title)
	normAuthor := identityKey(author)

	if !httpx.ValidText(title, 300) || !httpx.ValidText(normTitle, 300) {
		fields = append(fields, "title")
		messages = append(messages, "Title is required and must be 300 characters or fewer.")
	}
	if !httpx.ValidText(author, 300) || !httpx.ValidText(normAuthor, 300) {
		fields = append(fields, "author")
		messages = append(messages, "Author is required and must be 300 characters or fewer.")
	}

	description := row.Description
	if description != nil {
		if utf8.RuneCountInString(*description) > 10000 || strings.ContainsRune(*description, 0) {
			fields = append(fields, "description")
			messages = append(messages, "Description must be 10,000 characters or fewer.")
		} else if strings.TrimSpace(*description) == "" {
			description = nil
		}
	}

	olWorkID := trimOptionalString(row.OLWorkID)
	if !canonicalOL(olWorkID, "/works/", workPattern) {
		fields = append(fields, "ol_work_id")
		messages = append(messages, "Invalid Open Library work ID.")
	}

	olEditionID := trimOptionalString(row.OLEditionID)
	if !canonicalOL(olEditionID, "/books/", editionPattern) {
		fields = append(fields, "ol_edition_id")
		messages = append(messages, "Invalid Open Library edition ID.")
	}

	isbn13 := trimOptionalString(row.ISBN13)
	if !canonicalISBN(isbn13) {
		fields = append(fields, "isbn13")
		messages = append(messages, "Invalid ISBN-10 or ISBN-13.")
	}

	if row.Pages != nil && (*row.Pages < 1 || *row.Pages > 100000) {
		fields = append(fields, "pages")
		messages = append(messages, "Page count must be between 1 and 100,000.")
	}

	label := "Default"
	if rawLabel := trimOptionalString(row.Label); rawLabel != nil {
		if !httpx.ValidText(*rawLabel, 200) {
			fields = append(fields, "label")
			messages = append(messages, "Edition label must be 200 characters or fewer.")
		} else {
			label = *rawLabel
		}
	}

	var status *progress.ReadingStatus
	if rawStatus := trimOptionalString(row.Status); rawStatus != nil {
		parsed := progress.ReadingStatus(strings.ToLower(*rawStatus))
		if !progress.ValidStatus(parsed) {
			fields = append(fields, "status")
			messages = append(messages, "Invalid reading status.")
		} else {
			status = &parsed
		}
	}

	if len(fields) > 0 {
		return validatedImportRow{}, fields, strings.Join(messages, " ")
	}
	return validatedImportRow{
		title:       title,
		author:      author,
		normTitle:   normTitle,
		normAuthor:  normAuthor,
		description: description,
		olWorkID:    olWorkID,
		olEditionID: olEditionID,
		isbn13:      isbn13,
		pages:       row.Pages,
		label:       label,
		status:      status,
	}, nil, ""
}

type batchSeen struct {
	works    map[string]int
	isbns    map[string]int
	editions map[string]int
	names    map[string]int
}

func newBatchSeen() batchSeen {
	return batchSeen{
		works:    make(map[string]int),
		isbns:    make(map[string]int),
		editions: make(map[string]int),
		names:    make(map[string]int),
	}
}

func (s *batchSeen) find(v validatedImportRow) (matchedBy string, rowIndex int, ok bool) {
	if v.olWorkID != nil {
		if idx, exists := s.works[*v.olWorkID]; exists {
			return "ol_work_id", idx, true
		}
	}
	if v.isbn13 != nil {
		if idx, exists := s.isbns[*v.isbn13]; exists {
			return "isbn13", idx, true
		}
	}
	if v.olEditionID != nil {
		if idx, exists := s.editions[*v.olEditionID]; exists {
			return "ol_edition_id", idx, true
		}
	}
	nameKey := v.normTitle + "\x00" + v.normAuthor
	if idx, exists := s.names[nameKey]; exists {
		return "title_author", idx, true
	}
	return "", 0, false
}

func (s *batchSeen) record(v validatedImportRow, rowIndex int) {
	if v.olWorkID != nil {
		s.works[*v.olWorkID] = rowIndex
	}
	if v.isbn13 != nil {
		s.isbns[*v.isbn13] = rowIndex
	}
	if v.olEditionID != nil {
		s.editions[*v.olEditionID] = rowIndex
	}
	s.names[v.normTitle+"\x00"+v.normAuthor] = rowIndex
}

func bestMatchRank(hits []match) (match, string) {
	best := hits[0]
	for _, h := range hits[1:] {
		if h.rank() < best.rank() {
			best = h
		}
	}
	return best, matchKinds[best.rank()]
}

func processImportBatch(
	ctx context.Context,
	tx pgx.Tx,
	spaceID uuid.UUID,
	sub string,
	member policy.Member,
	req ImportBooksRequest,
) (ImportBooksResponse, error) {
	resp := ImportBooksResponse{
		DryRun:  req.DryRun,
		Total:   len(req.Books),
		Results: make([]ImportRowResult, 0, len(req.Books)),
	}
	seen := newBatchSeen()
	for i, raw := range req.Books {
		result := ImportRowResult{
			Index:  i,
			Title:  strings.TrimSpace(raw.Title),
			Author: strings.TrimSpace(raw.Author),
		}
		valid, fields, msg := validateImportRow(raw)
		if len(fields) > 0 {
			result.Outcome = "failed"
			result.Code = "invalid_input"
			result.Fields = fields
			result.Message = msg
			resp.Failed++
			resp.Results = append(resp.Results, result)
			continue
		}
		result.Title = valid.title
		result.Author = valid.author

		if matchedBy, prevIdx, dup := seen.find(valid); dup {
			idxCopy := prevIdx
			result.Outcome = "skipped_duplicate"
			result.MatchedBy = matchedBy
			result.ExistingRow = &idxCopy
			result.Message = fmt.Sprintf("Duplicate of row %d in this import batch.", prevIdx+1)
			resp.Skipped++
			resp.Results = append(resp.Results, result)
			continue
		}

		id := identity{
			Title:  valid.normTitle,
			Author: valid.normAuthor,
			Work:   valid.olWorkID,
		}
		id.addEdition(valid.isbn13, valid.olEditionID)
		hits, err := matchingBooks(ctx, tx, spaceID, uuid.Nil, id, true)
		if err != nil {
			return ImportBooksResponse{}, err
		}
		if len(hits) > 0 {
			best, kind := bestMatchRank(hits)
			var existingTitle, existingAuthor string
			if err := tx.QueryRow(ctx, `SELECT title, author FROM shelf.books WHERE space_id = $1 AND id = $2`,
				spaceID, best.id).Scan(&existingTitle, &existingAuthor); err != nil {
				return ImportBooksResponse{}, err
			}
			existingID := best.id
			result.Outcome = "skipped_duplicate"
			result.MatchedBy = kind
			result.ExistingBookID = &existingID
			result.ExistingTitle = existingTitle
			result.ExistingAuthor = existingAuthor
			result.Message = "Matches an existing book on the shelf."
			resp.Skipped++
			resp.Results = append(resp.Results, result)
			continue
		}

		if req.DryRun {
			seen.record(valid, i)
			result.Outcome = "would_add"
			resp.Added++
			resp.Results = append(resp.Results, result)
			continue
		}

		bookID, editionID := uuid.New(), uuid.New()
		_, err = tx.Exec(ctx, `INSERT INTO shelf.books
			(id, space_id, title, author, norm_title, norm_author, description, ol_work_id, cover_id, distinct_slot, created_by)
			VALUES ($1,$2,$3,$4,$5,$6,$7,$8,NULL,$9,$10)`,
			bookID, spaceID, valid.title, valid.author, valid.normTitle, valid.normAuthor,
			valid.description, valid.olWorkID, uuid.Nil, sub)
		if err != nil {
			return ImportBooksResponse{}, err
		}
		edDraft := editionDraft{
			Label:       valid.label,
			ISBN:        nullable[string]{present: true, value: valid.isbn13},
			OLEditionID: nullable[string]{present: true, value: valid.olEditionID},
			Pages:       nullable[int]{present: true, value: valid.pages},
			TOCSource:   "manual",
			Chapters:    []chapterDraft{},
		}
		if err := insertEdition(ctx, tx, spaceID, bookID, editionID, edDraft); err != nil {
			return ImportBooksResponse{}, err
		}
		if valid.status != nil {
			applied := false
			if member.Flags.Track {
				_, err = tx.Exec(ctx, `INSERT INTO shelf.tracking (space_id, book_id, user_id, edition_id, status)
					VALUES ($1, $2, $3, $4, $5)`, spaceID, bookID, sub, editionID, *valid.status)
				if err != nil {
					return ImportBooksResponse{}, err
				}
				applied = true
			}
			result.StatusApplied = &applied
		}

		seen.record(valid, i)
		result.Outcome = "added"
		result.BookID = &bookID
		resp.Added++
		resp.Results = append(resp.Results, result)
	}

	if !req.DryRun && resp.Added > 0 {
		if err := db.BumpRevision(ctx, tx, spaceID); err != nil {
			return ImportBooksResponse{}, err
		}
	}
	if err := tx.QueryRow(ctx, `SELECT revision::text FROM shelf.spaces WHERE id = $1`, spaceID).
		Scan(&resp.Revision); err != nil {
		return ImportBooksResponse{}, err
	}
	return resp, nil
}

func (r routes) importBooks(w http.ResponseWriter, req *http.Request) {
	spaceID, err := httpx.PathUUID(req, "spaceId")
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	var input ImportBooksRequest
	if err := httpx.DecodeJSON(w, req, &input); err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	if len(input.Books) == 0 || len(input.Books) > MaxImportBatchSize {
		httpx.WriteError(w, req, &httpx.Error{
			Status:  http.StatusUnprocessableEntity,
			Code:    "invalid_input",
			Message: fmt.Sprintf("Import batch must contain between 1 and %d books.", MaxImportBatchSize),
			Details: map[string]any{"fields": []string{"books"}},
		})
		return
	}

	sub := auth.Subject(req.Context())
	var resp ImportBooksResponse
	if input.DryRun {
		err = r.database.Snapshot(req.Context(), func(ctx context.Context, tx pgx.Tx) error {
			member, err := policy.RequireRoute(ctx, tx, spaceID, sub, req)
			if err != nil {
				return err
			}
			resp, err = processImportBatch(ctx, tx, spaceID, sub, member, input)
			return err
		})
	} else {
		run := func() error {
			return r.database.WithSpaceLock(req.Context(), spaceID, func(ctx context.Context, tx pgx.Tx, _ int64) error {
				member, err := policy.RequireRoute(ctx, tx, spaceID, sub, req)
				if err != nil {
					return err
				}
				resp, err = processImportBatch(ctx, tx, spaceID, sub, member, input)
				return err
			})
		}
		err = run()
		var pgErr *pgconn.PgError
		if errors.As(err, &pgErr) && pgErr.Code == "23505" {
			switch pgErr.ConstraintName {
			case "live_work", "live_isbn", "live_edition", "live_name":
				err = run()
			}
		}
	}
	if err != nil {
		httpx.WriteError(w, req, policy.Missing(err))
		return
	}
	httpx.JSON(w, http.StatusOK, resp)
}
