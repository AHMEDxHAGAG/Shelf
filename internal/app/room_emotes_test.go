package app

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/AHMEDxHAGAG/Shelf/internal/presence"
)

// @tier durable
func TestRoomEmotesValidationCooldownOptOutAndExpiry(t *testing.T) {
	p := setupPhase4(t)
	p.profiles("owner", "friend", "far", "outsider")
	space, path := p.createSpace("owner")
	p.joinReader(path, "owner", "friend")
	p.joinReader(path, "owner", "far")

	ownerEp := path + "/presence/emote_owner_00001"
	friendEp := path + "/presence/emote_friend_0001"
	farEp := path + "/presence/emote_far_000001"

	// Outsiders cannot send emotes.
	p.expect("PUT", ownerEp, "outsider", 404, `{"state":"browsing","seq":1,"emote":{"kind":"wave"}}`)

	// Place owner and friend close together, and far across the room.
	p.expect("PUT", ownerEp, "owner", 200, `{"state":"browsing","seq":1,"pose":{"x":5.0,"z":4.0,"yaw":0,"zone":"desks"}}`)
	p.expect("PUT", friendEp, "friend", 200, `{"state":"browsing","seq":1,"pose":{"x":6.2,"z":4.5,"yaw":0,"zone":"desks"}}`)
	p.expect("PUT", farEp, "far", 200, `{"state":"browsing","seq":1,"pose":{"x":14.0,"z":10.0,"yaw":0,"zone":"lounge"}}`)

	// Reject invalid kinds, non-targeted with target, reading state, self-bonk.
	p.expect("PUT", ownerEp, "owner", 422, `{"state":"browsing","seq":2,"emote":{"kind":"punch"}}`)
	p.expect("PUT", ownerEp, "owner", 422, `{"state":"browsing","seq":2,"emote":{"kind":"wave","target_user_id":"friend"}}`)
	p.expect("PUT", ownerEp, "owner", 422, `{"state":"reading","seq":2,"emote":{"kind":"cheer"}}`)
	p.expect("PUT", ownerEp, "owner", 422, `{"state":"browsing","seq":2,"pose":{"x":5.0,"z":4.0,"yaw":0,"zone":"desks"},"emote":{"kind":"bonk","target_user_id":"owner"}}`)
	// Reject bonk against far friend and outsider.
	p.expect("PUT", ownerEp, "owner", 422, `{"state":"browsing","seq":2,"pose":{"x":5.0,"z":4.0,"yaw":0,"zone":"desks"},"emote":{"kind":"bonk","target_user_id":"far"}}`)
	p.expect("PUT", ownerEp, "owner", 422, `{"state":"browsing","seq":2,"pose":{"x":5.0,"z":4.0,"yaw":0,"zone":"desks"},"emote":{"kind":"bonk","target_user_id":"outsider"}}`)

	// Valid wave succeeds and assigns server ID + expiry.
	rec := p.expect("PUT", ownerEp, "owner", 200, `{"state":"browsing","seq":2,"pose":{"x":5.0,"z":4.0,"yaw":0,"zone":"desks"},"emote":{"kind":"wave"}}`)
	var snap presence.Snapshot
	if err := json.Unmarshal(rec.Body.Bytes(), &snap); err != nil {
		t.Fatal(err)
	}
	var ownerEntry presence.Entry
	for _, m := range snap.Members {
		if m.UserID == "owner" {
			ownerEntry = m
		}
	}
	if ownerEntry.Emote == nil || ownerEntry.Emote.Kind != "wave" || ownerEntry.Emote.ID == "" || ownerEntry.EmoteUntil == nil {
		t.Fatalf("expected server-stamped wave emote, got %+v", ownerEntry)
	}
	firstID := ownerEntry.Emote.ID

	// Cooldown blocks second emote across another tab session.
	p.expect("PUT", path+"/presence/emote_owner_00002", "owner", 429, `{"state":"browsing","seq":1,"emote":{"kind":"cheer"}}`)

	// Movement preserves active emote without replaying a new ID.
	rec = p.expect("PUT", ownerEp, "owner", 200, `{"state":"browsing","seq":3,"pose":{"x":5.1,"z":4.1,"yaw":0,"zone":"desks"}}`)
	snap = presence.Snapshot{}
	if err := json.Unmarshal(rec.Body.Bytes(), &snap); err != nil {
		t.Fatal(err)
	}
	for _, m := range snap.Members {
		if m.UserID == "owner" && (m.Emote == nil || m.Emote.ID != firstID) {
			t.Fatalf("movement altered active emote: %+v", m.Emote)
		}
	}

	// Expire cooldown/event manually.
	if _, err := p.database.Exec(t.Context(), `UPDATE shelf.presence_leases SET emote_at = now() - interval '5 seconds' WHERE space_id = $1`, space.ID); err != nil {
		t.Fatal(err)
	}
	roster := func(viewer string) map[string]presence.Entry {
		r := p.expect("GET", path+"/presence", viewer, 200, "")
		var s presence.Snapshot
		if err := json.Unmarshal(r.Body.Bytes(), &s); err != nil {
			t.Fatal(err)
		}
		out := map[string]presence.Entry{}
		for _, m := range s.Members {
			out[m.UserID] = m
		}
		return out
	}
	if roster("friend")["owner"].Emote != nil {
		t.Fatal("expired emote remained visible")
	}

	// Stale seq fencing prevents replaying an old emote.
	stale := p.expect("PUT", ownerEp, "owner", 409, `{"state":"browsing","seq":2,"pose":{"x":5.1,"z":4.1,"yaw":0,"zone":"desks"},"emote":{"kind":"shush"}}`)
	if !strings.Contains(stale.Body.String(), `"code":"stale_version"`) {
		t.Fatalf("expected stale_version, got %s", stale.Body.String())
	}

	// Valid nearby bonk succeeds and shows to room.
	p.expect("PUT", ownerEp, "owner", 200, `{"state":"browsing","seq":4,"pose":{"x":5.1,"z":4.1,"yaw":0,"zone":"desks"},"emote":{"kind":"bonk","target_user_id":"friend"}}`)
	bonk := roster("far")["owner"].Emote
	if bonk == nil || bonk.Kind != "bonk" || bonk.TargetUserID != "friend" {
		t.Fatalf("expected visible bonk, got %+v", bonk)
	}

	// Friend opts out: active bonk immediately stops appearing (no leak!) and future bonks are rejected.
	p.expect("PUT", friendEp, "friend", 200, `{"state":"browsing","seq":2,"pose":{"x":6.2,"z":4.5,"yaw":0,"zone":"desks"},"block_targeted_emotes":true}`)
	if !roster("owner")["friend"].NoBonks {
		t.Fatal("expected friend no_bonks flag in roster")
	}
	if roster("far")["owner"].Emote != nil {
		t.Fatal("bonk targeting newly opted-out friend should not be exposed")
	}

	if _, err := p.database.Exec(t.Context(), `UPDATE shelf.presence_leases SET emote_at = now() - interval '5 seconds' WHERE space_id = $1 AND user_id = 'owner'`, space.ID); err != nil {
		t.Fatal(err)
	}
	optOutResp := p.expect("PUT", ownerEp, "owner", 409, `{"state":"browsing","seq":5,"pose":{"x":5.1,"z":4.1,"yaw":0,"zone":"desks"},"emote":{"kind":"bonk","target_user_id":"friend"}}`)
	if !strings.Contains(optOutResp.Body.String(), `"code":"target_opted_out"`) {
		t.Fatalf("expected target_opted_out, got %s", optOutResp.Body.String())
	}

	// Releasing tab preserves emote cooldown so reopening cannot bypass rate limit.
	p.expect("PUT", ownerEp, "owner", 200, `{"state":"browsing","seq":6,"pose":{"x":5.1,"z":4.1,"yaw":0,"zone":"desks"},"emote":{"kind":"shush"}}`)
	p.expect("DELETE", ownerEp, "owner", 204, "")
	p.expect("PUT", path+"/presence/emote_owner_00003", "owner", 429, `{"state":"browsing","seq":1,"emote":{"kind":"cheer"}}`)

	// Friend opting back in clears no_bonks across tabs.
	p.expect("PUT", friendEp, "friend", 200, `{"state":"browsing","seq":3,"pose":{"x":6.2,"z":4.5,"yaw":0,"zone":"desks"},"block_targeted_emotes":false}`)
	if roster("far")["friend"].NoBonks {
		t.Fatal("expected friend no_bonks cleared")
	}
}
