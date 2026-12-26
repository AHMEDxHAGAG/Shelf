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
