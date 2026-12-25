package covers

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"slices"
	"sync"
	"testing"

	"github.com/AHMEDxHAGAG/Shelf/internal/db"
	"github.com/AHMEDxHAGAG/Shelf/internal/httpx"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

func coverSpaces(t *testing.T, database *db.DB) [2]uuid.UUID {
	t.Helper()
	spaces := [2]uuid.UUID{uuid.New(), uuid.New()}
	err := database.Transaction(t.Context(), pgx.TxOptions{}, func(ctx context.Context, tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, "INSERT INTO shelf.profiles(id,display_name) VALUES ('owner','Owner'),('other','Other')"); err != nil {
			return err
		}
		for _, space := range spaces {
			if _, err := tx.Exec(ctx, "INSERT INTO shelf.spaces(id,name,owner_witness) VALUES ($1,'Space','owner')", space); err != nil {
				return err
			}
			if _, err := tx.Exec(ctx, `INSERT INTO shelf.members
				(space_id,user_id,is_owner,can_add_books,can_edit_books,can_delete_books,can_invite,can_track_progress)
				VALUES ($1,'owner',true,true,true,true,true,true),($1,'other',false,true,false,false,false,false)`, space); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	return spaces
}

func TestCoverAdmissionAcrossConnections(t *testing.T) {
	database := coverDatabase(t)
	spaces := coverSpaces(t, database)
	second, err := db.Open(t.Context(), os.Getenv("SHELF_TEST_COVERS_DATABASE_URL"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(second.Close)
	pools := []*db.DB{database, second}

	raceAdmissions := func() []attempt {
		type result struct {
			attempt attempt
			err     error
		}
		start := make(chan struct{})
		results := make(chan result, 8)
		var workers sync.WaitGroup
		for i := 0; i < cap(results); i++ {
			workers.Go(func() {
				<-start
				a, err := admit(t.Context(), pools[i%2], spaces[(i/2)%2], "owner")
				results <- result{attempt: a, err: err}
			})
		}
		close(start)
		workers.Wait()
		close(results)
		var accepted []attempt
		for item := range results {
			if item.err == nil {
				accepted = append(accepted, item.attempt)
				continue
			}
			var limit *admissionLimit
			if !errors.As(item.err, &limit) || limit.retryAfter < 1 {
				t.Fatalf("unexpected admission error: %v", item.err)
			}
		}
		return accepted
	}
	fail := func(attempts []attempt) {
		t.Helper()
		for _, a := range attempts {
			if _, err := finishAttempt(t.Context(), database, a, "", false); err != nil {
				t.Fatal(err)
			}
		}
	}
	accepted := raceAdmissions()
	if len(accepted) != 2 {
		t.Fatalf("admitted %d concurrent leases, want 2", len(accepted))
	}
	fail(accepted)
	for i := range 6 {
		a, err := admit(t.Context(), pools[i%2], spaces[i%2], "owner")
		if err != nil {
			t.Fatal(err)
		}
		fail([]attempt{a})
	}
	accepted = raceAdmissions()
	if len(accepted) != 2 {
		t.Fatalf("admitted %d leases after eight failed attempts, want 2", len(accepted))
	}
	fail(accepted)
	var limit *admissionLimit
	if _, err := admit(t.Context(), second, spaces[1], "owner"); !errors.As(err, &limit) {
		t.Fatalf("failed attempts should still consume the per-minute budget across spaces: %v", err)
	}
	if _, err := admit(t.Context(), second, spaces[1], "other"); err != nil {
		t.Fatalf("another subject should have independent per-minute and lease budgets: %v", err)
	}
	if _, err := database.Exec(t.Context(), `UPDATE shelf.cover_attempts SET started_at=now()-interval '61 seconds'
		WHERE subject='owner'`); err != nil {
		t.Fatal(err)
	}
	if _, err := admit(t.Context(), second, spaces[0], "owner"); err != nil {
		t.Fatalf("old attempts should roll out of the one-minute window: %v", err)
	}
}

func TestCoverStagedBudgetAndExpiredAttemptReconciliation(t *testing.T) {
	database := coverDatabase(t)
	spaces := coverSpaces(t, database)
	ctx := t.Context()
	var deletes []string
	deleteSucceeds := false
	blob := NewBlobClient("test-token", "shelf-test.public.blob.vercel-storage.com")
	blob.http.Transport = coverTransport(func(r *http.Request) (*http.Response, error) {
		if r.Method != http.MethodPost || r.URL.Path != "/delete" {
			t.Fatalf("unexpected Blob call: %s %s", r.Method, r.URL)
		}
		var input struct{ URLs []string }
		if err := json.NewDecoder(r.Body).Decode(&input); err != nil || len(input.URLs) != 1 {
			t.Fatalf("invalid delete request: %+v, %v", input, err)
		}
		deletes = append(deletes, input.URLs[0])
		rec := httptest.NewRecorder()
		if deleteSucceeds {
			rec.WriteHeader(http.StatusOK)
		} else {
			rec.WriteHeader(http.StatusServiceUnavailable)
		}
		return rec.Result(), nil
	})
	newAttempt := func(space uuid.UUID) attempt {
		t.Helper()
		a, err := admit(ctx, database, space, "owner")
		if err != nil {
			t.Fatal(err)
		}
		return a
	}
	objectFor := func(a attempt) blobObject {
		return blobObject{Pathname: a.path, URL: "https://shelf-test.public.blob.vercel-storage.com/" + a.path}
	}
	staged := make([]attempt, 5)
	for i := range staged {
		a := newAttempt(spaces[i%2])
		staged[i] = a
		if err := finalize(ctx, database, a, objectFor(a), 250); err != nil {
			t.Fatal(err)
		}
	}
	var limit *admissionLimit
	if _, err := admit(ctx, database, spaces[0], "owner"); !errors.As(err, &limit) {
		t.Fatalf("five staged covers across spaces should block admission: %v", err)
	}
	// A trashed book still references its cover, freeing a staging slot only.
	reference := staged[0]
	if _, err := database.Exec(ctx, `INSERT INTO shelf.books
		(space_id,title,author,norm_title,norm_author,cover_id,created_by,deleted_at,deleted_by)
		VALUES ($1,'Title','Author','title','author',$2,'owner',now(),'owner')`,
		reference.spaceID, reference.id); err != nil {
		t.Fatal(err)
	}
	ambiguous := newAttempt(spaces[1])
	if _, err := admit(ctx, database, spaces[0], "owner"); !errors.As(err, &limit) {
		t.Fatalf("four staged covers plus one active reservation should block admission: %v", err)
	}

	marked, err := finishAttempt(ctx, database, ambiguous, "", true)
	if err != nil || !marked {
		t.Fatalf("ambiguous PUT didn't leave a durable cleanup intent: %v", err)
	}
	if cleaned, err := CleanupAttempt(ctx, database, blob.DeletePath, ambiguous.id); err != nil || cleaned || len(deletes) != 0 {
		t.Fatalf("maintenance touched an unexpired cleanup intent: cleaned=%v, calls=%v, err=%v", cleaned, deletes, err)
	}
	expired := newAttempt(spaces[0])
	if cleaned, err := CleanupAttempt(ctx, database, blob.DeletePath, expired.id); err != nil || cleaned || len(deletes) != 0 {
		t.Fatalf("maintenance touched an active lease: cleaned=%v, calls=%v, err=%v", cleaned, deletes, err)
	}
	if _, err := database.Exec(ctx, `UPDATE shelf.cover_attempts SET lease_expires_at=now()-interval '1 second'
		WHERE id IN ($1,$2,$3)`, ambiguous.id, expired.id, reference.id); err != nil {
		t.Fatal(err)
	}
	if err := finalize(ctx, database, expired, objectFor(expired), 250); !errors.Is(err, httpx.Temporary) {
		t.Fatalf("expired pending lease finalized: %v", err)
	}
	if cleaned, err := CleanupAttempt(ctx, database, blob.DeletePath, ambiguous.id); err == nil || cleaned {
		t.Fatalf("failed deletion settled the intent: cleaned=%v, err=%v", cleaned, err)
	}
	var state string
	if err := database.QueryRow(ctx, "SELECT state FROM shelf.cover_attempts WHERE id=$1", ambiguous.id).
		Scan(&state); err != nil || state != "cleanup_needed" {
		t.Fatalf("cleanup intent after failed delete: state=%q, err=%v", state, err)
	}
	deleteSucceeds = true
	for _, a := range []attempt{ambiguous, expired} {
		if cleaned, err := CleanupAttempt(ctx, database, blob.DeletePath, a.id); err != nil || cleaned {
			t.Fatalf("early successful delete settled %s: cleaned=%v, err=%v", a.id, cleaned, err)
		}
	}
	var reserved int
	if err := database.QueryRow(ctx, `SELECT coalesce(sum(reserved_bytes),0) FROM shelf.cover_attempts
		WHERE state='cleanup_needed' AND id IN ($1,$2)`, ambiguous.id, expired.id).
		Scan(&reserved); err != nil || reserved != 2*maxJPEGBytes {
		t.Fatalf("early deletion released reserved bytes: reserved=%d, err=%v", reserved, err)
	}
	for _, a := range []attempt{ambiguous, expired} {
		if cleaned, err := cleanupAttempt(ctx, database, blob.DeletePath, a.id, false, 0); err != nil || !cleaned {
			t.Fatalf("cleanup retry failed for %s: cleaned=%v, err=%v", a.id, cleaned, err)
		}
	}
	expectedDeletes := []string{ambiguous.path, ambiguous.path, expired.path, ambiguous.path, expired.path}
	if !slices.Equal(deletes, expectedDeletes) {
		t.Fatalf("cleanup didn't retry the exact keys recorded before PUT: %v", deletes)
	}
	if _, err := database.Exec(ctx, `UPDATE shelf.cover_attempts SET state='cleanup_needed'
		WHERE id=$1`, reference.id); err != nil {
		t.Fatal(err)
	}
	if cleaned, err := CleanupAttempt(ctx, database, blob.DeletePath, reference.id); err != nil || cleaned || !slices.Equal(deletes, expectedDeletes) {
		t.Fatalf("cleanup attempted to remove a committed cover referenced by trash: cleaned=%v, calls=%v, err=%v", cleaned, deletes, err)
	}
}

func TestCoverProjectBudgetsReserveBytesAndWrites(t *testing.T) {
	database := coverDatabase(t)
	spaces := coverSpaces(t, database)
	ctx := t.Context()
	// An unresolved PUT can leave a Blob even after its lease expires.
	_, err := database.Exec(ctx, `INSERT INTO shelf.cover_attempts
		(subject,space_id,lease_expires_at,reserved_bytes,state,billed_ops)
		SELECT 'other',$1,now()-interval '1 minute',$2,'cleanup_needed',0
		FROM generate_series(1,$3)`, spaces[0], maxJPEGBytes, maxCoverBytes/maxJPEGBytes)
	if err != nil {
		t.Fatal(err)
	}
	var limit *admissionLimit
	if _, err := admit(ctx, database, spaces[1], "owner"); !errors.As(err, &limit) {
		t.Fatalf("unresolved intents should consume the shared storage cap: %v", err)
	}
	if _, err := database.Exec(ctx, "UPDATE shelf.cover_attempts SET state='cleaned'"); err != nil {
		t.Fatal(err)
	}
	if _, err := database.Exec(ctx, `WITH writes AS (
		SELECT id FROM shelf.cover_attempts WHERE state='cleaned' LIMIT $1
	) UPDATE shelf.cover_attempts a SET billed_ops=1 FROM writes WHERE a.id=writes.id`, maxCoverWrites); err != nil {
		t.Fatal(err)
	}
	if _, err := admit(ctx, database, spaces[1], "owner"); !errors.As(err, &limit) {
		t.Fatalf("cleaned writes should still consume the shared operations cap: %v", err)
	}
	if _, err := database.Exec(ctx, "UPDATE shelf.cover_attempts SET started_at=now()-interval '31 days'"); err != nil {
		t.Fatal(err)
	}
	if _, err := admit(ctx, database, spaces[1], "owner"); err != nil {
		t.Fatalf("settled writes should roll out of the 30-day billing window: %v", err)
	}
}

func TestStaleAndRetiringStagedCoversDoNotBlockAdmission(t *testing.T) {
	database := coverDatabase(t)
	spaces := coverSpaces(t, database)
	ctx := t.Context()

	insertStaged := func(age string, retiring bool) {
		t.Helper()
		var id = uuid.New()
		path := "covers/" + spaces[0].String() + "/" + id.String() + ".jpg"
		if _, err := database.Exec(ctx, `INSERT INTO shelf.covers
			(id,space_id,uploader,blob_path,public_url,mime,bytes,created_at,retiring_at)
			VALUES ($1,$2,'owner',$3,$4,'image/jpeg',1024,now()-($5::interval),CASE WHEN $6 THEN now() ELSE NULL END)`,
			id, spaces[0], path, "https://shelf-test.public.blob.vercel-storage.com/"+path, age, retiring); err != nil {
			t.Fatal(err)
		}
	}

	// Five abandoned unattached covers older than 5 minutes must not permanently lock out the user.
	for range 5 {
		insertStaged("10 minutes", false)
	}
	if _, err := admit(ctx, database, spaces[0], "owner"); err != nil {
		t.Fatalf("expired staged covers should not block admission: %v", err)
	}

	// Five fresh unattached covers marked retiring_at must not block admission either.
	for range 5 {
		insertStaged("0 seconds", true)
	}
	if _, err := admit(ctx, database, spaces[0], "owner"); err != nil {
		t.Fatalf("retiring staged covers should not block admission: %v", err)
	}
}
