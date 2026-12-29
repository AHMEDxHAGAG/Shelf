package app

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"testing"

	"github.com/AHMEDxHAGAG/Shelf/internal/presence"
	"github.com/AHMEDxHAGAG/Shelf/internal/spaces"
)

func TestPublicRoomMembership(t *testing.T) {
	p := setupPhase4(t)
	p.profiles("host", "other")
	private, _ := p.createSpace("host")
	p.expect("POST", "/api/v1/spaces/"+private.ID.String()+"/join", "other", 404, "")
	rec := p.expect("POST", "/api/v1/spaces", "host", 201, `{"name":"Community test","community":{"public":true,"language":"English","category":"General","defaults":{"chat":true}},"open_books":["pub-h2meep"]}`)
	var s spaces.Space
	if err := json.Unmarshal(rec.Body.Bytes(), &s); err != nil || s.Community == nil {
		t.Fatal(rec.Body)
	}
	path := "/api/v1/spaces/" + s.ID.String()
	t.Cleanup(func() {
		var v int
		if err := p.database.QueryRow(context.Background(), "select revision from shelf.spaces where id=$1", s.ID).Scan(&v); err == nil {
			p.expect("DELETE", fmt.Sprintf("%s?revision=%d", path, v), "host", 204, "")
		}
	})
	directory := p.expect("GET", "/api/v1/discover", "", 200, "").Body.String()
	if strings.Contains(directory, private.ID.String()) || !strings.Contains(directory, s.ID.String()) || strings.Contains(directory, "host") {
		t.Fatal(directory)
	}
	p.expect("GET", "/api/v1/discover/"+s.Community.Slug, "", 200, "")
	if _, err := p.database.Exec(t.Context(), "UPDATE shelf.platform_settings SET public_spaces_enabled=false"); err != nil {
		t.Fatal(err)
	}
	p.expect("GET", "/api/v1/discover/"+s.Community.Slug, "", 404, "")
	p.expect("POST", path+"/join", "other", 404, "")
	p.expect("POST", "/api/v1/spaces", "host", 403, `{"name":"Paused","community":{"public":true,"language":"English","category":"General"}}`)
	if _, err := p.database.Exec(t.Context(), "UPDATE shelf.platform_settings SET public_spaces_enabled=true"); err != nil {
		t.Fatal(err)
	}
	p.expect("GET", path+"/books", "other", 404, "")
	p.expect("POST", path+"/join", "other", 200, "")
	p.expect("POST", path+"/join", "other", 200, "")
	p.expect("POST", path+"/open-books", "other", 403, "{}")
	p.expect("PUT", path+"/presence/active_user_0001", "other", 403, `{"state":"browsing","seq":1,"pose":{"x":3,"z":3,"yaw":1,"zone":"lounge","voice":"voice_other_0001","camera":true}}`)
	stream := path + "/presence/active_user_0001"
	const chat = `{"state":"browsing","seq":1,"message":"hello"}`
	const voice = `{"state":"browsing","seq":2,"pose":{"x":3,"z":3,"yaw":1,"zone":"lounge","voice":"voice_other_0001"}}`
	p.expect("PUT", stream, "other", 403, chat)
	p.expect("PUT", stream, "other", 403, voice)
	if _, err := p.database.Exec(t.Context(), `UPDATE shelf.members SET joined_at=now()-interval '25 hours' WHERE space_id=$1 AND user_id='other'`, s.ID); err != nil {
		t.Fatal(err)
	}
	p.expect("PUT", stream, "other", 403, chat)
	if _, err := p.database.Exec(t.Context(), `INSERT INTO shelf.tracking(space_id,user_id,book_id,edition_id,current_page) SELECT space_id,'other',book_id,id,1 FROM shelf.editions WHERE space_id=$1`, s.ID); err != nil {
		t.Fatal(err)
	}
	p.expect("PUT", stream, "other", 200, chat)
	p.expect("PUT", stream, "other", 403, voice)
	p.expect("POST", path+"/moderate", "host", 204, `{"action":"permissions","target":"other","permissions":{"chat":true,"mic":true}}`)
	p.expect("PUT", stream, "other", 200, chat)
	p.expect("PUT", stream, "other", 200, voice)
	setPause := func(paused bool) {
		cur := readJSON[spaces.Space](t, p.expect("GET", path, "host", 200, ""))
		p.expect("PATCH", path+"/community", "host", 200, fmt.Sprintf(`{"revision":"%s","community":{"public":true,"social_paused":%t,"language":"English","category":"General","defaults":{"chat":true}}}`, cur.Revision, paused))
	}
	setPause(true)
	p.expect("PUT", stream, "other", 403, voice)
	p.expect("PUT", stream, "other", 403, chat)
	setPause(false)
	p.expect("POST", path+"/moderate", "host", 204, `{"action":"permissions","target":"other","permissions":{}}`)
	p.expect("PUT", stream, "other", 403, voice)
	p.expect("POST", path+"/report", "other", 204, `{"reason":"test"}`)
	p.expect("POST", path+"/moderate", "host", 204, `{"action":"ban","target":"other"}`)
	p.expect("POST", path+"/join", "other", 403, "")
	p.expect("POST", path+"/moderate", "host", 204, `{"action":"unban","target":"other"}`)
	p.expect("POST", path+"/join", "other", 200, "")
	for i := 0; i < 37; i++ {
		name := fmt.Sprintf("reader%02d", i)
		p.profiles(name)
		ip := fmt.Sprintf("192.0.2.%d", i+1)
		if r := reqFromIP(p, "POST", path+"/join", name, ip, ""); r.Code != 200 {
			t.Fatal(r.Body)
		}
		if i < 35 {
			p.expect("PUT", path+"/presence/session_test_0001", name, 200, `{"state":"browsing","seq":1}`)
		}
	}
	p.expect("PUT", path+"/presence/session_test_0002", "reader00", 200, `{"state":"browsing","seq":1}`)
	results := make(chan int, 2)
	for _, name := range []string{"reader35", "reader36"} {
		go func() {
			results <- reqFromIP(p, "PUT", path+"/presence/session_test_0001", name, "198.51.100.42", `{"state":"browsing","seq":1}`).Code
		}()
	}
	a, b := <-results, <-results
	if (a != 200 || b != 409) && (a != 409 || b != 200) {
		t.Fatalf("last slot race %d %d", a, b)
	}
	var snap presence.Snapshot
	roster := p.expect("GET", path+"/presence", "host", 200, "")
	if err := json.Unmarshal(roster.Body.Bytes(), &snap); err != nil {
		t.Fatal(err)
	}
	seen := map[int]bool{}
	for _, entry := range snap.Members {
		if entry.Slot == nil || seen[*entry.Slot] {
			t.Fatal("missing or duplicate live slot")
		}
		seen[*entry.Slot] = true
	}
	if len(seen) != 36 {
		t.Fatal(len(seen))
	}
	p.expect("POST", path+"/leave", "reader01", 204, "")
	p.expect("PUT", path+"/presence/session_test_0003", "host", 200, `{"state":"browsing","seq":1}`)
}

func TestCommunityPublicationConsentAndUnlisting(t *testing.T) {
	p := setupPhase4(t)
	p.profiles("host", "reader", "visitor")
	private, path := p.createSpace("host")
	t.Cleanup(func() {
		var revision int
		if p.database.QueryRow(context.Background(), "SELECT revision FROM shelf.spaces WHERE id=$1", private.ID).Scan(&revision) == nil {
			p.expect("DELETE", fmt.Sprintf("%s?revision=%d", path, revision), "host", 204, "")
		}
	})
	configure := func(revision string, public, confirm bool) string {
		return fmt.Sprintf(`{"revision":"%s","confirm_public":%t,"community":{"public":%t,"language":"Arabic","category":"Study","defaults":{"chat":true}}}`, revision, confirm, public)
	}
	p.expect("PATCH", path+"/community", "host", 422, configure(private.Revision, true, false))
	s := readJSON[spaces.Space](t, p.expect("PATCH", path+"/community", "host", 200, configure(private.Revision, true, true)))
	preview := "/api/v1/discover/" + s.Community.Slug
	p.expect("GET", preview, "", 200, "")
	joined := readJSON[spaces.Space](t, p.expect("POST", path+"/join", "reader", 200, ""))
	p.expect("PATCH", path+"/community", "reader", 403, configure(joined.Revision, false, false))
	p.expect("PATCH", path+"/community", "host", 200, configure(joined.Revision, false, false))
	p.expect("GET", preview, "", 404, "")
	p.expect("POST", path+"/join", "visitor", 404, "")
	p.expect("GET", path, "reader", 200, "")
}
