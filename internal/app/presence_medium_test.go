package app

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	migrations "github.com/AHMEDxHAGAG/Shelf/db"
	"github.com/AHMEDxHAGAG/Shelf/internal/auth"
	"github.com/AHMEDxHAGAG/Shelf/internal/httpx"
	"github.com/AHMEDxHAGAG/Shelf/internal/spaces"
)

func TestPresenceSharedWifiMemberBudgets(t *testing.T) {
	p := setupPhase4(t)
	users := []string{"owner"}
	for i := 1; i < 20; i++ {
		users = append(users, fmt.Sprintf("wifi%02d", i))
	}
	p.profiles(users...)
	space, path := p.createSpace("owner")
	for i, user := range users[1:] {
		if _, err := p.database.Exec(t.Context(), `INSERT INTO shelf.members(space_id,user_id,room_slot,can_track_progress) VALUES($1,$2,$3,true)`, space.ID, user, i+1); err != nil {
			t.Fatal(err)
		}
	}
	// A minute of polling and heartbeats from 20 users, all behind one NAT.
	for tick := 0; tick < 60; tick++ {
		for _, user := range users {
			method, endpoint, body := "GET", path+"/presence", ""
			if tick%15 == 0 {
				method = "PUT"
				endpoint += "/wifi_tab_000000001"
				body = fmt.Sprintf(`{"state":"browsing","seq":%d}`, tick+1)
			}
			rec := reqFromIP(p, method, endpoint, user, "198.51.100.90", body)
			if rec.Code != 200 {
				t.Fatalf("tick %d user %s: %d %s", tick, user, rec.Code, rec.Body)
			}
		}
	}
	for i := 0; i < DefaultRateLimitConfig().Presence.Limit; i++ {
		reqFromIP(p, "GET", path+"/presence", "wifi01", "198.51.100.90", "")
	}
	rec := reqFromIP(p, "GET", path+"/presence", "wifi01", "198.51.100.91", "")
	if rec.Code != 429 || rec.Header().Get("Retry-After") == "" {
		t.Fatalf("member limit bypassed by changing IP: %d %s", rec.Code, rec.Body)
	}
	if rec := reqFromIP(p, "GET", path+"/presence", "wifi02", "198.51.100.90", ""); rec.Code != 200 {
		t.Fatalf("another member throttled: %d", rec.Code)
	}
}

func TestPresenceAggregateGuardAndVerifiedIdentity(t *testing.T) {
	cfg := DefaultRateLimitConfig()
	cfg.PresenceIP = httpx.RateLimitRule{Name: "presence_ip", Limit: 3, Window: time.Hour}
	verifier := verifyFunc(func(_ context.Context, token string) (string, error) { return token, nil })
	h := newHandlerWith(nil, nil, verifier, Handlers{RateLimits: &cfg})
	for i := 0; i < 4; i++ {
		r := httptest.NewRequest("GET", "/api/v1/spaces/00000000-0000-0000-0000-000000000000/presence", nil)
		r.RemoteAddr = "198.51.100.90:1234"
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, r)
		if i < 3 && rec.Code != http.StatusServiceUnavailable {
			t.Fatalf("unavailable database request %d: %d", i, rec.Code)
		}
		if i == 3 && rec.Code != 429 {
			t.Fatalf("aggregate guard: %d", rec.Code)
		}
	}
	// Different bearer strings resolving to the same verified subject share one budget.
	cfg.Presence.Limit = 1
	next := auth.Authenticate(verifyFunc(func(context.Context, string) (string, error) { return "same-member", nil }), presenceMemberRateLimit(cfg, httpx.NewRateLimiter(), http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(204) })))
	for i := 0; i < 2; i++ {
		spaceID := "aabbccdd-aabb-4cdd-aabb-aabbccddeeff"
		if i == 1 {
			spaceID = strings.ToUpper(spaceID)
		}
		req := httptest.NewRequest("GET", "/api/v1/spaces/"+spaceID+"/presence", nil)
		req.Header.Set("Authorization", fmt.Sprintf("Bearer token-%d", i))
		rec := httptest.NewRecorder()
		next.ServeHTTP(rec, req)
		if (i == 0 && rec.Code != 204) || (i == 1 && rec.Code != 429) {
			t.Fatalf("verified identity request %d: %d", i, rec.Code)
		}
	}
}

func TestLegacySlotReassignmentAllDeparturePaths(t *testing.T) {
	for _, mode := range []string{"leave", "remove", "transfer", "delete"} {
		t.Run(mode, func(t *testing.T) {
			p := setupPhase4(t)
			var authServer *fakeAuthServer
			if mode == "delete" {
				authServer = newFakeAuthServer(t, false)
				p.handler = newHandler(p.database, authServer.proxy, verifyFunc(func(_ context.Context, token string) (string, error) { return token, nil }))
				authServer.addSession("legacy-session", "legacy01")
			}
			users := []string{"owner"}
			for i := 1; i < spaces.RoomCapacity+3; i++ {
				users = append(users, fmt.Sprintf("legacy%02d", i))
			}
			p.profiles(users...)
			space, path := p.createSpace("owner")
			for i, user := range users[1:] {
				var slot any
				if i < spaces.RoomCapacity-1 {
					slot = i + 1
				}
				if _, err := p.database.Exec(t.Context(), `INSERT INTO shelf.members(space_id,user_id,room_slot,joined_at,can_track_progress) VALUES($1,$2,$3,now()+$4*interval '1 second',true)`, space.ID, user, slot, i); err != nil {
					t.Fatal(err)
				}
			}
			freed := 1
			switch mode {
			case "leave":
				p.expect("POST", path+"/leave", "legacy01", 204, "")
			case "remove":
				p.expect("DELETE", path+"/members/legacy01?version=1", "owner", 204, "")
			case "transfer":
				freed = 0
				current := readJSON[spaces.Space](t, p.expect("GET", path, "owner", 200, ""))
				p.expect("POST", path+"/transfer-ownership", "owner", 200, transferBody(current.Revision, "legacy01", "1", "leave"))
			case "delete":
				response := callAccountEndpoint(p.handler, "DELETE", "/api/v1/me", "legacy01", "legacy-session", "https://shelf.example")
				if response.Code != 204 {
					t.Fatalf("delete account: %d %s", response.Code, response.Body)
				}
			}
			var slot *int
			var version int
			if err := p.database.QueryRow(t.Context(), `SELECT room_slot,version FROM shelf.members WHERE space_id=$1 AND user_id='legacy36'`, space.ID).Scan(&slot, &version); err != nil {
				t.Fatal(err)
			}
			if slot == nil || *slot != freed || version != 2 {
				t.Fatalf("oldest overflow slot=%v version=%d want slot %d/version 2", slot, version, freed)
			}
			var unslotted, unique int
			if err := p.database.QueryRow(t.Context(), `SELECT count(*) FILTER(WHERE room_slot IS NULL),count(DISTINCT room_slot) FROM shelf.members WHERE space_id=$1 AND left_at IS NULL`, space.ID).Scan(&unslotted, &unique); err != nil {
				t.Fatal(err)
			}
			if unslotted != 2 || unique != spaces.RoomCapacity {
				t.Fatalf("overflow %d, unique %d", unslotted, unique)
			}
		})
	}
}

func TestSlotRepairMigrationPreservesSlotsAndFillsAllHoles(t *testing.T) {
	database := integrationDBThrough(t, "0018_live_library_presence")
	adminUp, err := migrations.Migrations.ReadFile("migrations/0038_platform_admin_panel.up.sql")
	if err != nil {
		t.Fatal(err)
	}
	adminDown, err := migrations.Migrations.ReadFile("migrations/0038_platform_admin_panel.down.sql")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := database.Exec(t.Context(), string(adminUp)); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if _, err := database.Exec(context.Background(), string(adminDown)); err != nil {
			t.Error(err)
		}
	})
	p := phase4{t: t, database: database, handler: newHandler(database, nil, verifyFunc(func(_ context.Context, token string) (string, error) { return token, nil }))}
	p.profiles("owner", "a", "b", "c")
	// Seed the historical schema without depending on later application columns.
	var space spaces.Space
	if err := database.QueryRow(t.Context(), `WITH s AS(INSERT INTO shelf.spaces(name,owner_witness) VALUES('test','owner') RETURNING id) INSERT INTO shelf.members(space_id,user_id,is_owner,room_slot,can_add_books,can_edit_books,can_delete_books,can_invite,can_track_progress) SELECT id,'owner',true,0,true,true,true,true,true FROM s RETURNING space_id`).Scan(&space.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := database.Exec(t.Context(), `INSERT INTO shelf.members(space_id,user_id,room_slot,joined_at) VALUES($1,'a',7,now()),($1,'b',NULL,now()+interval '1 second'),($1,'c',NULL,now()+interval '2 seconds')`, space.ID); err != nil {
		t.Fatal(err)
	}
	up, _ := migrations.Migrations.ReadFile("migrations/0019_room_slot_reassignment.up.sql")
	down, _ := migrations.Migrations.ReadFile("migrations/0019_room_slot_reassignment.down.sql")
	if _, err := database.Exec(t.Context(), string(up)); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if _, err := database.Exec(context.Background(), string(down)); err != nil {
			t.Error(err)
		}
	})
	var slots []int
	rows, err := database.Query(t.Context(), `SELECT room_slot FROM shelf.members WHERE space_id=$1 ORDER BY user_id`, space.ID)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	for rows.Next() {
		var slot int
		if err := rows.Scan(&slot); err != nil {
			t.Fatal(err)
		}
		slots = append(slots, slot)
	}
	if fmt.Sprint(slots) != "[7 1 2 0]" {
		t.Fatalf("repaired slots=%v", slots)
	}
}
