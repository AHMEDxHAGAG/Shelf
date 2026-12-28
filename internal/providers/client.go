package providers

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/AHMEDxHAGAG/Shelf/internal/db"
	"github.com/jackc/pgx/v5"
	"golang.org/x/sync/singleflight"
)

const (
	openLibrary   = "ol"
	googleBooks   = "google"
	harvardSource = "harvard"
	locSource     = "loc"
	crossrefSource = "crossref"
	searchTTL     = 6 * time.Hour
	detailTTL     = 7 * 24 * time.Hour
	missTTL       = time.Hour
	staleTTL      = 7 * 24 * time.Hour
	maxJSON       = 4 << 20
	maxXML        = 2 << 20
	maxHTML       = 512 << 10
	maxRetryAfter = 5 * time.Minute
	maxOLHops     = 3
)

type Config struct {
	OpenLibraryContact string
	GoogleBooksAPIKey  string
}

type Client struct {
	database      *db.DB
	olURL         string
	googleURL     string
	harvardURL    string
	locURL        string
	locTocURL     string
	crossrefURL   string
	userAgent     string
	googleKey     string
	http          *http.Client
	flights       singleflight.Group
	nextPrune     atomic.Int64
	localGateMu   sync.Mutex
	localGateNext map[string]time.Time
}

func buildUserAgent(contact string) string {
	contact = strings.TrimSpace(contact)
	if contact == "" {
		return "Shelf/1.0"
	}
	return "Shelf/1.0 (" + contact + ")"
}

func sameOrigin(a, b *url.URL) bool {
	return a != nil && b != nil && a.Scheme == b.Scheme && strings.EqualFold(a.Host, b.Host)
}

func (c *Client) checkRedirect(req *http.Request, via []*http.Request) error {
	if len(via) == 0 || len(via) > maxOLHops {
		return http.ErrUseLastResponse
	}
	if req.URL.User != nil || req.URL.Opaque != "" {
		return http.ErrUseLastResponse
	}
	orig := via[0].URL
	allowed := false
	for _, rawBase := range []string{c.olURL, c.locURL, c.locTocURL} {
		if rawBase == "" {
			continue
		}
		base, err := url.Parse(rawBase)
		if err != nil {
			continue
		}
		if sameOrigin(orig, base) && sameOrigin(req.URL, base) {
			allowed = true
			break
		}
	}
	// Allow LoC catdir redirects strictly between www.loc.gov and catdir.loc.gov over HTTPS on /catdir/toc/.
	if !allowed && orig.Scheme == "https" && req.URL.Scheme == "https" &&
		isLoCTocHost(orig.Host) && isLoCTocHost(req.URL.Host) &&
		strings.HasPrefix(req.URL.Path, "/catdir/toc/") {
		allowed = true
	}
	if !allowed {
		return http.ErrUseLastResponse
	}
	req.Header.Del("Authorization")
	req.Header.Del("Cookie")
	req.Header.Del("Referer")
	return nil
}

func New(database *db.DB, config Config) *Client {
	c := &Client{
		database:    database,
		olURL:       "https://openlibrary.org",
		googleURL:   "https://www.googleapis.com",
		harvardURL:  defaultHarvardURL,
		locURL:      defaultLoCURL,
		locTocURL:   defaultLoCTocURL,
		crossrefURL: defaultCrossrefURL,
		userAgent:   buildUserAgent(config.OpenLibraryContact),
		googleKey:   strings.TrimSpace(config.GoogleBooksAPIKey),
		http: &http.Client{
			Timeout: 8 * time.Second,
		},
	}
	c.http.CheckRedirect = c.checkRedirect
	return c
}

type cachedResponse struct {
	status int
	body   json.RawMessage
	stale  bool
}

type upstreamError struct {
	provider    string
	reason      string
	status      int
	retryAfter  time.Duration
	rateLimited bool
	transient   bool
}

func (e *upstreamError) Error() string { return "book provider request failed" }

func cacheKey(path string, params url.Values) string {
	return "v2:" + (&url.URL{Path: path, RawQuery: params.Encode()}).RequestURI()
}

func get[T any](ctx context.Context, c *Client, provider, path string, params url.Values, ttl time.Duration) (T, bool, error) {
	var value T
	if provider == googleBooks && c.googleKey == "" {
		return value, false, errNotFound
	}
	key := cacheKey(path, params)
	ch := c.flights.DoChan(provider+":"+key, func() (any, error) {
		ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 15*time.Second)
		defer cancel()
		return c.load(ctx, provider, key, path, params, ttl, func(body []byte) bool {
			var decoded T
			if json.Unmarshal(body, &decoded) != nil {
				return false
			}
			if validation, ok := any(decoded).(interface{ valid() bool }); ok {
				return validation.valid()
			}
			return true
		})
	})
	select {
	case <-ctx.Done():
		return value, false, ctx.Err()
	case result := <-ch:
		if result.Err != nil {
			return value, false, result.Err
		}
		response := result.Val.(cachedResponse)
		if response.status == http.StatusNotFound {
			return value, false, errNotFound
		}
		if err := json.Unmarshal(response.body, &value); err != nil {
			return value, false, &upstreamError{transient: true}
		}
		return value, response.stale, nil
	}
}

var errNotFound = errors.New("book provider record not found")

func (c *Client) load(ctx context.Context, provider, key, path string, params url.Values, ttl time.Duration, valid func([]byte) bool) (cachedResponse, error) {
	var cached cachedResponse
	if c.database != nil {
		err := c.database.QueryRow(ctx, `SELECT status, payload, expires_at <= now()
			FROM shelf.provider_cache WHERE provider = $1 AND cache_key = $2
			  AND (expires_at > now() OR (status = 200 AND expires_at > now() - $3::interval))`,
			provider, key, staleTTL).Scan(&cached.status, &cached.body, &cached.stale)
		if err == nil && !cached.stale {
			return cached, nil
		}
		if err != nil && !errors.Is(err, pgx.ErrNoRows) {
			return cachedResponse{}, err
		}
	}

	var response cachedResponse
	var err error
	for attempt := 0; ; attempt++ {
		response, err = c.fetch(ctx, provider, path, params)
		if err == nil && response.status == http.StatusOK && !valid(response.body) {
			err = &upstreamError{provider: provider, reason: "unexpected_response", status: response.status, transient: true}
		}
		if err == nil {
			break
		}

		var upstream *upstreamError
		if errors.As(err, &upstream) && upstream.transient {
			if cached.stale {
				return cached, nil
			}
			// A catalog search without usable cached results gets one more attempt
			// through the same rate gate and singleflight deadline.
			if attempt == 0 && provider == openLibrary && path == "/search.json" && ttl == searchTTL &&
				!upstream.rateLimited && upstream.retryAfter == 0 && ctx.Err() == nil {
				continue
			}
		}
		return cachedResponse{}, err
	}

	if response.status == http.StatusNotFound {
		ttl = missTTL
	}
	if c.database != nil {
		if _, err := c.database.Exec(ctx, `INSERT INTO shelf.provider_cache (provider, cache_key, status, payload, fetched_at, expires_at)
			VALUES ($1,$2,$3,$4,now(),now()+$5::interval)
			ON CONFLICT (provider, cache_key) DO UPDATE
			SET status=EXCLUDED.status, payload=EXCLUDED.payload, fetched_at=EXCLUDED.fetched_at, expires_at=EXCLUDED.expires_at`,
			provider, key, response.status, response.body, ttl); err == nil {
			c.prune(ctx)
		} else {
			slog.WarnContext(ctx, "failed to write provider cache", "provider", provider, "err", err)
		}
	}
	return response, nil
}

func (c *Client) prune(ctx context.Context) {
	last := c.nextPrune.Load()
	now := time.Now()
	if now.UnixNano() < last || !c.nextPrune.CompareAndSwap(last, now.Add(time.Hour).UnixNano()) {
		return
	}
	_, _ = c.database.Exec(ctx, `WITH expired AS (
		SELECT provider, cache_key FROM shelf.provider_cache
		WHERE expires_at <= now() AND (status = 404 OR expires_at <= now()-$1::interval)
		ORDER BY expires_at LIMIT 200 FOR UPDATE SKIP LOCKED
	)
	DELETE FROM shelf.provider_cache c USING expired e
	WHERE c.provider=e.provider AND c.cache_key=e.cache_key`, staleTTL)
}

func (c *Client) fetch(ctx context.Context, provider, path string, params url.Values) (cachedResponse, error) {
	base := c.olURL
	query := params.Encode()
	if provider == openLibrary {
		if err := c.waitForOpenLibrary(ctx); err != nil {
			return cachedResponse{}, err
		}
	} else {
		base = c.googleURL
		values := make(url.Values, len(params)+1)
		for key, value := range params {
			values[key] = value
		}
		values.Set("key", c.googleKey)
		query = values.Encode()
	}
	endpoint := base + (&url.URL{Path: path, RawQuery: query}).RequestURI()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return cachedResponse{}, err
	}
	req.Header.Set("Accept", "application/json")
	if provider == openLibrary {
		req.Header.Set("User-Agent", c.userAgent)
	}
	res, err := c.http.Do(req)
	if err != nil {
		reason := "network_error"
		if errors.Is(err, context.DeadlineExceeded) {
			reason = "timeout"
		}
		return cachedResponse{}, &upstreamError{provider: provider, reason: reason, transient: true}
	}
	defer res.Body.Close()

	var retry time.Duration
	if res.StatusCode == http.StatusTooManyRequests || res.StatusCode == http.StatusServiceUnavailable {
		retry = parseRetryAfter(res.Header.Get("Retry-After"))
		if res.StatusCode == http.StatusTooManyRequests && retry == 0 {
			retry = time.Second
		}
		if provider == openLibrary && retry > 0 && c.database != nil {
			if err := c.pauseOpenLibrary(ctx, retry); err != nil {
				return cachedResponse{}, err
			}
		}
	}
	switch res.StatusCode {
	case http.StatusNotFound:
		_, _ = io.Copy(io.Discard, io.LimitReader(res.Body, 16<<10))
		return cachedResponse{status: http.StatusNotFound, body: json.RawMessage("null")}, nil
	case http.StatusOK:
		body, err := io.ReadAll(io.LimitReader(res.Body, maxJSON+1))
		body = bytes.TrimSpace(body)
		if err != nil || len(body) == 0 || len(body) > maxJSON || body[0] != '{' || !json.Valid(body) {
			return cachedResponse{}, &upstreamError{provider: provider, reason: "invalid_json_response", status: res.StatusCode, transient: true}
		}
		return cachedResponse{status: http.StatusOK, body: body}, nil
	default:
		_, _ = io.Copy(io.Discard, io.LimitReader(res.Body, 16<<10))
		return cachedResponse{}, &upstreamError{
			provider:    provider,
			reason:      "http_error",
			status:      res.StatusCode,
			retryAfter:  retry,
			rateLimited: res.StatusCode == http.StatusTooManyRequests,
			transient:   res.StatusCode == http.StatusTooManyRequests || res.StatusCode == http.StatusRequestTimeout || res.StatusCode >= 500,
		}
	}
}

func parseRetryAfter(raw string) time.Duration {
	raw = strings.TrimSpace(raw)
	if seconds, err := strconv.ParseUint(raw, 10, 64); err == nil {
		if seconds > uint64(maxRetryAfter/time.Second) {
			return maxRetryAfter
		}
		return time.Duration(seconds) * time.Second
	}
	if date, err := http.ParseTime(raw); err == nil {
		return min(max(0, time.Until(date)), maxRetryAfter)
	}
	return 0
}
