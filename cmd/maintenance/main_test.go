package main

import (
	"context"
	"errors"
	"os"
	"strings"
	"sync"
	"testing"
	"time"

	migrations "github.com/AHMEDxHAGAG/Shelf/db"
	"github.com/AHMEDxHAGAG/Shelf/internal/db"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

type deleteBlobFunc func(context.Context, string) error

func (fn deleteBlobFunc) Delete(ctx context.Context, url string) error { return fn(ctx, url) }

func maintenanceDatabase(t *testing.T) (*db.DB, uuid.UUID) {
	t.Helper()
	dsn := os.Getenv("SHELF_TEST_MAINTENANCE_DATABASE_URL")
	if dsn == "" {
		t.Skip("set SHELF_TEST_MAINTENANCE_DATABASE_URL to an empty local database")
	}
	config, err := pgx.ParseConfig(dsn)
	if err != nil || (!strings.HasPrefix(config.Host, "/") && config.Host != "localhost" &&
		config.Host != "127.0.0.1" && config.Host != "::1") {
		t.Fatal("maintenance tests require a local PostgreSQL database")
	}
	for _, fallback := range config.Fallbacks {
		if fallback.Host != config.Host {
			t.Fatal("maintenance test database fallbacks must use the same local host")
		}
	}
	database, err := db.Open(t.Context(), dsn)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(database.Close)
	var exists bool
	if err := database.QueryRow(t.Context(), "SELECT to_regnamespace('shelf') IS NOT NULL").Scan(&exists); err != nil || exists {
		t.Fatalf("maintenance test database needs an empty schema: exists=%v, err=%v", exists, err)
	}
	up, err := migrations.Migrations.ReadFile("migrations/0001_shelf.up.sql")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := database.Exec(t.Context(), string(up)); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		down, err := migrations.Migrations.ReadFile("migrations/0001_shelf.down.sql")
		if err != nil {
			t.Error(err)
			return
		}
		if _, err := database.Exec(context.Background(), string(down)); err != nil {
			t.Error(err)
		}
	})
	space := uuid.New()
	if err := database.Transaction(t.Context(), pgx.TxOptions{}, func(ctx context.Context, tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, "INSERT INTO shelf.profiles(id,display_name) VALUES ('owner','Owner')"); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, "INSERT INTO shelf.spaces(id,name,owner_witness) VALUES ($1,'Space','owner')", space); err != nil {
			return err
		}
		_, err := tx.Exec(ctx, `INSERT INTO shelf.members(space_id,user_id,is_owner,can_add_books,can_edit_books,can_delete_books,can_invite,can_track_progress)
			VALUES ($1,'owner',true,true,true,true,true,true)`, space)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	return database, space
}

func insertCover(t *testing.T, database *db.DB, space uuid.UUID, age time.Duration) (uuid.UUID, string) {
	t.Helper()
	id := uuid.New()
	path := "covers/" + space.String() + "/" + id.String() + ".jpg"
	url := "https://test.public.blob.vercel-storage.com/" + path
	if _, err := database.Exec(t.Context(), `INSERT INTO shelf.covers(id,space_id,uploader,blob_path,public_url,mime,bytes,created_at)
		VALUES($1,$2,'owner',$3,$4,'image/jpeg',80,now()-$5::interval)`, id, space, path, url, age); err != nil {
		t.Fatal(err)
	}
	return id, url
}

func attachCover(t *testing.T, database *db.DB, space, cover uuid.UUID, deleted bool) {
	t.Helper()
	title := cover.String()
	_, err := database.Exec(t.Context(), `INSERT INTO shelf.books
		(space_id,title,author,norm_title,norm_author,cover_id,created_by,deleted_at,deleted_by)
		VALUES($1,$2,'Author',$2,'author',$3,'owner',
		CASE WHEN $4::bool THEN now() END, CASE WHEN $4::bool THEN 'owner' END)`, space, title, cover, deleted)
	if err != nil {
		t.Fatal(err)
	}
}

func TestMaintenanceRetiresOnlyOldUnreferencedCoversAndRetries(t *testing.T) {
	database, space := maintenanceDatabase(t)
	old, oldURL := insertCover(t, database, space, 48*time.Hour)
	failed, failedURL := insertCover(t, database, space, 49*time.Hour)
	recent, _ := insertCover(t, database, space, time.Hour)
	attached, _ := insertCover(t, database, space, 72*time.Hour)
	deleted, _ := insertCover(t, database, space, 72*time.Hour)
	attachCover(t, database, space, attached, false)
	attachCover(t, database, space, deleted, true)
	calls := make(map[string]int)
	blob := deleteBlobFunc(func(ctx context.Context, url string) error {
		calls[url]++
		var retiring bool
		if err := database.QueryRow(ctx, "SELECT retiring_at IS NOT NULL FROM shelf.covers WHERE public_url=$1", url).
			Scan(&retiring); err != nil || !retiring {
			t.Errorf("Blob called before retirement was committed: %v, %v", retiring, err)
		}
		if url == failedURL && calls[url] == 1 {
			return errors.New("simulated Blob outage")
		}
		return nil
	})
	count, err := cleanOrphanCovers(t.Context(), database, blob)
	if count != 1 || err == nil || calls[oldURL] != 1 || calls[failedURL] != 1 || len(calls) != 2 {
		t.Fatalf("first cleanup removed=%d, calls=%v, err=%v", count, calls, err)
	}
	var retiring bool
	if err := database.QueryRow(t.Context(), "SELECT retiring_at IS NOT NULL FROM shelf.covers WHERE id=$1", failed).
		Scan(&retiring); err != nil || !retiring {
		t.Fatalf("failed Blob deletion lost its retry row: retiring=%v, err=%v", retiring, err)
	}
	count, err = cleanOrphanCovers(t.Context(), database, blob)
	if count != 1 || err != nil || calls[failedURL] != 2 || calls[oldURL] != 1 || len(calls) != 2 {
		t.Fatalf("retry removed=%d, calls=%v, err=%v", count, calls, err)
	}
	for _, id := range []uuid.UUID{old, failed, recent, attached, deleted} {
		var exists bool
		err := database.QueryRow(t.Context(), "SELECT EXISTS (SELECT 1 FROM shelf.covers WHERE id=$1)", id).Scan(&exists)
		if err != nil || exists != (id != old && id != failed) {
			t.Errorf("cover %s exists=%v, err=%v", id, exists, err)
		}
	}
}

func TestMaintenanceRechecksReferencesAndSerializesDeletes(t *testing.T) {
	database, space := maintenanceDatabase(t)
	id, _ := insertCover(t, database, space, 48*time.Hour)
	candidate := orphanCover{id: id, spaceID: space}
	if marked, err := markRetiring(t.Context(), database, candidate); err != nil || !marked {
		t.Fatalf("markRetiring = %v, %v", marked, err)
	}
	attachCover(t, database, space, id, true)
	if removed, err := removeRetiring(t.Context(), database, deleteBlobFunc(func(context.Context, string) error {
		t.Error("deletion ignored a new reference")
		return nil
	}), candidate); err != nil || removed {
		t.Fatalf("remove with new reference = %v, %v", removed, err)
	}

	id, _ = insertCover(t, database, space, 48*time.Hour)
	candidate = orphanCover{id: id, spaceID: space}
	if marked, err := markRetiring(t.Context(), database, candidate); err != nil || !marked {
		t.Fatalf("markRetiring = %v, %v", marked, err)
	}
	entered, release := make(chan struct{}), make(chan struct{})
	var worker sync.WaitGroup
	worker.Go(func() {
		removed, err := removeRetiring(t.Context(), database, deleteBlobFunc(func(ctx context.Context, url string) error {
			close(entered)
			select {
			case <-ctx.Done():
				return ctx.Err()
			case <-release:
				return nil
			}
		}), candidate)
		if err != nil || !removed {
			t.Errorf("concurrent owner remove = %v, %v", removed, err)
		}
	})
	select {
	case <-entered:
	case <-time.After(2 * time.Second):
		close(release)
		worker.Wait()
		t.Fatal("first cleanup did not enter Blob DELETE")
	}
	removed, err := removeRetiring(t.Context(), database, deleteBlobFunc(func(context.Context, string) error {
		t.Error("second cleanup issued a duplicate Blob DELETE")
		return nil
	}), candidate)
	close(release)
	worker.Wait()
	if err != nil || removed {
		t.Fatalf("concurrent duplicate remove = %v, %v", removed, err)
	}
}

func TestMaintenanceRechecksCoverAttemptsAfterGrace(t *testing.T) {
	database, space := maintenanceDatabase(t)
	ctx := t.Context()
	up, err := migrations.Migrations.ReadFile("migrations/0002_cover_attempts.up.sql")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := database.Exec(ctx, string(up)); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if _, err := database.Exec(context.Background(), "DROP TABLE shelf.cover_attempts"); err != nil {
			t.Error(err)
		}
	})
	calls := make(map[string]int)
	const reservedPerAttempt = 128
	for _, state := range []string{"cleanup_needed", "pending"} {
		path := "covers/" + space.String() + "/" + uuid.NewString() + ".jpg"
		calls[path] = 0
		if _, err := database.Exec(ctx, `INSERT INTO shelf.cover_attempts
			(subject,space_id,started_at,lease_expires_at,blob_path,reserved_bytes,state)
			VALUES ('owner',$1,now()-interval '9 minutes',now()-interval '8 minutes',$2,$3,$4)`,
			space, path, reservedPerAttempt, state); err != nil {
			t.Fatal(err)
		}
	}
	deletePath := func(_ context.Context, path string) error {
		if _, known := calls[path]; !known {
			t.Errorf("unexpected delete key %q", path)
		}
		calls[path]++
		return nil
	}
	sweep := func(wantState string, wantCleaned, wantCalls, wantReserved int) {
		t.Helper()
		cleaned, err := cleanCoverAttempts(ctx, database, deletePath)
		if err != nil || cleaned != wantCleaned {
			t.Fatalf("cleanCoverAttempts = %d, %v; want %d", cleaned, err, wantCleaned)
		}
		for path, count := range calls {
			if count != wantCalls {
				t.Errorf("deletes of %q = %d; want %d", path, count, wantCalls)
			}
		}
		var settled, reserved int
		err = database.QueryRow(ctx, `SELECT count(*) FILTER (WHERE state=$1),
			coalesce(sum(reserved_bytes) FILTER (WHERE state IN ('pending','cleanup_needed')),0)
			FROM shelf.cover_attempts`, wantState).Scan(&settled, &reserved)
		if err != nil || settled != 2 || reserved != wantReserved {
			t.Fatalf("rows in %q = %d, reserved bytes = %d, err = %v", wantState, settled, reserved, err)
		}
	}
	sweep("cleanup_needed", 0, 1, 2*reservedPerAttempt)
	if _, err := database.Exec(ctx, `UPDATE shelf.cover_attempts SET started_at=started_at-interval '2 minutes'`); err != nil {
		t.Fatal(err)
	}
	sweep("cleaned", 2, 2, 0)
	sweep("cleaned", 0, 2, 0)
}

func TestMaintenanceTrashRetentionOptInAndCleanup(t *testing.T) {
	// Env parsing checks (disabled by default).
	for _, tc := range []struct {
		raw     string
		want    time.Duration
		wantErr bool
	}{
		{"", 0, false},
		{"   ", 0, false},
		{"0", 0, false},
		{"30", 30 * 24 * time.Hour, false},
		{"-1", 0, true},
		{"abc", 0, true},
		{"36501", 0, true},
	} {
		t.Setenv("TRASH_RETENTION_DAYS", tc.raw)
		got, err := trashRetentionFromEnv()
		if (err != nil) != tc.wantErr || got != tc.want {
			t.Fatalf("trashRetentionFromEnv(%q) = (%v, %v), want (%v, err=%v)", tc.raw, got, err, tc.want, tc.wantErr)
		}
	}

	database, space := maintenanceDatabase(t)
	ctx := t.Context()
	upPDF, err := migrations.Migrations.ReadFile("migrations/0007_edition_pdfs.up.sql")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := database.Exec(ctx, string(upPDF)); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		downPDF, err := migrations.Migrations.ReadFile("migrations/0007_edition_pdfs.down.sql")
		if err == nil {
			_, _ = database.Exec(context.Background(), string(downPDF))
		}
	})

	exclusiveCover, exclusiveURL := insertCover(t, database, space, time.Hour)
	sharedCover, _ := insertCover(t, database, space, time.Hour)
	recentCover, _ := insertCover(t, database, space, time.Hour)

	insertBook := func(title string, cover uuid.UUID, deletedAge *time.Duration) (uuid.UUID, uuid.UUID) {
		t.Helper()
		bookID, edID := uuid.New(), uuid.New()
		var err error
		if deletedAge == nil {
			_, err = database.Exec(ctx, `INSERT INTO shelf.books
				(id, space_id, title, author, norm_title, norm_author, cover_id, created_by)
				VALUES ($1, $2, $3, 'Author', $4, 'author', $5, 'owner')`,
				bookID, space, title, strings.ToLower(title), cover)
		} else {
			_, err = database.Exec(ctx, `INSERT INTO shelf.books
				(id, space_id, title, author, norm_title, norm_author, cover_id, created_by, deleted_at, deleted_by)
				VALUES ($1, $2, $3, 'Author', $4, 'author', $5, 'owner', now()-$6::interval, 'owner')`,
				bookID, space, title, strings.ToLower(title), cover, *deletedAge)
		}
		if err != nil {
			t.Fatal(err)
		}
		if _, err := database.Exec(ctx, `INSERT INTO shelf.editions (id, space_id, book_id, book_active, label, toc_source)
			VALUES ($1, $2, $3, $4, 'Paperback', 'manual')`, edID, space, bookID, deletedAge == nil); err != nil {
			t.Fatal(err)
		}
		return bookID, edID
	}

	recentAge := 24 * time.Hour
	expiredAge := 40 * 24 * time.Hour
	activeID, _ := insertBook("Active Shared", sharedCover, nil)
	recentID, _ := insertBook("Recent Trash", recentCover, &recentAge)
	expiredID, expiredEdID := insertBook("Expired Exclusive", exclusiveCover, &expiredAge)
	expiredSharedID, _ := insertBook("Expired Shared", sharedCover, &expiredAge)

	attemptID := uuid.New()
	key := "pdfs/" + space.String() + "/" + attemptID.String() + ".pdf"
	sha := strings.Repeat("a", 64)
	attestedAt := time.Now().UTC().Truncate(time.Microsecond)
	if _, err := database.Exec(ctx, `INSERT INTO shelf.pdf_upload_attempts
		(id, space_id, book_id, edition_id, uploaded_by, storage_key, sha256, byte_size,
		 original_filename, legal_attested_at, created_at, expires_at, state, finished_at)
		VALUES ($1, $2, $3, $4, 'owner', $5, $6, 512, 'exp.pdf', $7::timestamptz, $7::timestamptz, $7::timestamptz+interval '10 minutes', 'committed', $7::timestamptz)`,
		attemptID, space, expiredID, expiredEdID, key, sha, attestedAt); err != nil {
		t.Fatal(err)
	}
	if _, err := database.Exec(ctx, `INSERT INTO shelf.edition_pdfs
		(space_id, book_id, edition_id, attempt_id, storage_key, storage_etag, sha256,
		 byte_size, page_count, original_filename, uploaded_by, legal_attested_at)
		VALUES ($1, $2, $3, $4, $5, 'etag-1', $6, 512, 5, 'exp.pdf', 'owner', $7)`,
		space, expiredID, expiredEdID, attemptID, key, sha, attestedAt); err != nil {
		t.Fatal(err)
	}

	// Disabled (0) does nothing.
	var revBefore int64
	if err := database.QueryRow(ctx, `SELECT revision FROM shelf.spaces WHERE id=$1`, space).Scan(&revBefore); err != nil {
		t.Fatal(err)
	}
	if count, err := purgeExpiredTrash(ctx, database, 0); err != nil || count != 0 {
		t.Fatalf("disabled purgeExpiredTrash = %d, %v", count, err)
	}

	// Enabled (30 days) purges only the two expired books, bumps revision, queues PDF, retires exclusive cover.
	if count, err := purgeExpiredTrash(ctx, database, 30*24*time.Hour); err != nil || count != 2 {
		t.Fatalf("purgeExpiredTrash(30d) = %d, %v; want 2", count, err)
	}
	var revAfter int64
	if err := database.QueryRow(ctx, `SELECT revision FROM shelf.spaces WHERE id=$1`, space).Scan(&revAfter); err != nil || revAfter <= revBefore {
		t.Fatalf("revision did not bump on retention purge: %d -> %d (%v)", revBefore, revAfter, err)
	}
	for _, tc := range []struct {
		id   uuid.UUID
		want bool
	}{
		{activeID, true},
		{recentID, true},
		{expiredID, false},
		{expiredSharedID, false},
	} {
		var exists bool
		if err := database.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM shelf.books WHERE id=$1)`, tc.id).Scan(&exists); err != nil || exists != tc.want {
			t.Errorf("book %s exists=%v, want %v (err=%v)", tc.id, exists, tc.want, err)
		}
	}
	var pdfState string
	if err := database.QueryRow(ctx, `SELECT state FROM shelf.pdf_upload_attempts WHERE id=$1`, attemptID).Scan(&pdfState); err != nil || pdfState != "cleanup_needed" {
		t.Fatalf("expired book PDF attempt state = %q, %v; want cleanup_needed", pdfState, err)
	}

	// cleanOrphanCovers immediately deletes the <24h old exclusive cover marked retiring_at,
	// while keeping sharedCover and recentCover untouched.
	var deletedURLs []string
	removed, err := cleanOrphanCovers(ctx, database, deleteBlobFunc(func(_ context.Context, url string) error {
		deletedURLs = append(deletedURLs, url)
		return nil
	}))
	if err != nil || removed != 1 || len(deletedURLs) != 1 || deletedURLs[0] != exclusiveURL {
		t.Fatalf("cleanOrphanCovers = %d, urls=%v, err=%v; want [%s]", removed, deletedURLs, err, exclusiveURL)
	}
	for _, tc := range []struct {
		id   uuid.UUID
		want bool
	}{
		{exclusiveCover, false},
		{sharedCover, true},
		{recentCover, true},
	} {
		var exists bool
		if err := database.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM shelf.covers WHERE id=$1)`, tc.id).Scan(&exists); err != nil || exists != tc.want {
			t.Errorf("cover %s exists=%v, want %v (err=%v)", tc.id, exists, tc.want, err)
		}
	}
}
