package pdfs

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"strconv"
	"strings"
	"sync"
	"testing"

	migrations "github.com/AHMEDxHAGAG/Shelf/db"
	"github.com/AHMEDxHAGAG/Shelf/internal/auth"
	"github.com/AHMEDxHAGAG/Shelf/internal/books"
	"github.com/AHMEDxHAGAG/Shelf/internal/db"
	"github.com/AHMEDxHAGAG/Shelf/internal/httpx"
	"github.com/AHMEDxHAGAG/Shelf/internal/policy"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

type pdfTestFixture struct {
	database  *db.DB
	store     *pgStore
	spaceID   uuid.UUID
	bookID    uuid.UUID
	editionID uuid.UUID
}

func pdfIntegrationDB(t *testing.T) pdfTestFixture {
	t.Helper()
	dsn := os.Getenv("SHELF_TEST_PDFS_DATABASE_URL")
	if dsn == "" {
		t.Skip("set SHELF_TEST_PDFS_DATABASE_URL to an empty local PostgreSQL database")
	}
	config, err := pgx.ParseConfig(dsn)
	if err != nil || (!strings.HasPrefix(config.Host, "/") && config.Host != "localhost" &&
		config.Host != "127.0.0.1" && config.Host != "::1") {
		t.Fatal("PDF integration tests require a local PostgreSQL database")
	}
	for _, fallback := range config.Fallbacks {
		if fallback.Host != config.Host {
			t.Fatal("PDF integration test database fallbacks must use the same local host")
		}
	}
	database, err := db.Open(t.Context(), dsn)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(database.Close)

	var exists bool
	if err := database.QueryRow(t.Context(), "SELECT to_regnamespace('shelf') IS NOT NULL").Scan(&exists); err != nil || exists {
		t.Fatalf("PDF integration test database needs an empty schema: exists=%v, err=%v", exists, err)
	}

	execSQL := func(name string) {
		t.Helper()
		raw, err := migrations.Migrations.ReadFile("migrations/" + name)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := database.Exec(t.Context(), string(raw)); err != nil {
			t.Fatalf("exec %s: %v", name, err)
		}
	}

	versions := []string{
		"0001_shelf",
		"0002_cover_attempts",
		"0003_reader_portfolio",
		"0004_reading_page",
		"0005_profile_identity",
		"0006_indexes_and_handle_fix",
		"0007_edition_pdfs",
		"0008_reading_status",
		"0009_page_tracking",
		"0010_pdf_annotations",
		"0014_activity",
		"0018_live_library_presence",
		"0029_pdf_positions",
		"0030_space_drive", "0034_single_owner",
		"0037_space_roles_and_moderation",
	}
	for _, version := range versions {
		execSQL(version + ".up.sql")
	}
	t.Cleanup(func() {
		for i := len(versions) - 1; i >= 0; i-- {
			downScript, err := migrations.Migrations.ReadFile("migrations/" + versions[i] + ".down.sql")
			if err == nil {
				_, _ = database.Exec(context.Background(), string(downScript))
			}
		}
	})

	// Rehearse 0010 and 0007 down -> up on the live database before seeding rows.
	execSQL("0037_space_roles_and_moderation.down.sql")
	execSQL("0034_single_owner.down.sql")
	execSQL("0030_space_drive.down.sql")
	execSQL("0029_pdf_positions.down.sql")
	execSQL("0010_pdf_annotations.down.sql")
	execSQL("0007_edition_pdfs.down.sql")
	execSQL("0007_edition_pdfs.up.sql")
	execSQL("0010_pdf_annotations.up.sql")
	execSQL("0029_pdf_positions.up.sql")
	execSQL("0030_space_drive.up.sql")
	execSQL("0034_single_owner.up.sql")
	execSQL("0037_space_roles_and_moderation.up.sql")

	spaceID := uuid.New()
	bookID := uuid.New()
	editionID := uuid.New()
	if err := database.Transaction(t.Context(), pgx.TxOptions{}, func(ctx context.Context, tx pgx.Tx) error {
		for _, id := range []string{"owner", "reader", "outsider", "late_reader"} {
			if _, err := tx.Exec(ctx, "INSERT INTO shelf.profiles(id,display_name) VALUES ($1,$1)", id); err != nil {
				return err
			}
		}
		if _, err := tx.Exec(ctx, "INSERT INTO shelf.spaces(id,name,owner_witness) VALUES ($1,'PDF Space','owner')", spaceID); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `INSERT INTO shelf.members(space_id,user_id,is_owner,can_add_books,can_edit_books,can_delete_books,can_invite,can_track_progress)
			VALUES ($1,'owner',true,true,true,true,true,true),
			       ($1,'reader',false,false,false,false,false,true)`, spaceID); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `INSERT INTO shelf.books(id,space_id,title,author,norm_title,norm_author,created_by)
			VALUES ($1,$2,'Dune','Frank Herbert','dune','frank herbert','owner')`, bookID, spaceID); err != nil {
			return err
		}
		_, err := tx.Exec(ctx, `INSERT INTO shelf.editions(id,space_id,book_id,label,toc_source)
			VALUES ($1,$2,$3,'Hardcover','manual')`, editionID, spaceID, bookID)
		return err
	}); err != nil {
		t.Fatal(err)
	}

	return pdfTestFixture{
		database:  database,
		store:     &pgStore{database: database},
		spaceID:   spaceID,
		bookID:    bookID,
		editionID: editionID,
	}
}

func makeTestUploadInput(name string, size int64) UploadInput {
	digest := sha256.Sum256([]byte(name))
	return UploadInput{
		OriginalFilename: name,
		ByteSize:         size,
		SHA256:           hex.EncodeToString(digest[:]),
		LegalAttestation: true,
	}
}

func TestPostgresPDFLifecycleRevocationReplacementAndCleanup(t *testing.T) {
	f := pdfIntegrationDB(t)
	ctx := t.Context()

	if _, err := f.store.GetLivePDF(ctx, f.spaceID, f.bookID, f.editionID, "reader"); !errors.Is(err, errNoAttachment) {
		t.Fatalf("empty edition: %v", err)
	}
	if _, err := f.store.GetLivePDF(ctx, f.spaceID, f.bookID, uuid.New(), "reader"); !errors.Is(err, httpx.Unavailable) || errors.Is(err, errNoAttachment) {
		t.Fatalf("missing edition: %v", err)
	}
	input1 := makeTestUploadInput("first.pdf", 2<<20)

	// Permission enforcement on admission.
	if _, err := f.store.AdmitUpload(ctx, f.spaceID, f.bookID, f.editionID, "reader", input1); !errors.Is(err, httpx.Forbidden) {
		t.Fatalf("reader admit err = %v, want Forbidden", err)
	}
	if _, err := f.store.AdmitUpload(ctx, f.spaceID, f.bookID, f.editionID, "outsider", input1); !errors.Is(err, httpx.Unavailable) {
		t.Fatalf("outsider admit err = %v, want Unavailable", err)
	}

	// Owner admits, loads pending attempt, and commits PDF 1.
	a1, err := f.store.AdmitUpload(ctx, f.spaceID, f.bookID, f.editionID, "owner", input1)
	if err != nil {
		t.Fatalf("owner admit 1: %v", err)
	}
	if _, err := f.store.LoadPendingAttempt(ctx, f.spaceID, f.bookID, f.editionID, a1.ID, "reader"); !errors.Is(err, httpx.Forbidden) {
		t.Fatalf("reader load pending err = %v, want Forbidden", err)
	}
	loaded1, err := f.store.LoadPendingAttempt(ctx, f.spaceID, f.bookID, f.editionID, a1.ID, "owner")
	if err != nil || loaded1.ID != a1.ID {
		t.Fatalf("owner load pending = %v, %v", loaded1.ID, err)
	}
	pdf1, err := f.store.CommitUpload(ctx, loaded1, `"etag-1"`, 120, 0)
	if err != nil {
		t.Fatalf("commit 1: %v", err)
	}

	// Membership begins after the upload. The same PDF is immediately readable.
	if _, err := f.database.Exec(ctx, `INSERT INTO shelf.members
		(space_id,user_id,is_owner,can_add_books,can_edit_books,can_delete_books,can_invite,can_track_progress)
		VALUES ($1,'late_reader',false,false,false,false,false,true)`, f.spaceID); err != nil {
		t.Fatal(err)
	}
	late, err := f.store.GetLivePDF(ctx, f.spaceID, f.bookID, f.editionID, "late_reader")
	if err != nil || late.ID != pdf1.ID || late.StorageKey == "" {
		t.Fatalf("late member access = %v, %v", late.ID, err)
	}

	// Active member reads live PDF; outsider is blocked.
	liveReader, err := f.store.GetLivePDF(ctx, f.spaceID, f.bookID, f.editionID, "reader")
	if err != nil || liveReader.ID != pdf1.ID {
		t.Fatalf("reader GetLivePDF = %v, %v", liveReader.ID, err)
	}
	if _, err := f.store.GetLivePDF(ctx, f.spaceID, f.bookID, f.editionID, "outsider"); !errors.Is(err, httpx.Unavailable) {
		t.Fatalf("outsider GetLivePDF err = %v, want Unavailable", err)
	}

	// Immediate membership revocation: setting left_at blocks the very next GetLivePDF.
	if _, err := f.database.Exec(ctx, `UPDATE shelf.members SET left_at = now() WHERE space_id=$1 AND user_id='reader'`, f.spaceID); err != nil {
		t.Fatal(err)
	}
	if _, err := f.store.GetLivePDF(ctx, f.spaceID, f.bookID, f.editionID, "reader"); !errors.Is(err, httpx.Unavailable) {
		t.Fatalf("revoked member GetLivePDF err = %v, want Unavailable", err)
	}

	// Rejoin reader to verify delete permission enforcement later.
	if _, err := f.database.Exec(ctx, `UPDATE shelf.members SET left_at = NULL WHERE space_id=$1 AND user_id='reader'`, f.spaceID); err != nil {
		t.Fatal(err)
	}

	// Replace with PDF 2: verify new EditionPDF.ID, retiring trigger -> cleanup_needed,
	// and single-ledger physical byte accounting (no double-counting of retiring PDF 1).
	input2 := makeTestUploadInput("second.pdf", 3<<20)
	a2, err := f.store.AdmitUpload(ctx, f.spaceID, f.bookID, f.editionID, "owner", input2)
	if err != nil {
		t.Fatalf("owner admit 2: %v", err)
	}
	var conflict *httpx.Error
	batch := a2
	batch.OnlyIfEmpty = true
	if _, err := f.store.CommitUpload(ctx, batch, "batch", 240, 2); !errors.As(err, &conflict) || conflict.Code != "stale_version" {
		t.Fatalf("batch must not replace a live PDF, got %v", err)
	}
	live, err := f.store.GetLivePDF(ctx, f.spaceID, f.bookID, f.editionID, "owner")
	if err != nil || live.ID != pdf1.ID {
		t.Fatalf("batch changed original PDF: %v, %v", live.ID, err)
	}
	pdf2, err := f.store.CommitUpload(ctx, a2, `"etag-2"`, 240, 2)
	if err != nil {
		t.Fatalf("commit 2: %v", err)
	}
	if pdf2.ID == pdf1.ID {
		t.Fatal("replacement must mint a new EditionPDF.ID")
	}

	var a1State string
	var reservedBytes int64
	if err := f.database.QueryRow(ctx, `SELECT state FROM shelf.pdf_upload_attempts WHERE id=$1`, a1.ID).Scan(&a1State); err != nil || a1State != "cleanup_needed" {
		t.Fatalf("replaced attempt state = %q, err = %v; want cleanup_needed", a1State, err)
	}
	if err := f.database.QueryRow(ctx, `SELECT coalesce(sum(byte_size),0) FROM shelf.pdf_upload_attempts
		WHERE space_id=$1 AND state IN ('pending','committed','cleanup_needed')`, f.spaceID).Scan(&reservedBytes); err != nil {
		t.Fatal(err)
	}
	if reservedBytes != input1.ByteSize+input2.ByteSize {
		t.Fatalf("single-ledger reserved bytes = %d, want %d", reservedBytes, input1.ByteSize+input2.ByteSize)
	}

	// Cleanup sweep 1 (within grace period): deletes object key, keeps cleanup_needed.
	deletedKeys := make(map[string]int)
	deleteFn := func(_ context.Context, key string) error {
		deletedKeys[key]++
		return nil
	}
	cleaned, err := CleanExpired(ctx, f.database, deleteFn)
	if err != nil || cleaned != 0 || deletedKeys[a1.StorageKey] != 1 {
		t.Fatalf("grace sweep: cleaned=%d calls=%v err=%v", cleaned, deletedKeys, err)
	}

	// Move a1.expires_at past CleanupGrace; sweep 2 settles a1 to cleaned and removes retiring row.
	if _, err := f.database.Exec(ctx, `UPDATE shelf.pdf_upload_attempts
		SET created_at = now() - interval '30 minutes', expires_at = now() - interval '20 minutes'
		WHERE id = $1`, a1.ID); err != nil {
		t.Fatal(err)
	}
	cleaned, err = CleanExpired(ctx, f.database, deleteFn)
	if err != nil || cleaned != 1 || deletedKeys[a1.StorageKey] != 2 || deletedKeys[a2.StorageKey] != 0 {
		t.Fatalf("post-grace sweep: cleaned=%d calls=%v err=%v", cleaned, deletedKeys, err)
	}
	if err := f.database.QueryRow(ctx, `SELECT state FROM shelf.pdf_upload_attempts WHERE id=$1`, a1.ID).Scan(&a1State); err != nil || a1State != "cleaned" {
		t.Fatalf("settled attempt state = %q, err = %v; want cleaned", a1State, err)
	}

	// Reader cannot delete owner's PDF; owner can retire it immediately.
	if err := f.store.RetirePDF(ctx, f.spaceID, f.bookID, f.editionID, "reader"); !errors.Is(err, httpx.Forbidden) {
		t.Fatalf("reader RetirePDF err = %v, want Forbidden", err)
	}
	if err := f.store.RetirePDF(ctx, f.spaceID, f.bookID, f.editionID, "owner"); err != nil {
		t.Fatalf("owner RetirePDF: %v", err)
	}
	if _, err := f.store.GetLivePDF(ctx, f.spaceID, f.bookID, f.editionID, "owner"); !errors.Is(err, httpx.Unavailable) {
		t.Fatalf("GetLivePDF after retire err = %v, want Unavailable", err)
	}
}

func TestPostgresConcurrentAdmissionRespectsPhysicalQuota(t *testing.T) {
	f := pdfIntegrationDB(t)
	ctx := t.Context()

	// Seed 9 committed 50 MiB attempts (450 MiB) + 1 retiring 10 MiB attempt (460 MiB total),
	// leaving 40 MiB headroom below MaxSpacePDFBytes (500 MiB).
	for i := range 9 {
		id := uuid.New()
		key := ObjectKey(f.spaceID, id)
		digest := sha256.Sum256([]byte(key))
		if _, err := f.database.Exec(ctx, `INSERT INTO shelf.pdf_upload_attempts
			(id, space_id, book_id, edition_id, uploaded_by, storage_key, sha256, byte_size,
			 original_filename, legal_attested_at, created_at, expires_at, state, finished_at)
			VALUES ($1,$2,$3,$4,'owner',$5,$6,$7,$8,now()-interval '10 minutes',
			        now()-interval '10 minutes',now()-interval '5 minutes','committed',now()-interval '9 minutes')`,
			id, f.spaceID, f.bookID, f.editionID, key, hex.EncodeToString(digest[:]),
			int64(50<<20), "seed-"+string(rune('a'+i))+".pdf"); err != nil {
			t.Fatal(err)
		}
	}
	retiringID := uuid.New()
	retiringKey := ObjectKey(f.spaceID, retiringID)
	retiringDigest := sha256.Sum256([]byte(retiringKey))
	if _, err := f.database.Exec(ctx, `INSERT INTO shelf.pdf_upload_attempts
		(id, space_id, book_id, edition_id, uploaded_by, storage_key, sha256, byte_size,
		 original_filename, legal_attested_at, created_at, expires_at, state, finished_at)
		VALUES ($1,$2,$3,$4,'owner',$5,$6,$7,'retiring.pdf',now()-interval '10 minutes',
		        now()-interval '10 minutes',now()-interval '5 minutes','cleanup_needed',now()-interval '9 minutes')`,
		retiringID, f.spaceID, f.bookID, f.editionID, retiringKey, hex.EncodeToString(retiringDigest[:]),
		int64(10<<20)); err != nil {
		t.Fatal(err)
	}

	// Fire 4 concurrent 30 MiB admissions: only ONE can fit in the remaining 40 MiB headroom.
	var wg sync.WaitGroup
	var mu sync.Mutex
	admitted := 0
	limited := 0
	for i := range 4 {
		wg.Go(func() {
			in := makeTestUploadInput("concurrent-"+string(rune('0'+i))+".pdf", 30<<20)
			_, err := f.store.AdmitUpload(ctx, f.spaceID, f.bookID, f.editionID, "owner", in)
			mu.Lock()
			defer mu.Unlock()
			if err == nil {
				admitted++
			} else if _, ok := isAdmissionLimit(err); ok {
				limited++
			} else {
				t.Errorf("unexpected error: %v", err)
			}
		})
	}
	wg.Wait()

	if admitted != 1 || limited != 3 {
		t.Fatalf("concurrent admissions: admitted=%d limited=%d, want 1 and 3", admitted, limited)
	}
}

type staticVerifier struct{}

func (staticVerifier) Verify(_ context.Context, token string) (string, error) {
	if token == "" {
		return "", httpx.Unauthenticated
	}
	return token, nil
}

func TestPostgresPersonalAnnotationsIsolationAndVersioning(t *testing.T) {
	f := pdfIntegrationDB(t)
	ctx := t.Context()

	// Commit a live PDF on the edition.
	in := makeTestUploadInput("annotated.pdf", 1<<20)
	attempt, err := f.store.AdmitUpload(ctx, f.spaceID, f.bookID, f.editionID, "owner", in)
	if err != nil {
		t.Fatalf("admit: %v", err)
	}
	pdf1, err := f.store.CommitUpload(ctx, attempt, `"etag-ann-1"`, 40, 0)
	if err != nil {
		t.Fatalf("commit: %v", err)
	}

	mux := http.NewServeMux()
	router := policy.Router{Mux: mux, DB: f.database, Subject: auth.Subject}
	Register(router, New(f.database, nil))
	handler := auth.Authenticate(staticVerifier{}, mux)

	annPath := "/api/v1/spaces/" + f.spaceID.String() + "/books/" + f.bookID.String() + "/editions/" + f.editionID.String() + "/pdf/annotations"
	doReq := func(method, target, sub string, body any) *httptest.ResponseRecorder {
		var rdr *bytes.Reader
		if body != nil {
			raw, _ := json.Marshal(body)
			rdr = bytes.NewReader(raw)
		} else {
			rdr = bytes.NewReader(nil)
		}
		req := httptest.NewRequest(method, target, rdr)
		req.Header.Set("Authorization", "Bearer "+sub)
		if body != nil {
			req.Header.Set("Content-Type", "application/json")
		}
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		return rec
	}

	pdfPath := strings.TrimSuffix(annPath, "/annotations")
	save := func(user string, page int, want int) {
		t.Helper()
		rec := doReq(http.MethodPut, pdfPath+"/position", user, map[string]any{"pdf_id": pdf1.ID, "page": page})
		if rec.Code != want {
			t.Fatalf("position %s %d: got %d, want %d: %s", user, page, rec.Code, want, rec.Body.String())
		}
	}
	save("owner", 19, 204)
	save("reader", 34, 204)
	save("reader", 3, 204)
	save("reader", 41, 422)
	save("reader", 0, 422)
	save("outsider", 2, 404)
	checkPositions := func(expected map[string]int) {
		t.Helper()
		rec := doReq(http.MethodGet, pdfPath, "owner", nil)
		var metadata EditionPDF
		if rec.Code != 200 || json.Unmarshal(rec.Body.Bytes(), &metadata) != nil || len(metadata.Positions) != len(expected) {
			t.Fatalf("metadata: %d %s", rec.Code, rec.Body.String())
		}
		for _, pos := range metadata.Positions {
			if expected[pos.UserID] != pos.Page {
				t.Fatalf("unexpected position %+v", pos)
			}
		}
	}
	checkPositions(map[string]int{"owner": 19, "reader": 3})

	// Replays are idempotent and never roll another device back.
	for _, item := range []struct{ prior, target, code int }{{19, 20, 204}, {19, 20, 204}, {19, 8, 409}, {0, 8, 409}, {20, 19, 204}} {
		rec := doReq(http.MethodPut, pdfPath+"/position", "owner", map[string]any{"pdf_id": pdf1.ID, "page": item.target, "previous_page": item.prior})
		if rec.Code != item.code {
			t.Fatalf("replay %+v: %d %s", item, rec.Code, rec.Body.String())
		}
	}
	checkPositions(map[string]int{"owner": 19, "reader": 3})

	// Owner initially gets empty annotations at version "0".
	rec := doReq(http.MethodGet, annPath+"?pdf_id="+pdf1.ID.String(), "owner", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("owner initial GET got %d: %s", rec.Code, rec.Body.String())
	}
	var got PDFAnnotations
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	if got.Version != "0" || len(got.Bookmarks) != 0 || len(got.Pages) != 0 || got.PDFID != pdf1.ID {
		t.Fatalf("unexpected initial annotations: %+v", got)
	}

	// Owner saves a personal bookmark and highlighter stroke -> version "1".
	ownerSave := PutAnnotationsInput{
		PDFID:   pdf1.ID.String(),
		Version: "0",
		Bookmarks: []AnnotationBookmark{
			{Page: 5, Label: "Owner private note"},
		},
		Pages: map[string][]AnnotationStroke{
			"5": {
				{
					ID:      "own-1",
					Tool:    "highlighter",
					Color:   "#fde047",
					Width:   0.03,
					Opacity: 0.35,
					Points:  [][2]float64{{0.1, 0.2}, {0.6, 0.2}},
				},
			},
		},
	}
	rec = doReq(http.MethodPut, annPath, "owner", ownerSave)
	if rec.Code != http.StatusOK {
		t.Fatalf("owner PUT v0 got %d: %s", rec.Code, rec.Body.String())
	}
	var savedOwner PDFAnnotations
	if err := json.Unmarshal(rec.Body.Bytes(), &savedOwner); err != nil {
		t.Fatal(err)
	}
	if savedOwner.Version != "1" || len(savedOwner.Bookmarks) != 1 || len(savedOwner.Pages["5"]) != 1 {
		t.Fatalf("unexpected saved owner annotations: %+v", savedOwner)
	}

	// Stale version conflict: re-submitting version "0" fails with 409 stale_version.
	rec = doReq(http.MethodPut, annPath, "owner", ownerSave)
	if rec.Code != http.StatusConflict {
		t.Fatalf("stale PUT got %d, want 409: %s", rec.Code, rec.Body.String())
	}

	// Cross-member privacy isolation: another active member ("reader") sees EMPTY
	// annotations, never owner's marks, and writes their own independent row.
	rec = doReq(http.MethodGet, annPath, "reader", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("reader GET got %d: %s", rec.Code, rec.Body.String())
	}
	var readerGot PDFAnnotations
	if err := json.Unmarshal(rec.Body.Bytes(), &readerGot); err != nil {
		t.Fatal(err)
	}
	if readerGot.Version != "0" || len(readerGot.Bookmarks) != 0 || len(readerGot.Pages) != 0 {
		t.Fatalf("cross-member leak! reader saw %+v", readerGot)
	}

	readerSave := PutAnnotationsInput{
		PDFID:   pdf1.ID.String(),
		Version: "0",
		Bookmarks: []AnnotationBookmark{
			{Page: 12, Label: "Reader private bookmark"},
		},
		Pages: map[string][]AnnotationStroke{
			"12": {
				{
					ID:      "rdr-1",
					Tool:    "pen",
					Color:   "#1d4ed8",
					Width:   0.004,
					Opacity: 1.0,
					Points:  [][2]float64{{0.2, 0.3}, {0.4, 0.5}},
				},
			},
		},
	}
	rec = doReq(http.MethodPut, annPath, "reader", readerSave)
	if rec.Code != http.StatusOK {
		t.Fatalf("reader PUT got %d: %s", rec.Code, rec.Body.String())
	}

	// Verify owner's marks are completely untouched by reader's write.
	rec = doReq(http.MethodGet, annPath, "owner", nil)
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	if got.Version != "1" || len(got.Bookmarks) != 1 || got.Bookmarks[0].Page != 5 || len(got.Pages["12"]) != 0 {
		t.Fatalf("owner annotations mutated by reader: %+v", got)
	}

	// A partial save carries only changed pages. Empty lists erase that page,
	// while omitted bookmarks and untouched pages survive the update.
	patch := PutAnnotationsInput{PDFID: pdf1.ID.String(), Version: "1", Partial: true, Pages: map[string][]AnnotationStroke{"8": ownerSave.Pages["5"]}}
	apply := func(patch PutAnnotationsInput, want int) {
		t.Helper()
		rec := doReq(http.MethodPut, annPath, "owner", patch)
		if rec.Code != want {
			t.Fatalf("partial save got %d: %s", rec.Code, rec.Body.String())
		}
	}
	apply(patch, 200)
	apply(patch, 409)
	patch.Version = "2"
	patch.Pages = map[string][]AnnotationStroke{"5": {}}
	apply(patch, 200)
	merged, err := f.store.GetAnnotations(ctx, f.spaceID, f.bookID, f.editionID, pdf1.ID, "owner", 0)
	if err != nil || merged.Version != "3" || len(merged.Bookmarks) != 1 || len(merged.Pages) != 1 || len(merged.Pages["8"]) != 1 {
		t.Fatalf("partial erase: %+v, %v", merged, err)
	}
	patch.Version = "3"
	patch.Pages = nil
	patch.Bookmarks = []AnnotationBookmark{}
	apply(patch, 200)
	merged, err = f.store.GetAnnotations(ctx, f.spaceID, f.bookID, f.editionID, pdf1.ID, "owner", 0)
	if err != nil || len(merged.Bookmarks) != 0 || len(merged.Pages["8"]) != 1 {
		t.Fatalf("partial bookmark clear: %+v, %v", merged, err)
	}

	// Crossing the old 512 KiB document limit must not strand subsequent edits.
	lines := make([]AnnotationStroke, 60)
	for i := range lines {
		lines[i] = ownerSave.Pages["5"][0]
		lines[i].ID = "ink-" + strconv.Itoa(i)
		for range MaxPointsPerStroke - len(lines[i].Points) {
			lines[i].Points = append(lines[i].Points, [2]float64{0.1, 0.2})
		}
	}
	patch.Version = "4"
	patch.Pages = map[string][]AnnotationStroke{"21": lines}
	apply(patch, 200)
	patch.Version = "5"
	patch.Pages = map[string][]AnnotationStroke{"22": lines}
	apply(patch, 200)
	merged, err = f.store.GetAnnotations(ctx, f.spaceID, f.bookID, f.editionID, pdf1.ID, "owner", 0)
	if err != nil || merged.Version != "6" || len(merged.Pages["21"]) != 60 || len(merged.Pages["22"]) != 60 {
		t.Fatalf("large patches did not survive, version %s, error %v", merged.Version, err)
	}
	// Cross the response budget, then follow the public cursor without
	// dropping or duplicating pages. This also exercises numeric ordering.
	for v := 6; v < 14; v++ {
		patch.Version = strconv.Itoa(v)
		patch.Pages = map[string][]AnnotationStroke{strconv.Itoa(v + 17): lines}
		apply(patch, 200)
	}
	seen := map[string]bool{}
	for after := 0; ; {
		rec := doReq(http.MethodGet, annPath+"?after_page="+strconv.Itoa(after), "owner", nil)
		var chunk PDFAnnotations
		if rec.Code != 200 || json.Unmarshal(rec.Body.Bytes(), &chunk) != nil || chunk.Version != "14" || rec.Body.Len() > MaxAnnotationBodyBytes {
			t.Fatalf("bad annotation response after %d: status %d, bytes %d, version %s", after, rec.Code, rec.Body.Len(), chunk.Version)
		}
		for key := range chunk.Pages {
			if seen[key] {
				t.Fatalf("page repeated: %s", key)
			}
			seen[key] = true
		}
		if chunk.NextPageAfter == 0 {
			if after == 0 {
				t.Fatal("expected paginated ink")
			}
			break
		}
		if chunk.NextPageAfter <= after {
			t.Fatal("cursor did not advance")
		}
		after = chunk.NextPageAfter
	}
	for i := 21; i <= 30; i++ {
		if !seen[strconv.Itoa(i)] {
			t.Fatalf("page %d missing", i)
		}
	}
	if res := doReq(http.MethodGet, annPath+"?after_page=-1", "owner", nil); res.Code != 400 {
		t.Fatalf("bad cursor status %d", res.Code)
	}
	// Outsider is denied GET and PUT.
	if rec := doReq(http.MethodGet, annPath, "outsider", nil); rec.Code != http.StatusNotFound {
		t.Fatalf("outsider GET got %d, want 404", rec.Code)
	}
	if rec := doReq(http.MethodPut, annPath, "outsider", readerSave); rec.Code != http.StatusNotFound {
		t.Fatalf("outsider PUT got %d, want 404", rec.Code)
	}

	// Revoked member is immediately denied GET and PUT.
	if _, err := f.database.Exec(ctx, `UPDATE shelf.members SET left_at = now() WHERE space_id=$1 AND user_id='reader'`, f.spaceID); err != nil {
		t.Fatal(err)
	}
	if rec := doReq(http.MethodGet, annPath, "reader", nil); rec.Code != http.StatusNotFound {
		t.Fatalf("revoked reader GET got %d, want 404", rec.Code)
	}
	if rec := doReq(http.MethodPut, annPath, "reader", readerSave); rec.Code != http.StatusNotFound {
		t.Fatalf("revoked reader PUT got %d, want 404", rec.Code)
	}

	save("reader", 5, 404)
	checkPositions(map[string]int{"owner": 19})

	// Out-of-bounds page fails validation with 422.
	badSave := ownerSave
	badSave.Version = "1"
	badSave.Bookmarks = []AnnotationBookmark{{Page: 999}}
	if rec := doReq(http.MethodPut, annPath, "owner", badSave); rec.Code != http.StatusUnprocessableEntity {
		t.Fatalf("OOB page PUT got %d, want 422", rec.Code)
	}

	// PDF replacement scopes annotations to the new PDF ID (old pdf_id returns 409).
	in2 := makeTestUploadInput("annotated-v2.pdf", 1<<20)
	attempt2, err := f.store.AdmitUpload(ctx, f.spaceID, f.bookID, f.editionID, "owner", in2)
	if err != nil {
		t.Fatalf("admit 2: %v", err)
	}
	pdf2, err := f.store.CommitUpload(ctx, attempt2, `"etag-ann-2"`, 50, 0)
	if err != nil {
		t.Fatalf("commit 2: %v", err)
	}
	save("owner", 2, 404)
	checkPositions(nil)
	if rec := doReq(http.MethodGet, annPath+"?pdf_id="+pdf1.ID.String(), "owner", nil); rec.Code != http.StatusConflict {
		t.Fatalf("GET with replaced pdf_id got %d, want 409", rec.Code)
	}
	if rec := doReq(http.MethodPut, annPath, "owner", PutAnnotationsInput{PDFID: pdf1.ID.String(), Version: "1"}); rec.Code != http.StatusConflict {
		t.Fatalf("PUT with replaced pdf_id got %d, want 409", rec.Code)
	}
	rec = doReq(http.MethodGet, annPath+"?pdf_id="+pdf2.ID.String(), "owner", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("GET for new pdf2 got %d", rec.Code)
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	if got.PDFID != pdf2.ID || got.Version != "0" || len(got.Bookmarks) != 0 {
		t.Fatalf("new PDF must start with clean annotations, got %+v", got)
	}
}

func TestPostgresConcurrentAnnotationWritesReturn409Not500(t *testing.T) {
	f := pdfIntegrationDB(t)
	ctx := t.Context()

	in := makeTestUploadInput("concurrent-ann.pdf", 1<<20)
	attempt, err := f.store.AdmitUpload(ctx, f.spaceID, f.bookID, f.editionID, "owner", in)
	if err != nil {
		t.Fatalf("admit: %v", err)
	}
	pdf, err := f.store.CommitUpload(ctx, attempt, `"etag-conc-1"`, 30, 0)
	if err != nil {
		t.Fatalf("commit: %v", err)
	}

	mux := http.NewServeMux()
	router := policy.Router{Mux: mux, DB: f.database, Subject: auth.Subject}
	Register(router, New(f.database, nil))
	handler := auth.Authenticate(staticVerifier{}, mux)
	annPath := "/api/v1/spaces/" + f.spaceID.String() + "/books/" + f.bookID.String() + "/editions/" + f.editionID.String() + "/pdf/annotations"

	runConcurrent := func(version string) (okCount, conflictCount, winnerPage int) {
		const workers = 6
		start := make(chan struct{})
		var wg sync.WaitGroup
		var mu sync.Mutex
		for i := range workers {
			pageNum := i + 1
			wg.Go(func() {
				<-start
				payload := PutAnnotationsInput{
					PDFID:     pdf.ID.String(),
					Version:   version,
					Bookmarks: []AnnotationBookmark{{Page: pageNum, Label: "worker"}},
					Pages:     map[string][]AnnotationStroke{},
				}
				raw, _ := json.Marshal(payload)
				req := httptest.NewRequest(http.MethodPut, annPath, bytes.NewReader(raw))
				req.Header.Set("Authorization", "Bearer owner")
				req.Header.Set("Content-Type", "application/json")
				rec := httptest.NewRecorder()
				handler.ServeHTTP(rec, req)

				mu.Lock()
				defer mu.Unlock()
				switch rec.Code {
				case http.StatusOK:
					okCount++
					winnerPage = pageNum
				case http.StatusConflict:
					conflictCount++
					if !strings.Contains(rec.Body.String(), `"stale_version"`) {
						t.Errorf("409 response missing stale_version: %s", rec.Body.String())
					}
				default:
					t.Errorf("unexpected HTTP %d on concurrent version=%s write: %s", rec.Code, version, rec.Body.String())
				}
			})
		}
		close(start)
		wg.Wait()
		return
	}

	// Concurrent first writes (version=0): exactly 1 wins (200), 5 get 409 stale_version (never 500).
	ok1, conflict1, winner1 := runConcurrent("0")
	if ok1 != 1 || conflict1 != 5 {
		t.Fatalf("concurrent v0: ok=%d conflict=%d, want 1 and 5", ok1, conflict1)
	}
	got, err := f.store.GetAnnotations(ctx, f.spaceID, f.bookID, f.editionID, pdf.ID, "owner", 0)
	if err != nil || got.Version != "1" || len(got.Bookmarks) != 1 || got.Bookmarks[0].Page != winner1 {
		t.Fatalf("winner v0 not preserved: got=%+v err=%v wantPage=%d", got, err, winner1)
	}

	// Concurrent stale writes on existing row (version=1): exactly 1 wins (200 -> v2), 5 get 409.
	ok2, conflict2, winner2 := runConcurrent("1")
	if ok2 != 1 || conflict2 != 5 {
		t.Fatalf("concurrent v1: ok=%d conflict=%d, want 1 and 5", ok2, conflict2)
	}
	got2, err := f.store.GetAnnotations(ctx, f.spaceID, f.bookID, f.editionID, pdf.ID, "owner", 0)
	if err != nil || got2.Version != "2" || len(got2.Bookmarks) != 1 || got2.Bookmarks[0].Page != winner2 {
		t.Fatalf("winner v1 not preserved: got=%+v err=%v wantPage=%d", got2, err, winner2)
	}
}

func TestPostgresChapterStartPagePreservation(t *testing.T) {
	f := pdfIntegrationDB(t)

	mux := http.NewServeMux()
	router := policy.Router{Mux: mux, DB: f.database, Subject: auth.Subject}
	books.Register(router, f.database)
	handler := auth.Authenticate(staticVerifier{}, mux)

	chaptersPath := "/api/v1/spaces/" + f.spaceID.String() + "/books/" + f.bookID.String() + "/editions/" + f.editionID.String() + "/chapters"
	putChapters := func(body string) books.Edition {
		t.Helper()
		req := httptest.NewRequest(http.MethodPut, chaptersPath, strings.NewReader(body))
		req.Header.Set("Authorization", "Bearer owner")
		req.Header.Set("Content-Type", "application/json")
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("PUT chapters got %d: %s", rec.Code, rec.Body.String())
		}
		var ed books.Edition
		if err := json.Unmarshal(rec.Body.Bytes(), &ed); err != nil {
			t.Fatal(err)
		}
		return ed
	}

	// 1. Seed chapters with PDF-imported start_page boundaries.
	ed1 := putChapters(`{
		"version": "1",
		"toc_source": "manual",
		"chapters": [
			{"title": "Prologue", "start_page": 1},
			{"title": "Chapter 1", "start_page": 15},
			{"title": "Chapter 2", "start_page": 40}
		]
	}`)
	if len(ed1.Chapters) != 3 || ed1.Chapters[0].StartPage == nil || *ed1.Chapters[0].StartPage != 1 ||
		ed1.Chapters[1].StartPage == nil || *ed1.Chapters[1].StartPage != 15 ||
		ed1.Chapters[2].StartPage == nil || *ed1.Chapters[2].StartPage != 40 {
		t.Fatalf("unexpected initial chapters: %+v", ed1.Chapters)
	}

	// 2. Rename and reorder retained chapters WITHOUT start_page in payload -> must preserve start_page!
	ed2 := putChapters(`{
		"version": "` + ed1.Version + `",
		"toc_source": "manual",
		"chapters": [
			{"id": "` + ed1.Chapters[1].ID.String() + `", "title": "Chapter One (Renamed)"},
			{"id": "` + ed1.Chapters[0].ID.String() + `", "title": "Prologue"},
			{"id": "` + ed1.Chapters[2].ID.String() + `", "title": "Chapter 2"}
		]
	}`)
	if len(ed2.Chapters) != 3 ||
		ed2.Chapters[0].StartPage == nil || *ed2.Chapters[0].StartPage != 15 ||
		ed2.Chapters[1].StartPage == nil || *ed2.Chapters[1].StartPage != 1 ||
		ed2.Chapters[2].StartPage == nil || *ed2.Chapters[2].StartPage != 40 {
		t.Fatalf("rename/reorder without start_page cleared mappings: %+v", ed2.Chapters)
	}

	// 3. Explicit null clears start_page, explicit integer updates it, and new chapter defaults to nil.
	ed3 := putChapters(`{
		"version": "` + ed2.Version + `",
		"toc_source": "manual",
		"chapters": [
			{"id": "` + ed2.Chapters[0].ID.String() + `", "title": "Chapter One (Renamed)", "start_page": null},
			{"id": "` + ed2.Chapters[1].ID.String() + `", "title": "Prologue", "start_page": 3},
			{"id": "` + ed2.Chapters[2].ID.String() + `", "title": "Chapter 2"},
			{"title": "Epilogue"}
		]
	}`)
	if len(ed3.Chapters) != 4 ||
		ed3.Chapters[0].StartPage != nil ||
		ed3.Chapters[1].StartPage == nil || *ed3.Chapters[1].StartPage != 3 ||
		ed3.Chapters[2].StartPage == nil || *ed3.Chapters[2].StartPage != 40 ||
		ed3.Chapters[3].StartPage != nil {
		t.Fatalf("explicit clear/update/new chapter mismatch: %+v", ed3.Chapters)
	}
}
