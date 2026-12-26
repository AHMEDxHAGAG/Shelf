package httpx

import (
	"math"
	"net"
	"net/http"
	"net/netip"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"
)

const defaultMaxRateLimitBuckets = 10_000

// RateLimitRule defines a token-bucket limit allowing Limit requests per Window.
type RateLimitRule struct {
	Name   string
	Limit  int
	Window time.Duration
}

type tokenBucket struct {
	tokens   float64
	lastSeen time.Time
}

// RateLimiter is an in-memory per-IP token-bucket rate limiter.
type RateLimiter struct {
	mu         sync.Mutex
	buckets    map[string]*tokenBucket
	maxBuckets int
	lastSweep  time.Time
	sweepEvery time.Duration
	now        func() time.Time
}

// NewRateLimiter returns a bounded in-memory RateLimiter.
func NewRateLimiter() *RateLimiter {
	now := time.Now()
	return &RateLimiter{
		buckets:    make(map[string]*tokenBucket),
		maxBuckets: defaultMaxRateLimitBuckets,
		lastSweep:  now,
		sweepEvery: time.Minute,
		now:        time.Now,
	}
}

// Allow checks whether key may consume one token under rule.
// When denied, retryAfter is the whole number of seconds until a token is available.
func (rl *RateLimiter) Allow(rule RateLimitRule, key string) (allowed bool, retryAfter int) {
	if rl == nil || rule.Limit <= 0 || rule.Window <= 0 {
		return true, 0
	}
	now := rl.now()
	rate := float64(rule.Limit) / rule.Window.Seconds()
	bucketKey := rule.Name + "\x00" + key

	rl.mu.Lock()
	defer rl.mu.Unlock()

	if now.Sub(rl.lastSweep) >= rl.sweepEvery || len(rl.buckets) >= rl.maxBuckets {
		rl.sweepLocked(now, rule.Window)
	}

	b, ok := rl.buckets[bucketKey]
	if !ok {
		if len(rl.buckets) >= rl.maxBuckets {
			// Drop the oldest entry when completely saturated with distinct keys.
			var oldestKey string
			var oldestTime time.Time
			for k, v := range rl.buckets {
				if oldestKey == "" || v.lastSeen.Before(oldestTime) {
					oldestKey, oldestTime = k, v.lastSeen
				}
			}
			if oldestKey != "" {
				delete(rl.buckets, oldestKey)
			}
		}
		b = &tokenBucket{
			tokens:   float64(rule.Limit) - 1,
			lastSeen: now,
		}
		rl.buckets[bucketKey] = b
		return true, 0
	}

	elapsed := now.Sub(b.lastSeen).Seconds()
	if elapsed > 0 {
		b.tokens = min(float64(rule.Limit), b.tokens+elapsed*rate)
	}
	b.lastSeen = now
	if b.tokens >= 1 {
		b.tokens -= 1
		return true, 0
	}

	wait := (1 - b.tokens) / rate
	secs := int(math.Ceil(wait))
	if secs < 1 {
		secs = 1
	}
	return false, secs
}

func (rl *RateLimiter) sweepLocked(now time.Time, minWindow time.Duration) {
	rl.lastSweep = now
	cutoff := now.Add(-max(minWindow, 2*time.Minute))
	for k, v := range rl.buckets {
		if v.lastSeen.Before(cutoff) {
			delete(rl.buckets, k)
		}
	}
}

// WriteRateLimited sends a 429 JSON error response with a Retry-After header.
func WriteRateLimited(w http.ResponseWriter, r *http.Request, retryAfter int) {
	if retryAfter < 1 {
		retryAfter = 1
	}
	w.Header().Set("Retry-After", strconv.Itoa(retryAfter))
	WriteError(w, r, &Error{
		Status:  http.StatusTooManyRequests,
		Code:    "rate_limited",
		Message: "Too many requests. Try again shortly.",
	})
}

// ClientIP extracts a normalized client IP address from proxy headers or RemoteAddr.
func ClientIP(r *http.Request) string {
	// Only the Vercel runtime supplies a trusted proxy boundary. Direct
	// servers use the socket address and ignore client-provided headers.
	if os.Getenv("VERCEL") == "1" {
		for _, header := range []string{"X-Vercel-Forwarded-For", "X-Real-IP", "X-Forwarded-For"} {
			value := r.Header.Get(header)
			if addr, err := netip.ParseAddr(strings.TrimSpace(value[strings.LastIndexByte(value, ',')+1:])); err == nil {
				return addr.Unmap().String()
			}
		}
	}
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		host = r.RemoteAddr
	}
	if addr, err := netip.ParseAddr(strings.TrimSpace(host)); err == nil {
		return addr.Unmap().String()
	}
	if host == "" {
		return "unknown"
	}
	return host
}
