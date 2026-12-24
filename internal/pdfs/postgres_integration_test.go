package pdfs

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"os"
	"strings"
	"sync"
	"testing"

	migrations "github.com/AHMEDxHAGAG/Shelf/db"
	"github.com/AHMEDxHAGAG/Shelf/internal/db"
	"github.com/AHMEDxHAGAG/Shelf/internal/httpx"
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

	execSQL("0001_shelf.up.sql")
	execSQL("0003_reader_portfolio.up.sql")
	execSQL("0007_edition_pdfs.up.sql")
	t.Cleanup(func() {
		downPDF, err := migrations.Migrations.ReadFile("migrations/0007_edition_pdfs.down.sql")
		if err == nil {
			_, _ = database.Exec(context.Background(), string(downPDF))
		}
		downPort, err := migrations.Migrations.ReadFile("migrations/0003_reader_portfolio.down.sql")
		if err == nil {
			_, _ = database.Exec(context.Background(), string(downPort))
		}
		downBase, err := migrations.Migrations.ReadFile("migrations/0001_shelf.down.sql")
		if err == nil {
			_, _ = database.Exec(context.Background(), string(downBase))
		}
	})

	// Rehearse 0007 down -> up on the live database before seeding rows.
	execSQL("0007_edition_pdfs.down.sql")
	execSQL("0007_edition_pdfs.up.sql")

	spaceID := uuid.New()
	bookID := uuid.New()
	editionID := uuid.New()
	if err := database.Transaction(t.Context(), pgx.TxOptions{}, func(ctx context.Context, tx pgx.Tx) error {
		for _, id := range []string{"owner", "reader", "outsider"} {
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
