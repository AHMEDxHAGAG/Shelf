package app

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/AHMEDxHAGAG/Shelf/internal/httpx"
	"github.com/AHMEDxHAGAG/Shelf/internal/invites"
	"github.com/AHMEDxHAGAG/Shelf/internal/policy"
)

func (p phase4) previewRequest(token, bearer string) *httptest.ResponseRecorder {
	body := `{"token":"` + token + `"}`
	r := httptest.NewRequest(http.MethodPost, "/api/v1/invites/preview", strings.NewReader(body))
	r.Host = "shelf.example"
	r.Header.Set("Content-Type", "application/json")
	if bearer != "" {
		r.Header.Set("Authorization", "Bearer "+bearer)
	}
	out := httptest.NewRecorder()
	p.handler.ServeHTTP(out, r)
	return out
}

// @tier durable
func TestInvitePreviewPrivacyValidityAndNoSideEffects(t *testing.T) {
	p := setupPhase4(t)
	p.profiles("owner", "creator", "guest")
	space, path := p.createSpace("owner")
	p.joinReader(path, "owner", "creator")
	p.expect("PATCH", path+"/members/creator", "owner", 200, memberPatch("1", false, false, false, false, true, true))

	// Single-use invite previewed unauthenticated must not leak PII or consume a use.
	singleUse := p.issue(path, "owner", `{"max_uses":1,"hours":72}`)
	rec := p.previewRequest(singleUse.token(), "")
	if rec.Code != http.StatusOK {
		t.Fatalf("unauthenticated preview returned %d: %s", rec.Code, rec.Body)
	}
	if got := rec.Header().Get("Referrer-Policy"); got != "no-referrer" {
		t.Fatalf("Referrer-Policy = %q, want no-referrer", got)
	}
	if got := rec.Header().Get("Cache-Control"); got != "no-store" {
		t.Fatalf("Cache-Control = %q, want no-store", got)
	}

	var raw map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &raw); err != nil {
		t.Fatal(err)
	}
	if len(raw) != 3 {
		t.Fatalf("preview returned unexpected fields: %v", raw)
	}
	if raw["space_name"] != space.Name || raw["valid"] != true {
		t.Fatalf("unexpected preview payload: %v", raw)
	}
	if _, ok := raw["expires_at"].(string); !ok {
		t.Fatalf("missing expires_at in preview payload: %v", raw)
	}
	for _, forbidden := range []string{"owner", "creator", space.ID.String(), singleUse.token(), "member"} {
		if strings.Contains(rec.Body.String(), forbidden) {
			t.Fatalf("preview body leaked %q: %s", forbidden, rec.Body.String())
		}
	}
	for _, key := range []string{"id", "space_id", "creator", "token", "uses", "max_uses", "members"} {
		if _, exists := raw[key]; exists {
			t.Fatalf("preview body unexpectedly included key %q: %v", key, raw)
		}
	}

	var preview invites.InvitePreview
	if err := json.Unmarshal(rec.Body.Bytes(), &preview); err != nil {
		t.Fatal(err)
	}
	if !preview.Valid || preview.SpaceName != space.Name {
		t.Fatalf("decoded preview mismatch: %+v", preview)
	}

	// Verify use count is still 0 and invite can still be redeemed once.
	var uses int
	if err := p.database.QueryRow(t.Context(), "SELECT uses FROM shelf.invites WHERE id=$1", singleUse.ID).Scan(&uses); err != nil {
		t.Fatal(err)
	}
	if uses != 0 {
		t.Fatalf("preview consumed a use: uses=%d", uses)
	}

	// Authenticated preview also succeeds without consuming a use.
	authRec := p.previewRequest(singleUse.token(), "guest")
	if authRec.Code != http.StatusOK {
		t.Fatalf("authenticated preview returned %d: %s", authRec.Code, authRec.Body)
	}
	if err := p.database.QueryRow(t.Context(), "SELECT uses FROM shelf.invites WHERE id=$1", singleUse.ID).Scan(&uses); err != nil {
		t.Fatal(err)
	}
	if uses != 0 {
		t.Fatalf("authenticated preview consumed a use: uses=%d", uses)
	}

	// Accepting consumes the single use; subsequent preview returns 404 invite_unavailable.
	p.join(singleUse, "guest")
	failure(t, p.previewRequest(singleUse.token(), ""), "invite_unavailable")

	// Revoked invite returns 404 invite_unavailable.
	revoked := p.issue(path, "owner", `{"max_uses":5,"hours":72}`)
	p.expect("DELETE", path+"/invites/"+revoked.ID.String(), "owner", 204, "")
	failure(t, p.previewRequest(revoked.token(), ""), "invite_unavailable")

	// Expired invite returns 404 invite_unavailable.
	expired := p.issue(path, "owner", `{"max_uses":5,"hours":72}`)
	if _, err := p.database.Exec(t.Context(), `UPDATE shelf.invites SET created_at=now()-interval '2 hours',
		expires_at=now()-interval '1 hour' WHERE id=$1`, expired.ID); err != nil {
		t.Fatal(err)
	}
	failure(t, p.previewRequest(expired.token(), ""), "invite_unavailable")

	// Invite whose creator lost can_invite returns 404 invite_unavailable.
	creatorInvite := p.issue(path, "creator", `{"max_uses":5,"hours":72}`)
	if okRec := p.previewRequest(creatorInvite.token(), ""); okRec.Code != http.StatusOK {
		t.Fatalf("creator invite preview before revoke = %d: %s", okRec.Code, okRec.Body)
	}
	p.expect("PATCH", path+"/members/creator", "owner", 200, memberPatch("2", false, false, false, false, false, true))
	failure(t, p.previewRequest(creatorInvite.token(), ""), "invite_unavailable")

	// Malformed and unknown tokens return identical invite_unavailable without leaking details.
	failure(t, p.previewRequest("not-a-valid-token", ""), "invite_unavailable")
	failure(t, p.previewRequest(strings.Repeat("A", 43), ""), "invite_unavailable")

	// Input validation: wrong content-type (415), oversized payload (413), unknown field (400).
	badCT := httptest.NewRequest(http.MethodPost, "/api/v1/invites/preview", strings.NewReader(`{"token":"x"}`))
	badCT.Header.Set("Content-Type", "text/plain")
	rec = httptest.NewRecorder()
	p.handler.ServeHTTP(rec, badCT)
	if rec.Code != http.StatusUnsupportedMediaType {
		t.Fatalf("wrong content-type = %d, want 415", rec.Code)
	}

	tooBig := httptest.NewRequest(http.MethodPost, "/api/v1/invites/preview", strings.NewReader(`{"token":"`+strings.Repeat("a", 5000)+`"}`))
	tooBig.Header.Set("Content-Type", "application/json")
	rec = httptest.NewRecorder()
	p.handler.ServeHTTP(rec, tooBig)
	if rec.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("oversized body = %d, want 413", rec.Code)
	}

	unknownField := httptest.NewRequest(http.MethodPost, "/api/v1/invites/preview", strings.NewReader(`{"token":"`+strings.Repeat("A", 43)+`","extra":true}`))
	unknownField.Header.Set("Content-Type", "application/json")
	rec = httptest.NewRecorder()
	p.handler.ServeHTTP(rec, unknownField)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("unknown field = %d, want 400", rec.Code)
	}

	// Nil database returns 503 on public preview route (not 401).
	nilDBHandler := newHandlerWith(nil, nil, verifyFunc(func(_ context.Context, _ string) (string, error) {
		return "", httpx.Unauthenticated
	}), Handlers{})
	r := httptest.NewRequest(http.MethodPost, "/api/v1/invites/preview", strings.NewReader(`{"token":"`+strings.Repeat("A", 43)+`"}`))
	r.Header.Set("Content-Type", "application/json")
	rec = httptest.NewRecorder()
	nilDBHandler.ServeHTTP(rec, r)
	if rec.Code != http.StatusServiceUnavailable {
		t.Fatalf("nil DB preview = %d, want 503", rec.Code)
	}
}

// @tier durable
func TestSpaceMemberProfileHandlePrivacy(t *testing.T) {
	p := setupPhase4(t)
	p.profiles("owner", "public-reader", "private-reader", "no-handle")
	if _, err := p.database.Exec(t.Context(), `
		UPDATE shelf.profiles SET handle='public-ada', portfolio_public=true WHERE id='public-reader';
		UPDATE shelf.profiles SET handle='secret-bob', portfolio_public=false WHERE id='private-reader';
	`); err != nil {
		t.Fatal(err)
	}

	_, path := p.createSpace("owner")
	p.joinReader(path, "owner", "public-reader")
	p.joinReader(path, "owner", "private-reader")
	p.joinReader(path, "owner", "no-handle")

	rec := p.expect("GET", path+"/members", "owner", http.StatusOK, "")
	if strings.Contains(rec.Body.String(), "secret-bob") {
		t.Fatalf("members response leaked private handle: %s", rec.Body.String())
	}

	members := readJSON[[]policy.Member](t, rec)
	byID := make(map[string]policy.Member, len(members))
	for _, m := range members {
		byID[m.Profile.ID] = m
	}

	pub := byID["public-reader"].Profile
	if pub.PortfolioPublic == nil || !*pub.PortfolioPublic || pub.Handle == nil || *pub.Handle != "public-ada" {
		t.Fatalf("public member profile = %+v, want portfolio_public=true handle=public-ada", pub)
	}

	priv := byID["private-reader"].Profile
	if priv.PortfolioPublic == nil || *priv.PortfolioPublic || priv.Handle != nil {
		t.Fatalf("private member profile = %+v, want portfolio_public=false handle=nil", priv)
	}

	none := byID["no-handle"].Profile
	if none.PortfolioPublic == nil || *none.PortfolioPublic || none.Handle != nil {
		t.Fatalf("no-handle member profile = %+v, want portfolio_public=false handle=nil", none)
	}

	// Self-scoped space listing also never leaks a private handle.
	selfSpaces := p.expect("GET", spaceRoot, "private-reader", http.StatusOK, "")
	if strings.Contains(selfSpaces.Body.String(), "secret-bob") {
		t.Fatalf("spaces response leaked private handle: %s", selfSpaces.Body.String())
	}
}
