package app

import (
	"strings"
	"testing"
)

func TestLibraryPersonalData(t *testing.T) {
	p := setupPhase4(t)
	p.profiles("reader", "other")
	path := "/api/v1/library/reading/open-example-board"
	put := `{"version":0,"data":{"elements":[{"text":"only me"}]}}`
	p.expect("GET", path, "", 401, "")
	p.expect("PUT", path, "", 401, put)
	p.expect("PUT", path, "reader", 200, put)
	p.expect("PUT", path, "reader", 409, put)
	if !strings.Contains(p.expect("GET", path, "reader", 200, "").Body.String(), "only me") {
		t.Fatal("missing board")
	}
	if strings.Contains(p.expect("GET", path+"?user_id=reader", "other", 200, "").Body.String(), "only me") {
		t.Fatal("board crossed accounts")
	}
	p.expect("PUT", path, "reader", 200, `{"version":1,"data":{"elements":[]}}`)
	_, space := p.createSpace("reader")
	p.expect("GET", space+"/shelf", "", 401, "")
	p.expect("GET", space+"/shelf", "other", 404, "")
	p.expect("GET", space+"/books/712717b3-c58e-42fe-9b90-66a666a23344/editions/712717b3-c58e-42fe-9b90-66a666a23344/pdf/content", "", 401, "")
}

func TestLibraryCatalogGrants(t *testing.T) {
	p := setupPhase4(t)
	p.profiles("first", "second", "visitor")
	const catalog = `[{"title":"A","author":"B","subject":"Math","license":"CC BY","sourceUrl":"https://example.org/","streamUrl":"https://example.org/a.pdf","coverUrl":"https://example.org/a.jpg","format":"pdf","chapters":[{"title":"Introduction","page":1}]}]`
	_, err := p.database.Exec(t.Context(), `INSERT INTO shelf.public_libraries(slug,owner_a,owner_b,catalog) VALUES('midnight-shelf','first','second',$1)`, catalog)
	if err != nil {
		t.Fatal(err)
	}
	defer p.database.Exec(t.Context(), "DELETE FROM shelf.public_libraries WHERE slug='midnight-shelf'")
	path := "/api/v1/library"
	public := p.expect("GET", path, "", 200, "").Body.String()
	if strings.Contains(public, "first") || strings.Contains(public, "second") {
		t.Fatal("public response contains account ids")
	}
	if _, err := p.database.Exec(t.Context(), "UPDATE shelf.public_libraries SET visibility='private'"); err != nil {
		t.Fatal(err)
	}
	p.expect("GET", path, "", 403, "")
	if _, err := p.database.Exec(t.Context(), "UPDATE shelf.public_libraries SET visibility='public'"); err != nil {
		t.Fatal(err)
	}
	path += "/manage"
	body := `{"version":1,"name":"Winter Garden","catalog":` + catalog + `}`
	p.expect("PUT", path, "visitor", 403, body)
	p.expect("PUT", path, "first", 200, body)
	p.expect("PUT", path, "second", 409, body)
	p.expect("PUT", path, "second", 200, strings.Replace(body, "version\":1", "version\":2", 1))
}
