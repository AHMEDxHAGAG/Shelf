package httpx

import (
	"errors"
	"net/url"
	"strings"
	"testing"
	"time"
)

func TestParsePageQueryBoundsAndDefaults(t *testing.T) {
	scope := CursorScope("shelf", "space-1")

	limit, after, hasLimit, hasCursor, err := ParsePageQuery("", 100, 200, scope)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if limit != 100 || hasLimit || hasCursor || after.Scope != scope || !after.At.IsZero() || after.ID != "" {
		t.Fatalf("unexpected defaults: limit=%d hasLimit=%v hasCursor=%v after=%+v", limit, hasLimit, hasCursor, after)
	}

	limit, _, hasLimit, _, err = ParsePageQuery("limit=200", 100, 200, scope)
	if err != nil || limit != 200 || !hasLimit {
		t.Fatalf("expected valid max limit: limit=%d hasLimit=%v err=%v", limit, hasLimit, err)
	}

	for _, raw := range []string{
		"limit=0",
		"limit=-5",
		"limit=201",
		"limit=abc",
		"limit=",
		"limit=10&limit=20",
	} {
		_, _, _, _, err := ParsePageQuery(raw, 100, 200, scope)
		var apiErr *Error
		if !errors.As(err, &apiErr) || apiErr.Status != 422 || apiErr.Code != "invalid_input" {
			t.Fatalf("query %q: got err=%v, want 422 invalid_input", raw, err)
		}
	}

	_, _, _, _, err = ParsePageQuery("limit=%zz", 100, 200, scope)
	if !errors.Is(err, Malformed) {
		t.Fatalf("malformed query: got err=%v, want Malformed", err)
	}
}

func TestParsePageQueryCursorValidation(t *testing.T) {
	scope := CursorScope("invites", "space-1", true, "owner")
	otherScope := CursorScope("invites", "space-1", false, "member")
	stamp := time.Date(2026, 12, 24, 10, 30, 0, 123456000, time.FixedZone("UTC+2", 7200))

	token := EncodeCursor(PageCursor{Scope: scope, At: stamp, ID: "item-42"})
	_, after, _, hasCursor, err := ParsePageQuery("cursor="+url.QueryEscape(token), 40, 100, scope)
	if err != nil {
		t.Fatalf("valid cursor rejected: %v", err)
	}
	if !hasCursor || !after.At.Equal(stamp.UTC()) || after.At.Location() != time.UTC || after.ID != "item-42" {
		t.Fatalf("unexpected decoded cursor: hasCursor=%v after=%+v", hasCursor, after)
	}

	badCursors := []string{
		"",
		"not-base64!!!",
		strings.Repeat("a", MaxCursorLength+1),
		EncodeCursor(PageCursor{Scope: otherScope, At: stamp, ID: "item-42"}),
		EncodeCursor(PageCursor{Scope: scope, At: time.Time{}, ID: "item-42"}),
		EncodeCursor(PageCursor{Scope: scope, At: stamp, ID: ""}),
	}
	for _, bad := range badCursors {
		_, _, _, _, err := ParsePageQuery("cursor="+url.QueryEscape(bad), 40, 100, scope)
		var apiErr *Error
		if !errors.As(err, &apiErr) || apiErr.Status != 422 || apiErr.Code != "invalid_input" {
			t.Fatalf("bad cursor %q: got err=%v, want 422 invalid_input", bad, err)
		}
	}

	_, _, _, _, err = ParsePageQuery("cursor="+url.QueryEscape(token)+"&cursor="+url.QueryEscape(token), 40, 100, scope)
	var apiErr *Error
	if !errors.As(err, &apiErr) || apiErr.Status != 422 {
		t.Fatalf("duplicate cursor: got err=%v, want 422", err)
	}
}

func TestCursorScopeDistinguishesBoundaries(t *testing.T) {
	if CursorScope("ab", "c") == CursorScope("a", "bc") {
		t.Fatal("CursorScope collided across part boundaries")
	}
}
