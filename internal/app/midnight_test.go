package app

import (
	"context"
	"fmt"
	"strings"
	"testing"

	"github.com/AHMEDxHAGAG/Shelf/internal/books"
)

func TestForkMidnightIntoPrivateShelf(t *testing.T) {
	p := setupPhase4(t)
	p.profiles("reader", "other")
	s, path := p.createSpace("reader")
	t.Cleanup(func() {
		var revision int
		if err := p.database.QueryRow(context.Background(), "SELECT revision FROM shelf.spaces WHERE id=$1", s.ID).Scan(&revision); err == nil {
			p.expect("DELETE", fmt.Sprintf("%s?revision=%d", path, revision), "reader", 204, "")
		}
	})
	const stream = "https://media.githubusercontent.com/media/sarabander/sicp-pdf/5b3a5b2165c414a689873fd316a7293bc587b1c7/sicp.pdf"
	id := books.MidnightID(stream)
	body := fmt.Sprintf(`{"open_books":["%s"]}`, id)
	post := path + "/open-books"
	p.expect("POST", post, "other", 404, body)
	p.expect("POST", post, "reader", 422, `{"open_books":["open-forged"]}`)
	p.expect("POST", post, "reader", 204, body)
	p.expect("POST", post, "reader", 409, body)
	var book string
	var chapters int
	var isolated bool
	err := p.database.QueryRow(t.Context(), `SELECT b.id,count(*),b.cover_id IS NULL AND e.pages=883 AND e.isbn13='9780262510875' AND e.label='MIT Press / sarabander' FROM shelf.books b JOIN shelf.editions e ON e.book_id=b.id JOIN shelf.chapters c ON c.edition_id=e.id WHERE b.space_id=$1 AND b.open_id=$2 GROUP BY b.id,e.id`, s.ID, id).Scan(&book, &chapters, &isolated)
	if err != nil || chapters != 16 || !isolated {
		t.Fatalf("copy count=%d valid=%t err=%v", chapters, isolated, err)
	}
	detail := p.expect("GET", path+"/books/"+book, "reader", 200, "").Body.String()
	if !strings.Contains(detail, id) || !strings.Contains(detail, `"public_url"`) {
		t.Fatal("open link or cover missing")
	}
	const curated = `[{"title":"An open title","author":"An author","subject":"Math","license":"CC BY","sourceUrl":"https://example.org/","streamUrl":"https://example.org/a.pdf","coverUrl":"https://example.org/a.jpg","format":"pdf","chapters":[{"title":"Introduction","page":1}]}]`
	if _, err := p.database.Exec(t.Context(), `INSERT INTO shelf.public_libraries(slug,owner_a,owner_b,catalog) VALUES('midnight-shelf','other','reader',$1)`, curated); err != nil {
		t.Fatal(err)
	}
	defer p.database.Exec(t.Context(), `DELETE FROM shelf.public_libraries WHERE slug='midnight-shelf'`)
	p.expect("POST", post, "reader", 422, body)
	custom := fmt.Sprintf(`{"open_books":["%s"]}`, books.MidnightID("https://example.org/a.pdf"))
	p.expect("POST", post, "reader", 204, custom)
	if _, err := p.database.Exec(t.Context(), `UPDATE shelf.public_libraries SET visibility='private'`); err != nil {
		t.Fatal(err)
	}
	p.expect("POST", post, "reader", 403, custom)
	if _, err := p.database.Exec(t.Context(), `UPDATE shelf.public_libraries SET visibility='public'`); err != nil {
		t.Fatal(err)
	}
	if _, err := p.database.Exec(t.Context(), `UPDATE shelf.platform_settings SET public_spaces_enabled=false`); err != nil {
		t.Fatal(err)
	}
	p.expect("POST", post, "reader", 403, body)
}
