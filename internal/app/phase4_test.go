package app

import (
	"context"
	"crypto/sha256"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/AHMEDxHAGAG/Shelf/internal/auth"
	"github.com/AHMEDxHAGAG/Shelf/internal/books"
	"github.com/AHMEDxHAGAG/Shelf/internal/db"
	"github.com/AHMEDxHAGAG/Shelf/internal/invites"
	"github.com/AHMEDxHAGAG/Shelf/internal/policy"
	"github.com/AHMEDxHAGAG/Shelf/internal/progress"
	"github.com/AHMEDxHAGAG/Shelf/internal/spaces"
	"github.com/google/uuid"
)

const spaceRoot = "/api/v1/spaces"
const baseEdition = `{"label":"Paperback","isbn13":null,"ol_edition_id":null,"pages":null,"toc_source":"manual","chapters":[]}`

type phase4 struct {
	t        *testing.T
	database *db.DB
	handler  http.Handler
}

func setupPhase4(t *testing.T) phase4 {
	t.Helper()
	database := integrationDB(t)
	base, err := auth.BaseURL("https://auth.example")
	if err != nil {
		t.Fatal(err)
	}
	proxy, err := auth.NewProxy(base, "https://shelf.example", auth.UpstreamClient())
	if err != nil {
		t.Fatal(err)
	}
	handler := newHandler(database, proxy, verifyFunc(func(_ context.Context, token string) (string, error) { return token, nil }))
	return phase4{t, database, handler}
}

func (p phase4) profiles(users ...string) {
	p.t.Helper()
	_, err := p.database.Exec(p.t.Context(), "INSERT INTO shelf.profiles (id,display_name) SELECT id,id FROM unnest($1::text[]) id", users)
	if err != nil {
		p.t.Fatal(err)
	}
}

func (p phase4) createSpace(owner string) (spaces.Space, string) {
	p.t.Helper()
	space := readJSON[spaces.Space](p.t, p.expect("POST", spaceRoot, owner, 201, `{"name":"Readers"}`))
	return space, spaceRoot + "/" + space.ID.String()
}

func (p phase4) request(method, path, user, body string) *httptest.ResponseRecorder {
	r := httptest.NewRequest(method, path, strings.NewReader(body))
	r.Host = "shelf.example"
	r.Header.Set("Authorization", "Bearer "+user)
	if body != "" {
		r.Header.Set("Content-Type", "application/json")
	}
	out := httptest.NewRecorder()
	p.handler.ServeHTTP(out, r)
	return out
}

func (p phase4) expect(method, path, user string, status int, body string) *httptest.ResponseRecorder {
	p.t.Helper()
	out := p.request(method, path, user, body)
	if out.Code != status {
		p.t.Fatalf("%s %s as %s returned %d, want %d: %s", method, path, user, out.Code, status, out.Body)
	}
	return out
}

func raceRequests(a, b func() *httptest.ResponseRecorder) [2]*httptest.ResponseRecorder {
	start := make(chan struct{})
	responses := [2]chan *httptest.ResponseRecorder{make(chan *httptest.ResponseRecorder, 1), make(chan *httptest.ResponseRecorder, 1)}
	for i, request := range []func() *httptest.ResponseRecorder{a, b} {
		go func() {
			<-start
			responses[i] <- request()
		}()
	}
	close(start)
	return [2]*httptest.ResponseRecorder{<-responses[0], <-responses[1]}
}

type apiFailure struct {
	Code    string `json:"code"`
	Message string `json:"message"`
	Details struct {
		Digest     string `json:"digest"`
		Count      int    `json:"affected_count"`
		MatchedBy  string `json:"matched_by"`
		Candidates []struct {
			Book     books.Card             `json:"book"`
			Editions []books.EditionSummary `json:"editions"`
		} `json:"candidates"`
		Actions []string `json:"actions"`
	} `json:"details"`
}

func failure(t *testing.T, out *httptest.ResponseRecorder, code string) apiFailure {
	t.Helper()
	response := readJSON[struct {
		Error apiFailure `json:"error"`
	}](t, out).Error
	if response.Code != code {
		t.Fatalf("expected %s, got %d: %s", code, out.Code, out.Body)
	}
	return response
}

func memberPatch(version string, owner, add, edit, deleteBooks, invite, track bool) string {
	return fmt.Sprintf(`{"version":%q,"is_owner":%t,"flags":{"can_add_books":%t,"can_edit_books":%t,
		"can_delete_books":%t,"can_invite":%t,"can_track_progress":%t}}`, version, owner, add, edit, deleteBooks, invite, track)
}

type issuedInvite struct {
	invites.Invite `json:"invite"`
	URL            string `json:"join_url"`
}

func (p phase4) issue(spacePath, creator, body string) issuedInvite {
	p.t.Helper()
	out := p.expect("POST", spacePath+"/invites", creator, 201, body)
	if out.Header().Get("Referrer-Policy") != "no-referrer" {
		p.t.Fatal("invite responses must suppress referrers")
	}
	invite := readJSON[issuedInvite](p.t, out)
	if !strings.HasPrefix(invite.URL, "https://shelf.example/join#token=") {
		p.t.Fatalf("unexpected join URL %q", invite.URL)
	}
	return invite
}

func (i issuedInvite) token() string {
	return strings.TrimPrefix(i.URL, "https://shelf.example/join#token=")
}
func (i issuedInvite) body() string { return fmt.Sprintf(`{"token":%q}`, i.token()) }

func (p phase4) join(invite issuedInvite, subject string) spaces.Space {
	p.t.Helper()
	return readJSON[spaces.Space](p.t, p.expect("POST", "/api/v1/invites/accept", subject, 200, invite.body()))
}

func (p phase4) joinReader(spacePath, creator, subject string) spaces.Space {
	p.t.Helper()
	return p.join(p.issue(spacePath, creator, `{}`), subject)
}

func draft(title, work, isbn, olEdition, chapters string) string {
	value := func(s string) string {
		if s == "" {
			return "null"
		}
		return fmt.Sprintf("%q", s)
	}
	return fmt.Sprintf(`{"title":%q,"author":"É. Reader","description":null,"ol_work_id":%s,"cover_id":null,
		"edition":{"label":"Paperback","isbn13":%s,"ol_edition_id":%s,"pages":null,"toc_source":"manual","chapters":[%s]}}`,
		title, value(work), value(isbn), value(olEdition), chapters)
}

func withDecision(input, flag, hash string) string {
	return strings.TrimSuffix(input, "}") + fmt.Sprintf(`,"decision":{%q:true,"digest":%q}}`, flag, hash)
}

func startTracking(id uuid.UUID, version string) string {
	return fmt.Sprintf(`{"edition_id":%q,"version":%q}`, id, version)
}

func (p phase4) tracking(path, subject string, id uuid.UUID, version string) progress.Mine {
	p.t.Helper()
	return readJSON[progress.Mine](p.t, p.expect("PUT", path+"/progress/me", subject, 200, startTracking(id, version)))
}

// @tier durable
func TestPhase4OwnerInvariant(t *testing.T) {
	p := setupPhase4(t)
	p.profiles("alice", "bob")
	for _, operation := range []string{"demote", "leave", "remove"} {
		t.Run(operation, func(t *testing.T) {
			p.t = t
			space, path := p.createSpace("alice")
			renamed := readJSON[spaces.Space](t, p.expect("PATCH", path, "alice", 200, `{"name":"Renamed","revision":"1"}`))
			if renamed.Name != "Renamed" || renamed.Revision != "2" {
				t.Fatalf("unexpected rename: %+v", renamed)
			}
			failure(t, p.expect("PATCH", path, "alice", 409, `{"name":"Stale","revision":"1"}`), "stale_version")
			p.joinReader(path, "alice", "bob")
			bobPath := path + "/members/bob"
			p.expect("PATCH", bobPath, "alice", 422, memberPatch("1", true, true, true, true, false, true))
			p.expect("PATCH", bobPath, "alice", 422, `{"version":"1","is_owner":false,"flags":{"can_track_progress":true}}`)
			p.expect("PATCH", bobPath, "alice", 200, memberPatch("1", true, true, true, true, true, true))
			failure(t, p.expect("DELETE", bobPath+"?version=1", "alice", 409, ""), "stale_version")
			a, b := func() *httptest.ResponseRecorder {
				return p.request("PATCH", path+"/members/alice", "alice", memberPatch("1", false, false, false, false, false, true))
			}, func() *httptest.ResponseRecorder {
				switch operation {
				case "demote":
					return p.request("PATCH", bobPath, "bob", memberPatch("2", false, false, false, false, false, true))
				case "leave":
					return p.request("POST", path+"/leave", "bob", "")
				default:
					return p.request("DELETE", bobPath+"?version=2", "bob", "")
				}
			}
			result := raceRequests(a, b)
			conflicts, successes := 0, 0
			for _, out := range result {
				switch out.Code {
				case 409:
					failure(t, out, "last_owner")
					conflicts++
				case 200, 204:
					successes++
				default:
					t.Fatalf("unexpected owner race status %d: %s", out.Code, out.Body)
				}
			}
			if conflicts != 1 || successes != 1 {
				t.Fatalf("owner race had %d successes and %d conflicts", successes, conflicts)
			}
			var count int
			var witness string
			var valid bool
			err := p.database.QueryRow(t.Context(), `SELECT count(*)::int, s.owner_witness, bool_or(s.owner_witness=m.user_id)
				FROM shelf.spaces s JOIN shelf.members m ON m.space_id=s.id
				WHERE s.id=$1 AND m.is_owner AND m.left_at IS NULL GROUP BY s.owner_witness`, space.ID).Scan(&count, &witness, &valid)
			if err != nil || count != 1 || !valid {
				t.Fatalf("invalid last owner state: count=%d witness=%q valid=%v err=%v", count, witness, valid, err)
			}
		})
	}
}

// @tier durable
func TestPhase4Invites(t *testing.T) {
	p := setupPhase4(t)
	p.profiles("owner", "a", "b", "outside")
	space, path := p.createSpace("owner")
	const accept = "/api/v1/invites/accept"
	link := p.issue(path, "owner", `{}`)
	if link.MaxUses != 1 || link.ExpiresAt.Sub(link.CreatedAt) != 72*time.Hour || len(link.token()) != 43 {
		t.Fatalf("unexpected invite defaults %+v", link.Invite)
	}
	var hash []byte
	if err := p.database.QueryRow(t.Context(), "SELECT token_hash FROM shelf.invites WHERE id=$1", link.ID).Scan(&hash); err != nil {
		t.Fatal(err)
	}
	if want := sha256.Sum256([]byte(link.token())); string(hash) != string(want[:]) {
		t.Fatalf("stored token hash did not match")
	}
	if member := p.join(link, "owner").Membership; !member.Owner || member.Version != "1" {
		t.Fatalf("joining twice changed owner membership: %+v", member)
	}
	result := raceRequests(
		func() *httptest.ResponseRecorder { return p.request("POST", accept, "a", link.body()) },
		func() *httptest.ResponseRecorder { return p.request("POST", accept, "b", link.body()) },
	)
	winner, loser := "a", "b"
	if result[1].Code == 200 {
		result[0], result[1] = result[1], result[0]
		winner, loser = loser, winner
	}
	if result[0].Code != 200 || result[1].Code != 404 {
		t.Fatalf("invite race got %d and %d: %s %s", result[0].Code, result[1].Code, result[0].Body, result[1].Body)
	}
	spaceAfterJoin := readJSON[spaces.Space](t, result[0])
	if spaceAfterJoin.ID != space.ID || spaceAfterJoin.Revision != "2" ||
		spaceAfterJoin.Membership.Owner || spaceAfterJoin.Membership.Flags != (policy.Flags{Track: true}) {
		t.Fatalf("unexpected joined membership %+v", spaceAfterJoin)
	}
	sameFailure := func(out *httptest.ResponseRecorder) {
		t.Helper()
		if got, want := failure(t, out, "invite_unavailable").Message, failure(t, result[1], "invite_unavailable").Message; got != want {
			t.Fatalf("invite failure revealed its state: %q vs %q", got, want)
		}
	}
	sameFailure(p.expect("POST", accept, loser, 404, `{"token":"invalid"}`))
	p.expect("POST", path+"/invites", "owner", 422, `{"max_uses":101}`)
	p.expect("POST", path+"/invites", "owner", 422, `{"hours":0}`)
	p.expect("PATCH", path+"/members/"+winner, "owner", 200, memberPatch("1", false, false, false, false, true, true))
	personal := p.issue(path, winner, `{"max_uses":8}`)
	ownList := readJSON[[]invites.Invite](t, p.expect("GET", path+"/invites", winner, 200, ""))
	all := readJSON[[]invites.Invite](t, p.expect("GET", path+"/invites", "owner", 200, ""))
	if len(ownList) != 1 || ownList[0].ID != personal.ID || len(all) != 2 || all[1].ID != link.ID || all[1].Uses != 1 {
		t.Fatalf("bad invite visibility or usage: %+v / %+v", ownList, all)
	}
	hidden := failure(t, p.expect("DELETE", path+"/invites/"+link.ID.String(), winner, 404, ""), "unavailable")
	absent := failure(t, p.expect("DELETE", path+"/invites/"+uuid.NewString(), winner, 404, ""), "unavailable")
	if hidden.Message != absent.Message {
		t.Fatal("revocation revealed a hidden invite")
	}
	p.joinReader(path, "owner", "outside")
	failure(t, p.expect("DELETE", path+"/invites/"+link.ID.String(), "outside", 403, ""), "forbidden")
	p.expect("PATCH", path+"/members/"+winner, "owner", 200, memberPatch("2", false, false, false, false, false, true))
	sameFailure(p.expect("POST", accept, loser, 404, personal.body()))
	var stamped bool
	if err := p.database.QueryRow(t.Context(), "SELECT revoked_at IS NOT NULL FROM shelf.invites WHERE id=$1", personal.ID).
		Scan(&stamped); err != nil || !stamped {
		t.Fatalf("grant removal did not stamp revoked_at: %v", err)
	}
	expired := p.issue(path, "owner", `{"hours":1}`)
	if _, err := p.database.Exec(t.Context(), `UPDATE shelf.invites SET created_at=now()-interval '2 hours',
		expires_at=now()-interval '1 hour' WHERE id=$1`, expired.ID); err != nil {
		t.Fatal(err)
	}
	sameFailure(p.expect("POST", accept, loser, 404, expired.body()))
	revoked := p.issue(path, "owner", `{}`)
	p.expect("DELETE", path+"/invites/"+revoked.ID.String(), "owner", 204, "")
	p.expect("DELETE", path+"/invites/"+revoked.ID.String(), "owner", 204, "")
	sameFailure(p.expect("POST", accept, loser, 404, revoked.body()))

	unsynced := p.joinReader(path, "owner", "unsynced")
	if unsynced.Membership.Profile.ID != "unsynced" || unsynced.Membership.Flags != (policy.Flags{Track: true}) {
		t.Fatalf("a newly authenticated subject could not join: %+v", unsynced)
	}

}

// @tier durable
func TestPhase4DuplicateRaces(t *testing.T) {
	p := setupPhase4(t)
	p.profiles("owner", "editor", "reader", "outsider")
	for _, test := range []struct {
		name, one, two, code, kind string
	}{
		{"work", draft("First", "/works/ol12w", "", "", ""), draft("Second", "OL12W", "", "", ""), "duplicate_book", "ol_work_id"},
		{"isbn", draft("First", "", "0-306-40615-2", "", ""), draft("Second", "", "9780306406157", "", ""), "duplicate_book", "isbn13"},
		{"edition", draft("First", "", "", "/books/ol91m", ""), draft("Second", "", "", "OL91M", ""), "duplicate_book", "ol_edition_id"},
		{"manual", draft("Ｓtraße—Guide", "", "", "", ""), draft("STRASSE guide", "", "", "", ""), "possible_duplicate", "title_author"},
	} {
		t.Run(test.name, func(t *testing.T) {
			p.t = t
			space, path := p.createSpace("owner")
			p.joinReader(path, "owner", "editor")
			p.joinReader(path, "owner", "reader")
			p.expect("PATCH", path+"/members/editor", "owner", 200, memberPatch("1", false, true, false, false, false, true))
			root := path + "/books"
			result := raceRequests(
				func() *httptest.ResponseRecorder { return p.request("POST", root, "owner", test.one) },
				func() *httptest.ResponseRecorder { return p.request("POST", root, "editor", test.two) },
			)
			if result[1].Code == 201 {
				result[0], result[1] = result[1], result[0]
			}
			if result[0].Code != 201 || result[1].Code != 409 {
				t.Fatalf("duplicate race got %d and %d: %s %s", result[0].Code, result[1].Code, result[0].Body, result[1].Body)
			}
			book := readJSON[books.Book](t, result[0])
			details := failure(t, result[1], test.code).Details
			if details.MatchedBy != test.kind || len(details.Candidates) != 1 || details.Candidates[0].Book.ID != book.ID || len(details.Candidates[0].Editions) != 1 {
				t.Fatalf("wrong duplicate candidate: %+v", details)
			}
			bookPath := root + "/" + book.ID.String()
			failure(t, p.expect("GET", bookPath, "outsider", 404, ""), "unavailable")
			failure(t, p.expect("POST", root, "outsider", 404, "{}"), "unavailable")
			failure(t, p.expect("POST", root, "reader", 403, test.one), "forbidden")
			failure(t, p.expect("PATCH", bookPath, "reader", 403, "{}"), "forbidden")
			failure(t, p.expect("POST", bookPath+"/delete", "reader", 403, "{}"), "forbidden")
			failure(t, p.expect("POST", path+"/invites", "reader", 403, "{}"), "forbidden")
			p.tracking(bookPath, "owner", book.Editions[0].ID, "0")
			p.tracking(bookPath, "editor", book.Editions[0].ID, "0")
			var canonical, records int
			if err := p.database.QueryRow(t.Context(), `SELECT (SELECT count(*) FROM shelf.books WHERE space_id=$1),
				(SELECT count(*) FROM shelf.tracking WHERE space_id=$1 AND book_id=$2)`, space.ID, book.ID).Scan(&canonical, &records); err != nil || canonical != 1 || records != 2 {
				t.Fatalf("wrong duplicate/tracking counts: %d %d %v", canonical, records, err)
			}
		})
	}
}

// @tier durable
func TestPhase4EditionsTrashAndPagination(t *testing.T) {
	p := setupPhase4(t)
	p.profiles("owner", "reader")
	_, path := p.createSpace("owner")
	p.joinReader(path, "owner", "reader")
	root := path + "/books"
	book := readJSON[books.Book](t, p.expect("POST", root, "owner", 201, draft("Guide", "OL8W", "", "", `{"title":"First"},{"title":"Second"},{"title":"Third"}`)))
	bookPath := root + "/" + book.ID.String()
	editionID := book.Editions[0].ID
	editionPath := bookPath + "/editions/" + editionID.String()
	edition := readJSON[books.Edition](t, p.expect("GET", editionPath, "owner", 200, ""))
	first, second, third := edition.Chapters[0], edition.Chapters[1], edition.Chapters[2]
	alternate := readJSON[books.Edition](t, p.expect("POST", bookPath+"/editions", "owner", 201,
		strings.Replace(baseEdition, `"isbn13":null`, `"isbn13":"9780306406157"`, 1)))
	updated := readJSON[books.Edition](t, p.expect("PATCH", bookPath+"/editions/"+alternate.ID.String(), "owner", 200,
		`{"version":"1","label":"Electronic","pages":120,"ol_edition_id":"/books/ol91m"}`))
	if updated.Version != "2" || updated.OLEditionID == nil || *updated.OLEditionID != "OL91M" || updated.Label != "Electronic" {
		t.Fatalf("edition patch lost metadata: %+v", updated)
	}
	failure(t, p.expect("PATCH", editionPath, "owner", 409, `{"version":"1","isbn13":"0-306-40615-2"}`), "duplicate_book")
	p.tracking(bookPath, "reader", editionID, "0")
	p.tracking(bookPath, "owner", editionID, "0")
	checkPath := editionPath + "/chapters/" + first.ID.String() + "/check"
	checked := readJSON[progress.Mine](t, p.expect("PUT", checkPath, "reader", 200,
		`{"checked":true,"version":"1","edition_version":"1"}`))
	if checked.Percent == nil || *checked.Percent != 33 {
		t.Fatalf("expected floor percentage: %+v", checked)
	}
	switched := p.tracking(bookPath, "reader", alternate.ID, checked.Version)
	if switched.Percent != nil || switched.Total != 0 || len(switched.Checked) != 0 {
		t.Fatalf("empty edition has progress: %+v", switched)
	}
	back := p.tracking(bookPath, "reader", editionID, switched.Version)
	if len(back.Checked) != 1 || back.Checked[0] != first.ID {
		t.Fatalf("switching erased a check: %+v", back)
	}
	reorder := fmt.Sprintf(`{"version":"1","toc_source":"paste","chapters":[{"id":%q,"title":"Third"},{"id":%q,"title":"First"},{"id":%q,"title":"Second"}]}`, third.ID, first.ID, second.ID)
	reordered := readJSON[books.Edition](t, p.expect("PUT", editionPath+"/chapters", "owner", 200, reorder))
	if reordered.Version != "2" || reordered.Chapters[0].ID != third.ID || reordered.Chapters[1].ID != first.ID || reordered.Chapters[2].Position != 2 {
		t.Fatalf("reorder changed stable chapter identities: %+v", reordered)
	}
	remove := fmt.Sprintf(`{"version":"2","toc_source":"paste","chapters":[{"id":%q,"title":"Third"},{"title":"New"}]}`, third.ID)
	old := failure(t, p.expect("PUT", editionPath+"/chapters", "owner", 409, remove), "confirmation_required").Details
	p.expect("PUT", checkPath, "owner", 200, `{"checked":true,"version":"1","edition_version":"2"}`)
	oldRetry := strings.TrimSuffix(remove, "}") + fmt.Sprintf(`,"confirm_removal":%q}`, old.Digest)
	current := failure(t, p.expect("PUT", editionPath+"/chapters", "owner", 409, oldRetry), "confirmation_required").Details
	if old.Count != 1 || current.Count != 2 || old.Digest == "" || old.Digest == current.Digest {
		t.Fatalf("changed checks did not invalidate digest: %+v %+v", old, current)
	}
	retry := strings.TrimSuffix(remove, "}") + fmt.Sprintf(`,"confirm_removal":%q}`, current.Digest)
	short := readJSON[books.Edition](t, p.expect("PUT", editionPath+"/chapters", "owner", 200, retry))
	if len(short.Chapters) != 2 || short.Chapters[0].ID != third.ID || short.Chapters[1].ID == uuid.Nil || short.Chapters[1].ID == first.ID {
		t.Fatalf("bad retirement result: %+v", short)
	}
	status := readJSON[progress.Progress](t, p.expect("GET", bookPath+"/progress", "reader", 200, ""))
	if status.Mine.Done != 0 || status.Mine.Total != 2 || len(status.Mine.Checked) != 0 {
		t.Fatalf("retired chapter counted in live progress: %+v", status.Mine)
	}
	var checks int
	if err := p.database.QueryRow(t.Context(), "SELECT count(*) FROM shelf.chapter_checks WHERE chapter_id=$1", first.ID).Scan(&checks); err != nil || checks != 2 {
		t.Fatalf("historical checks missing: %d %v", checks, err)
	}
	p.expect("POST", path+"/leave", "reader", 204, "")
	currentBook := readJSON[books.Book](t, p.expect("GET", bookPath, "owner", 200, ""))
	if len(currentBook.Readers) != 1 || currentBook.Readers[0].UserID != "owner" {
		t.Fatalf("departed reader still visible: %+v", currentBook.Readers)
	}
	deleteBody := fmt.Sprintf(`{"version":%q}`, currentBook.Version)
	confirmation := failure(t, p.expect("POST", bookPath+"/delete", "owner", 409, deleteBody), "confirmation_required").Details
	if confirmation.Count != 1 || confirmation.Digest == "" {
		t.Fatalf("delete ignored a former member: %+v", confirmation)
	}
	p.expect("POST", bookPath+"/delete", "owner", 204,
		fmt.Sprintf(`{"version":%q,"confirmation":%q}`, currentBook.Version, confirmation.Digest))
	p.expect("GET", bookPath, "owner", 404, "")
	type deleted struct {
		Items []struct {
			books.Card
			DeletedBy string    `json:"deleted_by"`
			DeletedAt time.Time `json:"deleted_at"`
		} `json:"items"`
	}
	trash := readJSON[deleted](t, p.expect("GET", path+"/trash?limit=1", "owner", 200, ""))
	if len(trash.Items) != 1 || trash.Items[0].ID != book.ID || trash.Items[0].DeletedBy != "owner" || trash.Items[0].DeletedAt.IsZero() {
		t.Fatalf("unexpected trash item %+v", trash.Items)
	}
	replacement := draft("Guide II", "", "9780306406157", "", "")
	reuse := failure(t, p.expect("POST", root, "owner", 409, replacement), "deleted_match").Details
	newBook := readJSON[books.Book](t, p.expect("POST", root, "owner", 201, withDecision(replacement, "create_new_after_delete", reuse.Digest)))
	restore := fmt.Sprintf(`{"version":%q}`, trash.Items[0].Version)
	conflict := failure(t, p.expect("POST", bookPath+"/restore", "owner", 409, restore), "restore_conflict").Details
	if conflict.MatchedBy != "isbn13" || len(conflict.Candidates) != 1 || conflict.Candidates[0].Book.ID != newBook.ID {
		t.Fatalf("restore failed to identify alternate edition conflict: %+v", conflict)
	}
	p.expect("PATCH", root+"/"+newBook.ID.String()+"/editions/"+newBook.Editions[0].ID.String(), "owner", 200, `{"version":"1","isbn13":null}`)
	restored := readJSON[books.Book](t, p.expect("POST", bookPath+"/restore", "owner", 200, restore))
	if restored.ID != book.ID || restored.Editions[1].ISBN == nil {
		t.Fatalf("restore lost identity: %+v", restored)
	}
	rejoined := p.joinReader(path, "owner", "reader")
	if rejoined.Membership.Flags != (policy.Flags{Track: true}) {
		t.Fatalf("rejoin did not reset flags: %+v", rejoined)
	}
	history := readJSON[progress.Progress](t, p.expect("GET", bookPath+"/progress", "reader", 200, ""))
	if history.Mine == nil || history.Mine.EditionID != editionID || history.Mine.Version != back.Version {
		t.Fatalf("rejoin lost tracking: %+v", history.Mine)
	}

	type bookPage struct {
		Items []books.Card `json:"items"`
		Next  *string      `json:"next_cursor"`
	}
	firstPage := readJSON[bookPage](t, p.expect("GET", root+"?limit=1&q=GUIDE", "reader", 200, ""))
	if len(firstPage.Items) != 1 || firstPage.Next == nil || firstPage.Items[0].ID != book.ID || len(firstPage.Items[0].Readers) != 2 {
		t.Fatalf("unexpected first book page %+v", firstPage)
	}
	cursor := url.QueryEscape(*firstPage.Next)
	nextPage := readJSON[bookPage](t, p.expect("GET", root+"?limit=1&q=guide&cursor="+cursor, "reader", 200, ""))
	if len(nextPage.Items) != 1 || nextPage.Items[0].ID != newBook.ID || nextPage.Next != nil {
		t.Fatalf("unexpected second book page %+v", nextPage)
	}
	p.expect("GET", root+"?q=another&cursor="+cursor, "reader", 422, "")

	manual := readJSON[books.Book](t, p.expect("POST", root, "owner", 201, draft("Manual", "", "", "", "")))
	manualPath := root + "/" + manual.ID.String()
	p.expect("POST", manualPath+"/delete", "owner", 204, `{"version":"1"}`)
	manualTwin := draft("MANUAL", "", "", "", "")
	deletedMatch := failure(t, p.expect("POST", root, "owner", 409, manualTwin), "deleted_match").Details
	p.expect("POST", root, "owner", 201, withDecision(manualTwin, "create_new_after_delete", deletedMatch.Digest))
	prompt := failure(t, p.expect("POST", manualPath+"/restore", "owner", 409, `{"version":"2"}`), "possible_duplicate").Details
	confirmed := readJSON[books.Book](t, p.expect("POST", manualPath+"/restore", "owner", 200,
		withDecision(`{"version":"2"}`, "confirm_distinct", prompt.Digest)))
	if confirmed.ID != manual.ID || confirmed.Version != "3" {
		t.Fatalf("confirmed restore did not retain identity: %+v", confirmed)
	}

}

// @tier durable
func TestPhase4IdentityConflictsAndCovers(t *testing.T) {
	p := setupPhase4(t)
	p.profiles("owner", "adder")
	space, path := p.createSpace("owner")
	foreign, foreignPath := p.createSpace("owner")
	p.joinReader(path, "owner", "adder")
	p.expect("PATCH", path+"/members/adder", "owner", 200, memberPatch("1", false, true, false, false, false, false))
	root := path + "/books"
	guide := readJSON[books.Book](t, p.expect("POST", root, "owner", 201, draft("Guide", "OL1W", "9780306406157", "", "")))
	other := readJSON[books.Book](t, p.expect("POST", root, "owner", 201, draft("Other", "OL2W", "", "OL9M", "")))
	for _, input := range []string{
		draft("Conflict", "OL1W", "", "OL9M", ""),
		draft("Conflict", "OL2W", "9780306406157", "", ""),
	} {
		conflict := failure(t, p.expect("POST", root, "owner", 409, input), "identity_conflict").Details
		if len(conflict.Candidates) != 2 {
			t.Fatalf("conflicting strong identifiers did not report both candidates: %+v", conflict)
		}
	}
	deniedActions := failure(t, p.expect("POST", root, "adder", 409, draft("Conflict", "OL1W", "", "", "")), "duplicate_book").Details.Actions
	if len(deniedActions) != 1 || deniedActions[0] != "add_edition" {
		t.Fatalf("duplicate granted an unauthorized action: %v", deniedActions)
	}
	twin := draft("GUIDE", "", "", "", "")
	first := failure(t, p.expect("POST", root, "owner", 409, twin), "possible_duplicate").Details
	guidePath := root + "/" + guide.ID.String()
	p.expect("PATCH", guidePath, "owner", 200, `{"version":"1","fields":{"description":"Changed"}}`)
	current := failure(t, p.expect("POST", root, "owner", 409, withDecision(twin, "confirm_distinct", first.Digest)), "possible_duplicate").Details
	if first.Digest == "" || current.Digest == first.Digest {
		t.Fatal("a candidate version change did not invalidate confirmation")
	}
	distinct := readJSON[books.Book](t, p.expect("POST", root, "owner", 201, withDecision(twin, "confirm_distinct", current.Digest)))
	all := failure(t, p.expect("POST", root, "owner", 409, twin), "possible_duplicate").Details
	if len(all.Candidates) != 2 || distinct.ID == guide.ID {
		t.Fatalf("distinct copies were missing from normalized matches: %+v", all)
	}
	otherPath := root + "/" + other.ID.String()
	failure(t, p.expect("POST", otherPath+"/editions", "owner", 409,
		strings.Replace(baseEdition, `"isbn13":null`, `"isbn13":"9780306406157"`, 1)), "identity_conflict")
	patch := `{"version":"1","fields":{"title":"Guide"}}`
	rename := failure(t, p.expect("PATCH", otherPath, "owner", 409, patch), "possible_duplicate").Details
	p.expect("PATCH", otherPath, "owner", 200, withDecision(patch, "confirm_distinct", rename.Digest))
	wrongParent := foreignPath + "/books/" + guide.ID.String()
	failure(t, p.expect("PATCH", wrongParent, "owner", 404, `{"version":"2","fields":{"title":"Wrong space"}}`), "unavailable")
	for _, fixture := range []struct {
		space    uuid.UUID
		retiring bool
		want     int
	}{
		{foreign.ID, false, 422},
		{space.ID, true, 422},
		{space.ID, false, 200},
	} {
		id := uuid.New()
		_, err := p.database.Exec(t.Context(), `INSERT INTO shelf.covers (id,space_id,uploader,blob_path,public_url,mime,bytes,retiring_at)
			VALUES ($1,$2,'owner',$3,$4,'image/jpeg',100,CASE WHEN $5::boolean THEN now() END)`,
			id, fixture.space, id.String(), "https://covers.example/"+id.String(), fixture.retiring)
		if err != nil {
			t.Fatal(err)
		}
		out := p.expect("PATCH", guidePath, "owner", fixture.want, fmt.Sprintf(`{"version":"2","fields":{"cover_id":%q}}`, id))
		if fixture.want == 200 {
			book := readJSON[books.Book](t, out)
			if book.Cover == nil || book.Cover.ID != id {
				t.Fatalf("cover was not attached: %+v", book.Cover)
			}
		}
	}
}

// @tier durable
func TestPhase4UniqueViolationRequeriesWinner(t *testing.T) {
	p := setupPhase4(t)
	p.profiles("owner")
	space, path := p.createSpace("owner")
	root := path + "/books"
	winner := readJSON[books.Book](t, p.expect("POST", root, "owner", 201, draft("Winner", "", "", "", "")))
	tx, err := p.database.Begin(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback(context.Background())
	// This independent write claims a partial-index key without taking the
	// app's space lock. The API sees the old row until its INSERT reaches the index.
	if _, err := tx.Exec(t.Context(), "UPDATE shelf.books SET ol_work_id='OL999W' WHERE id=$1", winner.ID); err != nil {
		t.Fatal(err)
	}
	result := make(chan *httptest.ResponseRecorder, 1)
	go func() {
		result <- p.request("POST", root, "owner", draft("Contender", "OL999W", "", "", ""))
	}()
	deadline := time.Now().Add(3 * time.Second)
	for {
		var waiting bool
		err := p.database.QueryRow(t.Context(), `SELECT EXISTS(SELECT 1 FROM pg_stat_activity
			WHERE wait_event_type='Lock' AND query LIKE 'INSERT INTO shelf.books%')`).Scan(&waiting)
		if err != nil {
			t.Fatal(err)
		}
		if waiting {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("the duplicate insert did not reach the index lock")
		}
		time.Sleep(5 * time.Millisecond)
	}
	if err := tx.Commit(t.Context()); err != nil {
		t.Fatal(err)
	}
	out := <-result
	if out.Code != 409 {
		t.Fatalf("unique violation returned %d: %s", out.Code, out.Body)
	}
	match := failure(t, out, "duplicate_book").Details
	if match.MatchedBy != "ol_work_id" || len(match.Candidates) != 1 || match.Candidates[0].Book.ID != winner.ID {
		t.Fatalf("unique violation mapped to the wrong candidate: %+v", match)
	}
	var count int
	if err := p.database.QueryRow(t.Context(), "SELECT count(*) FROM shelf.books WHERE space_id=$1", space.ID).Scan(&count); err != nil || count != 1 {
		t.Fatalf("duplicate write escaped rollback: %d %v", count, err)
	}
}

// @tier durable
func TestPhase4ProviderAndCoverHooksSharePolicy(t *testing.T) {
	p := setupPhase4(t)
	p.profiles("owner", "editor", "reader", "outsider")
	_, path := p.createSpace("owner")
	p.joinReader(path, "owner", "editor")
	p.joinReader(path, "owner", "reader")
	p.expect("PATCH", path+"/members/editor", "owner", 200, memberPatch("1", false, false, true, false, false, false))
	serve := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.PathValue("spaceId") == "" || auth.Subject(r.Context()) == "" {
			t.Error("extension did not receive its authenticated route")
		}
		w.WriteHeader(http.StatusNoContent)
	})
	p.handler = newHandlerWith(p.database, nil, verifyFunc(func(_ context.Context, token string) (string, error) {
		return token, nil
	}), Handlers{ProvidersHandler: serve, CoversHandler: serve})
	for _, route := range []struct{ method, suffix string }{
		{"GET", "/search"},
		{"GET", "/providers/ol/OL1W"},
		{"POST", "/covers/upload"},
		{"POST", "/covers/copy"},
	} {
		failure(t, p.expect(route.method, path+route.suffix, "outsider", 404, ""), "unavailable")
		failure(t, p.expect(route.method, path+route.suffix, "reader", 403, ""), "forbidden")
		p.expect(route.method, path+route.suffix, "editor", 204, "")
	}
}

func TestShelfPlacementSharedAcrossMembers(t *testing.T) {
	p := setupPhase4(t)
	p.profiles("owner", "reader")
	_, path := p.createSpace("owner")
	p.joinReader(path, "owner", "reader")
	body := strings.Replace(draft("Bay book", "", "", "", ""), "{", `{"book_size":"landscape","shelf_bay_id":"rear_bay_4","shelf_row_id":"rear_bay_4_r2",`, 1)
	p.expect("POST", path+"/books", "owner", 422, strings.Replace(body, "rear_bay_4_r2", "rear_bay_1_r2", 1))
	p.expect("POST", path+"/books", "owner", 201, body)
	snapshot := readJSON[struct {
		Revision string
		Books    []books.Card `json:"books"`
	}](t, p.expect("GET", path+"/shelf", "reader", 200, ""))
	if len(snapshot.Books) != 1 || snapshot.Books[0].BookSize == nil || *snapshot.Books[0].BookSize != "landscape" || snapshot.Books[0].ShelfBayID == nil || *snapshot.Books[0].ShelfBayID != "rear_bay_4" || snapshot.Books[0].ShelfRowID == nil || *snapshot.Books[0].ShelfRowID != "rear_bay_4_r2" {
		t.Fatalf("missing placement: %+v", snapshot.Books)
	}

	move := fmt.Sprintf(`{"revision":%q,"section":0,"rows":{"west_bay_2_r1":[%q]}}`, snapshot.Revision, snapshot.Books[0].ID.String())
	p.expect("PUT", path+"/shelf", "reader", 403, move)
	p.expect("PUT", path+"/shelf", "owner", 422, strings.Replace(move, "west_bay_2_r1", "west_bay_2_r8", 1))
	p.expect("PUT", path+"/shelf", "owner", 204, move)
	p.expect("PUT", path+"/shelf", "owner", 409, move)
	moved := readJSON[struct{ Books []books.Card }](t, p.expect("GET", path+"/shelf", "reader", 200, "")).Books[0]
	if moved.ShelfRowID == nil || *moved.ShelfRowID != "west_bay_2_r1" || moved.ShelfPosition == nil || *moved.ShelfPosition != 0 {
		t.Fatalf("move not shared: %+v", moved)
	}

	p.expect("POST", path+"/books", "owner", 201, draft("Another title", "", "", "", ""))
	type shelfSnapshot struct {
		Revision string
		Books    []books.Card
	}
	readShelf := func() shelfSnapshot {
		return readJSON[shelfSnapshot](t, p.expect("GET", path+"/shelf", "reader", 200, ""))
	}
	two := readShelf()
	first, second := two.Books[0].ID.String(), two.Books[1].ID.String()
	reorder := fmt.Sprintf(`{"revision":%q,"section":0,"rows":{"west_bay_2_r1":[%q,%q]}}`, two.Revision, second, first)
	p.expect("PUT", path+"/shelf", "owner", 422, strings.Replace(reorder, second, first, 1))
	p.expect("PUT", path+"/shelf", "owner", 204, reorder)
	for _, card := range readShelf().Books {
		expected := 0
		if card.ID.String() == first {
			expected = 1
		}
		if card.ShelfPosition == nil || *card.ShelfPosition != expected {
			t.Fatalf("wrong position: %+v", card)
		}
	}
}
