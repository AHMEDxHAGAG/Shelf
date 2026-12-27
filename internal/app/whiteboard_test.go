package app

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/AHMEDxHAGAG/Shelf/internal/whiteboard"
)

// @tier durable
func TestWhiteboardSharingAndEditorDeletePermissions(t *testing.T) {
	p := setupPhase4(t)
	p.profiles("owner", "editor", "reader", "outsider")
	_, path := p.createSpace("owner")
	p.joinReader(path, "owner", "editor")
	p.joinReader(path, "owner", "reader")
	p.expect("PATCH", path+"/members/editor", "owner", 200, memberPatch("1", false, false, true, false, false, false))

	boardURL := path + "/whiteboard"
	// Outsider cannot read or edit the whiteboard.
	p.expect("GET", boardURL, "outsider", 404, "")

	// Reader adds text element — everyone sees it.
	createByReader := `{"upserts":[{"id":"t1","version":1,"version_nonce":10,"is_deleted":false,"data":{"type":"text","text":"Hello room"}}]}`
	res := p.expect("PATCH", boardURL, "reader", 200, createByReader)
	var snap whiteboard.Snapshot
	if err := json.Unmarshal(res.Body.Bytes(), &snap); err != nil {
		t.Fatal(err)
	}
	if snap.CanDeleteAny || len(snap.Elements) != 1 || snap.Elements[0].CreatedBy != "reader" {
		t.Fatalf("unexpected reader create snapshot: %+v", snap)
	}

	// Owner adds another text element.
	createByOwner := `{"upserts":[{"id":"t2","version":1,"version_nonce":20,"is_deleted":false,"data":{"type":"text","text":"Owner note"}}]}`
	p.expect("PATCH", boardURL, "owner", 200, createByOwner)

	// Reader sees both elements immediately.
	getSnap := func(user, query string) whiteboard.Snapshot {
		r := p.expect("GET", boardURL+query, user, 200, "")
		var s whiteboard.Snapshot
		if err := json.Unmarshal(r.Body.Bytes(), &s); err != nil {
			t.Fatal(err)
		}
		return s
	}
	if s := getSnap("reader", ""); len(s.Elements) != 2 || s.CanDeleteAny {
		t.Fatalf("reader should see both elements without delete-any: %+v", s)
	}
	if s := getSnap("editor", ""); len(s.Elements) != 2 || !s.CanDeleteAny {
		t.Fatalf("editor should see both elements with delete-any: %+v", s)
	}

	// Reader cannot delete owner's element, nor edit it, nor change background, nor clear board.
	delOwnerByReader := `{"background_color":"#000000","upserts":[{"id":"t2","version":2,"version_nonce":30,"is_deleted":true,"data":{"type":"text","text":"Owner note"}}]}`
	rejectRes := p.expect("PATCH", boardURL, "reader", 200, delOwnerByReader)
	if err := json.Unmarshal(rejectRes.Body.Bytes(), &snap); err != nil {
		t.Fatal(err)
	}
	if len(snap.RejectedIDs) != 2 || !strings.Contains(rejectRes.Body.String(), `"t2"`) {
		t.Fatalf("expected t2 and __background__ rejected for reader, got %+v", snap)
	}
	for _, el := range snap.Elements {
		if el.ID == "t2" && el.IsDeleted {
			t.Fatal("reader must not delete owner's element")
		}
	}
	p.expect("DELETE", boardURL, "reader", 403, "")

	// Reader can delete their own element.
	delOwnByReader := `{"upserts":[{"id":"t1","version":2,"version_nonce":15,"is_deleted":true,"data":{"type":"text","text":"Hello room"}}]}`
	p.expect("PATCH", boardURL, "reader", 200, delOwnByReader)
	if s := getSnap("editor", ""); len(s.Elements) != 2 {
		t.Fatalf("expected 2 records (1 tombstone + 1 active), got %+v", s.Elements)
	}

	// Editor+ can delete owner's element and clear the whole board.
	delOwnerByEditor := `{"upserts":[{"id":"t2","version":2,"version_nonce":35,"is_deleted":true,"data":{"type":"text","text":"Owner note"}}]}`
	p.expect("PATCH", boardURL, "editor", 200, delOwnerByEditor)
	for _, el := range getSnap("reader", "").Elements {
		if el.ID == "t2" && !el.IsDeleted {
			t.Fatal("editor must be able to delete owner's element")
		}
	}

	clearRes := p.expect("DELETE", boardURL, "editor", 200, "")
	if err := json.Unmarshal(clearRes.Body.Bytes(), &snap); err != nil {
		t.Fatal(err)
	}
	if !snap.Reset || len(snap.Elements) != 0 {
		t.Fatalf("expected empty reset snapshot after editor clear, got %+v", snap)
	}
}
