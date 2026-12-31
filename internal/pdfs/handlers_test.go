package pdfs

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/AHMEDxHAGAG/Shelf/internal/httpx"
	"github.com/google/uuid"
)

type stubStore struct {
	livePDF           storedPDF
	liveErr           error
	admitAttempt      uploadAttempt
	admitErr          error
	failCalled        bool
	failMayUpload     bool
	pending           uploadAttempt
	pendingErr        error
	commitPDF         EditionPDF
	commitErr         error
	commitCalled      bool
	retireErr         error
	retireCalled      bool
	annotations       PDFAnnotations
	annotationsErr    error
	savedAnnotations  PDFAnnotations
	saveAnnotationsEr error
}

func (s *stubStore) GetLivePDF(_ context.Context, _, _, _ uuid.UUID, _ string) (storedPDF, error) {
	return s.livePDF, s.liveErr
}

func (s *stubStore) AdmitUpload(_ context.Context, _, _, _ uuid.UUID, _ string, _ UploadInput) (uploadAttempt, error) {
	return s.admitAttempt, s.admitErr
}

func (s *stubStore) FailAttempt(_ context.Context, _ uuid.UUID, mayHaveUploaded bool) error {
	s.failCalled = true
	s.failMayUpload = mayHaveUploaded
	return nil
}

func (s *stubStore) LoadPendingAttempt(_ context.Context, _, _, _, _ uuid.UUID, _ string) (uploadAttempt, error) {
	return s.pending, s.pendingErr
}

func (s *stubStore) CommitUpload(_ context.Context, attempt uploadAttempt, _ string, _, _ int) (EditionPDF, error) {
	s.commitCalled = true
	s.pending = attempt
	return s.commitPDF, s.commitErr
}

func (s *stubStore) RetirePDF(_ context.Context, _, _, _ uuid.UUID, _ string) error {
	s.retireCalled = true
	return s.retireErr
}

func (s *stubStore) GetAnnotations(_ context.Context, _, _, _, _ uuid.UUID, _ string, _ int) (PDFAnnotations, error) {
	return s.annotations, s.annotationsErr
}

func (s *stubStore) SaveAnnotations(_ context.Context, _, _, _ uuid.UUID, _ string, _ PutAnnotationsInput) (PDFAnnotations, error) {
	return s.savedAnnotations, s.saveAnnotationsEr
}

type stubObjects struct {
	presignResp  SignedRequest
	presignErr   error
	verifyETag   string
	verifyErr    error
	verifyCalled bool
	rangeData    []byte
	rangeErr     error
	rangeCalls   int
	lastStart    int64
	lastEnd      int64
	deleteErr    error
}

func (o *stubObjects) PresignUpload(_ context.Context, _ string, _ UploadInput) (SignedRequest, error) {
	return o.presignResp, o.presignErr
}

func (o *stubObjects) VerifyUploaded(_ context.Context, _ string, _ UploadInput) (string, error) {
	o.verifyCalled = true
	return o.verifyETag, o.verifyErr
}

func (o *stubObjects) GetRange(_ context.Context, _, _ string, start, end int64) (io.ReadCloser, int64, error) {
	o.rangeCalls++
	o.lastStart = start
	o.lastEnd = end
	if o.rangeErr != nil {
		return nil, 0, o.rangeErr
	}
	slice := o.rangeData
	if start < int64(len(slice)) {
		hi := end + 1
		if hi > int64(len(slice)) {
			hi = int64(len(slice))
		}
		slice = slice[start:hi]
	} else {
		slice = nil
	}
	return io.NopCloser(bytes.NewReader(slice)), int64(len(slice)), nil
}

func (o *stubObjects) Delete(_ context.Context, _ string) error {
	return o.deleteErr
}

func setPathIDs(r *http.Request, spaceID, bookID, editionID uuid.UUID) *http.Request {
	r.SetPathValue("spaceId", spaceID.String())
	r.SetPathValue("bookId", bookID.String())
	r.SetPathValue("editionId", editionID.String())
	return r
}

func TestStorageConfigFromEnvIsolation(t *testing.T) {
	t.Setenv("BLOB_READ_WRITE_TOKEN", "public-cover-token")
	t.Setenv("BLOB_PUBLIC_HOST", "public.blob.vercel-storage.com")
	t.Setenv("PDF_STORAGE_BUCKET", "")
	t.Setenv("PDF_STORAGE_REGION", "")
	t.Setenv("PDF_STORAGE_ENDPOINT", "")
	t.Setenv("PDF_STORAGE_ACCESS_KEY_ID", "")
	t.Setenv("PDF_STORAGE_SECRET_ACCESS_KEY", "")

	if _, configured := StorageConfigFromEnv(); configured {
		t.Fatal("PDF storage must remain unconfigured when only public Blob env vars are set")
	}

	t.Setenv("PDF_STORAGE_BUCKET", "private-pdfs")
	cfg, configured := StorageConfigFromEnv()
	if !configured || cfg.Bucket != "private-pdfs" {
		t.Fatalf("expected partial config to be detected, got configured=%v cfg=%+v", configured, cfg)
	}
	if _, err := NewStorage(cfg); err == nil {
		t.Fatal("partial PDF storage config must fail closed")
	}
}

func TestParseByteRange(t *testing.T) {
	tests := []struct {
		name      string
		header    string
		total     int64
		maxChunk  int64
		wantStart int64
		wantEnd   int64
		wantPart  bool
		wantErr   bool
	}{
		{"no header small", "", 100, 1024, 0, 99, false, false},
		{"no header large clamped", "", 5000, 1024, 0, 1023, true, false},
		{"exact range", "bytes=10-49", 100, 1024, 10, 49, true, false},
		{"clamped range", "bytes=10-9999", 5000, 1024, 10, 1033, true, false},
		{"open ended clamped", "bytes=100-", 5000, 1024, 100, 1123, true, false},
		{"suffix range", "bytes=-50", 100, 1024, 50, 99, true, false},
		{"suffix clamped", "bytes=-2000", 5000, 1024, 3976, 4999, true, false},
		{"past EOF", "bytes=100-120", 100, 1024, 0, 0, false, true},
		{"inverted", "bytes=50-10", 100, 1024, 0, 0, false, true},
		{"multi range rejected", "bytes=0-10, 20-30", 100, 1024, 0, 0, false, true},
		{"bad unit", "items=0-10", 100, 1024, 0, 0, false, true},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			start, end, partial, err := parseByteRange(tc.header, tc.total, tc.maxChunk)
			if tc.wantErr {
				if err == nil {
					t.Fatalf("expected error, got %d-%d", start, end)
				}
				return
			}
			if err != nil {
				t.Fatalf("unexpected error: %v", err)
			}
			if start != tc.wantStart || end != tc.wantEnd || partial != tc.wantPart {
				t.Fatalf("got (%d,%d,%v), want (%d,%d,%v)", start, end, partial, tc.wantStart, tc.wantEnd, tc.wantPart)
			}
		})
	}
}

func TestHandleUploadIntentLifecycle(t *testing.T) {
	spaceID, bookID, editionID, attemptID := uuid.New(), uuid.New(), uuid.New(), uuid.New()
	u := uploadInput()
	bodyBytes, _ := json.Marshal(u)

	t.Run("unconfigured storage fails closed with 503", func(t *testing.T) {
		h := newWithStore(&stubStore{}, nil)
		req := setPathIDs(httptest.NewRequest(http.MethodPost, "/pdf/upload-intent", bytes.NewReader(bodyBytes)), spaceID, bookID, editionID)
		req.Header.Set("Content-Type", "application/json")
		rec := httptest.NewRecorder()
		h.HandleUploadIntent(rec, req)
		if rec.Code != http.StatusServiceUnavailable {
			t.Fatalf("got %d, want 503", rec.Code)
		}
	})

	t.Run("missing attestation returns 422", func(t *testing.T) {
		bad := u
		bad.LegalAttestation = false
		raw, _ := json.Marshal(bad)
		h := newWithStore(&stubStore{}, &stubObjects{})
		req := setPathIDs(httptest.NewRequest(http.MethodPost, "/pdf/upload-intent", bytes.NewReader(raw)), spaceID, bookID, editionID)
		req.Header.Set("Content-Type", "application/json")
		rec := httptest.NewRecorder()
		h.HandleUploadIntent(rec, req)
		if rec.Code != http.StatusUnprocessableEntity {
			t.Fatalf("got %d, want 422", rec.Code)
		}
	})

	t.Run("quota limit returns 429 with Retry-After", func(t *testing.T) {
		store := &stubStore{admitErr: &admissionLimit{retryAfter: 45, message: "quota"}}
		h := newWithStore(store, &stubObjects{})
		req := setPathIDs(httptest.NewRequest(http.MethodPost, "/pdf/upload-intent", bytes.NewReader(bodyBytes)), spaceID, bookID, editionID)
		req.Header.Set("Content-Type", "application/json")
		rec := httptest.NewRecorder()
		h.HandleUploadIntent(rec, req)
		if rec.Code != http.StatusTooManyRequests || rec.Header().Get("Retry-After") != "45" {
			t.Fatalf("got %d Retry-After=%q", rec.Code, rec.Header().Get("Retry-After"))
		}
	})

	t.Run("presign failure releases attempt", func(t *testing.T) {
		store := &stubStore{admitAttempt: uploadAttempt{ID: attemptID, StorageKey: ObjectKey(spaceID, attemptID), ExpiresAt: time.Now().UTC().Add(UploadLifetime)}}
		objs := &stubObjects{presignErr: errors.New("s3 down")}
		h := newWithStore(store, objs)
		req := setPathIDs(httptest.NewRequest(http.MethodPost, "/pdf/upload-intent", bytes.NewReader(bodyBytes)), spaceID, bookID, editionID)
		req.Header.Set("Content-Type", "application/json")
		rec := httptest.NewRecorder()
		h.HandleUploadIntent(rec, req)
		if rec.Code != http.StatusServiceUnavailable || !store.failCalled || store.failMayUpload {
			t.Fatalf("got %d failCalled=%v failMayUpload=%v", rec.Code, store.failCalled, store.failMayUpload)
		}
	})

	t.Run("valid intent returns 201 with private headers", func(t *testing.T) {
		exp := time.Now().UTC().Add(UploadLifetime)
		store := &stubStore{admitAttempt: uploadAttempt{ID: attemptID, StorageKey: ObjectKey(spaceID, attemptID), ExpiresAt: exp}}
		objs := &stubObjects{presignResp: SignedRequest{URL: "https://objects.example/put", RequiredHeaders: http.Header{"If-None-Match": {"*"}}, ExpiresAt: exp}}
		h := newWithStore(store, objs)
		req := setPathIDs(httptest.NewRequest(http.MethodPost, "/pdf/upload-intent", bytes.NewReader(bodyBytes)), spaceID, bookID, editionID)
		req.Header.Set("Content-Type", "application/json")
		rec := httptest.NewRecorder()
		h.HandleUploadIntent(rec, req)
		if rec.Code != http.StatusCreated {
			t.Fatalf("got %d: %s", rec.Code, rec.Body.String())
		}
		if rec.Header().Get("Cache-Control") != "private, no-store" || rec.Header().Get("Referrer-Policy") != "no-referrer" {
			t.Fatalf("missing privacy headers: %v", rec.Header())
		}
	})
}

func TestHandleCompleteAndContentRevocation(t *testing.T) {
	spaceID, bookID, editionID, attemptID := uuid.New(), uuid.New(), uuid.New(), uuid.New()
	u := uploadInput()
	attempt := uploadAttempt{
		ID: attemptID, SpaceID: spaceID, BookID: bookID, EditionID: editionID,
		UploadedBy: "user-1", StorageKey: ObjectKey(spaceID, attemptID),
		SHA256: u.SHA256, ByteSize: u.ByteSize, OriginalFilename: u.OriginalFilename,
	}

	t.Run("complete rejects invalid uploaded object and queues cleanup", func(t *testing.T) {
		store := &stubStore{pending: attempt}
		objs := &stubObjects{verifyErr: ErrInvalidObject}
		h := newWithStore(store, objs)
		body := `{"attempt_id":"` + attemptID.String() + `","page_count":12,"printed_page_offset":0}`
		req := setPathIDs(httptest.NewRequest(http.MethodPost, "/pdf/complete", strings.NewReader(body)), spaceID, bookID, editionID)
		req.Header.Set("Content-Type", "application/json")
		rec := httptest.NewRecorder()
		h.HandleComplete(rec, req)
		if rec.Code != http.StatusUnprocessableEntity || !store.failCalled || !store.failMayUpload || store.commitCalled {
			t.Fatalf("got %d fail=%v mayUpload=%v commit=%v", rec.Code, store.failCalled, store.failMayUpload, store.commitCalled)
		}
	})

	t.Run("batch conflict preserves existing file and queues the attempted upload for cleanup", func(t *testing.T) {
		store := &stubStore{pending: attempt, commitErr: httpx.Stale(1)}
		h := newWithStore(store, &stubObjects{verifyETag: "verified"})
		body := `{"attempt_id":"` + attemptID.String() + `","page_count":12,"printed_page_offset":0,"only_if_empty":true}`
		req := setPathIDs(httptest.NewRequest(http.MethodPost, "/pdf/complete", strings.NewReader(body)), spaceID, bookID, editionID)
		req.Header.Set("Content-Type", "application/json")
		rec := httptest.NewRecorder()
		h.HandleComplete(rec, req)
		if rec.Code != http.StatusConflict || !store.pending.OnlyIfEmpty || !store.failCalled || !store.failMayUpload {
			t.Fatalf("got %d, pending=%v, cleanup=%v", rec.Code, store.pending.OnlyIfEmpty, store.failCalled)
		}
	})

	t.Run("complete verifies object then commits", func(t *testing.T) {
		store := &stubStore{
			pending: attempt,
			commitPDF: EditionPDF{
				ID: uuid.New(), EditionID: editionID, OriginalFilename: u.OriginalFilename,
				ByteSize: u.ByteSize, PageCount: 12, SHA256: u.SHA256, UploadedBy: "user-1",
				MaxChunkBytes: MaxDeliveryChunkBytes,
			},
		}
		objs := &stubObjects{verifyETag: `"etag-1"`}
		h := newWithStore(store, objs)
		body := `{"attempt_id":"` + attemptID.String() + `","page_count":12,"printed_page_offset":2}`
		req := setPathIDs(httptest.NewRequest(http.MethodPost, "/pdf/complete", strings.NewReader(body)), spaceID, bookID, editionID)
		req.Header.Set("Content-Type", "application/json")
		rec := httptest.NewRecorder()
		h.HandleComplete(rec, req)
		if rec.Code != http.StatusOK || !objs.verifyCalled || !store.commitCalled {
			t.Fatalf("got %d verify=%v commit=%v", rec.Code, objs.verifyCalled, store.commitCalled)
		}
	})

	t.Run("content enforces immediate revocation, pdf_id pinning, and bounded ranges", func(t *testing.T) {
		payload := []byte("%PDF-1.7 hello world")
		pdfID := uuid.New()
		store := &stubStore{
			livePDF: storedPDF{
				EditionPDF:  EditionPDF{ID: pdfID, EditionID: editionID, ByteSize: int64(len(payload))},
				StorageKey:  ObjectKey(spaceID, attemptID),
				StorageETag: `"etag-1"`,
			},
		}
		objs := &stubObjects{rangeData: payload}
		h := newWithStore(store, objs)

		// Active member with matching pdf_id gets 206 Partial Content + X-Shelf-Pdf-Id.
		req := setPathIDs(httptest.NewRequest(http.MethodGet, "/pdf/content?pdf_id="+pdfID.String(), nil), spaceID, bookID, editionID)
		req.Header.Set("Range", "bytes=0-7")
		rec := httptest.NewRecorder()
		h.HandleContent(rec, req)
		if rec.Code != http.StatusPartialContent || rec.Body.String() != "%PDF-1.7" {
			t.Fatalf("got %d body=%q", rec.Code, rec.Body.String())
		}
		if rec.Header().Get("Content-Range") != "bytes 0-7/20" ||
			rec.Header().Get("Cache-Control") != "private, no-store" ||
			rec.Header().Get("X-Shelf-Pdf-Id") != pdfID.String() {
			t.Fatalf("unexpected headers: %v", rec.Header())
		}

		// Simulate mid-read PDF replacement: live PDF ID changes -> fail closed with 409 without hitting storage.
		store.livePDF.ID = uuid.New()
		reqReplaced := setPathIDs(httptest.NewRequest(http.MethodGet, "/pdf/content?pdf_id="+pdfID.String(), nil), spaceID, bookID, editionID)
		reqReplaced.Header.Set("Range", "bytes=8-19")
		recReplaced := httptest.NewRecorder()
		h.HandleContent(recReplaced, reqReplaced)
		if recReplaced.Code != http.StatusConflict || objs.rangeCalls != 1 {
			t.Fatalf("replaced PDF got %d with rangeCalls=%d, want 409 and 1", recReplaced.Code, objs.rangeCalls)
		}

		// Invalid pdf_id query param -> 400 malformed without hitting storage.
		reqBadID := setPathIDs(httptest.NewRequest(http.MethodGet, "/pdf/content?pdf_id=not-a-uuid", nil), spaceID, bookID, editionID)
		recBadID := httptest.NewRecorder()
		h.HandleContent(recBadID, reqBadID)
		if recBadID.Code != http.StatusBadRequest || objs.rangeCalls != 1 {
			t.Fatalf("invalid pdf_id got %d with rangeCalls=%d, want 400 and 1", recBadID.Code, objs.rangeCalls)
		}

		// Simulate immediate membership revocation before next Range request.
		store.liveErr = httpx.Unavailable
		req2 := setPathIDs(httptest.NewRequest(http.MethodGet, "/pdf/content?pdf_id="+store.livePDF.ID.String(), nil), spaceID, bookID, editionID)
		req2.Header.Set("Range", "bytes=8-19")
		rec2 := httptest.NewRecorder()
		h.HandleContent(rec2, req2)
		if rec2.Code != http.StatusNotFound || objs.rangeCalls != 1 {
			t.Fatalf("revoked member got %d with rangeCalls=%d", rec2.Code, objs.rangeCalls)
		}
	})

	t.Run("delete enforces permission error", func(t *testing.T) {
		store := &stubStore{retireErr: httpx.Forbidden}
		h := newWithStore(store, &stubObjects{})
		req := setPathIDs(httptest.NewRequest(http.MethodDelete, "/pdf", nil), spaceID, bookID, editionID)
		rec := httptest.NewRecorder()
		h.HandleDelete(rec, req)
		if rec.Code != http.StatusForbidden {
			t.Fatalf("got %d, want 403", rec.Code)
		}

		store.retireErr = nil
		rec2 := httptest.NewRecorder()
		h.HandleDelete(rec2, req)
		if rec2.Code != http.StatusNoContent {
			t.Fatalf("got %d, want 204", rec2.Code)
		}
	})
}

func TestAnnotationsValidationAndHandlers(t *testing.T) {
	pdfID := uuid.New()
	validInput := func() PutAnnotationsInput {
		return PutAnnotationsInput{
			PDFID:   pdfID.String(),
			Version: "0",
			Bookmarks: []AnnotationBookmark{
				{Page: 3, Label: "Key theorem"},
				{Page: 1, Label: "Start"},
			},
			Pages: map[string][]AnnotationStroke{
				"2": {
					{
						ID:      "stroke-1",
						Tool:    "highlighter",
						Color:   "#FDE047",
						Width:   0.025,
						Opacity: 0.4,
						Points:  [][2]float64{{0.1, 0.2}, {0.5, 0.25}},
					},
				},
			},
		}
	}

	norm, err := validInput().validate(10)
	if err != nil {
		t.Fatalf("valid annotations rejected: %v", err)
	}
	if len(norm.Bookmarks) != 2 || norm.Bookmarks[0].Page != 1 || norm.Bookmarks[1].Page != 3 {
		t.Fatalf("expected bookmarks sorted by page, got %+v", norm.Bookmarks)
	}
	if norm.Pages["2"][0].Color != "#fde047" {
		t.Fatalf("expected lowercase hex color, got %q", norm.Pages["2"][0].Color)
	}

	t.Run("stored page JSON matches normalized strokes and omits deletions", func(t *testing.T) {
		in := validInput()
		in.Partial = true
		in.Pages["1"] = nil
		stroke := in.Pages["2"][0]
		stroke.ID = "  pencil  "
		stroke.Tool = "pencil"
		stroke.Note = "Quote \"a\"\n<&> β"
		in.Pages["10"] = []AnnotationStroke{stroke}
		for _, pages := range []map[string][]AnnotationStroke{in.Pages, {"1": {}}, nil} {
			in.Pages = pages
			norm, err := in.validate(10)
			if err != nil {
				t.Fatal(err)
			}
			var stored map[string][]AnnotationStroke
			if err := json.Unmarshal([]byte(norm.PagesJSON), &stored); err != nil {
				t.Fatal(err)
			}
			if _, deleted := stored["1"]; deleted || !reflect.DeepEqual(stored, norm.Pages) {
				t.Fatalf("unexpected storage payload %s", norm.PagesJSON)
			}
		}
	})

	t.Run("editable notes and highlight groups survive a partial save", func(t *testing.T) {
		in := validInput()
		in.Partial = true
		in.Pages["2"][0].Group = "line-group"
		note := in.Pages["2"][0]
		note.ID, note.Tool, note.Group = "note-1", "pencil", ""
		note.Note = "α\n" + strings.Repeat("β", MaxAnnotationNoteLen-2)
		in.Pages["2"] = append(in.Pages["2"], note)
		out, err := in.validate(10)
		if err != nil || out.Pages["2"][0].Group != "line-group" || out.Pages["2"][1].Note != note.Note {
			t.Fatalf("lost note or highlight metadata: %+v, %v", out.Pages, err)
		}
	})
	for _, text := range []string{" \t", "a\x00b", strings.Repeat("α", MaxAnnotationNoteLen+1)} {
		in := validInput()
		in.Pages["2"][0].Tool = "pen"
		in.Pages["2"][0].Note = text
		if _, err := in.validate(10); err == nil {
			t.Fatalf("accepted invalid note %q", text)
		}
	}

	t.Run("private text labels", func(t *testing.T) {
		labelInput := func() PutAnnotationsInput {
			in := validInput()
			in.Partial = true
			in.Pages["2"][0] = AnnotationStroke{
				ID: "label", Tool: "pen", Color: "#234567", Note: "أهلا\n世界",
				Label: &AnnotationLabel{Font: "serif", Align: "right"},
				Width: 0.022, Opacity: 0.1, Points: [][2]float64{{0.2, 0.8}, {0.2, 0.8}},
			}
			return in
		}
		in := labelInput()
		in.Pages["2"][0].Label.Font = "hand"
		out, err := in.validate(10)
		if err != nil {
			t.Fatal(err)
		}
		got, want := out.Pages["2"][0], in.Pages["2"][0]
		if got.Label == nil || *got.Label != *want.Label || got.Note != want.Note || got.Width != want.Width || got.Opacity != want.Opacity {
			t.Fatalf("lost label metadata: %+v", got)
		}

		for name, mutate := range map[string]func(*AnnotationStroke){
			"missing text":      func(s *AnnotationStroke) { s.Note = "" },
			"wrong tool":        func(s *AnnotationStroke) { s.Tool = "pencil" },
			"unknown font":      func(s *AnnotationStroke) { s.Label.Font = "custom" },
			"missing alignment": func(s *AnnotationStroke) { s.Label.Align = "" },
			"unsupported size":  func(s *AnnotationStroke) { s.Width = 0.027 },
			"low opacity":       func(s *AnnotationStroke) { s.Opacity = 0.09 },
			"unequal anchors":   func(s *AnnotationStroke) { s.Points[1][0] = 0.4 },
		} {
			in := labelInput()
			mutate(&in.Pages["2"][0])
			if _, err := in.validate(10); err == nil {
				t.Errorf("accepted label with %s", name)
			}
		}
	})

	t.Run("dense handwriting has actionable limits", func(t *testing.T) {
		in := validInput()
		in.Pages["2"] = make([]AnnotationStroke, MaxStrokesPerPage+1)
		_, err := in.validate(10)
		var apiErr *httpx.Error
		if !errors.As(err, &apiErr) || apiErr.Status != 422 || !strings.Contains(apiErr.Message, "Page 2 exceeds 3000 strokes") {
			t.Fatalf("missing page and stroke budget: %v", err)
		}
		if err := checkInkBudget(MaxAnnotatedPages, MaxTotalStrokesPerPDF, MaxAnnotationStorageBytes); err != nil {
			t.Fatal(err)
		}
		err = checkInkBudget(30, 300, MaxAnnotationStorageBytes+1)
		if !errors.As(err, &apiErr) || apiErr.Status != 422 || !strings.Contains(apiErr.Message, "24 MiB") {
			t.Fatalf("missing document budget: %v", err)
		}
	})

	t.Run("stroke point budget boundary", func(t *testing.T) {
		in := validInput()
		in.Pages["2"][0].Points = make([][2]float64, MaxPointsPerStroke)
		if _, err := in.validate(10); err != nil {
			t.Fatalf("500-point stroke rejected: %v", err)
		}
		in.Pages["2"][0].Points = append(in.Pages["2"][0].Points, [2]float64{1, 1})
		_, err := in.validate(10)
		var apiErr *httpx.Error
		if !errors.As(err, &apiErr) || apiErr.Status != 422 || !strings.Contains(apiErr.Message, "500-point") {
			t.Fatalf("expected actionable 422 for overlong stroke, got %v", err)
		}
	})

	for name, mutate := range map[string]func(*PutAnnotationsInput){
		"bad pdf_id":            func(in *PutAnnotationsInput) { in.PDFID = "not-a-uuid" },
		"bad version":           func(in *PutAnnotationsInput) { in.Version = "-1" },
		"bookmark page OOB":     func(in *PutAnnotationsInput) { in.Bookmarks[0].Page = 11 },
		"dup bookmark page":     func(in *PutAnnotationsInput) { in.Bookmarks[1].Page = 3 },
		"bad page key":          func(in *PutAnnotationsInput) { in.Pages["02"] = in.Pages["2"] },
		"page key OOB":          func(in *PutAnnotationsInput) { in.Pages["11"] = in.Pages["2"] },
		"invalid tool":          func(in *PutAnnotationsInput) { in.Pages["2"][0].Tool = "spray" },
		"highlighter with note": func(in *PutAnnotationsInput) { in.Pages["2"][0].Note = "note" },
		"group too long":        func(in *PutAnnotationsInput) { in.Pages["2"][0].Group = strings.Repeat("x", 65) },
		"group newline":         func(in *PutAnnotationsInput) { in.Pages["2"][0].Group = "a\nb" },
		"group on pen": func(in *PutAnnotationsInput) {
			in.Pages["2"][0].Tool = "pen"
			in.Pages["2"][0].Group = "line-group"
		},
		"invalid color":   func(in *PutAnnotationsInput) { in.Pages["2"][0].Color = "yellow" },
		"width too large": func(in *PutAnnotationsInput) { in.Pages["2"][0].Width = 0.5 },
		"opacity too low": func(in *PutAnnotationsInput) { in.Pages["2"][0].Opacity = 0.01 },
		"too few points":  func(in *PutAnnotationsInput) { in.Pages["2"][0].Points = [][2]float64{{0.1, 0.1}} },
		"point OOB":       func(in *PutAnnotationsInput) { in.Pages["2"][0].Points = [][2]float64{{0.1, 0.1}, {1.2, 0.5}} },
	} {
		t.Run(name, func(t *testing.T) {
			in := validInput()
			mutate(&in)
			if _, err := in.validate(10); err == nil {
				t.Fatalf("accepted invalid annotations case %q", name)
			}
		})
	}

	spaceID, bookID, editionID := uuid.New(), uuid.New(), uuid.New()
	store := &stubStore{
		annotations: PDFAnnotations{
			PDFID:     pdfID,
			Version:   "0",
			Bookmarks: []AnnotationBookmark{},
			Pages:     map[string][]AnnotationStroke{},
		},
		savedAnnotations: PDFAnnotations{
			PDFID:     pdfID,
			Version:   "1",
			Bookmarks: []AnnotationBookmark{{Page: 1}},
			Pages:     map[string][]AnnotationStroke{},
		},
	}
	h := newWithStore(store, nil)

	// GET annotations sets privacy headers and rejects malformed pdf_id.
	reqBad := setPathIDs(httptest.NewRequest(http.MethodGet, "/pdf/annotations?pdf_id=bad", nil), spaceID, bookID, editionID)
	recBad := httptest.NewRecorder()
	h.HandleGetAnnotations(recBad, reqBad)
	if recBad.Code != http.StatusBadRequest {
		t.Fatalf("bad pdf_id got %d, want 400", recBad.Code)
	}

	reqGet := setPathIDs(httptest.NewRequest(http.MethodGet, "/pdf/annotations?pdf_id="+pdfID.String(), nil), spaceID, bookID, editionID)
	recGet := httptest.NewRecorder()
	h.HandleGetAnnotations(recGet, reqGet)
	if recGet.Code != http.StatusOK || recGet.Header().Get("Cache-Control") != "private, no-store" || recGet.Header().Get("Referrer-Policy") != "no-referrer" {
		t.Fatalf("GET annotations got %d headers=%v", recGet.Code, recGet.Header())
	}

	// PUT annotations works and returns 409 on stale version.
	raw, _ := json.Marshal(validInput())
	reqPut := setPathIDs(httptest.NewRequest(http.MethodPut, "/pdf/annotations", bytes.NewReader(raw)), spaceID, bookID, editionID)
	reqPut.Header.Set("Content-Type", "application/json")
	recPut := httptest.NewRecorder()
	h.HandlePutAnnotations(recPut, reqPut)
	if recPut.Code != http.StatusOK {
		t.Fatalf("PUT annotations got %d: %s", recPut.Code, recPut.Body.String())
	}

	store.saveAnnotationsEr = httpx.Stale(2)
	reqStale := setPathIDs(httptest.NewRequest(http.MethodPut, "/pdf/annotations", bytes.NewReader(raw)), spaceID, bookID, editionID)
	reqStale.Header.Set("Content-Type", "application/json")
	recStale := httptest.NewRecorder()
	h.HandlePutAnnotations(recStale, reqStale)
	if recStale.Code != http.StatusConflict {
		t.Fatalf("stale PUT got %d, want 409", recStale.Code)
	}
}

func TestAccessibleEmptyEditionDoesNotMasqueradeAsMissingAccess(t *testing.T) {
	for _, tc := range []struct {
		err    error
		status int
	}{
		{errNoAttachment, http.StatusNoContent},
		{httpx.Unavailable, http.StatusNotFound},
	} {
		h := newWithStore(&stubStore{liveErr: tc.err}, nil)
		req := setPathIDs(httptest.NewRequest(http.MethodGet, "/pdf", nil), uuid.New(), uuid.New(), uuid.New())
		response := httptest.NewRecorder()
		h.HandleGetMetadata(response, req)
		if response.Code != tc.status || !strings.Contains(response.Header().Get("Cache-Control"), "no-store") {
			t.Fatalf("metadata status=%d headers=%v", response.Code, response.Header())
		}
	}
}

func (s *stubStore) GetMetadata(_ context.Context, _, _, _ uuid.UUID, _ string) (storedPDF, error) {
	return s.livePDF, s.liveErr
}
func (s *stubStore) SavePosition(_ context.Context, _, _, _, _ uuid.UUID, _ string, _ int, _ *int) error {
	return nil
}
