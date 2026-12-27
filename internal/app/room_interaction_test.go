package app

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/AHMEDxHAGAG/Shelf/internal/presence"
)

// @tier durable
func TestRoomInteractionMembershipCooldownAndExpiry(t *testing.T) {
	p := setupPhase4(t)
	p.profiles("owner", "friend", "outsider")
	space, path := p.createSpace("owner")
	p.joinReader(path, "owner", "friend")
	endpoint := path + "/presence/tab_session_000001"
	const chat = `{"state":"browsing","seq":1,"message":"hello","pose":{"x":5.94,"z":2.89,"yaw":1.56,"seat":0,"zone":"desks"}}`
	p.expect("PUT", endpoint, "outsider", 404, chat)
	p.expect("PUT", endpoint, "owner", 422, strings.Replace(chat, "hello", strings.Repeat("a", 161), 1))
	p.expect("PUT", endpoint, "owner", 422, strings.Replace(chat, "browsing", "reading", 1))
	p.expect("PUT", endpoint, "owner", 422, strings.Replace(chat, "5.94", "33", 1))
	p.expect("PUT", endpoint, "owner", 200, chat)
	p.expect("PUT", path+"/presence/tab_session_000002", "owner", 429, chat)
	p.expect("PUT", endpoint, "owner", 200, `{"state":"browsing","seq":2,"pose":{"x":4,"z":2,"yaw":0,"zone":"desks"}}`)
	roster := func() presence.Entry {
		rec := p.expect("GET", path+"/presence", "friend", 200, "")
		var snap presence.Snapshot
		if err := json.Unmarshal(rec.Body.Bytes(), &snap); err != nil || len(snap.Members) != 1 {
			t.Fatal("missing speaker")
		}
		return snap.Members[0]
	}
	e := roster()
	if e.Pose == nil || e.Pose.Seat != nil || *e.Pose.X != 4 || e.Message == nil || *e.Message != "hello" || e.MessageUntil == nil {
		t.Fatal("movement erased bubble or kept seat")
	}
	if _, err := p.database.Exec(t.Context(), `UPDATE shelf.presence_leases SET message_at=now()-interval '11 seconds' WHERE space_id=$1`, space.ID); err != nil {
		t.Fatal(err)
	}
	if roster().Message != nil {
		t.Fatal("expired message visible")
	}
	staleRec := p.expect("PUT", endpoint, "owner", 409, chat)
	if !strings.Contains(staleRec.Body.String(), `"code":"stale_version"`) {
		t.Fatalf("expected stale_version on fenced chat PUT, got %s", staleRec.Body.String())
	}
	if roster().Message != nil {
		t.Fatal("stale message resurrected")
	}
	p.expect("PUT", endpoint, "owner", 200, strings.Replace(chat, `"seq":1`, `"seq":3`, 1))
	p.expect("DELETE", endpoint, "owner", 204, "")
	p.expect("PUT", path+"/presence/tab_session_000003", "owner", 429, chat)
}

// @tier durable
func TestRoomTypingMembershipExpiryAndPrivacy(t *testing.T) {
	p := setupPhase4(t)
	p.profiles("owner", "friend", "outsider")
	space, path := p.createSpace("owner")
	p.joinReader(path, "owner", "friend")
	endpoint := path + "/presence/typing_tab_000001"
	roster := func(viewer string) []presence.Entry {
		rec := p.expect("GET", path+"/presence", viewer, 200, "")
		var snap presence.Snapshot
		if err := json.Unmarshal(rec.Body.Bytes(), &snap); err != nil {
			t.Fatal(err)
		}
		return snap.Members
	}

	// Non-members cannot emit typing indicators or read them.
	p.expect("PUT", endpoint, "outsider", 404, `{"state":"browsing","seq":1,"typing":true}`)
	p.expect("GET", path+"/presence", "outsider", 404, "")

	// No typed content or non-boolean typing value is accepted.
	p.expect("PUT", endpoint, "owner", 400, `{"state":"browsing","seq":1,"typing":"secret"}`)
	p.expect("PUT", endpoint, "owner", 400, `{"state":"browsing","seq":1,"typing":true,"draft":"secret"}`)

	// Reading state cannot set typing=true.
	p.expect("PUT", endpoint, "owner", 422, `{"state":"reading","seq":1,"typing":true}`)

	// Browsing member emits ephemeral typing=true; friend sees only typing_until.
	rec := p.expect("PUT", endpoint, "owner", 200, `{"state":"browsing","seq":1,"typing":true}`)
	if strings.Contains(rec.Body.String(), "draft") || strings.Contains(rec.Body.String(), "secret") {
		t.Fatalf("unexpected content in presence payload: %s", rec.Body.String())
	}
	members := roster("friend")
	if len(members) != 1 || members[0].TypingUntil == nil {
		t.Fatalf("expected active typing indicator, got %+v", members)
	}

	// Subsequent pose/heartbeat without typing field preserves active typing window.
	p.expect("PUT", endpoint, "owner", 200, `{"state":"browsing","seq":2}`)
	if got := roster("friend"); len(got) != 1 || got[0].TypingUntil == nil {
		t.Fatalf("heartbeat erased active typing indicator: %+v", got)
	}

	// Expired typing indicator is omitted automatically.
	if _, err := p.database.Exec(t.Context(), `UPDATE shelf.presence_leases SET typing_at=now()-interval '5 seconds' WHERE space_id=$1`, space.ID); err != nil {
		t.Fatal(err)
	}
	if got := roster("friend"); len(got) != 1 || got[0].TypingUntil != nil {
		t.Fatalf("expired typing indicator visible: %+v", got)
	}

	// Stale seq cannot resurrect typing.
	stale := p.expect("PUT", endpoint, "owner", 409, `{"state":"browsing","seq":1,"typing":true}`)
	if !strings.Contains(stale.Body.String(), `"code":"stale_version"`) {
		t.Fatalf("expected stale_version, got %s", stale.Body.String())
	}
	if got := roster("friend"); len(got) != 1 || got[0].TypingUntil != nil {
		t.Fatalf("stale typing resurrected: %+v", got)
	}

	// Sending a message clears typing immediately.
	p.expect("PUT", endpoint, "owner", 200, `{"state":"browsing","seq":3,"typing":true}`)
	p.expect("PUT", endpoint, "owner", 200, `{"state":"browsing","seq":4,"message":"hello"}`)
	if got := roster("friend"); len(got) != 1 || got[0].TypingUntil != nil {
		t.Fatalf("message did not clear typing: %+v", got)
	}

	// Explicit typing=false clears typing immediately.
	p.expect("PUT", endpoint, "owner", 200, `{"state":"browsing","seq":5,"typing":true}`)
	p.expect("PUT", endpoint, "owner", 200, `{"state":"browsing","seq":6,"typing":false}`)
	if got := roster("friend"); len(got) != 1 || got[0].TypingUntil != nil {
		t.Fatalf("typing=false did not clear typing: %+v", got)
	}

	// Switching to reading clears typing immediately.
	p.expect("PUT", endpoint, "owner", 200, `{"state":"browsing","seq":7,"typing":true}`)
	p.expect("PUT", endpoint, "owner", 200, `{"state":"reading","seq":8}`)
	if got := roster("friend"); len(got) != 1 || got[0].TypingUntil != nil {
		t.Fatalf("reading state did not clear typing: %+v", got)
	}

	// Leaving the room clears typing and excludes former member from roster.
	friendEndpoint := path + "/presence/typing_tab_friend"
	p.expect("PUT", friendEndpoint, "friend", 200, `{"state":"browsing","seq":1,"typing":true}`)
	p.expect("POST", path+"/leave", "friend", 204, "")
	for _, m := range roster("owner") {
		if m.UserID == "friend" {
			t.Fatalf("departed member typing still visible: %+v", m)
		}
	}
}
