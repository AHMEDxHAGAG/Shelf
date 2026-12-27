package app

import (
	"encoding/json"
	"fmt"
	"strings"
	"testing"

	"github.com/AHMEDxHAGAG/Shelf/internal/presence"
)

// @tier durable
func TestRoomBookHandoffPrivacyLifecycleAndChecks(t *testing.T) {
	p := setupPhase4(t)
	p.profiles("alice", "bob", "carol", "outsider")
	space, path := p.createSpace("alice")
	otherSpace, otherPath := p.createSpace("outsider")
	p.joinReader(path, "alice", "bob")
	p.joinReader(path, "alice", "carol")

	// Add one book in this space and one in an unrelated space.
	var bookID, trashedBookID, foreignBookID string
	if err := p.database.QueryRow(t.Context(), `INSERT INTO shelf.books(space_id,title,author,norm_title,norm_author,created_by,distinct_slot)
		VALUES($1,'Invisible Cities','Italo Calvino','invisible cities','italo calvino','alice','00000000-0000-0000-0000-000000000000') RETURNING id::text`, space.ID).Scan(&bookID); err != nil {
		t.Fatal(err)
	}
	if err := p.database.QueryRow(t.Context(), `INSERT INTO shelf.books(space_id,title,author,norm_title,norm_author,created_by,distinct_slot,deleted_at,deleted_by)
		VALUES($1,'Trashed Book','Nobody','trashed book','nobody','alice','00000000-0000-0000-0000-000000000000',now(),'alice') RETURNING id::text`, space.ID).Scan(&trashedBookID); err != nil {
		t.Fatal(err)
	}
	if err := p.database.QueryRow(t.Context(), `INSERT INTO shelf.books(space_id,title,author,norm_title,norm_author,created_by,distinct_slot)
		VALUES($1,'Private Space Book','Other','private space book','other','outsider','00000000-0000-0000-0000-000000000000') RETURNING id::text`, otherSpace.ID).Scan(&foreignBookID); err != nil {
		t.Fatal(err)
	}
	_ = otherPath

	aliceTab1 := path + "/presence/alice_tab_00000001"
	aliceTab2 := path + "/presence/alice_tab_00000002"
	bobTab := path + "/presence/bob_tab_0000000001"
	carolTab := path + "/presence/carol_tab_00000001"

	// Capture catalog revision before presence/handoff traffic.
	var beforeRev int64
	if err := p.database.QueryRow(t.Context(), `SELECT revision FROM shelf.spaces WHERE id=$1`, space.ID).Scan(&beforeRev); err != nil {
		t.Fatal(err)
	}

	// Bring alice, bob, carol online with voice on alice so we verify voice preservation.
	p.expect("PUT", aliceTab1, "alice", 200, fmt.Sprintf(`{"state":"browsing","seq":1,"pose":{"x":4,"z":2,"yaw":0,"zone":"desks","carrying":true,"book_id":"%s","voice":"alice_voice_000001"}}`, bookID))
	p.expect("PUT", bobTab, "bob", 200, `{"state":"browsing","seq":1,"pose":{"x":4.8,"z":2,"yaw":0,"zone":"desks","voice":"bob_voice_00000001"}}`)
	p.expect("PUT", carolTab, "carol", 200, `{"state":"browsing","seq":1,"pose":{"x":6,"z":2,"yaw":0,"zone":"desks"}}`)

	getSnap := func(user string) presence.Snapshot {
		rec := p.expect("GET", path+"/presence", user, 200, "")
		var snap presence.Snapshot
		if err := json.Unmarshal(rec.Body.Bytes(), &snap); err != nil {
			t.Fatalf("decode snapshot for %s: %v", user, err)
		}
		return snap
	}

	// Outsider cannot send or read handoffs.
	offerBody := func(seq int, id, to, bid, status string) string {
		if status == "offer" {
			return fmt.Sprintf(`{"state":"browsing","seq":%d,"pose":{"x":4,"z":2,"yaw":0,"zone":"desks","carrying":true,"book_id":"%s","voice":"alice_voice_000001"},"handoff":{"id":"%s","to":"%s","book_id":"%s","status":"%s"}}`, seq, bid, id, to, bid, status)
		}
		return fmt.Sprintf(`{"state":"browsing","seq":%d,"handoff":{"id":"%s","to":"%s","book_id":"%s","status":"%s"}}`, seq, id, to, bid, status)
	}
	p.expect("PUT", aliceTab1, "outsider", 404, offerBody(2, "handoff_0000000001", "bob", bookID, "offer"))

	// Reject spoofed handoff: prefix inside voice links.
	p.expect("PUT", aliceTab1, "alice", 422, `{"state":"browsing","seq":2,"pose":{"x":4,"z":2,"yaw":0,"zone":"desks","voice":"alice_voice_000001"},"links":{"handoff:bob":{"from":"alice_voice_000001","to":"bob_voice_00000001","id":"voice_link_id_00001","type":"offer","sdp":"v=0\r\n"}}}`)

	// Reject invalid targets/books: self, outsider, trashed book, foreign-space book.
	p.expect("PUT", aliceTab1, "alice", 422, offerBody(2, "handoff_0000000001", "alice", bookID, "offer"))
	p.expect("PUT", aliceTab1, "alice", 409, offerBody(2, "handoff_0000000001", "outsider", bookID, "offer"))
	p.expect("PUT", aliceTab1, "alice", 409, offerBody(2, "handoff_0000000001", "bob", trashedBookID, "offer"))
	p.expect("PUT", aliceTab1, "alice", 409, offerBody(2, "handoff_0000000001", "bob", foreignBookID, "offer"))

	// Valid offer + voice link + chat message all coexist.
	p.expect("PUT", aliceTab1, "alice", 200, fmt.Sprintf(`{"state":"browsing","seq":2,"message":"take this!","pose":{"x":4,"z":2,"yaw":0,"zone":"desks","carrying":true,"book_id":"%s","voice":"alice_voice_000001"},"links":{"bob":{"from":"alice_voice_000001","to":"bob_voice_00000001","id":"voice_link_id_00001","type":"offer","sdp":"v=0\r\n"}},"handoff":{"id":"handoff_0000000001","to":"bob","book_id":"%s","status":"offer"}}`, bookID, bookID))

	// Opening a newer second tab for alice does not hide tab1's offer from bob.
	p.expect("PUT", aliceTab2, "alice", 200, `{"state":"browsing","seq":1,"pose":{"x":4,"z":2,"yaw":0,"zone":"desks"}}`)

	// Changing alice's voice session clears voice link but preserves active handoff.
	p.expect("PUT", aliceTab1, "alice", 200, fmt.Sprintf(`{"state":"browsing","seq":3,"pose":{"x":4,"z":2,"yaw":0,"zone":"desks","carrying":true,"book_id":"%s"}}`, bookID))

	// Verify recipient-only visibility and preserved chat bubble.
	bobSnap := getSnap("bob")
	if len(bobSnap.Handoffs) != 1 || bobSnap.Handoffs[0].ID != "handoff_0000000001" || bobSnap.Handoffs[0].From != "alice" || bobSnap.Handoffs[0].To != "bob" || bobSnap.Handoffs[0].Status != "offer" || bobSnap.Handoffs[0].BookID.String() != bookID {
		t.Fatalf("unexpected bob handoffs: %+v", bobSnap.Handoffs)
	}
	var sawChat bool
	for _, m := range bobSnap.Members {
		if m.UserID == "alice" && m.Message != nil && *m.Message == "take this!" {
			sawChat = true
		}
	}
	if !sawChat {
		t.Fatal("chat bubble lost after handoff")
	}
	if carolSnap := getSnap("carol"); len(carolSnap.Handoffs) != 0 {
		t.Fatalf("third party saw private handoff: %+v", carolSnap.Handoffs)
	}
	if aliceSnap := getSnap("alice"); len(aliceSnap.Handoffs) != 0 {
		t.Fatalf("sender saw own outbound offer: %+v", aliceSnap.Handoffs)
	}

	// Third party cannot accept or decline Bob's offer.
	p.expect("PUT", carolTab, "carol", 409, offerBody(2, "handoff_0000000001", "alice", bookID, "accepted"))

	// Bob accepts H1; offer is consumed, Alice gets accepted feedback only, replay fails.
	p.expect("PUT", bobTab, "bob", 200, offerBody(2, "handoff_0000000001", "alice", bookID, "accepted"))
	p.expect("PUT", bobTab, "bob", 409, offerBody(3, "handoff_0000000001", "alice", bookID, "accepted"))
	p.expect("PUT", bobTab, "bob", 409, offerBody(4, "handoff_0000000001", "alice", bookID, "declined"))
	if len(getSnap("bob").Handoffs) != 0 {
		t.Fatal("accepted offer remained visible to bob")
	}
	aliceSnap := getSnap("alice")
	if len(aliceSnap.Handoffs) != 1 || aliceSnap.Handoffs[0].Status != "accepted" || aliceSnap.Handoffs[0].From != "bob" {
		t.Fatalf("alice missing accepted feedback: %+v", aliceSnap.Handoffs)
	}
	if len(getSnap("carol").Handoffs) != 0 {
		t.Fatal("carol saw acceptance feedback")
	}

	// Decline flow.
	p.expect("PUT", aliceTab1, "alice", 200, offerBody(4, "handoff_0000000002", "bob", bookID, "offer"))
	p.expect("PUT", bobTab, "bob", 200, offerBody(5, "handoff_0000000002", "alice", bookID, "declined"))
	aliceSnap = getSnap("alice")
	if len(aliceSnap.Handoffs) != 1 || aliceSnap.Handoffs[0].ID != "handoff_0000000002" || aliceSnap.Handoffs[0].Status != "declined" {
		t.Fatalf("alice missing declined feedback: %+v", aliceSnap.Handoffs)
	}

	// Cancel flow: recipient receives cancelled and cannot accept.
	p.expect("PUT", aliceTab1, "alice", 200, offerBody(5, "handoff_0000000003", "bob", bookID, "offer"))
	p.expect("PUT", aliceTab1, "alice", 200, offerBody(6, "handoff_0000000003", "bob", bookID, "cancelled"))
	bobSnap = getSnap("bob")
	if len(bobSnap.Handoffs) != 1 || bobSnap.Handoffs[0].ID != "handoff_0000000003" || bobSnap.Handoffs[0].Status != "cancelled" {
		t.Fatalf("bob missing cancelled feedback: %+v", bobSnap.Handoffs)
	}
	p.expect("PUT", bobTab, "bob", 409, offerBody(6, "handoff_0000000003", "alice", bookID, "accepted"))

	// Expiry flow: server rejects acceptance after expires_at and hides offer.
	p.expect("PUT", aliceTab1, "alice", 200, offerBody(7, "handoff_0000000004", "bob", bookID, "offer"))
	if _, err := p.database.Exec(t.Context(), `UPDATE shelf.presence_leases
		SET connections = jsonb_set(connections, '{handoff:bob,expires_at}', to_jsonb(to_char((now()-interval '5 seconds') AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')))
		WHERE space_id=$1 AND user_id='alice' AND session_id='alice_tab_00000001'`, space.ID); err != nil {
		t.Fatal(err)
	}
	if len(getSnap("bob").Handoffs) != 0 {
		t.Fatal("expired offer visible to bob")
	}
	p.expect("PUT", bobTab, "bob", 409, offerBody(7, "handoff_0000000004", "alice", bookID, "accepted"))

	// Stale seq must return 409 stale_version and never create a handoff.
	staleRec := p.expect("PUT", aliceTab1, "alice", 409, offerBody(2, "handoff_0000000005", "bob", bookID, "offer"))
	if !strings.Contains(staleRec.Body.String(), `"code":"stale_version"`) {
		t.Fatalf("expected stale_version, got %s", staleRec.Body.String())
	}

	// Trashing a book after an offer hides it and rejects acceptance.
	p.expect("PUT", aliceTab1, "alice", 200, offerBody(8, "handoff_0000000006", "bob", bookID, "offer"))
	if _, err := p.database.Exec(t.Context(), `UPDATE shelf.books SET deleted_at=now(), deleted_by='alice' WHERE id=$1`, bookID); err != nil {
		t.Fatal(err)
	}
	if len(getSnap("bob").Handoffs) != 0 {
		t.Fatal("offer for trashed book still visible")
	}
	p.expect("PUT", bobTab, "bob", 409, offerBody(8, "handoff_0000000006", "alice", bookID, "accepted"))

	// Presence and handoffs never bump space catalog revision.
	var afterRev int64
	if err := p.database.QueryRow(t.Context(), `SELECT revision FROM shelf.spaces WHERE id=$1`, space.ID).Scan(&afterRev); err != nil {
		t.Fatal(err)
	}
	if afterRev != beforeRev {
		t.Fatalf("handoff mutated space revision: before=%d after=%d", beforeRev, afterRev)
	}
}
