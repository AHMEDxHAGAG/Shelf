package app

import (
	"fmt"
	"strings"
	"testing"

	"github.com/AHMEDxHAGAG/Shelf/internal/books"
)

func TestShelfLabelsPermissionsAndPlacement(t *testing.T) {
	p := setupPhase4(t)
	p.profiles("owner", "editor", "reader", "outsider")
	_, path := p.createSpace("owner")
	_, other := p.createSpace("outsider")
	p.joinReader(path, "owner", "editor")
	p.joinReader(path, "owner", "reader")
	p.expect("PATCH", path+"/members/editor", "owner", 200, memberPatch("1", false, false, true, false, false, false))
	create := func(path, user string) string {
		return readJSON[books.Collection](t, p.expect("POST", path+"/collections", user, 201, `{"name":"History"}`)).ID.String()
	}
	id := create(path, "editor")
	foreign := create(other, "outsider")
	revision := func() string {
		return readJSON[books.Snapshot](t, p.expect("GET", path+"/shelf", "reader", 200, "")).Revision
	}
	endpoint := path + "/shelf/labels"
	list := func() []books.ShelfLabel {
		return readJSON[[]books.ShelfLabel](t, p.expect("GET", endpoint, "reader", 200, ""))
	}
	payload := fmt.Sprintf(`{"revision":%q,"target":"west_bay_3_r1","label":null,"collection_id":%q,"auto_shelve":true}`, revision(), id)
	p.expect("GET", endpoint, "outsider", 404, "")
	p.expect("PUT", endpoint, "reader", 403, payload)
	p.expect("PUT", endpoint, "editor", 422, strings.Replace(payload, id, foreign, 1))
	p.expect("PUT", endpoint, "editor", 422, strings.Replace(payload, "_r1", "_r6", 1))
	p.expect("PUT", endpoint, "editor", 204, payload)
	p.expect("PUT", endpoint, "editor", 409, payload)
	if got := list(); len(got) != 1 || got[0].CollectionID == nil || got[0].CollectionID.String() != id || !got[0].AutoShelve {
		t.Fatalf("expected shared row binding: %+v", got)
	}
	p.expect("DELETE", path+"/collections/"+id, "editor", 204, "")
	if len(list()) != 0 {
		t.Fatal("deleted collection left a dead shelf label")
	}
	custom := func(label string) string {
		return fmt.Sprintf(`{"revision":%q,"target":"upper_r1_bay_7","label":%s,"collection_id":null,"auto_shelve":false}`, revision(), label)
	}
	p.expect("PUT", endpoint, "owner", 204, custom(`"  Winter reads  "`))
	if got := list(); len(got) != 1 || got[0].Label == nil || *got[0].Label != "Winter reads" {
		t.Fatalf("expected a trimmed bay name: %+v", got)
	}
	p.expect("PUT", endpoint, "owner", 204, custom("null"))
	if len(list()) != 0 {
		t.Fatal("label was not removed")
	}
}
