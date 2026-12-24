package httpx

import (
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/url"
	"strconv"
	"time"
)

const (
	NextCursorHeader = "X-Next-Cursor"
	MaxCursorLength  = 512
)

// PageCursor is an opaque keyset pagination cursor bound to a query scope.
type PageCursor struct {
	Scope string    `json:"scope"`
	At    time.Time `json:"at"`
	ID    string    `json:"id"`
}

// CursorScope computes a compact opaque scope digest for keyset cursors.
func CursorScope(parts ...any) string {
	h := sha256.New()
	for _, part := range parts {
		s := fmt.Sprint(part)
		fmt.Fprintf(h, "%d:%s|", len(s), s)
	}
	return base64.RawURLEncoding.EncodeToString(h.Sum(nil)[:16])
}

// EncodeCursor serializes a keyset cursor into an URL-safe opaque string.
func EncodeCursor(c PageCursor) string {
	c.At = c.At.UTC()
	raw, _ := json.Marshal(c)
	return base64.RawURLEncoding.EncodeToString(raw)
}

// ParsePageQuery validates optional limit and cursor query parameters.
// It returns hasLimit/hasCursor so callers can preserve legacy behavior (such as ETag shape)
// when pagination parameters are omitted.
func ParsePageQuery(raw string, defaultLimit, maxLimit int, scope string) (limit int, after PageCursor, hasLimit, hasCursor bool, err error) {
	values, parseErr := url.ParseQuery(raw)
	if parseErr != nil {
		return 0, after, false, false, Malformed
	}
	limit = defaultLimit
	if values.Has("limit") {
		hasLimit = true
		if len(values["limit"]) != 1 {
			return 0, after, true, false, Invalid("limit")
		}
		parsed, convErr := strconv.Atoi(values.Get("limit"))
		if convErr != nil || parsed < 1 || parsed > maxLimit {
			return 0, after, true, false, Invalid("limit")
		}
		limit = parsed
	}
	after.Scope = scope
	if values.Has("cursor") {
		hasCursor = true
		wire := values.Get("cursor")
		if len(values["cursor"]) != 1 || wire == "" || len(wire) > MaxCursorLength {
			return 0, after, hasLimit, true, Invalid("cursor")
		}
		decoded, decErr := base64.RawURLEncoding.Strict().DecodeString(wire)
		var parsed PageCursor
		if decErr != nil || json.Unmarshal(decoded, &parsed) != nil ||
			parsed.Scope != scope || parsed.ID == "" || parsed.At.IsZero() {
			return 0, after, hasLimit, true, Invalid("cursor")
		}
		parsed.At = parsed.At.UTC()
		after = parsed
	}
	return limit, after, hasLimit, hasCursor, nil
}
