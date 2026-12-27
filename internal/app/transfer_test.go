package app

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
	"time"

	migrations "github.com/AHMEDxHAGAG/Shelf/db"
	"github.com/AHMEDxHAGAG/Shelf/internal/invites"
	"github.com/AHMEDxHAGAG/Shelf/internal/policy"
	"github.com/AHMEDxHAGAG/Shelf/internal/spaces"
)

type createdInvite struct {
	Invite  invites.Invite `json:"invite"`
	JoinURL string         `json:"join_url"`
}

func newRequest(method, path, user, body string) *http.Request {
	r := httptest.NewRequest(method, path, strings.NewReader(body))
	r.Host = "shelf.example"
	if user != "" {
		r.Header.Set("Authorization", "Bearer "+user)
	}
	if body != "" {
		r.Header.Set("Content-Type", "application/json")
	}
	return r
}

func serve(handler http.Handler, req *http.Request) *httptest.ResponseRecorder {
	out := httptest.NewRecorder()
	handler.ServeHTTP(out, req)
	return out
}

type staleDetails struct {
	Code    string `json:"code"`
	Details struct {
		CurrentVersion string   `json:"current_version"`
		Fields         []string `json:"fields"`
	} `json:"details"`
}

func readErrorDetails(t *testing.T, code int, body []byte, wantCode string) staleDetails {
	t.Helper()
	var env struct {
		Error staleDetails `json:"error"`
	}
	if err := json.Unmarshal(body, &env); err != nil {
		t.Fatalf("invalid error JSON (%d): %s (%v)", code, body, err)
	}
	if env.Error.Code != wantCode {
		t.Fatalf("error code = %q, want %q (status %d, body %s)", env.Error.Code, wantCode, code, body)
	}
	return env.Error
}

func transferBody(revision, targetUserID, targetVersion, action string) string {
	return fmt.Sprintf(`{"revision":%q,"target_user_id":%q,"target_version":%q,"previous_owner_action":%q}`,
		revision, targetUserID, targetVersion, action)
}

func memberByID(t *testing.T, members []policy.Member, id string) policy.Member {
	t.Helper()
	for _, m := range members {
		if m.Profile.ID == id {
			return m
		}
	}
	t.Fatalf("member %q not found in %+v", id, members)
	return policy.Member{}
}

func allFlags(m policy.Member) bool {
	return m.Flags.Add && m.Flags.Edit && m.Flags.Trash && m.Flags.Invite && m.Flags.Track
}

func TestTransferOwnershipValidationAndAuth(t *testing.T) {
	p := setupPhase4(t)
	p.profiles("owner", "reader", "editor", "former", "outsider")
	_, path := p.createSpace("owner")
	p.joinReader(path, "owner", "reader")
	p.joinReader(path, "owner", "editor")
	p.joinReader(path, "owner", "former")
	p.expect("PATCH", path+"/members/editor", "owner", 200, memberPatch("1", false, false, true, false, false, false))
	p.expect("POST", path+"/leave", "former", 204, "")
	// After 3 joins + 1 patch + 1 leave, revision is 6.
	space := readJSON[spaces.Space](t, p.expect("GET", path, "owner", 200, ""))
	transferPath := path + "/transfer-ownership"

	// Unauthenticated request -> 401.
	unauthReq := newRequest(http.MethodPost, transferPath, "", transferBody(space.Revision, "reader", "1", "reader"))
	unauthRec := serve(p.handler, unauthReq)
	readErrorDetails(t, unauthRec.Code, unauthRec.Body.Bytes(), "unauthenticated")
	if unauthRec.Code != http.StatusUnauthorized {
		t.Fatalf("unauthenticated returned %d, want 401", unauthRec.Code)
	}

	// Malformed spaceId -> 400.
	readErrorDetails(t, 400, p.expect("POST", spaceRoot+"/not-a-uuid/transfer-ownership", "owner", 400,
		transferBody("1", "reader", "1", "reader")).Body.Bytes(), "malformed")

	// Outsider -> 404, non-owner members -> 403.
	readErrorDetails(t, 404, p.expect("POST", transferPath, "outsider", 404,
		transferBody(space.Revision, "reader", "1", "reader")).Body.Bytes(), "unavailable")
	for _, user := range []string{"reader", "editor"} {
		readErrorDetails(t, 403, p.expect("POST", transferPath, user, 403,
			transferBody(space.Revision, "owner", "1", "reader")).Body.Bytes(), "forbidden")
	}

	// Wrong content-type -> 415.
	badCT := newRequest(http.MethodPost, transferPath, "owner", "")
	badCT.Header.Set("Content-Type", "text/plain")
	badCTRec := serve(p.handler, badCT)
	if badCTRec.Code != http.StatusUnsupportedMediaType {
		t.Fatalf("wrong content-type returned %d, want 415", badCTRec.Code)
	}
	readErrorDetails(t, badCTRec.Code, badCTRec.Body.Bytes(), "unsupported_media")

	// Unknown JSON field -> 400 malformed.
	readErrorDetails(t, 400, p.expect("POST", transferPath, "owner", 400,
		`{"revision":"1","target_user_id":"reader","target_version":"1","previous_owner_action":"reader","extra":true}`).Body.Bytes(), "malformed")

	// Invalid field checks -> 422 invalid_input with exact field names.
	for _, tc := range []struct {
		name      string
		body      string
		wantField string
	}{
		{"zero revision", transferBody("0", "reader", "1", "reader"), "revision"},
		{"non-numeric revision", transferBody("abc", "reader", "1", "reader"), "revision"},
		{"empty target", transferBody(space.Revision, "", "1", "reader"), "target_user_id"},
		{"whitespace target", transferBody(space.Revision, "   ", "1", "reader"), "target_user_id"},
		{"self target", transferBody(space.Revision, "owner", "1", "stay_owner"), "target_user_id"},
		{"zero target version", transferBody(space.Revision, "reader", "0", "reader"), "target_version"},
		{"bad action", transferBody(space.Revision, "reader", "1", "remove"), "previous_owner_action"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			rec := p.expect("POST", transferPath, "owner", 422, tc.body)
			details := readErrorDetails(t, rec.Code, rec.Body.Bytes(), "invalid_input")
			if !slices.Contains(details.Details.Fields, tc.wantField) {
				t.Fatalf("invalid fields = %v, want %q", details.Details.Fields, tc.wantField)
			}
		})
	}

	// Inactive recipients (never joined and departed) -> 404 unavailable.
	for _, target := range []string{"outsider", "former"} {
		rec := p.expect("POST", transferPath, "owner", 404, transferBody(space.Revision, target, "1", "reader"))
		readErrorDetails(t, rec.Code, rec.Body.Bytes(), "unavailable")
	}

	// Stale space revision -> 409 stale_version with current_version.
	staleRev := p.expect("POST", transferPath, "owner", 409, transferBody("1", "reader", "1", "reader"))
	if got := readErrorDetails(t, staleRev.Code, staleRev.Body.Bytes(), "stale_version").Details.CurrentVersion; got != space.Revision {
		t.Fatalf("stale revision current_version = %q, want %q", got, space.Revision)
	}

	// Stale target member version -> 409 stale_version with target's current_version.
	staleTarget := p.expect("POST", transferPath, "owner", 409, transferBody(space.Revision, "editor", "1", "reader"))
	if got := readErrorDetails(t, staleTarget.Code, staleTarget.Body.Bytes(), "stale_version").Details.CurrentVersion; got != "2" {
		t.Fatalf("stale target current_version = %q, want %q", got, "2")
	}

	// Confirm space and witness were untouched by all rejected requests.
	var witness string
	var rev int64
	if err := p.database.QueryRow(t.Context(),
		"SELECT owner_witness, revision FROM shelf.spaces WHERE id=$1", space.ID).Scan(&witness, &rev); err != nil {
		t.Fatal(err)
	}
	if witness != "owner" || fmt.Sprintf("%d", rev) != space.Revision {
		t.Fatalf("space mutated after rejected transfers: witness=%q rev=%d want owner/%s", witness, rev, space.Revision)
	}
}

func TestTransferOwnershipActionsAndInvites(t *testing.T) {
	t.Run("reader demotes actor and revokes actor invites", func(t *testing.T) {
		p := setupPhase4(t)
		p.profiles("owner", "reader", "inviter")
		space, path := p.createSpace("owner")
		p.joinReader(path, "owner", "reader")
		p.joinReader(path, "owner", "inviter")
		p.expect("PATCH", path+"/members/inviter", "owner", 200, memberPatch("1", false, false, false, false, true, false))
		ownerInvite := readJSON[createdInvite](t, p.expect("POST", path+"/invites", "owner", 201, `{"max_uses":2,"hours":24}`))
		otherInvite := readJSON[createdInvite](t, p.expect("POST", path+"/invites", "inviter", 201, `{"max_uses":2,"hours":24}`))
		current := readJSON[spaces.Space](t, p.expect("GET", path, "owner", 200, ""))

		res := readJSON[spaces.TransferResult](t, p.expect("POST", path+"/transfer-ownership", "owner", 200,
			transferBody(current.Revision, "reader", "1", "reader")))
		if res.Space == nil {
			t.Fatal("expected non-null space when previous_owner_action=reader")
		}
		if res.Space.Revision != "5" {
			t.Fatalf("revision = %q, want 5", res.Space.Revision)
		}
		if res.Space.Membership.Owner || !res.Space.Membership.Flags.Track ||
			res.Space.Membership.Flags.Add || res.Space.Membership.Flags.Edit ||
			res.Space.Membership.Flags.Trash || res.Space.Membership.Flags.Invite ||
			res.Space.Membership.Version != "2" {
			t.Fatalf("unexpected demoted actor membership: %+v", res.Space.Membership)
		}
		if !res.Successor.Owner || !allFlags(res.Successor) || res.Successor.Version != "2" || res.Successor.Profile.ID != "reader" {
			t.Fatalf("unexpected successor membership: %+v", res.Successor)
		}

		var witness string
		if err := p.database.QueryRow(t.Context(), "SELECT owner_witness FROM shelf.spaces WHERE id=$1", space.ID).Scan(&witness); err != nil {
			t.Fatal(err)
		}
		if witness != "reader" {
			t.Fatalf("owner_witness = %q, want reader", witness)
		}

		var ownerRevoked, otherRevoked bool
		if err := p.database.QueryRow(t.Context(), "SELECT revoked_at IS NOT NULL FROM shelf.invites WHERE id=$1", ownerInvite.Invite.ID).Scan(&ownerRevoked); err != nil {
			t.Fatal(err)
		}
		if err := p.database.QueryRow(t.Context(), "SELECT revoked_at IS NOT NULL FROM shelf.invites WHERE id=$1", otherInvite.Invite.ID).Scan(&otherRevoked); err != nil {
			t.Fatal(err)
		}
		if !ownerRevoked || otherRevoked {
			t.Fatalf("invite revocation mismatch: ownerRevoked=%v otherRevoked=%v", ownerRevoked, otherRevoked)
		}

		// Demoted owner loses owner privileges; successor gains them.
		p.expect("PATCH", path, "owner", 403, `{"name":"Denied","revision":"5"}`)
		p.expect("PATCH", path, "reader", 200, `{"name":"Transferred","revision":"5"}`)
	})

	t.Run("leave removes actor returns null space and preserves active owner", func(t *testing.T) {
		p := setupPhase4(t)
		p.profiles("owner", "reader")
		space, path := p.createSpace("owner")
		p.joinReader(path, "owner", "reader")
		ownerInvite := readJSON[createdInvite](t, p.expect("POST", path+"/invites", "owner", 201, `{"max_uses":1,"hours":24}`))
		current := readJSON[spaces.Space](t, p.expect("GET", path, "owner", 200, ""))

		raw := p.expect("POST", path+"/transfer-ownership", "owner", 200,
			transferBody(current.Revision, "reader", "1", "leave"))
		var checkNull map[string]any
		if err := json.Unmarshal(raw.Body.Bytes(), &checkNull); err != nil {
			t.Fatal(err)
		}
		if val, present := checkNull["space"]; !present || val != nil {
			t.Fatalf("expected explicit JSON space:null, got %s", raw.Body)
		}
		res := readJSON[spaces.TransferResult](t, raw)
		if res.Space != nil {
			t.Fatalf("expected nil Space on leave, got %+v", res.Space)
		}
		if !res.Successor.Owner || !allFlags(res.Successor) || res.Successor.Version != "2" {
			t.Fatalf("unexpected successor: %+v", res.Successor)
		}

		// Departed owner has left_at set, all flags false, and invite revoked.
		var left, ownerFlag, revoked bool
		var add, edit, del, inv, track bool
		if err := p.database.QueryRow(t.Context(), `SELECT left_at IS NOT NULL, is_owner,
			can_add_books, can_edit_books, can_delete_books, can_invite, can_track_progress
			FROM shelf.members WHERE space_id=$1 AND user_id='owner'`, space.ID).
			Scan(&left, &ownerFlag, &add, &edit, &del, &inv, &track); err != nil {
			t.Fatal(err)
		}
		if !left || ownerFlag || add || edit || del || inv || track {
			t.Fatalf("departed owner state wrong: left=%v owner=%v flags=%v/%v/%v/%v/%v", left, ownerFlag, add, edit, del, inv, track)
		}
		if err := p.database.QueryRow(t.Context(), "SELECT revoked_at IS NOT NULL FROM shelf.invites WHERE id=$1", ownerInvite.Invite.ID).Scan(&revoked); err != nil {
			t.Fatal(err)
		}
		if !revoked {
			t.Fatal("departed owner's active invite was not revoked")
		}

		// Departed owner can no longer see the space; successor is active owner.
		p.expect("GET", path, "owner", 404, "")
		if list := readJSON[[]spaces.Space](t, p.expect("GET", spaceRoot, "owner", 200, "")); len(list) != 0 {
			t.Fatalf("expected empty space list for departed owner, got %+v", list)
		}
		members := readJSON[[]policy.Member](t, p.expect("GET", path+"/members", "reader", 200, ""))
		if len(members) != 1 || !members[0].Owner || members[0].Profile.ID != "reader" {
			t.Fatalf("unexpected remaining members: %+v", members)
		}
		// New owner cannot leave as last owner without another transfer.
		readErrorDetails(t, 409, p.expect("POST", path+"/leave", "reader", 409, "").Body.Bytes(), "last_owner")
	})

	t.Run("stay_owner cannot create a second owner", func(t *testing.T) {
		p := setupPhase4(t)
		p.profiles("owner", "reader")
		_, path := p.createSpace("owner")
		p.joinReader(path, "owner", "reader")
		current := readJSON[spaces.Space](t, p.expect("GET", path, "owner", 200, ""))
		p.expect("POST", path+"/transfer-ownership", "owner", 422, transferBody(current.Revision, "reader", "1", "stay_owner"))
		p.expect("PATCH", path+"/members/owner", "reader", 403, memberPatch("1", false, false, false, false, false, true))
	})
}

func TestTransferOwnershipConcurrencyAndRollback(t *testing.T) {
	t.Run("concurrent transfers serialize on space lock", func(t *testing.T) {
		p := setupPhase4(t)
		p.profiles("owner", "a", "b")
		space, path := p.createSpace("owner")
		p.joinReader(path, "owner", "a")
		p.joinReader(path, "owner", "b")
		current := readJSON[spaces.Space](t, p.expect("GET", path, "owner", 200, ""))

		responses := raceRequests(
			func() *httptest.ResponseRecorder {
				return p.request("POST", path+"/transfer-ownership", "owner", transferBody(current.Revision, "a", "1", "leave"))
			},
			func() *httptest.ResponseRecorder {
				return p.request("POST", path+"/transfer-ownership", "owner", transferBody(current.Revision, "b", "1", "leave"))
			},
		)
		okCount, conflictCount := 0, 0
		var winner string
		for _, resp := range responses {
			switch resp.Code {
			case http.StatusOK:
				okCount++
				winner = readJSON[spaces.TransferResult](t, resp).Successor.Profile.ID
			case http.StatusConflict:
				conflictCount++
				readErrorDetails(t, resp.Code, resp.Body.Bytes(), "stale_version")
			case http.StatusNotFound:
				// If the first transfer committed with leave before the second passed middleware, 404 is also valid.
				conflictCount++
			default:
				t.Fatalf("unexpected concurrent status %d: %s", resp.Code, resp.Body)
			}
		}
		if okCount != 1 || conflictCount != 1 {
			t.Fatalf("expected 1 success and 1 rejection, got ok=%d rejected=%d", okCount, conflictCount)
		}
		var witness string
		var rev int64
		if err := p.database.QueryRow(t.Context(), "SELECT owner_witness, revision FROM shelf.spaces WHERE id=$1", space.ID).Scan(&witness, &rev); err != nil {
			t.Fatal(err)
		}
		if witness != winner || fmt.Sprintf("%d", rev) != "4" {
			t.Fatalf("inconsistent space state after race: witness=%q winner=%q rev=%d", witness, winner, rev)
		}
	})

	t.Run("failure during invite revocation rolls back all updates atomically", func(t *testing.T) {
		p := setupPhase4(t)
		p.profiles("owner", "reader")
		space, path := p.createSpace("owner")
		p.joinReader(path, "owner", "reader")
		invite := readJSON[createdInvite](t, p.expect("POST", path+"/invites", "owner", 201, `{"max_uses":2,"hours":24}`))
		current := readJSON[spaces.Space](t, p.expect("GET", path, "owner", 200, ""))

		if _, err := p.database.Exec(t.Context(), `
			CREATE OR REPLACE FUNCTION shelf.fail_invite_revoke() RETURNS trigger AS $$
			BEGIN
				RAISE EXCEPTION 'simulated revoke failure';
			END;
			$$ LANGUAGE plpgsql;
			CREATE TRIGGER test_fail_invite_revoke BEFORE UPDATE ON shelf.invites
				FOR EACH ROW EXECUTE FUNCTION shelf.fail_invite_revoke();
		`); err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() {
			ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer cancel()
			if _, err := p.database.Exec(ctx, "DROP TRIGGER IF EXISTS test_fail_invite_revoke ON shelf.invites; DROP FUNCTION IF EXISTS shelf.fail_invite_revoke();"); err != nil {
				t.Error(err)
			}
		})

		failed := p.expect("POST", path+"/transfer-ownership", "owner", 500,
			transferBody(current.Revision, "reader", "1", "reader"))
		readErrorDetails(t, failed.Code, failed.Body.Bytes(), "internal_error")

		// Verify every write inside the transaction rolled back.
		var witness string
		var rev int64
		if err := p.database.QueryRow(t.Context(), "SELECT owner_witness, revision FROM shelf.spaces WHERE id=$1", space.ID).Scan(&witness, &rev); err != nil {
			t.Fatal(err)
		}
		if witness != "owner" || fmt.Sprintf("%d", rev) != current.Revision {
			t.Fatalf("space was not rolled back: witness=%q rev=%d want owner/%s", witness, rev, current.Revision)
		}
		members := readJSON[[]policy.Member](t, p.expect("GET", path+"/members", "owner", 200, ""))
		owner := memberByID(t, members, "owner")
		reader := memberByID(t, members, "reader")
		if !owner.Owner || !allFlags(owner) || owner.Version != "1" {
			t.Fatalf("owner was not rolled back: %+v", owner)
		}
		if reader.Owner || !reader.Flags.Track || reader.Flags.Add || reader.Version != "1" {
			t.Fatalf("reader was not rolled back: %+v", reader)
		}
		var revoked bool
		if err := p.database.QueryRow(t.Context(), "SELECT revoked_at IS NOT NULL FROM shelf.invites WHERE id=$1", invite.Invite.ID).Scan(&revoked); err != nil {
			t.Fatal(err)
		}
		if revoked {
			t.Fatal("invite revocation should have rolled back")
		}
	})
}

func TestDriveTransferRequiresNamedRecipient(t *testing.T) {
	p := setupPhase4(t)
	p.profiles("owner", "reader", "admin")
	space, path := p.createSpace("owner")
	p.joinReader(path, "owner", "reader")
	p.joinReader(path, "owner", "admin")
	p.expect("PATCH", path+"/members/admin", "owner", 200, memberPatch("1", false, true, true, true, true, true))
	_, err := p.database.Exec(t.Context(), `INSERT INTO shelf.drive_spaces(space_id,owner_id,google_id,folder_id,credential) VALUES($1,'owner','first','folder','fake')`, space.ID)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if _, err := p.database.Exec(context.Background(), "DELETE FROM shelf.drive_spaces WHERE space_id=$1", space.ID); err != nil {
			t.Error(err)
		}
	})
	current := readJSON[spaces.Space](t, p.expect("GET", path, "owner", 200, ""))
	body := transferBody(current.Revision, "reader", "1", "leave")
	p.expect("POST", path+"/transfer-ownership", "admin", 403, body)
	res := readJSON[spaces.TransferResult](t, p.expect("POST", path+"/transfer-ownership", "owner", 200, body))
	if !res.Pending || res.Successor.Owner {
		t.Fatal("owner changed before Drive acceptance")
	}
	p.expect("POST", path+"/transfer-ownership", "owner", 409, transferBody(current.Revision, "admin", "2", "leave"))
	var valid bool
	err = p.database.QueryRow(t.Context(), `SELECT s.owner_witness='owner' AND t.target_id='reader' AND NOT d.suspended
 FROM shelf.spaces s JOIN shelf.drive_transfers t ON t.space_id=s.id JOIN shelf.drive_spaces d ON d.space_id=s.id WHERE s.id=$1`, space.ID).Scan(&valid)
	if err != nil || !valid {
		t.Fatalf("invalid pending state: %v", err)
	}
}

func TestSingleOwnerMigrationPreservesAdmins(t *testing.T) {
	p := setupPhase4(t)
	ctx := t.Context()
	p.profiles("creator", "other")
	space, path := p.createSpace("creator")
	p.joinReader(path, "creator", "other")
	migrate := func(direction string) {
		t.Helper()
		script, err := migrations.Migrations.ReadFile("migrations/0034_single_owner." + direction + ".sql")
		if err != nil {
			t.Fatal(err)
		}
		if _, err = p.database.Exec(ctx, string(script)); err != nil {
			t.Fatal(err)
		}
	}
	migrate("down")
	if _, err := p.database.Exec(ctx, `UPDATE shelf.members SET is_owner=true,can_add_books=true,can_edit_books=true,
 can_delete_books=true,can_invite=true,can_track_progress=true WHERE space_id=$1 AND user_id='other'`, space.ID); err != nil {
		t.Fatal(err)
	}
	migrate("up")
	var valid bool
	err := p.database.QueryRow(ctx, `SELECT s.owner_witness='creator' AND c.is_owner AND NOT a.is_owner
 AND a.can_add_books AND a.can_edit_books AND a.can_delete_books AND a.can_invite AND a.can_track_progress
 FROM shelf.spaces s JOIN shelf.members c ON c.space_id=s.id AND c.user_id='creator'
 JOIN shelf.members a ON a.space_id=s.id AND a.user_id='other' WHERE s.id=$1`, space.ID).Scan(&valid)
	if err != nil || !valid {
		t.Fatalf("invalid owner migration: %v", err)
	}
}
