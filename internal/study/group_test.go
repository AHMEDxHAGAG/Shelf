package study

import (
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
)

func TestGroupStudyPrivacyClockAndCredit(t *testing.T) {
	db := openTestDB(t)
	id := seedProfilesAndSpace(t, db)
	handler := newTestHandler(db)
	room := "/api/v1/spaces/" + id.String() + "/study-room"
	const a, b = "user_alice", "user_bob"
	request := func(method, path, sub string, body any, code int, out any) {
		t.Helper()
		got := doReq(t, handler, method, path, sub, body)
		if got.Code != code {
			t.Fatalf("%s %s: %d, want %d: %s", method, path, got.Code, code, got.Body)
		}
		if out != nil {
			if err := json.Unmarshal(got.Body.Bytes(), out); err != nil {
				t.Fatal(err)
			}
		}
	}
	start := map[string]any{"minutes": 25}
	request("GET", room, "user_outsider", nil, 404, nil)
	request("POST", room+"/sprint", "user_outsider", start, 404, nil)
	request("POST", room+"/sprint", a, map[string]int{"minutes": 47}, 422, nil)
	request("POST", room+"/sprint", a, start, 204, nil)
	request("POST", room+"/sprint", b, start, 409, nil)
	var alice, bob studyRoom
	request("GET", room, a, nil, 200, &alice)
	request("GET", room, b, nil, 200, &bob)
	if alice.Sprint == nil || bob.Sprint == nil || alice.Sprint.ID != bob.Sprint.ID || !alice.Sprint.FocusUntil.Equal(bob.Sprint.FocusUntil) || bob.Sprint.Joined || !alice.Sprint.Joined || alice.Sprint.BreakUntil.Sub(alice.Sprint.FocusUntil) != 5*time.Minute {
		t.Fatalf("unexpected shared sprint %+v / %+v", alice.Sprint, bob.Sprint)
	}
	var active ActiveResponse
	const personal = "/api/v1/study/sessions"
	request("GET", "/api/v1/study/active", b, nil, 200, &active)
	if active.Session != nil || active.ShareStudyTime {
		t.Fatalf("auto enrolled viewer %+v", active)
	}
	join := map[string]any{"sprint_id": alice.Sprint.ID}
	request("POST", room+"/sprint", b, join, 204, nil)
	request("POST", room+"/sprint", b, join, 409, nil)
	request("POST", personal, b, map[string]string{"label": "double credit"}, 409, nil)
	request("GET", "/api/v1/study/active", b, nil, 200, &active)
	if active.Session == nil || active.Session.SprintID == nil || *active.Session.SprintID != alice.Sprint.ID {
		t.Fatalf("missing sprint timer %+v", active)
	}
	request("POST", personal+"/"+active.Session.ID.String()+"/pause", b, nil, 409, nil)

	// Simulate the focus boundary while all clients are offline.
	if _, err := db.Exec(t.Context(), `UPDATE shelf.study_sessions SET last_resumed_at=now()-interval '90 seconds', sprint_ends_at=now()-interval '10 seconds'`); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(t.Context(), `UPDATE shelf.room_sprints SET focus_until=now()-interval '10 seconds',break_until=now()+interval '290 seconds'`); err != nil {
		t.Fatal(err)
	}
	request("POST", room+"/sprint", b, join, 409, nil)
	request("GET", "/api/v1/study/active", b, nil, 200, &active)
	if active.Session != nil {
		t.Fatalf("expired sprint still running %+v", active.Session)
	}
	var history SessionsResponse
	for pass := 0; pass < 2; pass++ {
		if pass == 1 {
			request("POST", personal, b, map[string]string{"label": "ordinary timer"}, 201, nil)
		}
		request("GET", personal, b, nil, 200, &history)
		if len(history.Sessions) != 1 || history.Sessions[0].ElapsedSeconds != 80 {
			t.Fatalf("unexpected sprint credit %+v", history)
		}
	}
	request("PATCH", "/api/v1/study/privacy", a, map[string]bool{"share_study_time": true}, 200, nil)
	var board LeaderboardResponse
	request("GET", "/api/v1/spaces/"+id.String()+"/study-leaderboard", a, nil, 200, &board)
	if len(board.Entries) != 1 || board.Entries[0].UserID != a || board.Entries[0].TotalSeconds != 80 {
		t.Fatalf("unexpected shared credit %+v", board.Entries)
	}
}

func TestClubPermissionsAndRSVP(t *testing.T) {
	db := openTestDB(t)
	id := seedProfilesAndSpace(t, db)
	handler := newTestHandler(db)
	room := "/api/v1/spaces/" + id.String() + "/study-room"
	const a, b = "user_alice", "user_bob"
	var book uuid.UUID
	if err := db.QueryRow(t.Context(), `INSERT INTO shelf.books(space_id,title,author,norm_title,norm_author,created_by,distinct_slot)
		VALUES($1,'Emma','Austen','emma','austen','user_alice','00000000-0000-0000-0000-000000000000') RETURNING id`, id).Scan(&book); err != nil {
		t.Fatal(err)
	}
	clubs := room + "/sessions"
	request := func(method, path, sub string, body any, code int) string {
		t.Helper()
		got := doReq(t, handler, method, path, sub, body)
		if got.Code != code {
			t.Fatalf("%s %s: %d, want %d: %s", method, path, got.Code, code, got.Body)
		}
		return got.Body.String()
	}
	data := clubDetails{BookID: uuid.New(), Chapter: "Chapter I", StartsAt: time.Now().Add(time.Hour), Weekly: true}
	request("POST", clubs, b, data, 403)
	request("POST", clubs, a, data, 404)
	data.BookID = book
	request("POST", clubs, a, data, 204)
	read := func(sub string) studyRoom {
		var result studyRoom
		raw := request("GET", room, sub, nil, 200)
		if strings.Contains(raw, b) || strings.Contains(raw, a) {
			t.Fatalf("leaked member IDs %s", raw)
		}
		if err := json.Unmarshal([]byte(raw), &result); err != nil {
			t.Fatal(err)
		}
		return result
	}
	initial := read(b)
	if initial.CanSchedule || len(initial.Sessions) != 1 || initial.Sessions[0].Attending {
		t.Fatalf("unexpected meeting %+v", initial)
	}
	path := clubs + "/" + initial.Sessions[0].ID.String()
	for i := 0; i < 2; i++ {
		request("PUT", path+"/rsvp", b, map[string]bool{"attending": true}, 204)
	}
	if got := read(a).Sessions[0]; got.Going != 1 || got.Attending {
		t.Fatalf("RSVP leakage %+v", got)
	}
	data.Chapter = "Chapter II"
	request("PUT", path, b, data, 403)
	request("PUT", path, a, data, 204)
	if got := read(b).Sessions[0]; !got.Attending || got.Chapter != data.Chapter {
		t.Fatalf("lost RSVP %+v", got)
	}
	request("PUT", path+"/rsvp", b, map[string]bool{"attending": false}, 204)
	if read(b).Sessions[0].Going != 0 {
		t.Fatal("did not remove RSVP")
	}
	request("DELETE", path, b, nil, 403)
	request("DELETE", path, a, nil, 204)
	if len(read(a).Sessions) != 0 {
		t.Fatal("cancelled club still listed")
	}
	if nextMeeting(data.StartsAt, data.StartsAt.Add(8*24*time.Hour)) != data.StartsAt.Add(14*24*time.Hour) {
		t.Fatal("incorrect recurring slot")
	}
}
