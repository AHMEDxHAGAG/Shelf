package portfolio

import (
	"context"
	"image"
	"image/png"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	migrations "github.com/AHMEDxHAGAG/Shelf/db"
)

func TestRecapDimensions(t *testing.T) {
	c := recap{Handle: "ada-reader", Row: "MY BOOKSHELF", Stats: "20 books finished   /   13.5 h studied", Current: "The Time Machine", Titles: []string{"Alice in Wonderland", "Middlemarch", "Pride and Prejudice", "Carmilla", "The Time Machine", "The Odyssey", "North and South", "The Wind in the Willows", "Moby-Dick", "A Study in Scarlet"}}
	for format, want := range map[string]image.Point{"og": {1200, 630}, "landscape": {2400, 1350}, "portrait": {2400, 3000}} {
		result := c.render(format)
		if result.Bounds().Size() != want {
			t.Errorf("%s got %v want %v", format, result.Bounds().Size(), want)
		}
	}
}

func TestRecapPublicOnly(t *testing.T) {
	database := testIntegrationDB(t)
	ctx := t.Context()
	run := func(sql string) {
		t.Helper()
		if _, err := database.Exec(ctx, sql); err != nil {
			t.Fatal(err)
		}
	}
	for _, name := range []string{"0017_study_timer", "0018_live_library_presence", "0035_community", "0038_platform_admin_panel", "0040_group_study"} {
		migration := func(direction string) string {
			data, err := migrations.Migrations.ReadFile("migrations/" + name + "." + direction + ".sql")
			if err != nil {
				t.Fatal(err)
			}
			return string(data)
		}
		run(migration("up"))
		t.Cleanup(func() {
			if _, err := database.Exec(context.Background(), migration("down")); err != nil {
				t.Error(err)
			}
		})
	}
	t.Cleanup(func() {
		if _, err := database.Exec(context.Background(), "UPDATE shelf.spaces SET community=NULL"); err != nil {
			t.Error(err)
		}
	})
	run(`
 INSERT INTO shelf.profiles(id,display_name,handle,portfolio_public) VALUES ('ada','Ada','ada-reader',true);
 INSERT INTO shelf.spaces(name,owner_witness,community) VALUES ('Club','ada','{"public":true}'),('Private','ada',NULL),('Hidden','ada','{"public":true}');
 INSERT INTO shelf.members(space_id,user_id,is_owner,can_add_books,can_edit_books,can_delete_books,can_invite,can_track_progress) SELECT id,'ada',true,true,true,true,true,true FROM shelf.spaces;
 INSERT INTO shelf.portfolio_space_visibility(user_id,space_id) SELECT 'ada',id FROM shelf.spaces WHERE name='Hidden';
 INSERT INTO shelf.books(space_id,title,author,norm_title,norm_author,created_by)
 SELECT id,name,'Author',lower(name),'author','ada' FROM shelf.spaces
 UNION ALL SELECT id,'Secret','Author','secret','author','ada' FROM shelf.spaces WHERE name='Club'
 UNION ALL SELECT id,'Reading','Author','reading','author','ada' FROM shelf.spaces WHERE name='Club';
 INSERT INTO shelf.portfolio_book_prefs(user_id,book_id,hidden) SELECT 'ada',id,true FROM shelf.books WHERE title='Secret';
 INSERT INTO shelf.editions(space_id,book_id,label,toc_source) SELECT space_id,id,'Test','manual' FROM shelf.books;
 INSERT INTO shelf.tracking(space_id,user_id,book_id,edition_id,status)
 SELECT b.space_id,'ada',b.id,e.id,CASE WHEN b.title='Reading' THEN 'reading' ELSE 'finished' END FROM shelf.books b JOIN shelf.editions e ON b.id=e.book_id;
 INSERT INTO shelf.study_sessions(user_id,space_id,book_id,status,accumulated_seconds) SELECT 'ada',space_id,id,'completed',3600 FROM shelf.books;
 `)
	r := routes{database: database}
	check := func(row, titles, current, stats string) {
		t.Helper()
		c, err := r.readRecap(ctx, "ada-reader", row)
		if err != nil || strings.Join(c.Titles, ",") != titles || c.Current != current || c.Stats != stats {
			t.Fatalf("unexpected recap %+v, err=%v", c, err)
		}
	}
	check("featured", "Club", "", "1 book finished")
	run("UPDATE shelf.profiles SET share_study_time=true")
	check("reading", "", "", "1 book finished   /   1.0 h studied")
	run("UPDATE shelf.profiles SET show_currently_reading=true")
	check("featured", "Club,Reading", "Reading", "1 book finished   /   2.0 h studied")
	run("UPDATE shelf.profiles SET show_stats=false")
	check("finished", "Club", "Reading", "")
	mux := http.NewServeMux()
	RegisterPublic(mux, database)
	get := func(path, tag string, status int) *httptest.ResponseRecorder {
		t.Helper()
		req := httptest.NewRequest(http.MethodGet, "/api/v1/portfolios/ada-reader/"+path, nil)
		req.Header.Set("If-None-Match", tag)
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, req)
		if w.Code != status {
			t.Fatalf("%s: got %d, expected %d", path, w.Code, status)
		}
		return w
	}
	html := get("preview", "", 200).Body.String()
	if !strings.Contains(html, "summary_large_image") || !strings.Contains(html, "/ada-reader/recap.png") {
		t.Fatal(html)
	}
	img := get("recap.png", "", 200)
	if _, err := png.DecodeConfig(img.Body); err != nil {
		t.Fatal(err)
	}
	tag := img.Header().Get("ETag")
	get("recap.png", tag, 304)
	run("UPDATE shelf.profiles SET portfolio_public=false")
	get("preview", "", 404)
	get("recap.png", tag, 404)
}
