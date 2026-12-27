package app

import (
	"fmt"
	"strings"
	"testing"

	"github.com/AHMEDxHAGAG/Shelf/internal/books"
)

func TestPrivateBookBoard(t *testing.T) {
	p := setupPhase4(t)
	p.profiles("owner", "reader", "outsider")
	_, space := p.createSpace("owner")
	p.joinReader(space, "owner", "reader")
	book := readJSON[books.Book](t, p.expect("POST", space+"/books", "owner", 201, draft("Dune", "OL8W", "", "", `{"title":"Intro"}`)))
	path := space + "/books/" + book.ID.String() + "/whiteboard"
	type page struct {
		Revision string
		Elements []map[string]any
		Next     string
	}
	get := func(subject, suffix string) page {
		return readJSON[page](t, p.expect("GET", path+suffix, subject, 200, ""))
	}
	patch := `{"revision":"0","elements":[{"id":"n1","type":"text","text":"Private thought"}]}`
	p.expect("GET", path, "outsider", 404, "")
	p.expect("PATCH", path, "outsider", 404, patch)
	p.expect("PATCH", path, "reader", 422, `{"revision":"0","elements":[{"id":"n1","type":"image"}]}`)
	p.expect("PATCH", path, "reader", 200, patch)
	p.expect("PATCH", path, "reader", 409, patch)
	if owner := get("owner", "?user_id=reader"); owner.Revision != "0" || len(owner.Elements) != 0 {
		t.Fatal("owner can see private notes")
	}
	p.expect("PATCH", path, "owner", 200, `{"revision":"0","elements":[{"id":"n1","type":"rectangle"}]}`)
	if reader := get("reader", ""); reader.Revision != "1" || len(reader.Elements) != 1 || reader.Elements[0]["text"] != "Private thought" {
		t.Fatal("editor overwrote private note")
	}
	if res := p.expect("GET", space+"/whiteboard", "reader", 200, ""); strings.Contains(res.Body.String(), "Private thought") {
		t.Fatal("private content on shared board")
	}
	// More than 512 KiB in a batch. Pagination must still return the whole board.
	changes := make([]string, 500)
	for i := range changes {
		changes[i] = fmt.Sprintf(`{"id":"a%03d","type":"text","text":"%s"}`, i, strings.Repeat("a", 1100))
	}
	p.expect("PATCH", path, "reader", 200, `{"revision":"1","elements":[`+strings.Join(changes, ",")+`]}`)
	first := get("reader", "")
	if len(first.Elements) != 500 || first.Next != "a499" {
		t.Fatal("invalid page boundary")
	}
	last := get("reader", "?after="+first.Next)
	if len(last.Elements) != 1 || last.Revision != "2" || last.Elements[0]["id"] != "n1" || last.Next != "" {
		t.Fatal("pagination lost notes")
	}
	p.expect("PATCH", path, "reader", 200, `{"revision":"2","elements":[{"id":"n1","isDeleted":true}]}`)
	if len(get("reader", "?after=a499").Elements) != 0 || len(get("owner", "").Elements) != 1 {
		t.Fatal("delete crossed accounts")
	}
}
