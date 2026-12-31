package app

import (
	"bytes"
	"context"
	_ "embed"
	"encoding/json"
	"errors"
	"image"
	"image/jpeg"
	"io"
	"log/slog"
	"mime"
	"net"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/AHMEDxHAGAG/Shelf/internal/books"
	"github.com/AHMEDxHAGAG/Shelf/internal/covers"
	"github.com/AHMEDxHAGAG/Shelf/internal/httpx"
	"golang.org/x/image/draw"
)

//go:embed public_library_allowlist.json
var publicLibraryAllowlistJSON []byte

const (
	publicProxyUserAgent     = "ShelfPublicLibrary/1.0 (+https://readonshelf.vercel.app)"
	maxPublicStreamBytes     = 256 << 20 // 256 MiB ceiling (largest open textbook EPUB is ~186 MiB)
	maxPublicCoverBytes      = 10 << 20  // 10 MiB ceiling for cover raster artwork
	maxPublicProxyRedirects  = 5
	maxPublicProxyRetryAfter = 5 * time.Minute
)

var (
	publicBookIDPattern = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{0,120}$`)
	validRangeHeader    = regexp.MustCompile(`^bytes=(\d+-\d*|\-\d+)$`)
	errProxyRedirect    = errors.New("blocked public library redirect")
)

type publicAllowlistEntry struct {
	ID        string `json:"id"`
	BookID    string `json:"bookId"`
	StreamURL string `json:"streamUrl"`
	CoverURL  string `json:"coverUrl"`
	Format    string `json:"format"`
	Size      int64  `json:"size,omitempty"`
}

type publicLibraryProxy struct {
	byID        map[string]publicAllowlistEntry
	client      *http.Client
	validateURL func(*url.URL) bool
}

func (p *publicLibraryProxy) allowedURL(u *url.URL) bool {
	if p.validateURL != nil {
		return p.validateURL(u)
	}
	return validateUpstreamPublicURL(u)
}

var (
	defaultPublicProxyOnce sync.Once
	defaultPublicProxy     *publicLibraryProxy
)

func computePublicBookID(streamURL string) string {
	return books.MidnightID(streamURL)
}

func validateUpstreamPublicURL(u *url.URL) bool {
	if u == nil || u.Scheme != "https" || u.Hostname() == "" || u.User != nil || u.Opaque != "" || u.Fragment != "" {
		return false
	}
	host := u.Hostname()
	if strings.EqualFold(host, "localhost") || strings.HasSuffix(strings.ToLower(host), ".localhost") {
		return false
	}
	if u.Host != host && u.Host != net.JoinHostPort(host, "443") {
		return false
	}
	return true
}

func newPublicLibraryHTTPClient() *http.Client {
	resolver := &net.Resolver{PreferGo: true, StrictErrors: true}
	dialer := &net.Dialer{Timeout: 8 * time.Second, KeepAlive: 30 * time.Second}
	transport := &http.Transport{
		DialContext:            covers.PinnedDial(resolver.LookupNetIP, dialer.DialContext),
		TLSHandshakeTimeout:    8 * time.Second,
		ResponseHeaderTimeout:  20 * time.Second,
		IdleConnTimeout:        60 * time.Second,
		MaxIdleConns:           32,
		MaxIdleConnsPerHost:    8,
		MaxResponseHeaderBytes: 32 << 10,
		DisableCompression:     true, // Preserve exact Content-Length and byte-range offsets.
	}
	return &http.Client{
		Transport:     transport,
		CheckRedirect: checkPublicLibraryRedirect,
	}
}

func checkPublicLibraryRedirect(req *http.Request, via []*http.Request) error {
	if len(via) == 0 || len(via) > maxPublicProxyRedirects || !validateUpstreamPublicURL(req.URL) {
		return errProxyRedirect
	}
	req.Header.Del("Authorization")
	req.Header.Del("Cookie")
	req.Header.Del("Origin")
	req.Header.Del("Referer")
	req.Header.Set("User-Agent", publicProxyUserAgent)
	req.Header.Set("Accept-Encoding", "identity")
	return nil
}

func parsePublicAllowlist(data []byte) (map[string]publicAllowlistEntry, error) {
	var entries []publicAllowlistEntry
	if err := json.Unmarshal(data, &entries); err != nil {
		return nil, err
	}
	byID := make(map[string]publicAllowlistEntry, len(entries)*2)
	for _, entry := range entries {
		streamU, err1 := url.Parse(entry.StreamURL)
		if err1 != nil || !validateUpstreamPublicURL(streamU) {
			return nil, errors.New("invalid stream URL in public library allowlist")
		}
		if !coverPath.MatchString(entry.CoverURL) {
			coverU, err2 := url.Parse(entry.CoverURL)
			if err2 != nil || !validateUpstreamPublicURL(coverU) {
				return nil, errors.New("invalid cover URL in public library allowlist")
			}
		}
		if entry.Format != "pdf" && entry.Format != "xhtml" && entry.Format != "epub" {
			return nil, errors.New("invalid format in public library allowlist")
		}
		canonical := computePublicBookID(entry.StreamURL)
		if entry.BookID != "" && entry.BookID != canonical {
			return nil, errors.New("mismatched bookId in public library allowlist")
		}
		entry.BookID = canonical
		byID[canonical] = entry
		if entry.ID != "" && publicBookIDPattern.MatchString(entry.ID) {
			byID[entry.ID] = entry
		}
	}
	return byID, nil
}

func getDefaultPublicLibraryProxy() *publicLibraryProxy {
	defaultPublicProxyOnce.Do(func() {
		byID, err := parsePublicAllowlist(publicLibraryAllowlistJSON)
		if err != nil {
			slog.Error("failed to load embedded public library allowlist", "err", err)
			byID = map[string]publicAllowlistEntry{}
		}
		defaultPublicProxy = &publicLibraryProxy{
			byID:   byID,
			client: newPublicLibraryHTTPClient(),
		}
	})
	return defaultPublicProxy
}

func sanitizeStreamContentType(format, raw string) (string, bool) {
	mediaType := ""
	if raw != "" {
		if parsed, _, err := mime.ParseMediaType(raw); err == nil {
			mediaType = strings.ToLower(parsed)
		}
	}
	switch format {
	case "pdf":
		if strings.HasPrefix(mediaType, "text/html") || strings.HasPrefix(mediaType, "application/xhtml") || strings.HasPrefix(mediaType, "text/plain") {
			return "", false
		}
		if mediaType == "" || mediaType == "application/octet-stream" || mediaType == "binary/octet-stream" || mediaType == "application/pdf" || mediaType == "application/x-pdf" {
			return "application/pdf", true
		}
		return "", false
	case "epub":
		if strings.HasPrefix(mediaType, "text/html") || strings.HasPrefix(mediaType, "text/plain") {
			return "", false
		}
		if mediaType == "" || mediaType == "application/octet-stream" || mediaType == "binary/octet-stream" || mediaType == "application/epub+zip" || mediaType == "application/zip" || mediaType == "application/x-zip-compressed" {
			return "application/epub+zip", true
		}
		return "", false
	case "xhtml":
		if mediaType == "" || mediaType == "application/xhtml+xml" || mediaType == "text/html" || mediaType == "text/xml" || mediaType == "application/xml" || mediaType == "text/plain" {
			return "application/xhtml+xml; charset=utf-8", true
		}
		return "", false
	default:
		return "", false
	}
}

func sanitizeCoverContentType(rawCT string, sniff []byte) (string, bool) {
	mediaType := ""
	if rawCT != "" {
		parsed, _, err := mime.ParseMediaType(rawCT)
		if err != nil {
			return "", false
		}
		mediaType = strings.ToLower(parsed)
	}
	if mediaType == "image/jpg" {
		mediaType = "image/jpeg"
	}
	// Never allow SVG or HTML through the cover proxy.
	if mediaType == "image/svg+xml" || strings.HasPrefix(mediaType, "text/") {
		return "", false
	}
	sniffed := strings.ToLower(http.DetectContentType(sniff))
	if semi := strings.IndexByte(sniffed, ';'); semi >= 0 {
		sniffed = strings.TrimSpace(sniffed[:semi])
	}
	switch sniffed {
	case "image/jpeg", "image/png", "image/webp", "image/gif":
		return sniffed, true
	default:
		if mediaType == "image/jpeg" || mediaType == "image/png" || mediaType == "image/webp" || mediaType == "image/gif" {
			// Accept only if magic bytes do not look like HTML/XML/SVG.
			trimmed := bytes.TrimSpace(sniff)
			if len(trimmed) > 0 && trimmed[0] == '<' {
				return "", false
			}
			return mediaType, true
		}
		return "", false
	}
}

func capRetryAfter(raw string) string {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return ""
	}
	if secs, err := strconv.ParseUint(raw, 10, 64); err == nil && secs > 0 {
		maxSecs := uint64(maxPublicProxyRetryAfter / time.Second)
		if secs > maxSecs {
			secs = maxSecs
		}
		return strconv.FormatUint(secs, 10)
	}
	return ""
}

func writePublicProxyHeaders(w http.ResponseWriter, cacheControl string) {
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Cache-Control", cacheControl)
	w.Header().Set("Access-Control-Allow-Origin", "*")
	w.Header().Set("Access-Control-Expose-Headers", "Content-Range, Content-Length, Accept-Ranges, ETag, Last-Modified")
	w.Header().Set("Cross-Origin-Resource-Policy", "cross-origin")
}

func (p *publicLibraryProxy) lookup(w http.ResponseWriter, r *http.Request, allowedQuery string) (publicAllowlistEntry, bool) {
	if r.URL.RawQuery != "" && r.URL.RawQuery != allowedQuery {
		httpx.WriteError(w, r, httpx.Malformed)
		return publicAllowlistEntry{}, false
	}
	id := r.PathValue("bookId")
	if !publicBookIDPattern.MatchString(id) {
		httpx.WriteError(w, r, httpx.Unavailable)
		return publicAllowlistEntry{}, false
	}
	entry, ok := p.byID[id]
	if !ok {
		httpx.WriteError(w, r, httpx.Unavailable)
		return publicAllowlistEntry{}, false
	}
	return entry, true
}

func (p *publicLibraryProxy) streamHandler() http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		entry, ok := p.lookup(w, r, "")
		if !ok {
			return
		}
		rangeHeader := strings.TrimSpace(r.Header.Get("Range"))
		if rangeHeader != "" && !validRangeHeader.MatchString(rangeHeader) {
			httpx.WriteError(w, r, httpx.Malformed)
			return
		}
		target, err := url.Parse(entry.StreamURL)
		if err != nil || !p.allowedURL(target) {
			httpx.WriteError(w, r, httpx.Unavailable)
			return
		}
		method := http.MethodGet
		if r.Method == http.MethodHead {
			method = http.MethodHead
		}
		ctx, cancel := context.WithTimeout(r.Context(), 110*time.Second)
		defer cancel()
		upstreamReq, err := http.NewRequestWithContext(ctx, method, target.String(), nil)
		if err != nil {
			httpx.WriteError(w, r, httpx.Internal)
			return
		}
		upstreamReq.Header.Set("User-Agent", publicProxyUserAgent)
		upstreamReq.Header.Set("Accept-Encoding", "identity")
		switch entry.Format {
		case "pdf":
			upstreamReq.Header.Set("Accept", "application/pdf,application/octet-stream;q=0.9,*/*;q=0.1")
		case "epub":
			upstreamReq.Header.Set("Accept", "application/epub+zip,application/zip,application/octet-stream;q=0.9,*/*;q=0.1")
		default:
			upstreamReq.Header.Set("Accept", "application/xhtml+xml,text/html,application/xml;q=0.9,*/*;q=0.1")
		}
		if rangeHeader != "" {
			upstreamReq.Header.Set("Range", rangeHeader)
		}
		if ifRange := strings.TrimSpace(r.Header.Get("If-Range")); ifRange != "" && len(ifRange) <= 256 {
			upstreamReq.Header.Set("If-Range", ifRange)
		}

		res, err := p.client.Do(upstreamReq)
		if err != nil {
			if ctx.Err() != nil && r.Context().Err() != nil {
				return
			}
			slog.WarnContext(r.Context(), "public library stream upstream error",
				"book_id", entry.BookID,
				"host", target.Hostname(),
				"err", err,
			)
			httpx.WriteError(w, r, &httpx.Error{Status: http.StatusBadGateway, Code: "provider_failure", Message: "The publisher stream could not be reached."})
			return
		}
		defer res.Body.Close()

		if res.StatusCode == http.StatusNotFound || res.StatusCode == http.StatusGone {
			httpx.WriteError(w, r, httpx.Unavailable)
			return
		}
		if res.StatusCode == http.StatusTooManyRequests {
			if ra := capRetryAfter(res.Header.Get("Retry-After")); ra != "" {
				w.Header().Set("Retry-After", ra)
			}
			httpx.WriteError(w, r, httpx.Temporary)
			return
		}
		if res.StatusCode == http.StatusRequestedRangeNotSatisfiable {
			writePublicProxyHeaders(w, "no-store")
			if cr := res.Header.Get("Content-Range"); cr != "" {
				w.Header().Set("Content-Range", cr)
			}
			w.WriteHeader(http.StatusRequestedRangeNotSatisfiable)
			return
		}
		if res.StatusCode != http.StatusOK && res.StatusCode != http.StatusPartialContent {
			httpx.WriteError(w, r, &httpx.Error{Status: http.StatusBadGateway, Code: "provider_failure", Message: "The publisher could not serve this edition."})
			return
		}
		contentType, ok := sanitizeStreamContentType(entry.Format, res.Header.Get("Content-Type"))
		if !ok {
			httpx.WriteError(w, r, &httpx.Error{Status: http.StatusBadGateway, Code: "provider_failure", Message: "The publisher returned an unexpected document type."})
			return
		}

		writePublicProxyHeaders(w, "public, max-age=3600, stale-while-revalidate=86400")
		w.Header().Set("Content-Type", contentType)
		if ar := res.Header.Get("Accept-Ranges"); ar != "" {
			w.Header().Set("Accept-Ranges", ar)
		} else if res.StatusCode == http.StatusPartialContent {
			w.Header().Set("Accept-Ranges", "bytes")
		}
		if cr := res.Header.Get("Content-Range"); cr != "" && res.StatusCode == http.StatusPartialContent {
			w.Header().Set("Content-Range", cr)
		}
		if etag := res.Header.Get("ETag"); etag != "" {
			w.Header().Set("ETag", etag)
		}
		if lm := res.Header.Get("Last-Modified"); lm != "" {
			w.Header().Set("Last-Modified", lm)
		}
		if cl := res.Header.Get("Content-Length"); cl != "" {
			if n, parseErr := strconv.ParseInt(cl, 10, 64); parseErr == nil && n >= 0 && n <= maxPublicStreamBytes {
				w.Header().Set("Content-Length", cl)
			}
		}
		w.WriteHeader(res.StatusCode)
		if method == http.MethodHead {
			return
		}
		_, _ = io.Copy(w, io.LimitReader(res.Body, maxPublicStreamBytes))
	}
}

// Downsample large JPEGs for distant shelf faces only. Leave small files,
// other codecs and rotated images intact. Bound the extra memory per process
// and serve the original if the resize slots are busy.
var shelfResizeSlots = make(chan struct{}, 2)

func shelfJPEG(body []byte) []byte {
	if len(body) <= 48<<10 || bytes.Contains(body, []byte("Exif\x00\x00")) {
		return body
	}
	cfg, err := jpeg.DecodeConfig(bytes.NewReader(body))
	if err != nil || cfg.Width < 1 || cfg.Height < 1 || cfg.Width > 4096 || cfg.Height > 4096 || cfg.Width*cfg.Height > 12_000_000 {
		return body
	}
	const side = 320
	longest := max(cfg.Width, cfg.Height)
	if longest <= side {
		return body
	}
	select {
	case shelfResizeSlots <- struct{}{}:
		defer func() { <-shelfResizeSlots }()
	default:
		return body
	}
	src, err := jpeg.Decode(bytes.NewReader(body))
	if err != nil {
		return body
	}
	dst := image.NewRGBA(image.Rect(0, 0, max(1, cfg.Width*side/longest), max(1, cfg.Height*side/longest)))
	draw.CatmullRom.Scale(dst, dst.Bounds(), src, src.Bounds(), draw.Src, nil)
	var out bytes.Buffer
	if jpeg.Encode(&out, dst, &jpeg.Options{Quality: 90}) != nil || out.Len() >= len(body) {
		return body
	}
	return out.Bytes()
}

func (p *publicLibraryProxy) coverHandler() http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		entry, ok := p.lookup(w, r, "size=shelf")
		if !ok {
			return
		}
		if coverPath.MatchString(entry.CoverURL) {
			httpx.WriteError(w, r, httpx.Unavailable)
			return
		}
		target, err := url.Parse(entry.CoverURL)
		if err != nil || !p.allowedURL(target) {
			httpx.WriteError(w, r, httpx.Unavailable)
			return
		}
		ctx, cancel := context.WithTimeout(r.Context(), 25*time.Second)
		defer cancel()
		upstreamReq, err := http.NewRequestWithContext(ctx, http.MethodGet, target.String(), nil)
		if err != nil {
			httpx.WriteError(w, r, httpx.Internal)
			return
		}
		upstreamReq.Header.Set("User-Agent", publicProxyUserAgent)
		upstreamReq.Header.Set("Accept", "image/webp,image/jpeg,image/png,image/gif;q=0.9")
		upstreamReq.Header.Set("Accept-Encoding", "identity")

		res, err := p.client.Do(upstreamReq)
		if err != nil {
			if ctx.Err() != nil && r.Context().Err() != nil {
				return
			}
			slog.WarnContext(r.Context(), "public library cover upstream error",
				"book_id", entry.BookID,
				"host", target.Hostname(),
				"err", err,
			)
			httpx.WriteError(w, r, &httpx.Error{Status: http.StatusBadGateway, Code: "provider_failure", Message: "The cover image could not be reached."})
			return
		}
		defer res.Body.Close()

		if res.StatusCode == http.StatusNotFound || res.StatusCode == http.StatusGone {
			httpx.WriteError(w, r, httpx.Unavailable)
			return
		}
		if res.StatusCode != http.StatusOK {
			httpx.WriteError(w, r, &httpx.Error{Status: http.StatusBadGateway, Code: "provider_failure", Message: "The cover image could not be served."})
			return
		}
		if res.ContentLength > maxPublicCoverBytes {
			httpx.WriteError(w, r, &httpx.Error{Status: http.StatusBadGateway, Code: "provider_failure", Message: "The cover image exceeds the size limit."})
			return
		}
		body, err := io.ReadAll(io.LimitReader(res.Body, maxPublicCoverBytes+1))
		if err != nil || len(body) == 0 || len(body) > maxPublicCoverBytes {
			httpx.WriteError(w, r, &httpx.Error{Status: http.StatusBadGateway, Code: "provider_failure", Message: "The cover image could not be read."})
			return
		}
		contentType, ok := sanitizeCoverContentType(res.Header.Get("Content-Type"), body)
		if !ok {
			httpx.WriteError(w, r, &httpx.Error{Status: http.StatusBadGateway, Code: "provider_failure", Message: "The upstream cover is not a supported raster image."})
			return
		}

		if r.URL.RawQuery == "size=shelf" && contentType == "image/jpeg" {
			body = shelfJPEG(body)
		}
		writePublicProxyHeaders(w, "public, max-age=86400, stale-while-revalidate=604800")
		w.Header().Set("Content-Type", contentType)
		w.Header().Set("Content-Length", strconv.Itoa(len(body)))
		w.WriteHeader(http.StatusOK)
		if r.Method == http.MethodHead {
			return
		}
		_, _ = w.Write(body)
	}
}
