package httpx

import (
	"net/http/httptest"
	"testing"
	"time"
)

func TestRateLimiterTokenRefillAndEviction(t *testing.T) {
	now := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	rl := NewRateLimiter()
	rl.now = func() time.Time { return now }
	rl.maxBuckets = 2
	rule := RateLimitRule{Name: "test", Limit: 2, Window: 10 * time.Second}

	if ok, _ := rl.Allow(rule, "ip1"); !ok {
		t.Fatal("first token denied")
	}
	if ok, _ := rl.Allow(rule, "ip1"); !ok {
		t.Fatal("second token denied")
	}
	if ok, retry := rl.Allow(rule, "ip1"); ok || retry < 1 {
		t.Fatalf("third token = (%v, %d), want denied with retry>=1", ok, retry)
	}

	// Half a window refills 1 token.
	now = now.Add(5 * time.Second)
	if ok, _ := rl.Allow(rule, "ip1"); !ok {
		t.Fatal("refilled token denied")
	}

	// Filling past maxBuckets evicts the oldest bucket cleanly.
	now = now.Add(time.Second)
	if ok, _ := rl.Allow(rule, "ip2"); !ok {
		t.Fatal("ip2 denied")
	}
	now = now.Add(time.Second)
	if ok, _ := rl.Allow(rule, "ip3"); !ok {
		t.Fatal("ip3 denied")
	}
	if len(rl.buckets) > rl.maxBuckets {
		t.Fatalf("bucket map exceeded maxBuckets: %d > %d", len(rl.buckets), rl.maxBuckets)
	}
}

func TestClientIPNormalization(t *testing.T) {
	for _, tc := range []struct {
		xff, xri, remote, want string
	}{
		{"203.0.113.5, 10.0.0.1", "198.51.100.1", "127.0.0.1:1234", "203.0.113.5"},
		{"invalid", "198.51.100.1", "127.0.0.1:1234", "198.51.100.1"},
		{"", "", "[::ffff:203.0.113.9]:443", "203.0.113.9"},
		{"", "", "192.0.2.7:5555", "192.0.2.7"},
		{"", "", "", "unknown"},
	} {
		r := httptest.NewRequest("GET", "/", nil)
		r.RemoteAddr = tc.remote
		if tc.xff != "" {
			r.Header.Set("X-Forwarded-For", tc.xff)
		}
		if tc.xri != "" {
			r.Header.Set("X-Real-IP", tc.xri)
		}
		if got := ClientIP(r); got != tc.want {
			t.Errorf("ClientIP(%q, %q, %q) = %q, want %q", tc.xff, tc.xri, tc.remote, got, tc.want)
		}
	}
}
