package app

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"testing"

	"github.com/AHMEDxHAGAG/Shelf/internal/books"
	"github.com/AHMEDxHAGAG/Shelf/internal/httpx"
	"github.com/AHMEDxHAGAG/Shelf/internal/invites"
	"github.com/AHMEDxHAGAG/Shelf/internal/policy"
	"github.com/AHMEDxHAGAG/Shelf/internal/spaces"
)

func TestListEndpointsPaginationBoundsAndCursors(t *testing.T) {
	p := setupPhase4(t)
	p.profiles("owner", "r1", "r2", "r3")

	// Create 3 spaces owned by "owner" to exercise GET /spaces cursor pagination.
	s1, path1 := p.createSpace("owner")
	s2, _ := p.createSpace("owner")
	s3, _ := p.createSpace("owner")

	p.expect("GET", "/api/v1/spaces?limit=0", "owner", 422, "")
	p.expect("GET", "/api/v1/spaces?limit=201", "owner", 422, "")
	p.expect("GET", "/api/v1/spaces?cursor=bad-cursor", "owner", 422, "")

	sp1 := p.expect("GET", "/api/v1/spaces?limit=2", "owner", 200, "")
	spacePage1 := readJSON[[]spaces.Space](t, sp1)
	nextSpaceCursor := sp1.Header().Get(httpx.NextCursorHeader)
	if len(spacePage1) != 2 || nextSpaceCursor == "" {
		t.Fatalf("spaces page 1 = %d cursor=%q, want 2 items and cursor", len(spacePage1), nextSpaceCursor)
	}
	if spacePage1[0].ID != s1.ID || spacePage1[1].ID != s2.ID {
		t.Fatalf("unexpected spaces page 1 order: %+v", spacePage1)
	}

	sp2 := p.expect("GET", "/api/v1/spaces?limit=2&cursor="+url.QueryEscape(nextSpaceCursor), "owner", 200, "")
	spacePage2 := readJSON[[]spaces.Space](t, sp2)
	if len(spacePage2) != 1 || spacePage2[0].ID != s3.ID || sp2.Header().Get(httpx.NextCursorHeader) != "" {
		t.Fatalf("spaces page 2 = %+v cursor=%q, want only s3 and no cursor", spacePage2, sp2.Header().Get(httpx.NextCursorHeader))
	}

	// Cursor bound to owner must be rejected for another user.
	p.expect("GET", "/api/v1/spaces?cursor="+url.QueryEscape(nextSpaceCursor), "r1", 422, "")

	// Join 3 readers so space 1 has 4 active members.
	p.joinReader(path1, "owner", "r1")
	p.joinReader(path1, "owner", "r2")
	p.joinReader(path1, "owner", "r3")

	p.expect("GET", path1+"/members?limit=0", "owner", 422, "")
	p.expect("GET", path1+"/members?limit=201", "owner", 422, "")

	var seenMembers []string
	var memberCursor string
	for pages := 0; pages < 5; pages++ {
		target := path1 + "/members?limit=2"
		if memberCursor != "" {
			target += "&cursor=" + url.QueryEscape(memberCursor)
		}
		res := p.expect("GET", target, "owner", 200, "")
		page := readJSON[[]policy.Member](t, res)
		for _, m := range page {
			seenMembers = append(seenMembers, m.Profile.ID)
		}
		memberCursor = res.Header().Get(httpx.NextCursorHeader)
		if memberCursor == "" {
			break
		}
	}
	if len(seenMembers) != 4 || memberCursor != "" {
		t.Fatalf("members pagination returned %v (cursor=%q), want 4 distinct members", seenMembers, memberCursor)
	}

	// Invites pagination (created_at DESC, id DESC) + scope isolation between owner and inviter.
	p.expect("POST", path1+"/invites", "owner", 201, `{}`)
	p.expect("POST", path1+"/invites", "owner", 201, `{}`)
	p.expect("POST", path1+"/invites", "owner", 201, `{}`)

	p.expect("GET", path1+"/invites?limit=0", "owner", 422, "")
	p.expect("GET", path1+"/invites?limit=201", "owner", 422, "")

	var seenInvites []string
	var invCursor string
	var firstInvCursor string
	for pages := 0; pages < 5; pages++ {
		target := path1 + "/invites?limit=2"
		if invCursor != "" {
			target += "&cursor=" + url.QueryEscape(invCursor)
		}
		res := p.expect("GET", target, "owner", 200, "")
		page := readJSON[[]invites.Invite](t, res)
		for _, inv := range page {
			seenInvites = append(seenInvites, inv.ID.String())
		}
		invCursor = res.Header().Get(httpx.NextCursorHeader)
		if firstInvCursor == "" {
			firstInvCursor = invCursor
		}
		if invCursor == "" {
			break
		}
	}
	if len(seenInvites) < 3 || firstInvCursor == "" {
		t.Fatalf("invites pagination returned %d items (firstCursor=%q), want >=3 and cursor", len(seenInvites), firstInvCursor)
	}

	// Grant r1 can_invite and ensure owner's cursor cannot be replayed by r1.
	p.expect("PATCH", path1+"/members/r1", "owner", 200,
		`{"version":"1","is_owner":false,"flags":{"can_add_books":false,"can_edit_books":false,"can_delete_books":false,"can_invite":true,"can_track_progress":true}}`)
	p.expect("GET", path1+"/invites?cursor="+url.QueryEscape(firstInvCursor), "r1", 422, "")

	// Shelf pagination bounds, next_cursor, and ETag isolation.
	for i := 1; i <= 3; i++ {
		p.expect("POST", path1+"/books", "owner", 201, draft(fmt.Sprintf("Shelf Book %d", i), "", "", "", ""))
	}
	p.expect("GET", path1+"/shelf?limit=0", "owner", 422, "")
	p.expect("GET", path1+"/shelf?limit=501", "owner", 422, "")
	p.expect("GET", path1+"/books?limit=0", "owner", 422, "")
	p.expect("GET", path1+"/books?limit=101", "owner", 422, "")

	// Default /shelf omits next_cursor when all books fit under defaultShelfLimit (500).
	fullRes := p.expect("GET", path1+"/shelf", "owner", 200, "")
	fullSnap := readJSON[books.Snapshot](t, fullRes)
	if len(fullSnap.Books) != 3 || fullSnap.NextCursor != nil {
		t.Fatalf("full shelf = %+v, want 3 books and nil next_cursor", fullSnap)
	}
	fullETag := fullRes.Header().Get("ETag")

	// Paginated /shelf returns next_cursor and distinct ETag from full /shelf.
	page1Res := p.expect("GET", path1+"/shelf?limit=2", "owner", 200, "")
	page1Snap := readJSON[books.Snapshot](t, page1Res)
	if len(page1Snap.Books) != 2 || page1Snap.NextCursor == nil {
		t.Fatalf("shelf page 1 = %+v, want 2 books and next_cursor", page1Snap)
	}
	page1ETag := page1Res.Header().Get("ETag")
	if page1ETag == "" || page1ETag == fullETag {
		t.Fatalf("expected distinct ETags for full (%q) vs paginated (%q) shelf", fullETag, page1ETag)
	}

	// Matching If-None-Match on the paginated request returns 304.
	req := httptest.NewRequest(http.MethodGet, path1+"/shelf?limit=2", nil)
	req.Header.Set("Authorization", "Bearer owner")
	req.Header.Set("If-None-Match", page1ETag)
	rec := httptest.NewRecorder()
	p.handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusNotModified {
		t.Fatalf("paginated shelf If-None-Match = %d, want 304", rec.Code)
	}

	// Follow next_cursor to get the remaining book.
	page2Res := p.expect("GET", path1+"/shelf?limit=2&cursor="+url.QueryEscape(*page1Snap.NextCursor), "owner", 200, "")
	page2Snap := readJSON[books.Snapshot](t, page2Res)
	if len(page2Snap.Books) != 1 || page2Snap.NextCursor != nil {
		t.Fatalf("shelf page 2 = %+v, want 1 book and nil next_cursor", page2Snap)
	}
	if page2Snap.Books[0].ID == page1Snap.Books[0].ID || page2Snap.Books[0].ID == page1Snap.Books[1].ID {
		t.Fatalf("shelf page 2 duplicated a book from page 1")
	}

	// Cursor from space 1 must be rejected on space 2.
	p.expect("GET", fmt.Sprintf("/api/v1/spaces/%s/shelf?cursor=%s", s2.ID, url.QueryEscape(*page1Snap.NextCursor)), "owner", 422, "")
}
