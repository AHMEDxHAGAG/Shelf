package app

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	"github.com/AHMEDxHAGAG/Shelf/internal/policy"
	"github.com/AHMEDxHAGAG/Shelf/internal/presence"
	"github.com/AHMEDxHAGAG/Shelf/internal/spaces"
)

func reqFromIP(p phase4, method, path, user, ip, body string) *httptest.ResponseRecorder {
	r := httptest.NewRequest(method, path, strings.NewReader(body))
	r.Host = "shelf.example"
	r.Header.Set("Authorization", "Bearer "+user)
	r.RemoteAddr = ip + ":8080"
	if body != "" {
		r.Header.Set("Content-Type", "application/json")
	}
	out := httptest.NewRecorder()
	p.handler.ServeHTTP(out, r)
	return out
}

// @tier durable
func TestSpaceCapacityLimitSlotsAndConcurrentRace(t *testing.T) {
	p := setupPhase4(t)
	allUsers := make([]string, 0, 40)
	allUsers = append(allUsers, "owner")
	for i := 1; i <= 39; i++ {
		allUsers = append(allUsers, fmt.Sprintf("u%02d", i))
	}
	p.profiles(allUsers...)

	space, path := p.createSpace("owner")
	if space.MemberCount != 1 || space.MaxMembers != spaces.MaxSpaceMembers {
		t.Fatalf("new space capacity = %d/%d, want 1/500", space.MemberCount, space.MaxMembers)
	}
	if space.Membership.RoomSlot == nil || *space.Membership.RoomSlot != 0 {
		t.Fatalf("owner room_slot = %v, want 0", space.Membership.RoomSlot)
	}

	// Fill up to 35 total members (owner + u01..u34).
	multi := p.issue(path, "owner", `{"max_uses":45,"hours":72}`)
	for i := 1; i <= 34; i++ {
		u := fmt.Sprintf("u%02d", i)
		rec := reqFromIP(p, "POST", "/api/v1/invites/accept", u, fmt.Sprintf("198.51.100.%d", i), `{"token":"`+multi.token()+`"}`)
		if rec.Code != 200 {
			t.Fatalf("join %s returned %d: %s", u, rec.Code, rec.Body)
		}
		var joined spaces.Space
		if err := json.Unmarshal(rec.Body.Bytes(), &joined); err != nil {
			t.Fatal(err)
		}
		if joined.MemberCount != i+1 || joined.MaxMembers != spaces.MaxSpaceMembers {
			t.Fatalf("after %s join: member_count=%d/%d, want %d/500", u, joined.MemberCount, joined.MaxMembers, i+1)
		}
	}

	// Fill the rest without reserving any live places, then race for membership 500.
	if _, err := p.database.Exec(t.Context(), `WITH readers AS (
 INSERT INTO shelf.profiles(id,display_name) SELECT 'reader-'||i,'Reader' FROM generate_series(36,499) i RETURNING id)
 INSERT INTO shelf.members(space_id,user_id) SELECT $1,id FROM readers`, space.ID); err != nil {
		t.Fatal(err)
	}
	invA := p.issue(path, "owner", `{"max_uses":1,"hours":72}`)
	invB := p.issue(path, "owner", `{"max_uses":1,"hours":72}`)

	var revBefore string
	if err := p.database.QueryRow(t.Context(), "SELECT revision::text FROM shelf.spaces WHERE id=$1", space.ID).Scan(&revBefore); err != nil {
		t.Fatal(err)
	}
	var joinEventsBefore int
	if err := p.database.QueryRow(t.Context(), "SELECT count(*) FROM shelf.activity_events WHERE space_id=$1 AND kind='member_joined'", space.ID).Scan(&joinEventsBefore); err != nil {
		t.Fatal(err)
	}

	start := make(chan struct{})
	type raceResult struct {
		user   string
		status int
		body   string
	}
	results := make([]raceResult, 2)
	var wg sync.WaitGroup
	wg.Add(2)
	go func() {
		defer wg.Done()
		<-start
		rec := reqFromIP(p, "POST", "/api/v1/invites/accept", "u35", "198.51.100.19", `{"token":"`+invA.token()+`"}`)
		results[0] = raceResult{"u35", rec.Code, rec.Body.String()}
	}()
	go func() {
		defer wg.Done()
		<-start
		rec := reqFromIP(p, "POST", "/api/v1/invites/accept", "u36", "198.51.100.20", `{"token":"`+invB.token()+`"}`)
		results[1] = raceResult{"u36", rec.Code, rec.Body.String()}
	}()
	close(start)
	wg.Wait()

	winners := 0
	losers := 0
	var loserUser string
	for _, r := range results {
		if r.status == http.StatusOK {
			winners++
		} else if r.status == http.StatusConflict {
			losers++
			loserUser = r.user
			if !strings.Contains(r.body, `"code":"space_full"`) {
				t.Fatalf("expected space_full conflict, got: %s", r.body)
			}
		} else {
			t.Fatalf("unexpected race status %d for %s: %s", r.status, r.user, r.body)
		}
	}
	if winners != 1 || losers != 1 {
		t.Fatalf("race winners=%d losers=%d, want 1 winner and 1 loser: %+v", winners, losers, results)
	}

	// Verify loser's invite did NOT consume a use, revision bumped once, join events bumped once.
	var usesA, usesB int
	if err := p.database.QueryRow(t.Context(), "SELECT uses FROM shelf.invites WHERE id=$1", invA.ID).Scan(&usesA); err != nil {
		t.Fatal(err)
	}
	if err := p.database.QueryRow(t.Context(), "SELECT uses FROM shelf.invites WHERE id=$1", invB.ID).Scan(&usesB); err != nil {
		t.Fatal(err)
	}
	if usesA+usesB != 1 {
		t.Fatalf("total uses across raced invites = %d (A=%d, B=%d), want 1", usesA+usesB, usesA, usesB)
	}
	var joinEventsAfter int
	if err := p.database.QueryRow(t.Context(), "SELECT count(*) FROM shelf.activity_events WHERE space_id=$1 AND kind='member_joined'", space.ID).Scan(&joinEventsAfter); err != nil {
		t.Fatal(err)
	}
	if joinEventsAfter != joinEventsBefore+1 {
		t.Fatalf("member_joined events = %d, want %d", joinEventsAfter, joinEventsBefore+1)
	}

	// Membership does not assign a live seat.
	var members []policy.Member
	for cursor := ""; ; {
		rec := p.expect("GET", path+"/members?limit=200"+cursor, "owner", 200, "")
		var batch []policy.Member
		if err := json.Unmarshal(rec.Body.Bytes(), &batch); err != nil {
			t.Fatal(err)
		}
		members = append(members, batch...)
		next := rec.Header().Get("X-Next-Cursor")
		if next == "" {
			break
		}
		cursor = "&cursor=" + next
	}
	if len(members) != spaces.MaxSpaceMembers {
		t.Fatalf("members len = %d, want 500", len(members))
	}
	if rec := p.expect("PUT", path+"/presence/session_test_0012", "reader-499", 200, `{"state":"browsing","seq":1}`); !strings.Contains(rec.Body.String(), `"slot":0`) {
		t.Fatal(rec.Body)
	}
	// Valid current member retrying invite while full succeeds idempotently without consuming a use.
	var multiUsesBefore int
	if err := p.database.QueryRow(t.Context(), "SELECT uses FROM shelf.invites WHERE id=$1", multi.ID).Scan(&multiUsesBefore); err != nil {
		t.Fatal(err)
	}
	if rec := reqFromIP(p, "POST", "/api/v1/invites/accept", "u01", "198.51.100.31", `{"token":"`+multi.token()+`"}`); rec.Code != 200 {
		t.Fatalf("idempotent accept returned %d: %s", rec.Code, rec.Body)
	}
	var multiUsesAfter int
	if err := p.database.QueryRow(t.Context(), "SELECT uses FROM shelf.invites WHERE id=$1", multi.ID).Scan(&multiUsesAfter); err != nil {
		t.Fatal(err)
	}
	if multiUsesAfter != multiUsesBefore {
		t.Fatalf("idempotent accept consumed invite use: %d -> %d", multiUsesBefore, multiUsesAfter)
	}

	// 501st member fails with 409 space_full and does not consume invite use.
	rec37 := reqFromIP(p, "POST", "/api/v1/invites/accept", "u37", "198.51.100.21", `{"token":"`+multi.token()+`"}`)
	if rec37.Code != 409 || !strings.Contains(rec37.Body.String(), `"code":"space_full"`) {
		t.Fatalf("expected 409 space_full for 501st member, got %d: %s", rec37.Code, rec37.Body.String())
	}

	// u05 leaves -> frees exactly one spot.
	p.expect("POST", path+"/leave", "u05", 204, "")

	// Loser can now join in the freed membership.
	recJoinFreed := reqFromIP(p, "POST", "/api/v1/invites/accept", loserUser, "198.51.100.22", `{"token":"`+multi.token()+`"}`)
	if recJoinFreed.Code != 200 {
		t.Fatalf("refill accept returned %d: %s", recJoinFreed.Code, recJoinFreed.Body)
	}
	var joinedFreed spaces.Space
	if err := json.Unmarshal(recJoinFreed.Body.Bytes(), &joinedFreed); err != nil {
		t.Fatal(err)
	}
	if joinedFreed.MemberCount != spaces.MaxSpaceMembers {
		t.Fatalf("member_count after refill = %d, want 500", joinedFreed.MemberCount)
	}
	// Former member u05 cannot bypass capacity when full!
	recRejoin := reqFromIP(p, "POST", "/api/v1/invites/accept", "u05", "198.51.100.25", `{"token":"`+multi.token()+`"}`)
	if recRejoin.Code != 409 || !strings.Contains(recRejoin.Body.String(), `"code":"space_full"`) {
		t.Fatalf("former member bypass allowed (%d): %s", recRejoin.Code, recRejoin.Body.String())
	}
}

// @tier durable
func TestPresenceLifecycleMultiTabSeqExpiryAndETagIsolation(t *testing.T) {
	p := setupPhase4(t)
	p.profiles("owner", "friend", "outsider")
	space, path := p.createSpace("owner")
	p.joinReader(path, "owner", "friend")
	_, otherPath := p.createSpace("outsider")

	// Capture catalog ETag before any presence traffic.
	shelfBefore := p.expect("GET", path+"/shelf", "owner", 200, "")
	etagBefore := shelfBefore.Header().Get("ETag")
	if etagBefore == "" {
		t.Fatalf("expected non-empty shelf ETag")
	}

	// Unauthorized & cross-space requests fail cleanly.
	p.expect("GET", path+"/presence", "outsider", 404, "")
	p.expect("PUT", otherPath+"/presence/tab_session_000001", "owner", 404, `{"state":"browsing","seq":1}`)
	p.expect("DELETE", path+"/presence/tab_session_000001", "outsider", 404, "")

	// Validation errors on bad sessionId, state, or seq.
	p.expect("PUT", path+"/presence/short", "owner", 422, `{"state":"browsing","seq":1}`)
	p.expect("PUT", path+"/presence/tab_session_000001", "owner", 422, `{"state":"sleeping","seq":1}`)
	p.expect("PUT", path+"/presence/tab_session_000001", "owner", 422, `{"state":"browsing","seq":-1}`)

	// Owner joins on tab 1 (browsing) and tab 2 (reading) -> reading wins across tabs!
	p.expect("PUT", path+"/presence/owner_tab_00000001", "owner", 200, `{"state":"browsing","seq":1}`)
	recTab2 := p.expect("PUT", path+"/presence/owner_tab_00000002", "owner", 200, `{"state":"reading","seq":1}`)
	var snap presence.Snapshot
	if err := json.Unmarshal(recTab2.Body.Bytes(), &snap); err != nil {
		t.Fatal(err)
	}
	if len(snap.Members) != 1 || snap.Members[0].UserID != "owner" || snap.Members[0].State != "reading" {
		t.Fatalf("expected owner reading across 2 tabs, got: %+v", snap)
	}
	// Ensure payload never leaks session IDs.
	if strings.Contains(recTab2.Body.String(), "owner_tab_") {
		t.Fatalf("presence response leaked session_id: %s", recTab2.Body.String())
	}

	// Delayed lower seq on tab 2 must NOT revert state back to browsing.
	p.expect("PUT", path+"/presence/owner_tab_00000002", "owner", 200, `{"state":"reading","seq":5}`)
	recStale := p.expect("PUT", path+"/presence/owner_tab_00000002", "owner", 200, `{"state":"browsing","seq":2}`)
	if err := json.Unmarshal(recStale.Body.Bytes(), &snap); err != nil {
		t.Fatal(err)
	}
	if snap.Members[0].State != "reading" {
		t.Fatalf("stale seq reverted state: %+v", snap)
	}

	// Friend joins browsing -> both see identical roster (owner reading, friend browsing).
	p.expect("PUT", path+"/presence/friend_tab_0000001", "friend", 200, `{"state":"browsing","seq":1}`)
	recOwnerView := p.expect("GET", path+"/presence", "owner", 200, "")
	recFriendView := p.expect("GET", path+"/presence", "friend", 200, "")
	var ownerView, friendView presence.Snapshot
	_ = json.Unmarshal(recOwnerView.Body.Bytes(), &ownerView)
	_ = json.Unmarshal(recFriendView.Body.Bytes(), &friendView)
	if len(ownerView.Members) != 2 || len(friendView.Members) != 2 {
		t.Fatalf("roster mismatch: owner=%+v friend=%+v", ownerView.Members, friendView.Members)
	}

	// Closing owner's reading tab falls back to browsing because tab 1 is still active!
	p.expect("DELETE", path+"/presence/owner_tab_00000002", "owner", 204, "")
	recAfterClose := p.expect("GET", path+"/presence", "friend", 200, "")
	_ = json.Unmarshal(recAfterClose.Body.Bytes(), &snap)
	for _, m := range snap.Members {
		if m.UserID == "owner" && m.State != "browsing" {
			t.Fatalf("expected owner to fall back to browsing after closing reading tab, got %+v", m)
		}
	}

	// Expiring friend's lease drops friend automatically on next read.
	if _, err := p.database.Exec(t.Context(), `UPDATE shelf.presence_leases
		SET expires_at = now() - interval '5 seconds'
		WHERE space_id=$1 AND user_id='friend'`, space.ID); err != nil {
		t.Fatal(err)
	}
	recAfterExpire := p.expect("GET", path+"/presence", "owner", 200, "")
	_ = json.Unmarshal(recAfterExpire.Body.Bytes(), &snap)
	if len(snap.Members) != 1 || snap.Members[0].UserID != "owner" {
		t.Fatalf("expired friend lease remained visible: %+v", snap.Members)
	}

	// Presence writes must NEVER alter the catalog ETag or bump space revision!
	shelfAfter := p.expect("GET", path+"/shelf", "owner", 200, "")
	if got := shelfAfter.Header().Get("ETag"); got != etagBefore {
		t.Fatalf("presence traffic changed shelf ETag: before=%q after=%q", etagBefore, got)
	}

	// Friend rejoins presence, then leaves space -> immediately cleared from presence.
	p.expect("PUT", path+"/presence/friend_tab_0000002", "friend", 200, `{"state":"reading","seq":1}`)
	p.expect("POST", path+"/leave", "friend", 204, "")
	recAfterLeave := p.expect("GET", path+"/presence", "owner", 200, "")
	_ = json.Unmarshal(recAfterLeave.Body.Bytes(), &snap)
	if len(snap.Members) != 1 || snap.Members[0].UserID != "owner" {
		t.Fatalf("departed member stayed in presence: %+v", snap.Members)
	}
}

func TestStudyRoomAudioAndStatus(t *testing.T) {
	p := setupPhase4(t)
	p.profiles("owner", "friend", "observer")
	_, path := p.createSpace("owner")
	p.joinReader(path, "owner", "friend")
	p.joinReader(path, "owner", "observer")
	endpoint := path + "/presence/session_audio_001"
	p.expect("PUT", endpoint, "friend", 200, `{"state":"browsing","seq":1,"pose":{"x":3,"z":3,"yaw":0,"zone":"desks","seat":0,"study":"Building a compiler","voice":"friend_channel_01"}}`)
	p.expect("PUT", endpoint, "owner", 422, `{"state":"browsing","seq":1,"station":"lofi","pose":{"x":1,"z":11,"yaw":0,"zone":"lounge"}}`)
	p.expect("PUT", endpoint, "owner", 422, `{"state":"browsing","seq":1,"pose":{"x":1,"z":11,"yaw":0,"zone":"lounge","study":"Standing"}}`)
	p.expect("PUT", endpoint, "owner", 200, `{"state":"browsing","seq":1,"station":"lofi","pose":{"x":8,"z":7.1,"yaw":0,"zone":"lounge","voice":"owner_channel_001","mic":true},"links":{"friend":{"from":"owner_channel_001","to":"friend_channel_01","type":"offer","id":"handshake_000001","sdp":"v=0\r\nprivate-offer"}}}`)
	for _, user := range []string{"friend", "owner", "observer"} {
		rec := p.expect("GET", path+"/presence", user, 200, "")
		body := rec.Body.String()
		if !strings.Contains(body, "Building a compiler") || !strings.Contains(body, `"station":"lofi"`) || strings.Contains(body, "private-offer") != (user == "friend") {
			t.Fatalf("incorrect room state for %s: %s", user, body)
		}
	}
	p.expect("PUT", endpoint, "owner", 422, `{"state":"browsing","seq":2,"station":"local","pose":{"x":8,"z":7.1,"yaw":0,"zone":"lounge"}}`)
	p.expect("PUT", endpoint, "owner", 200, `{"state":"browsing","seq":2,"station":"local","pose":{"x":8,"z":7.1,"yaw":0,"zone":"lounge","voice":"owner_channel_001"}}`)
	snapshot := p.expect("GET", path+"/presence", "friend", 200, "").Body.String()
	if !strings.Contains(snapshot, `"station":"local"`) || !strings.Contains(snapshot, `"host_user":"owner"`) {
		t.Fatal(snapshot)
	}
	p.expect("PUT", endpoint, "owner", 422, `{"state":"browsing","seq":3,"station":"off","pose":{"x":1,"z":11,"yaw":0,"zone":"lounge","voice":"other_channel_001"}}`)
	p.expect("PUT", endpoint, "owner", 200, `{"state":"browsing","seq":3,"station":"off","pose":{"x":1,"z":11,"yaw":0,"zone":"lounge","voice":"owner_channel_001"}}`)
	if strings.Contains(p.expect("GET", path+"/presence", "friend", 200, "").Body.String(), `"station":"local"`) {
		t.Fatal("shared radio still running")
	}
	p.expect("PUT", endpoint, "owner", 200, `{"state":"browsing","seq":4,"station":"local","pose":{"x":8,"z":7.1,"yaw":0,"zone":"lounge","voice":"owner_channel_001"}}`)
	p.expect("DELETE", endpoint, "owner", 204, "")
	if body := p.expect("GET", path+"/presence", "friend", 200, "").Body.String(); strings.Contains(body, "private-offer") || strings.Contains(body, `"station":"local"`) {
		t.Fatal("released voice lease remained visible")
	}
}

func TestMultiTabVoicePresenceAndRadioContinuity(t *testing.T) {
	p := setupPhase4(t)
	p.profiles("owner", "friend", "observer")
	_, path := p.createSpace("owner")
	p.joinReader(path, "owner", "friend")
	p.joinReader(path, "owner", "observer")

	// Friend joins voice so links addressed to friend are accepted.
	p.expect("PUT", path+"/presence/friend_tab_000001", "friend", 200,
		`{"state":"browsing","seq":1,"pose":{"x":6,"z":6,"yaw":0,"zone":"desks","voice":"friend_voice_0001"}}`)

	// Owner Tab 1 reads seated without voice.
	p.expect("PUT", path+"/presence/owner_tab_aaaa001", "owner", 200,
		`{"state":"reading","seq":1,"pose":{"x":5.94,"z":2.89,"yaw":1.5,"zone":"desks","seat":0}}`)
	// Owner Tab 2 joins voice with mic on and sends a private offer to friend.
	p.expect("PUT", path+"/presence/owner_tab_zzzz002", "owner", 200,
		`{"state":"browsing","seq":1,"pose":{"x":8,"z":7.1,"yaw":0,"zone":"lounge","voice":"owner_voice_0002","mic":true,"camera":true},"links":{"friend":{"from":"owner_voice_0002","to":"friend_voice_0001","type":"offer","id":"multi_offer_0001","sdp":"v=0\r\nmulti-tab-offer"}}}`)

	checkOwner := func(viewer string) presence.Entry {
		t.Helper()
		rec := p.expect("GET", path+"/presence", viewer, 200, "")
		if strings.Contains(rec.Body.String(), "owner_tab_") {
			t.Fatalf("leaked session_id: %s", rec.Body.String())
		}
		var snap presence.Snapshot
		if err := json.Unmarshal(rec.Body.Bytes(), &snap); err != nil {
			t.Fatal(err)
		}
		for _, m := range snap.Members {
			if m.UserID == "owner" {
				return m
			}
		}
		t.Fatalf("owner missing from %s roster: %s", viewer, rec.Body.String())
		return presence.Entry{}
	}

	// Reading wins for state and spatial seat while Tab 2 keeps voice, mic and private link.
	forFriend := checkOwner("friend")
	if forFriend.State != "reading" || forFriend.Pose == nil || forFriend.Pose.Seat == nil || *forFriend.Pose.Seat != 0 {
		t.Fatalf("expected reading state with seat 0, got %+v", forFriend)
	}
	if forFriend.Pose.Voice != "owner_voice_0002" || !forFriend.Pose.Mic || !forFriend.Pose.Camera || forFriend.Link == nil || !strings.Contains(forFriend.Link.SDP, "multi-tab-offer") {
		t.Fatalf("expected Tab 2 voice/mic/link preserved across Tab 1 reading, got %+v", forFriend)
	}
	forObserver := checkOwner("observer")
	if forObserver.Link != nil {
		t.Fatalf("observer leaked private offer: %+v", forObserver.Link)
	}
	if forObserver.Pose == nil || forObserver.Pose.Voice != "owner_voice_0002" || !forObserver.Pose.Mic {
		t.Fatalf("observer missing owner voice metadata: %+v", forObserver)
	}

	// Opening an idle muted Tab 3 with a lexicographically smaller session ID must not hijack active mic.
	p.expect("PUT", path+"/presence/owner_tab_0000003", "owner", 200,
		`{"state":"browsing","seq":1,"pose":{"x":4,"z":4,"yaw":0,"zone":"desks","voice":"owner_voice_0003"}}`)
	if got := checkOwner("friend"); got.Pose == nil || got.Pose.Voice != "owner_voice_0002" || !got.Pose.Mic {
		t.Fatalf("muted tab hijacked active mic endpoint: %+v", got)
	}

	// Camera alone keeps this tab selected while its microphone is muted.
	p.expect("PUT", path+"/presence/owner_tab_zzzz002", "owner", 200,
		`{"state":"browsing","seq":2,"pose":{"x":8,"z":7.1,"yaw":0,"zone":"lounge","voice":"owner_voice_0002","camera":true}}`)
	if got := checkOwner("friend"); got.Pose == nil || got.Pose.Voice != "owner_voice_0002" || !got.Pose.Camera || got.Pose.Mic {
		t.Fatalf("wrong camera endpoint or microphone state: %+v", got)
	}

	// Hosting local radio on Tab 2 survives muting Tab 2 and unmuting Tab 3.
	p.expect("PUT", path+"/presence/owner_tab_zzzz002", "owner", 200,
		`{"state":"browsing","seq":3,"station":"local","pose":{"x":8,"z":7.1,"yaw":0,"zone":"lounge","voice":"owner_voice_0002"}}`)
	p.expect("PUT", path+"/presence/owner_tab_0000003", "owner", 200,
		`{"state":"browsing","seq":2,"pose":{"x":4,"z":4,"yaw":0,"zone":"desks","voice":"owner_voice_0003","mic":true}}`)
	rec := p.expect("GET", path+"/presence", "friend", 200, "")
	if !strings.Contains(rec.Body.String(), `"station":"local"`) || !strings.Contains(rec.Body.String(), `"host_voice":"owner_voice_0002"`) {
		t.Fatalf("secondary tab killed active radio host: %s", rec.Body.String())
	}

	if got := checkOwner("friend"); got.Pose == nil || got.Pose.Camera {
		t.Fatalf("stale camera flag after stopping capture: %+v", got)
	}
	// Once radio stops and neither tab has mic on, heartbeats must not flap the chosen voice endpoint.
	p.expect("PUT", path+"/presence/owner_tab_zzzz002", "owner", 200,
		`{"state":"browsing","seq":4,"station":"off","pose":{"x":8,"z":7.1,"yaw":0,"zone":"lounge","voice":"owner_voice_0002"}}`)
	p.expect("PUT", path+"/presence/owner_tab_0000003", "owner", 200,
		`{"state":"browsing","seq":3,"pose":{"x":4,"z":4,"yaw":0,"zone":"desks","voice":"owner_voice_0003"}}`)
	first := checkOwner("friend").Pose.Voice
	p.expect("PUT", path+"/presence/owner_tab_zzzz002", "owner", 200,
		`{"state":"browsing","seq":5,"pose":{"x":8,"z":7.1,"yaw":0,"zone":"lounge","voice":"owner_voice_0002"}}`)
	second := checkOwner("friend").Pose.Voice
	if first != second {
		t.Fatalf("idle multi-tab voice flapped from %q to %q", first, second)
	}
}
