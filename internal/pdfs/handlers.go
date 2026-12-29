package pdfs

import (
	"errors"
	"fmt"
	"io"
	"net/http"
	"strconv"
	"strings"

	"github.com/AHMEDxHAGAG/Shelf/internal/auth"
	"github.com/AHMEDxHAGAG/Shelf/internal/db"
	"github.com/AHMEDxHAGAG/Shelf/internal/httpx"
	"github.com/AHMEDxHAGAG/Shelf/internal/policy"
	"github.com/google/uuid"
)

const maxJSONBodyBytes = 16 << 10

type Handler struct {
	drive   *driveService
	store   Store
	objects ObjectStore
}

func New(database *db.DB, objects ObjectStore) *Handler {
	return &Handler{drive: newDrive(database), store: &pgStore{database: database}, objects: objects}
}

func newWithStore(store Store, objects ObjectStore) *Handler {
	return &Handler{store: store, objects: objects}
}

func Register(mux policy.Registrar, h *Handler) {
	const drive = "/api/v1/spaces/{spaceId}/drive"
	mux.HandleFunc("GET "+drive, h.handleDrive)
	mux.HandleFunc("GET "+drive+"/transfer", h.driveTransfer)
	mux.HandleFunc("POST "+drive+"/transfer", h.driveTransfer)
	mux.HandleFunc("POST "+drive+"/connect", h.handleDrive)
	mux.HandleFunc("POST "+drive+"/read", h.handleDrive)
	mux.HandleFunc("POST "+drive+"/copy", h.handleDrive)
	mux.HandleFunc("POST "+drive+"/verify", h.handleDrive)
	const base = "/api/v1/spaces/{spaceId}/books/{bookId}/editions/{editionId}/pdf"
	mux.HandleFunc("GET "+base, h.HandleGetMetadata)
	mux.HandleFunc("POST "+base+"/upload-intent", h.HandleUploadIntent)
	mux.HandleFunc("POST "+base+"/complete", h.HandleComplete)
	mux.HandleFunc("GET "+base+"/content", h.HandleContent)
	mux.HandleFunc("DELETE "+base, h.HandleDelete)
	mux.HandleFunc("PUT "+base+"/position", h.HandlePosition)
	mux.HandleFunc("GET "+base+"/annotations", h.HandleGetAnnotations)
	mux.HandleFunc("PUT "+base+"/annotations", h.HandlePutAnnotations)
}

type UploadIntentResponse struct {
	AttemptID uuid.UUID     `json:"attempt_id"`
	ExpiresAt string        `json:"expires_at"`
	Upload    SignedRequest `json:"upload"`
}

type CompleteInput struct {
	OnlyIfEmpty       bool   `json:"only_if_empty"`
	AttemptID         string `json:"attempt_id"`
	PageCount         int    `json:"page_count"`
	PrintedPageOffset int    `json:"printed_page_offset"`
}

func (c CompleteInput) validate() (uuid.UUID, error) {
	var fields []string
	attemptID, ok := httpx.ParseUUID(c.AttemptID)
	if !ok || attemptID == uuid.Nil {
		fields = append(fields, "attempt_id")
	}
	if c.PageCount < minPageCount || c.PageCount > maxPageCount {
		fields = append(fields, "page_count")
	}
	if c.PrintedPageOffset < minPrintedPageOffset || c.PrintedPageOffset > maxPrintedPageOffset {
		fields = append(fields, "printed_page_offset")
	}
	if len(fields) > 0 {
		return uuid.Nil, httpx.Invalid(fields...)
	}
	return attemptID, nil
}

func editionPath(r *http.Request) (spaceID, bookID, editionID uuid.UUID, err error) {
	spaceID, err = httpx.PathUUID(r, "spaceId")
	if err != nil {
		return
	}
	bookID, err = httpx.PathUUID(r, "bookId")
	if err != nil {
		return
	}
	editionID, err = httpx.PathUUID(r, "editionId")
	return
}

func setPrivatePDFHeaders(w http.ResponseWriter) {
	w.Header().Set("Cache-Control", "private, no-store")
	w.Header().Set("Referrer-Policy", "no-referrer")
	w.Header().Set("X-Content-Type-Options", "nosniff")
}

func (h *Handler) HandleGetMetadata(w http.ResponseWriter, r *http.Request) {
	setPrivatePDFHeaders(w)
	spaceID, bookID, editionID, err := editionPath(r)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	pdf, err := h.store.GetMetadata(r.Context(), spaceID, bookID, editionID, auth.Subject(r.Context()))
	if errors.Is(err, errNoAttachment) {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, pdf.EditionPDF)
}

func (h *Handler) HandleUploadIntent(w http.ResponseWriter, r *http.Request) {
	setPrivatePDFHeaders(w)
	spaceID, bookID, editionID, err := editionPath(r)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	space, err := h.drive.lookup(r.Context(), spaceID)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	if space == nil && h.drive != nil && h.drive.requireDrive {
		httpx.WriteError(w, r, &httpx.Error{Status: http.StatusConflict, Code: "confirmation_required", Message: "Ask the space creator to connect Google Drive from the space menu before adding PDFs."})
		return
	}
	if space != nil && space.Suspended {
		httpx.WriteError(w, r, driveOffline)
		return
	}
	if h.objects == nil && space == nil {
		httpx.WriteError(w, r, ErrStorageUnavailable)
		return
	}
	var input UploadInput
	if err := httpx.DecodeJSONLimit(w, r, &input, maxJSONBodyBytes); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	if err := input.Validate(); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	attempt, err := h.store.AdmitUpload(r.Context(), spaceID, bookID, editionID, auth.Subject(r.Context()), input)
	if err != nil {
		if limit, ok := isAdmissionLimit(err); ok {
			w.Header().Set("Retry-After", strconv.FormatInt(limit.retryAfter, 10))
			httpx.WriteError(w, r, &httpx.Error{
				Status:  http.StatusTooManyRequests,
				Code:    "rate_limited",
				Message: limit.message,
			})
			return
		}
		httpx.WriteError(w, r, err)
		return
	}
	var signed SignedRequest
	if space != nil {
		signed, err = h.drive.start(r.Context(), space, attempt.ID, input, nil)
	} else {
		signed, err = h.objects.PresignUpload(r.Context(), attempt.StorageKey, input)
	}
	if err != nil {
		// Signing failed before returning a URL to the caller; release the attempt.
		_ = h.store.FailAttempt(r.Context(), attempt.ID, false)
		if space != nil {
			httpx.WriteError(w, r, driveOffline)
		} else {
			httpx.WriteError(w, r, httpx.Temporary)
		}
		return
	}
	httpx.JSON(w, http.StatusCreated, UploadIntentResponse{
		AttemptID: attempt.ID,
		ExpiresAt: attempt.ExpiresAt.UTC().Format("2006-01-02T15:04:05.999999999Z07:00"),
		Upload:    signed,
	})
}

func (h *Handler) HandleComplete(w http.ResponseWriter, r *http.Request) {
	setPrivatePDFHeaders(w)
	spaceID, bookID, editionID, err := editionPath(r)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	space, err := h.drive.lookup(r.Context(), spaceID)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	if h.objects == nil && space == nil {
		httpx.WriteError(w, r, ErrStorageUnavailable)
		return
	}
	var input CompleteInput
	if err := httpx.DecodeJSONLimit(w, r, &input, maxJSONBodyBytes); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	attemptID, err := input.validate()
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	attempt, err := h.store.LoadPendingAttempt(r.Context(), spaceID, bookID, editionID, attemptID, auth.Subject(r.Context()))
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	// Verify object metadata and %PDF- magic strictly outside any DB transaction.
	var etag, file string
	if space != nil {
		err = h.drive.db.QueryRow(r.Context(), "SELECT coalesce((SELECT file_id FROM shelf.drive_files WHERE attempt_id=$1 AND original_etag IS NULL),'')", attempt.ID).Scan(&file)
		if err != nil || space.Suspended {
			httpx.WriteError(w, r, driveOffline)
			return
		}
	}
	if file != "" {
		etag, err = h.drive.verify(r.Context(), space, file, attempt.uploadInput())
	} else if h.objects != nil {
		etag, err = h.objects.VerifyUploaded(r.Context(), attempt.StorageKey, attempt.uploadInput())
	} else {
		err = ErrStorageUnavailable
	}
	if err != nil {
		if errors.Is(err, ErrInvalidObject) {
			_ = h.store.FailAttempt(r.Context(), attempt.ID, true)
			httpx.WriteError(w, r, httpx.Invalid("file"))
			return
		}
		httpx.WriteError(w, r, httpx.Temporary)
		return
	}
	attempt.OnlyIfEmpty = input.OnlyIfEmpty
	pdf, err := h.store.CommitUpload(r.Context(), attempt, etag, input.PageCount, input.PrintedPageOffset)
	if err != nil {
		var conflict *httpx.Error
		if input.OnlyIfEmpty && errors.As(err, &conflict) && conflict.Code == "stale_version" {
			_ = h.store.FailAttempt(r.Context(), attempt.ID, true)
		}
		if limit, ok := isAdmissionLimit(err); ok {
			w.Header().Set("Retry-After", strconv.FormatInt(limit.retryAfter, 10))
			httpx.WriteError(w, r, &httpx.Error{
				Status:  http.StatusTooManyRequests,
				Code:    "rate_limited",
				Message: limit.message,
			})
			return
		}
		httpx.WriteError(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, pdf)
}

// HandleContent serves authenticated, bounded HTTP Range chunks directly from
// private object storage. Every request rechecks active space membership before
// reading storage, guaranteeing immediate revocation while staying below
// Vercel's 4.5 MB serverless response limit.
func (h *Handler) HandleContent(w http.ResponseWriter, r *http.Request) {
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
	pdf, err := h.store.GetLivePDF(r.Context(), spaceID, bookID, editionID, auth.Subject(r.Context()))
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	if expectedPDFID != uuid.Nil && pdf.ID != expectedPDFID {
		httpx.WriteError(w, r, &httpx.Error{
			Status:  http.StatusConflict,
			Code:    "stale_version",
			Message: "The private PDF was replaced. Reopen the reader to view the latest file.",
		})
		return
	}

	start, end, partial, err := parseByteRange(r.Header.Get("Range"), pdf.ByteSize, MaxDeliveryChunkBytes)
	if err != nil {
		w.Header().Set("Content-Range", fmt.Sprintf("bytes */%d", pdf.ByteSize))
		w.WriteHeader(http.StatusRequestedRangeNotSatisfiable)
		return
	}

	var body io.ReadCloser
	var contentLen int64
	etag := pdf.StorageETag
	if pdf.Drive {
		body, contentLen, err = h.drive.readRange(r.Context(), spaceID, pdf, start, end)
		etag = `"` + pdf.SHA256 + `"`
	} else if h.objects == nil {
		err = ErrStorageUnavailable
	} else {
		body, contentLen, err = h.objects.GetRange(r.Context(), pdf.StorageKey, pdf.StorageETag, start, end)
		if err != nil {
			err = httpx.Temporary
		}
	}
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	defer body.Close()

	expectedLen := end - start + 1
	if contentLen <= 0 || contentLen > expectedLen {
		contentLen = expectedLen
	}
	w.Header().Set("Content-Type", fileType(pdf.OriginalFilename))
	if fileType(pdf.OriginalFilename) == epubMIME {
		w.Header().Set("Content-Disposition", "attachment")
	} else {
		w.Header().Set("Content-Disposition", "inline")
	}
	w.Header().Set("Accept-Ranges", "bytes")
	w.Header().Set("ETag", etag)
	w.Header().Set("X-Shelf-Pdf-Id", pdf.ID.String())
	w.Header().Set("Content-Length", strconv.FormatInt(contentLen, 10))
	if partial {
		w.Header().Set("Content-Range", fmt.Sprintf("bytes %d-%d/%d", start, start+contentLen-1, pdf.ByteSize))
		w.WriteHeader(http.StatusPartialContent)
	} else {
		w.WriteHeader(http.StatusOK)
	}
	_, _ = io.CopyN(w, body, contentLen)
}

func (h *Handler) HandleDelete(w http.ResponseWriter, r *http.Request) {
	setPrivatePDFHeaders(w)
	spaceID, bookID, editionID, err := editionPath(r)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	if err := h.store.RetirePDF(r.Context(), spaceID, bookID, editionID, auth.Subject(r.Context())); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

var errUnsatisfiableRange = errors.New("unsatisfiable byte range")

// parseByteRange parses a single RFC 9110 byte range and clamps the response
// window to maxChunk bytes so responses never exceed serverless caps.
func parseByteRange(header string, totalSize, maxChunk int64) (start, end int64, partial bool, err error) {
	if totalSize <= 0 || maxChunk <= 0 {
		return 0, 0, false, errUnsatisfiableRange
	}
	header = strings.TrimSpace(header)
	if header == "" {
		if totalSize <= maxChunk {
			return 0, totalSize - 1, false, nil
		}
		return 0, maxChunk - 1, true, nil
	}
	spec, ok := strings.CutPrefix(header, "bytes=")
	if !ok || strings.Contains(spec, ",") {
		return 0, 0, false, errUnsatisfiableRange
	}
	left, right, ok := strings.Cut(strings.TrimSpace(spec), "-")
	if !ok {
		return 0, 0, false, errUnsatisfiableRange
	}
	left = strings.TrimSpace(left)
	right = strings.TrimSpace(right)
	if left == "" {
		// Suffix byte range: bytes=-N
		suffix, parseErr := strconv.ParseInt(right, 10, 64)
		if parseErr != nil || suffix <= 0 {
			return 0, 0, false, errUnsatisfiableRange
		}
		if suffix > totalSize {
			suffix = totalSize
		}
		if suffix > maxChunk {
			suffix = maxChunk
		}
		return totalSize - suffix, totalSize - 1, true, nil
	}
	startVal, parseErr := strconv.ParseInt(left, 10, 64)
	if parseErr != nil || startVal < 0 || startVal >= totalSize {
		return 0, 0, false, errUnsatisfiableRange
	}
	endVal := totalSize - 1
	if right != "" {
		parsedEnd, parseErr := strconv.ParseInt(right, 10, 64)
		if parseErr != nil || parsedEnd < startVal {
			return 0, 0, false, errUnsatisfiableRange
		}
		if parsedEnd < endVal {
			endVal = parsedEnd
		}
	}
	if endVal-startVal+1 > maxChunk {
		endVal = startVal + maxChunk - 1
	}
	return startVal, endVal, true, nil
}

func (h *Handler) HandlePosition(w http.ResponseWriter, r *http.Request) {
	setPrivatePDFHeaders(w)
	space, book, edition, err := editionPath(r)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	var input struct {
		PDFID    string `json:"pdf_id"`
		Page     int    `json:"page"`
		Previous *int   `json:"previous_page"`
	}
	if err := httpx.DecodeJSONLimit(w, r, &input, maxJSONBodyBytes); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	id, ok := httpx.ParseUUID(input.PDFID)
	if !ok || id == uuid.Nil {
		httpx.WriteError(w, r, httpx.Invalid("pdf_id"))
		return
	}
	if err := h.store.SavePosition(r.Context(), space, book, edition, id, auth.Subject(r.Context()), input.Page, input.Previous); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
