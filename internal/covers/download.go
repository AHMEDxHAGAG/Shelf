package covers

import (
	"context"
	"errors"
	"io"
	"mime"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"path"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/AHMEDxHAGAG/Shelf/internal/httpx"
)

const maxCoverRetryAfter = 5 * time.Minute

type upstreamRateLimitError struct {
	retryAfter string
}

func (e *upstreamRateLimitError) Error() string { return "provider cover rate limited" }

func parseCoverRetryAfter(raw string) string {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return ""
	}
	if seconds, err := strconv.ParseUint(raw, 10, 64); err == nil {
		if seconds == 0 {
			return ""
		}
		if seconds > uint64(maxCoverRetryAfter/time.Second) {
			seconds = uint64(maxCoverRetryAfter / time.Second)
		}
		return strconv.FormatUint(seconds, 10)
	}
	if date, err := http.ParseTime(raw); err == nil {
		wait := time.Until(date)
		if wait <= 0 {
			return ""
		}
		if wait > maxCoverRetryAfter {
			wait = maxCoverRetryAfter
		}
		secs := int64((wait + time.Second - 1) / time.Second)
		return strconv.FormatInt(secs, 10)
	}
	return ""
}

func isTimeoutError(err error) bool {
	if errors.Is(err, context.DeadlineExceeded) {
		return true
	}
	var netErr net.Error
	return errors.As(err, &netErr) && netErr.Timeout()
}

var (
	coverDownloadFailure = &httpx.Error{Status: http.StatusBadGateway, Code: "provider_failure",
		Message: "The provider cover could not be downloaded."}
	olCoverPath      = regexp.MustCompile(`^/b/id/[1-9][0-9]*-[ML]\.jpg$`)
	archiveCoverPath = regexp.MustCompile(`^/download/(?:[sml]_covers_[A-Za-z0-9_-]+|olcovers[0-9]+)/[A-Za-z0-9_./-]+\.jpe?g$`)
	archiveCoverFile = regexp.MustCompile(`^[A-Za-z0-9_-]+-[SML]\.jpe?g$`)
	archiveCoverZip  = regexp.MustCompile(`^(?:/[A-Za-z0-9_.-]+)*/(?:[sml]_covers_[A-Za-z0-9_-]+|olcovers[0-9]+(?:-[SML])?)\.(?:zip|tar)$`)
)

func newCoverDownloader() *http.Client {
	resolver := &net.Resolver{PreferGo: true, StrictErrors: true}
	dialer := &net.Dialer{Timeout: 5 * time.Second}
	transport := &http.Transport{
		DialContext:            pinnedDial(resolver.LookupNetIP, dialer.DialContext),
		TLSHandshakeTimeout:    5 * time.Second,
		ResponseHeaderTimeout:  20 * time.Second,
		IdleConnTimeout:        60 * time.Second,
		MaxIdleConns:           8,
		MaxResponseHeaderBytes: 32 << 10,
	}
	return &http.Client{Transport: transport, Timeout: 30 * time.Second, CheckRedirect: checkCoverRedirect}
}

func checkCoverRedirect(req *http.Request, via []*http.Request) error {
	if len(via) > 3 || len(via) == 0 || !validCoverURL(req.URL, via[0].URL.Hostname() == "covers.openlibrary.org") {
		return errors.New("invalid provider cover redirect")
	}
	req.Header.Del("Referer")
	req.Header.Del("Authorization")
	req.Header.Del("Cookie")
	return nil
}

func validCoverURL(u *url.URL, ol bool) bool {
	if u == nil || u.Scheme != "https" || u.User != nil || u.Opaque != "" || u.Fragment != "" ||
		u.RawPath != "" || u.Path != path.Clean(u.Path) || len(u.RawQuery) > 2048 {
		return false
	}
	host := u.Hostname()
	if u.Host != host && u.Host != net.JoinHostPort(host, "443") {
		return false
	}
	if !ol {
		return (host == "books.google.com" || host == "books.googleusercontent.com") &&
			(u.Path == "/books/content" || u.Path == "/books/publisher/content")
	}
	if host == "covers.openlibrary.org" {
		return olCoverPath.MatchString(u.Path)
	}
	if host != "archive.org" && !strings.HasSuffix(host, ".archive.org") {
		return false
	}
	if archiveCoverPath.MatchString(u.Path) {
		return true
	}
	query, err := url.ParseQuery(u.RawQuery)
	archive, file := query.Get("archive"), query.Get("file")
	return err == nil && u.Path == "/view_archive.php" && len(query["archive"]) == 1 && len(query["file"]) == 1 &&
		archive == path.Clean(archive) && archiveCoverZip.MatchString(archive) && archiveCoverFile.MatchString(file)
}

var (
	publicV6   = netip.MustParsePrefix("2000::/3")
	specialUse = []netip.Prefix{
		netip.MustParsePrefix("0.0.0.0/8"),
		netip.MustParsePrefix("100.64.0.0/10"),
		netip.MustParsePrefix("192.0.0.0/24"),
		netip.MustParsePrefix("192.0.2.0/24"),
		netip.MustParsePrefix("192.31.196.0/24"),
		netip.MustParsePrefix("192.52.193.0/24"),
		netip.MustParsePrefix("192.88.99.0/24"),
		netip.MustParsePrefix("192.175.48.0/24"),
		netip.MustParsePrefix("198.18.0.0/15"),
		netip.MustParsePrefix("198.51.100.0/24"),
		netip.MustParsePrefix("203.0.113.0/24"),
		netip.MustParsePrefix("240.0.0.0/4"),
		netip.MustParsePrefix("2001::/23"),
		netip.MustParsePrefix("2001:db8::/32"),
		netip.MustParsePrefix("2002::/16"),
		netip.MustParsePrefix("2620:4f:8000::/48"),
		netip.MustParsePrefix("3fff::/20"),
	}
)

func publicIP(ip netip.Addr) bool {
	if ip.Zone() != "" || !ip.IsGlobalUnicast() || ip.IsPrivate() || ip.Is4In6() || ip.Is6() && !publicV6.Contains(ip) {
		return false
	}
	for _, prefix := range specialUse {
		if prefix.Contains(ip) {
			return false
		}
	}
	return true
}

func pinnedDial(
	resolve func(context.Context, string, string) ([]netip.Addr, error),
	dial func(context.Context, string, string) (net.Conn, error),
) func(context.Context, string, string) (net.Conn, error) {
	return func(ctx context.Context, network, address string) (net.Conn, error) {
		host, port, err := net.SplitHostPort(address)
		if err != nil || port != "443" {
			return nil, errors.New("invalid provider cover address")
		}
		ips, err := resolve(ctx, "ip", host+".")
		if err != nil {
			return nil, err
		}
		if len(ips) == 0 {
			return nil, errors.New("provider cover host has no addresses")
		}
		for _, ip := range ips {
			if !publicIP(ip) {
				return nil, errors.New("non-public provider cover address")
			}
		}
		// net/http keeps the requested hostname for certificate validation and SNI.
		for _, ip := range ips {
			attemptCtx, cancel := context.WithTimeout(ctx, 3*time.Second)
			conn, err := dial(attemptCtx, network, net.JoinHostPort(ip.String(), port))
			cancel()
			if err == nil {
				return conn, nil
			}
			if ctx.Err() != nil {
				return nil, ctx.Err()
			}
		}
		return nil, errors.New("could not connect to a validated provider cover address")
	}
}

func (h *Handler) downloadImage(ctx context.Context, rawURL string, ol bool) ([]byte, error) {
	u, err := url.Parse(rawURL)
	if err != nil || !validCoverURL(u, ol) ||
		ol && u.Hostname() != "covers.openlibrary.org" {
		return nil, coverDownloadFailure
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u.String(), nil)
	if err != nil {
		return nil, coverDownloadFailure
	}
	req.Header.Set("User-Agent", h.userAgent)
	req.Header.Set("Accept", "image/jpeg, image/webp, image/png")
	res, err := h.download.Do(req)
	if err != nil {
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		if isTimeoutError(err) {
			return nil, httpx.Temporary
		}
		return nil, coverDownloadFailure
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		_, _ = io.Copy(io.Discard, io.LimitReader(res.Body, 16<<10))
		switch res.StatusCode {
		case http.StatusNotFound:
			return nil, httpx.Unavailable
		case http.StatusTooManyRequests:
			return nil, &upstreamRateLimitError{retryAfter: parseCoverRetryAfter(res.Header.Get("Retry-After"))}
		case http.StatusServiceUnavailable:
			return nil, httpx.Temporary
		default:
			return nil, coverDownloadFailure
		}
	}
	if res.ContentLength > maxDownloadBytes {
		return nil, imageTooLarge(maxDownloadBytes)
	}
	body, err := io.ReadAll(io.LimitReader(res.Body, maxDownloadBytes+1))
	if err != nil {
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		if isTimeoutError(err) {
			return nil, httpx.Temporary
		}
		return nil, coverDownloadFailure
	}
	if len(body) > maxDownloadBytes {
		return nil, imageTooLarge(maxDownloadBytes)
	}
	sniffed := http.DetectContentType(body)
	rawCT := strings.TrimSpace(res.Header.Get("Content-Type"))
	mediaType := ""
	if rawCT != "" {
		parsed, _, parseErr := mime.ParseMediaType(rawCT)
		if parseErr != nil {
			return nil, coverDownloadFailure
		}
		mediaType = parsed
	}
	if mediaType == "image/jpg" {
		mediaType = "image/jpeg"
	}
	switch mediaType {
	case "", "application/octet-stream", "binary/octet-stream":
		if sniffed != "image/jpeg" && sniffed != "image/webp" && sniffed != "image/png" {
			return nil, coverDownloadFailure
		}
		mediaType = sniffed
	case "image/jpeg", "image/webp", "image/png":
		if sniffed != mediaType {
			return nil, coverDownloadFailure
		}
	default:
		return nil, coverDownloadFailure
	}
	jpegBytes, err := processImageBytes(body, mediaType)
	if err != nil {
		return nil, coverDownloadFailure
	}
	return jpegBytes, nil
}
