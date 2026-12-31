package pdfs

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net/http"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/AHMEDxHAGAG/Shelf/internal/auth"
	"github.com/AHMEDxHAGAG/Shelf/internal/httpx"
	"github.com/AHMEDxHAGAG/Shelf/internal/policy"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

const (
	MaxAnnotationBodyBytes    = 3 << 20
	MaxAnnotationPageBytes    = 2 << 20
	MaxAnnotationStorageBytes = 24 << 20
	MaxBookmarksPerPDF        = 200
	MaxBookmarkLabelLen       = 120
	MaxAnnotatedPages         = 2000
	MaxStrokesPerPage         = 3000
	MaxTotalStrokesPerPDF     = 60000
	MinPointsPerStroke        = 2
	MaxPointsPerStroke        = 500
	MaxAnnotationNoteLen      = 256
)

var hexColorPattern = regexp.MustCompile(`^#[0-9a-fA-F]{6}$`)

type AnnotationBookmark struct {
	Page      int       `json:"page"`
	Label     string    `json:"label,omitempty"`
	CreatedAt time.Time `json:"created_at"`
}

type AnnotationLabel struct {
	Font  string `json:"font"`
	Align string `json:"align"`
}

type AnnotationStroke struct {
	ID      string           `json:"id"`
	Tool    string           `json:"tool"`
	Color   string           `json:"color"`
	Width   float64          `json:"width"`
	Opacity float64          `json:"opacity"`
	Points  [][2]float64     `json:"points"`
	Note    string           `json:"note,omitempty"`
	Label   *AnnotationLabel `json:"label,omitempty"`
	Group   string           `json:"group,omitempty"`
}

// Labels reuse the note anchor and store font size in the stroke width.
func (st AnnotationStroke) validLabel() bool {
	if st.Label == nil {
		return true
	}
	if st.Tool != "pen" || st.Note == "" || len(st.Points) != 2 || st.Points[0] != st.Points[1] {
		return false
	}
	font, align := st.Label.Font, st.Label.Align
	return (font == "sans" || font == "serif" || font == "mono" || font == "hand") &&
		(align == "left" || align == "center" || align == "right") &&
		(st.Width == 0.015 || st.Width == 0.022 || st.Width == 0.03 || st.Width == 0.04) &&
		st.Opacity >= 0.1
}

type PDFAnnotations struct {
	NextPageAfter int                           `json:"next_page_after,omitempty"`
	PDFID         uuid.UUID                     `json:"pdf_id"`
	Version       string                        `json:"version"`
	Bookmarks     []AnnotationBookmark          `json:"bookmarks"`
	Pages         map[string][]AnnotationStroke `json:"pages"`
	UpdatedAt     *time.Time                    `json:"updated_at,omitempty"`
}

type PutAnnotationsInput struct {
	Partial   bool                          `json:"partial,omitempty"`
	PDFID     string                        `json:"pdf_id"`
	Version   string                        `json:"version"`
	Bookmarks []AnnotationBookmark          `json:"bookmarks"`
	Pages     map[string][]AnnotationStroke `json:"pages"`
}

type normalizedAnnotations struct {
	PDFID     uuid.UUID
	Version   int64
	Bookmarks []AnnotationBookmark
	Pages     map[string][]AnnotationStroke
	PagesJSON string
}

func inkLimit(message string) error {
	err := httpx.Invalid("pages")
	err.Message = message
	return err
}

func checkInkBudget(pages, strokes, size int) error {
	switch {
	case pages > MaxAnnotatedPages:
		return inkLimit(fmt.Sprintf("This PDF has ink on more than %d pages. Clear a page or use private notes.", MaxAnnotatedPages))
	case strokes > MaxTotalStrokesPerPDF:
		return inkLimit(fmt.Sprintf("This PDF exceeds %d strokes. Erase some marks or use private notes.", MaxTotalStrokesPerPDF))
	case size > MaxAnnotationStorageBytes:
		return inkLimit("This PDF exceeds 24 MiB of stored ink. Export your marks before clearing any pages, or use private notes.")
	}
	return nil
}

func (in PutAnnotationsInput) validate(pageCount int) (normalizedAnnotations, error) {
	var fields []string
	pdfID, ok := httpx.ParseUUID(in.PDFID)
	if !ok || pdfID == uuid.Nil {
		fields = append(fields, "pdf_id")
	}
	version, ok := httpx.ParseVersion(in.Version, true)
	if !ok {
		fields = append(fields, "version")
	}

	bookmarks := make([]AnnotationBookmark, 0, len(in.Bookmarks))
	if len(in.Bookmarks) > MaxBookmarksPerPDF {
		fields = append(fields, "bookmarks")
	} else {
		seenPages := make(map[int]bool, len(in.Bookmarks))
		badBookmarks := false
		for _, bm := range in.Bookmarks {
			if bm.Page < 1 || bm.Page > pageCount || seenPages[bm.Page] {
				badBookmarks = true
				break
			}
			label := strings.TrimSpace(bm.Label)
			if utf8.RuneCountInString(label) > MaxBookmarkLabelLen || strings.ContainsAny(label, "\r\n\x00") {
				badBookmarks = true
				break
			}
			createdAt := bm.CreatedAt.UTC()
			if createdAt.IsZero() {
				createdAt = time.Now().UTC()
			}
			seenPages[bm.Page] = true
			bookmarks = append(bookmarks, AnnotationBookmark{
				Page:      bm.Page,
				Label:     label,
				CreatedAt: createdAt,
			})
		}
		if badBookmarks {
			fields = append(fields, "bookmarks")
		} else {
			sort.Slice(bookmarks, func(i, j int) bool { return bookmarks[i].Page < bookmarks[j].Page })
		}
	}

	pages := make(map[string][]AnnotationStroke)
	// Reuse the per-page budget encoding for the database write. Keep empty
	// pages out of this object so partial saves can delete them separately.
	var pagesJSON strings.Builder
	pagesJSON.WriteByte('{')
	if len(in.Pages) > MaxAnnotatedPages {
		return normalizedAnnotations{}, checkInkBudget(len(in.Pages), 0, 0)
	} else {
		totalStrokes := 0
		badPages := false
		for pageKey, strokes := range in.Pages {
			pageNum, err := strconv.Atoi(pageKey)
			if err != nil || strconv.Itoa(pageNum) != pageKey || pageNum < 1 || pageNum > pageCount {
				badPages = true
				break
			}
			if len(strokes) == 0 {
				continue
			}
			if len(strokes) > MaxStrokesPerPage {
				return normalizedAnnotations{}, inkLimit(fmt.Sprintf("Page %d exceeds %d strokes. Erase some marks on that page or use private notes.", pageNum, MaxStrokesPerPage))
			}
			totalStrokes += len(strokes)
			if totalStrokes > MaxTotalStrokesPerPDF {
				return normalizedAnnotations{}, checkInkBudget(0, totalStrokes, 0)
			}
			seenIDs := make(map[string]bool, len(strokes))
			cleaned := make([]AnnotationStroke, 0, len(strokes))
			for _, st := range strokes {
				id := strings.TrimSpace(st.ID)
				if id == "" || len(id) > 64 || strings.ContainsAny(id, "\r\n\x00") || seenIDs[id] {
					badPages = true
					break
				}
				switch st.Tool {
				case "pen", "pencil":
					badPages = st.Group != "" || (st.Note != "" && (strings.TrimSpace(st.Note) == "" ||
						utf8.RuneCountInString(st.Note) > MaxAnnotationNoteLen || strings.ContainsRune(st.Note, '\x00')))
				case "highlighter":
					badPages = st.Note != "" || len(st.Group) > 64 || strings.TrimSpace(st.Group) != st.Group ||
						strings.ContainsAny(st.Group, "\r\n\x00")
				default:
					badPages = true
				}
				if badPages || !st.validLabel() || !hexColorPattern.MatchString(st.Color) {
					badPages = true
					break
				}
				if math.IsNaN(st.Width) || math.IsInf(st.Width, 0) || st.Width < 0.0005 || st.Width > 0.08 {
					badPages = true
					break
				}
				if math.IsNaN(st.Opacity) || math.IsInf(st.Opacity, 0) || st.Opacity < 0.05 || st.Opacity > 1.0 {
					badPages = true
					break
				}
				if len(st.Points) > MaxPointsPerStroke {
					err := httpx.Invalid("pages")
					err.Message = "A drawing stroke exceeds the 500-point limit. Undo or shorten it and retry saving."
					return normalizedAnnotations{}, err
				}
				if len(st.Points) < MinPointsPerStroke {
					badPages = true
					break
				}
				pts := make([][2]float64, len(st.Points))
				for i, pt := range st.Points {
					x, y := pt[0], pt[1]
					if math.IsNaN(x) || math.IsInf(x, 0) || math.IsNaN(y) || math.IsInf(y, 0) ||
						x < 0 || x > 1 || y < 0 || y > 1 {
						badPages = true
						break
					}
					pts[i] = [2]float64{x, y}
				}
				if badPages {
					break
				}
				seenIDs[id] = true
				cleaned = append(cleaned, AnnotationStroke{
					ID:      id,
					Tool:    st.Tool,
					Color:   strings.ToLower(st.Color),
					Width:   st.Width,
					Opacity: st.Opacity,
					Points:  pts,
					Note:    st.Note,
					Label:   st.Label,
					Group:   st.Group,
				})
			}
			if badPages {
				break
			}
			encoded, err := json.Marshal(cleaned)
			if err != nil {
				return normalizedAnnotations{}, httpx.Invalid("pages")
			}
			if len(encoded) > MaxAnnotationPageBytes {
				return normalizedAnnotations{}, inkLimit(fmt.Sprintf("Page %d exceeds 2 MiB of ink. Erase some marks on that page or use private notes.", pageNum))
			}
			if len(pages) > 0 {
				pagesJSON.WriteByte(',')
			}
			// pageKey is already validated as a canonical positive decimal.
			pagesJSON.WriteString(strconv.Quote(pageKey))
			pagesJSON.WriteByte(':')
			pagesJSON.Write(encoded)
			pages[pageKey] = cleaned
		}
		if badPages {
			fields = append(fields, "pages")
		}
	}

	if len(fields) > 0 {
		return normalizedAnnotations{}, httpx.Invalid(fields...)
	}
	pagesJSON.WriteByte('}')
	return normalizedAnnotations{
		PagesJSON: pagesJSON.String(),
		PDFID:     pdfID,
		Version:   version,
		Bookmarks: bookmarks,
		Pages:     pages,
	}, nil
}

func (h *Handler) HandleGetAnnotations(w http.ResponseWriter, r *http.Request) {
	setPrivatePDFHeaders(w)
	spaceID, bookID, editionID, err := editionPath(r)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	var expectedPDFID uuid.UUID
	if rawPDFID := strings.TrimSpace(r.URL.Query().Get("pdf_id")); rawPDFID != "" {
		parsedID, ok := httpx.ParseUUID(rawPDFID)
		if !ok || parsedID == uuid.Nil {
			httpx.WriteError(w, r, httpx.Malformed)
			return
		}
		expectedPDFID = parsedID
	}
	after := 0
	if raw := r.URL.Query().Get("after_page"); raw != "" {
		n, parseErr := strconv.ParseInt(raw, 10, 32)
		if parseErr != nil || n < 0 {
			httpx.WriteError(w, r, httpx.Malformed)
			return
		}
		after = int(n)
	}
	annotations, err := h.store.GetAnnotations(r.Context(), spaceID, bookID, editionID, expectedPDFID, auth.Subject(r.Context()), after)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, annotations)
}

func (h *Handler) HandlePutAnnotations(w http.ResponseWriter, r *http.Request) {
	setPrivatePDFHeaders(w)
	spaceID, bookID, editionID, err := editionPath(r)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	var input PutAnnotationsInput
	if err := httpx.DecodeJSONLimit(w, r, &input, MaxAnnotationBodyBytes); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	annotations, err := h.store.SaveAnnotations(r.Context(), spaceID, bookID, editionID, auth.Subject(r.Context()), input)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, annotations)
}

func (s *pgStore) GetAnnotations(ctx context.Context, spaceID, bookID, editionID, expectedPDFID uuid.UUID, sub string, after int) (PDFAnnotations, error) {
	var result PDFAnnotations
	err := s.database.Snapshot(ctx, func(ctx context.Context, tx pgx.Tx) error {
		if _, err := policy.Require(ctx, tx, spaceID, sub, policy.Membership); err != nil {
			return err
		}
		var livePDFID uuid.UUID
		if err := tx.QueryRow(ctx, `
			SELECT p.id
			FROM shelf.edition_pdfs p
			JOIN shelf.editions e ON (e.space_id, e.book_id, e.id) = (p.space_id, p.book_id, p.edition_id)
			WHERE p.space_id = $1 AND p.book_id = $2 AND p.edition_id = $3
				AND e.book_active AND p.retiring_at IS NULL`,
			spaceID, bookID, editionID).Scan(&livePDFID); err != nil {
			return err
		}
		if expectedPDFID != uuid.Nil && livePDFID != expectedPDFID {
			return &httpx.Error{
				Status:  http.StatusConflict,
				Code:    "stale_version",
				Message: "The private PDF was replaced. Reopen the reader to view the latest file.",
			}
		}

		var version int64
		var next int
		var bookmarksRaw, pagesRaw []byte
		var updatedAt time.Time
		err := tx.QueryRow(ctx, `
			SELECT version, bookmarks, chunk.ink, updated_at, chunk.cursor
			FROM shelf.pdf_annotations
			CROSS JOIN LATERAL (
				SELECT coalesce(jsonb_object_agg(key,value) FILTER (WHERE fits),'{}'::jsonb) ink,
					CASE WHEN bool_and(fits) THEN 0 ELSE coalesce(max(num) FILTER (WHERE fits),0) END AS cursor
				FROM (
					SELECT key,value,key::int num,
						row_number() OVER w = 1 OR sum(octet_length(value::text)+16) OVER w <= $5 AS fits
					FROM jsonb_each(pages) WHERE key::int > $4
					WINDOW w AS (ORDER BY key::int)
				) budget
			) chunk
			WHERE pdf_id = $1 AND space_id = $2 AND user_id = $3`,
			livePDFID, spaceID, sub, after, MaxAnnotationBodyBytes).Scan(&version, &bookmarksRaw, &pagesRaw, &updatedAt, &next)
		if errors.Is(err, pgx.ErrNoRows) {
			result = PDFAnnotations{
				PDFID:     livePDFID,
				Version:   "0",
				Bookmarks: []AnnotationBookmark{},
				Pages:     map[string][]AnnotationStroke{},
			}
			return nil
		}
		if err != nil {
			return err
		}
		var bookmarks []AnnotationBookmark
		if err := json.Unmarshal(bookmarksRaw, &bookmarks); err != nil {
			return err
		}
		var pages map[string][]AnnotationStroke
		if err := json.Unmarshal(pagesRaw, &pages); err != nil {
			return err
		}
		if bookmarks == nil {
			bookmarks = []AnnotationBookmark{}
		}
		if pages == nil {
			pages = map[string][]AnnotationStroke{}
		}
		utc := updatedAt.UTC()
		result = PDFAnnotations{
			PDFID:         livePDFID,
			Version:       strconv.FormatInt(version, 10),
			NextPageAfter: next,
			Bookmarks:     bookmarks,
			Pages:         pages,
			UpdatedAt:     &utc,
		}
		return nil
	})
	if err != nil {
		return PDFAnnotations{}, policy.Missing(err)
	}
	return result, nil
}

func (s *pgStore) SaveAnnotations(ctx context.Context, spaceID, bookID, editionID uuid.UUID, sub string, input PutAnnotationsInput) (PDFAnnotations, error) {
	var result PDFAnnotations
	err := s.database.Transaction(ctx, pgx.TxOptions{IsoLevel: pgx.ReadCommitted}, func(ctx context.Context, tx pgx.Tx) error {
		if _, err := policy.Require(ctx, tx, spaceID, sub, policy.Membership); err != nil {
			return err
		}
		var livePDFID uuid.UUID
		var pageCount int
		if err := tx.QueryRow(ctx, `
			SELECT p.id, p.page_count
			FROM shelf.edition_pdfs p
			JOIN shelf.editions e ON (e.space_id, e.book_id, e.id) = (p.space_id, p.book_id, p.edition_id)
			WHERE p.space_id = $1 AND p.book_id = $2 AND p.edition_id = $3
				AND e.book_active AND p.retiring_at IS NULL
			FOR SHARE OF p`,
			spaceID, bookID, editionID).Scan(&livePDFID, &pageCount); err != nil {
			return err
		}

		norm, err := input.validate(pageCount)
		if err != nil {
			return err
		}
		if norm.PDFID != livePDFID {
			return &httpx.Error{
				Status:  http.StatusConflict,
				Code:    "stale_version",
				Message: "The private PDF was replaced. Reopen the reader to view the latest file.",
			}
		}

		bookmarksJSON, err := json.Marshal(norm.Bookmarks)
		if err != nil {
			return err
		}

		var savedVersion int64
		var updatedAt time.Time
		if norm.Version == 0 {
			err = tx.QueryRow(ctx, `
				INSERT INTO shelf.pdf_annotations (pdf_id, space_id, user_id, version, bookmarks, pages, updated_at)
				VALUES ($1, $2, $3, 1, $4::jsonb, $5::jsonb, now())
				ON CONFLICT (pdf_id, user_id) DO NOTHING
				RETURNING version, updated_at`,
				livePDFID, spaceID, sub, string(bookmarksJSON), norm.PagesJSON).
				Scan(&savedVersion, &updatedAt)
			if errors.Is(err, pgx.ErrNoRows) {
				var currentVersion int64
				if qErr := tx.QueryRow(ctx, `
					SELECT version
					FROM shelf.pdf_annotations
					WHERE pdf_id = $1 AND user_id = $2`,
					livePDFID, sub).Scan(&currentVersion); qErr != nil {
					return qErr
				}
				return httpx.Stale(currentVersion)
			}
			if err != nil {
				return err
			}
		} else {
			// Omitted pages survive a partial update. Empty arrays erase pages.
			// Merge in Postgres so unchanged ink never travels over the connection.
			removed := []string{}
			for k, strokes := range input.Pages {
				if len(strokes) == 0 {
					removed = append(removed, k)
				}
			}
			var pageTotal, strokeTotal, byteTotal int
			err = tx.QueryRow(ctx, `
				UPDATE shelf.pdf_annotations
				SET version=version+1,
				    bookmarks=CASE WHEN $6 THEN bookmarks ELSE $3::jsonb END,
				    pages=CASE WHEN $7 THEN (pages - $8::text[]) || $4::jsonb ELSE $4::jsonb END,
				    updated_at=now()
				WHERE pdf_id=$1 AND user_id=$2 AND version=$5
				RETURNING version,updated_at,
				  (SELECT count(*) FROM jsonb_object_keys(pages)),
				  (SELECT coalesce(sum(jsonb_array_length(value)),0) FROM jsonb_each(pages)),
				  octet_length(pages::text)+octet_length(bookmarks::text)`,
				livePDFID, sub, string(bookmarksJSON), norm.PagesJSON, norm.Version,
				input.Partial && input.Bookmarks == nil, input.Partial, removed).
				Scan(&savedVersion, &updatedAt, &pageTotal, &strokeTotal, &byteTotal)
			if err == nil && input.Partial {
				if err := checkInkBudget(pageTotal, strokeTotal, byteTotal); err != nil {
					return err
				}
			}
			if errors.Is(err, pgx.ErrNoRows) {
				var currentVersion int64
				qErr := tx.QueryRow(ctx, `
					SELECT version
					FROM shelf.pdf_annotations
					WHERE pdf_id = $1 AND user_id = $2`,
					livePDFID, sub).Scan(&currentVersion)
				if errors.Is(qErr, pgx.ErrNoRows) {
					return httpx.Stale(0)
				}
				if qErr != nil {
					return qErr
				}
				return httpx.Stale(currentVersion)
			}
			if err != nil {
				return err
			}
		}

		utc := updatedAt.UTC()
		result = PDFAnnotations{
			PDFID:     livePDFID,
			Version:   strconv.FormatInt(savedVersion, 10),
			Bookmarks: norm.Bookmarks,
			Pages:     norm.Pages,
			UpdatedAt: &utc,
		}
		return nil
	})
	if err != nil {
		return PDFAnnotations{}, policy.Missing(err)
	}
	return result, nil
}
