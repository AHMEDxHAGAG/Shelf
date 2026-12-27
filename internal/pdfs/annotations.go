package pdfs

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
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
	MaxAnnotationBodyBytes = 512 << 10 // 512 KiB
	MaxBookmarksPerPDF     = 200
	MaxBookmarkLabelLen    = 120
	MaxAnnotatedPages      = 500
	MaxStrokesPerPage      = 200
	MaxTotalStrokesPerPDF  = 4000
	MinPointsPerStroke     = 2
	MaxPointsPerStroke     = 500
)

var hexColorPattern = regexp.MustCompile(`^#[0-9a-fA-F]{6}$`)

type AnnotationBookmark struct {
	Page      int       `json:"page"`
	Label     string    `json:"label,omitempty"`
	CreatedAt time.Time `json:"created_at"`
}

type AnnotationStroke struct {
	ID      string       `json:"id"`
	Tool    string       `json:"tool"`
	Color   string       `json:"color"`
	Width   float64      `json:"width"`
	Opacity float64      `json:"opacity"`
	Points  [][2]float64 `json:"points"`
}

type PDFAnnotations struct {
	PDFID     uuid.UUID                     `json:"pdf_id"`
	Version   string                        `json:"version"`
	Bookmarks []AnnotationBookmark          `json:"bookmarks"`
	Pages     map[string][]AnnotationStroke `json:"pages"`
	UpdatedAt *time.Time                    `json:"updated_at,omitempty"`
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
	if len(in.Pages) > MaxAnnotatedPages {
		fields = append(fields, "pages")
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
				badPages = true
				break
			}
			totalStrokes += len(strokes)
			if totalStrokes > MaxTotalStrokesPerPDF {
				badPages = true
				break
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
				case "pen", "pencil", "highlighter":
				default:
					badPages = true
				}
				if badPages || !hexColorPattern.MatchString(st.Color) {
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
				})
			}
			if badPages {
				break
			}
			pages[pageKey] = cleaned
		}
		if badPages {
			fields = append(fields, "pages")
		}
	}

	if len(fields) > 0 {
		return normalizedAnnotations{}, httpx.Invalid(fields...)
	}
	return normalizedAnnotations{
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
	annotations, err := h.store.GetAnnotations(r.Context(), spaceID, bookID, editionID, expectedPDFID, auth.Subject(r.Context()))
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

func (s *pgStore) GetAnnotations(ctx context.Context, spaceID, bookID, editionID, expectedPDFID uuid.UUID, sub string) (PDFAnnotations, error) {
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
		var bookmarksRaw, pagesRaw []byte
		var updatedAt time.Time
		err := tx.QueryRow(ctx, `
			SELECT version, bookmarks, pages, updated_at
			FROM shelf.pdf_annotations
			WHERE pdf_id = $1 AND space_id = $2 AND user_id = $3`,
			livePDFID, spaceID, sub).Scan(&version, &bookmarksRaw, &pagesRaw, &updatedAt)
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
			PDFID:     livePDFID,
			Version:   strconv.FormatInt(version, 10),
			Bookmarks: bookmarks,
			Pages:     pages,
			UpdatedAt: &utc,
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
		pagesJSON, err := json.Marshal(norm.Pages)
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
				livePDFID, spaceID, sub, string(bookmarksJSON), string(pagesJSON)).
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
				livePDFID, sub, string(bookmarksJSON), string(pagesJSON), norm.Version,
				input.Partial && input.Bookmarks == nil, input.Partial, removed).
				Scan(&savedVersion, &updatedAt, &pageTotal, &strokeTotal, &byteTotal)
			if err == nil && input.Partial {
				if pageTotal > MaxAnnotatedPages || strokeTotal > MaxTotalStrokesPerPDF {
					return httpx.Invalid("pages")
				}
				// JSONB adds whitespace. Only fetch and compact a document near the size limit.
				if byteTotal > MaxAnnotationBodyBytes {
					var raw []byte
					if err := tx.QueryRow(ctx, `SELECT jsonb_build_object('pages',pages,'bookmarks',bookmarks)
				  FROM shelf.pdf_annotations WHERE pdf_id=$1 AND user_id=$2`, livePDFID, sub).Scan(&raw); err != nil {
						return err
					}
					var compact bytes.Buffer
					if err := json.Compact(&compact, raw); err != nil {
						return err
					}
					if compact.Len() > MaxAnnotationBodyBytes {
						return httpx.Invalid("pages")
					}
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
