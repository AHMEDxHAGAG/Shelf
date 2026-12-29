package app

import (
	"context"
	"errors"
	"fmt"
	"log"
	"log/slog"
	"net/http"
	"os"
	"runtime/debug"
	"strings"
	"sync"
	"time"

	"github.com/AHMEDxHAGAG/Shelf/internal/activity"
	"github.com/AHMEDxHAGAG/Shelf/internal/admin"
	"github.com/AHMEDxHAGAG/Shelf/internal/auth"
	"github.com/AHMEDxHAGAG/Shelf/internal/books"
	"github.com/AHMEDxHAGAG/Shelf/internal/covers"
	"github.com/AHMEDxHAGAG/Shelf/internal/db"
	"github.com/AHMEDxHAGAG/Shelf/internal/discussions"
	"github.com/AHMEDxHAGAG/Shelf/internal/feedback"
	"github.com/AHMEDxHAGAG/Shelf/internal/goals"
	"github.com/AHMEDxHAGAG/Shelf/internal/httpx"
	"github.com/AHMEDxHAGAG/Shelf/internal/invites"
	"github.com/AHMEDxHAGAG/Shelf/internal/pdfs"
	"github.com/AHMEDxHAGAG/Shelf/internal/policy"
	"github.com/AHMEDxHAGAG/Shelf/internal/portfolio"
	"github.com/AHMEDxHAGAG/Shelf/internal/presence"
	"github.com/AHMEDxHAGAG/Shelf/internal/progress"
	"github.com/AHMEDxHAGAG/Shelf/internal/providers"
	"github.com/AHMEDxHAGAG/Shelf/internal/reviews"
	"github.com/AHMEDxHAGAG/Shelf/internal/spaces"
	"github.com/AHMEDxHAGAG/Shelf/internal/study"
	"github.com/AHMEDxHAGAG/Shelf/internal/whiteboard"
	"github.com/jackc/pgx/v5"
)

type verifyFunc func(context.Context, string) (string, error)

func (f verifyFunc) Verify(ctx context.Context, raw string) (string, error) { return f(ctx, raw) }

type RateLimitConfig struct {
	Disabled       bool
	AuthProxy      httpx.RateLimitRule
	InvitePreview  httpx.RateLimitRule
	InviteAccept   httpx.RateLimitRule
	PublicRead     httpx.RateLimitRule
	PublicStream   httpx.RateLimitRule
	PublicCover    httpx.RateLimitRule
	ChapterSuggest httpx.RateLimitRule
	ProviderSearch httpx.RateLimitRule
	HeavyMutation  httpx.RateLimitRule
	Presence       httpx.RateLimitRule
	PresenceIP     httpx.RateLimitRule
	Whiteboard     httpx.RateLimitRule
	WhiteboardIP   httpx.RateLimitRule
	PdfRange       httpx.RateLimitRule
	PdfAnnotations httpx.RateLimitRule
	FeedbackIP     httpx.RateLimitRule
	AdminRead      httpx.RateLimitRule
	AdminMutation  httpx.RateLimitRule
	AdminIP        httpx.RateLimitRule
}

func DefaultRateLimitConfig() RateLimitConfig {
	return RateLimitConfig{
		AuthProxy:      httpx.RateLimitRule{Name: "auth_proxy", Limit: 60, Window: time.Minute},
		InvitePreview:  httpx.RateLimitRule{Name: "invite_preview", Limit: 30, Window: time.Minute},
		InviteAccept:   httpx.RateLimitRule{Name: "invite_accept", Limit: 20, Window: time.Minute},
		PublicRead:     httpx.RateLimitRule{Name: "public_read", Limit: 120, Window: time.Minute},
		PublicStream:   httpx.RateLimitRule{Name: "public_stream", Limit: 1200, Window: time.Minute},
		PublicCover:    httpx.RateLimitRule{Name: "public_cover", Limit: 600, Window: time.Minute},
		ChapterSuggest: httpx.RateLimitRule{Name: "chapter_suggest", Limit: 20, Window: time.Minute},
		ProviderSearch: httpx.RateLimitRule{Name: "provider_search", Limit: 60, Window: time.Minute},
		HeavyMutation:  httpx.RateLimitRule{Name: "heavy_mutation", Limit: 60, Window: time.Minute},
		Presence:       httpx.RateLimitRule{Name: "presence", Limit: 360, Window: time.Minute},
		PresenceIP:     httpx.RateLimitRule{Name: "presence_ip", Limit: 6000, Window: time.Minute},
		Whiteboard:     httpx.RateLimitRule{Name: "whiteboard", Limit: 240, Window: time.Minute},
		WhiteboardIP:   httpx.RateLimitRule{Name: "whiteboard_ip", Limit: 6000, Window: time.Minute},
		PdfRange:       httpx.RateLimitRule{Name: "pdf_range", Limit: 1200, Window: time.Minute},
		PdfAnnotations: httpx.RateLimitRule{Name: "pdf_annotations", Limit: 120, Window: time.Minute},
		FeedbackIP:     httpx.RateLimitRule{Name: "feedback_ip", Limit: 20, Window: 10 * time.Minute},
		AdminRead:      httpx.RateLimitRule{Name: "admin_read", Limit: 120, Window: time.Minute},
		AdminMutation:  httpx.RateLimitRule{Name: "admin_mutation", Limit: 30, Window: time.Minute},
		AdminIP:        httpx.RateLimitRule{Name: "admin_ip", Limit: 300, Window: time.Minute},
	}
}

type Handlers struct {
	ProvidersHandler http.Handler
	CoversHandler    http.Handler
	PDFsHandler      http.Handler
	FeedbackHandler  http.Handler
	RateLimits       *RateLimitConfig
	RateLimiter      *httpx.RateLimiter
}

type verifierLoader struct {
	mu       sync.Mutex
	verifier auth.TokenVerifier
	init     func() (auth.TokenVerifier, error)
}

func (l *verifierLoader) get() (auth.TokenVerifier, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.verifier != nil {
		return l.verifier, nil
	}
	v, err := l.init()
	if err != nil || v == nil {
		return nil, err
	}
	l.verifier = v
	return v, nil
}

func NewHandler() http.Handler {
	return NewHandlerWith(Handlers{})
}

func NewHandlerWith(handlers Handlers) http.Handler {
	ctx := context.Background()
	client := auth.UpstreamClient()
	base, baseErr := auth.BaseURL(os.Getenv("NEON_AUTH_BASE_URL"))
	var proxy *auth.Proxy
	if baseErr == nil {
		var err error
		proxy, err = auth.NewProxy(base, os.Getenv("ALLOWED_ORIGINS"), client)
		if err != nil {
			log.Print(err)
		}
	}
	loader := &verifierLoader{
		init: func() (auth.TokenVerifier, error) {
			if baseErr != nil {
				return nil, baseErr
			}
			return auth.NewVerifier(ctx, base, client)
		},
	}
	verifier := verifyFunc(func(reqCtx context.Context, raw string) (string, error) {
		v, err := loader.get()
		if err != nil {
			return "", httpx.Temporary
		}
		return v.Verify(reqCtx, raw)
	})
	database, err := db.Open(ctx, os.Getenv("DATABASE_URL"))
	if err != nil {
		log.Print("Shelf database configuration is unavailable")
	}
	return newHandlerWith(database, proxy, verifier, handlers)
}

func newHandler(database *db.DB, proxy *auth.Proxy, verifier auth.TokenVerifier) http.Handler {
	return newHandlerWith(database, proxy, verifier, Handlers{})
}

func badAPIPath(r *http.Request) bool {
	p := r.URL.Path
	return r.URL.RawPath != "" || r.URL.IsAbs() || strings.Contains(p, "//") ||
		strings.Contains(p, "/./") || strings.Contains(p, "/../") ||
		strings.HasSuffix(p, "/.") || strings.HasSuffix(p, "/..")
}

func isCreateInviteRequest(r *http.Request) bool {
	return r.Method == http.MethodPost &&
		strings.HasPrefix(r.URL.Path, "/api/v1/spaces/") &&
		strings.HasSuffix(r.URL.Path, "/invites") &&
		strings.Count(strings.TrimPrefix(r.URL.Path, "/api/v1/spaces/"), "/") == 1
}

type panicSafeWriter struct {
	http.ResponseWriter
	wroteHeader bool
}

func (w *panicSafeWriter) WriteHeader(code int) {
	w.wroteHeader = true
	w.ResponseWriter.WriteHeader(code)
}

func (w *panicSafeWriter) Write(p []byte) (int, error) {
	w.wroteHeader = true
	return w.ResponseWriter.Write(p)
}

func (w *panicSafeWriter) Unwrap() http.ResponseWriter {
	return w.ResponseWriter
}

func recoverMiddleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		sw := &panicSafeWriter{ResponseWriter: w}
		defer func() {
			if rec := recover(); rec != nil {
				if rec == http.ErrAbortHandler {
					panic(rec)
				}
				slog.ErrorContext(r.Context(), "http handler panic",
					"request_id", httpx.RequestIDFromContext(r.Context()),
					"method", r.Method,
					"path", r.URL.Path,
					"panic", fmt.Sprint(rec),
					"stack", string(debug.Stack()),
				)
				if !sw.wroteHeader {
					httpx.WriteError(w, r, httpx.Internal)
				}
			}
		}()
		next.ServeHTTP(sw, r)
	})
}

func matchRateLimitRule(cfg RateLimitConfig, r *http.Request) (httpx.RateLimitRule, bool) {
	if cfg.Disabled {
		return httpx.RateLimitRule{}, false
	}
	p := r.URL.Path
	m := r.Method
	isRead := m == http.MethodGet || m == http.MethodHead
	switch {
	case p == "/api/v1/admin" || strings.HasPrefix(p, "/api/v1/admin/"):
		if isRead {
			return cfg.AdminRead, true
		}
		return cfg.AdminMutation, true
	case isRead && strings.HasPrefix(p, "/api/v1/spaces/") && strings.HasSuffix(p, "/pdf/content"):
		return cfg.PdfRange, true
	case m == http.MethodPut && strings.HasPrefix(p, "/api/v1/spaces/") && (strings.HasSuffix(p, "/pdf/annotations") || strings.HasSuffix(p, "/pdf/position")):
		return cfg.PdfAnnotations, true
	case p == "/api/auth" || strings.HasPrefix(p, "/api/auth/"):
		return cfg.AuthProxy, true
	case m == http.MethodPost && p == "/api/v1/invites/preview":
		return cfg.InvitePreview, true
	case m == http.MethodPost && (p == "/api/v1/invites/accept" || strings.HasSuffix(p, "/join") || strings.HasSuffix(p, "/report") || strings.HasSuffix(p, "/open-books") || p == "/api/v1/spaces"):
		return cfg.InviteAccept, true
	case m == http.MethodPost && p == "/api/v1/feedback":
		return cfg.FeedbackIP, true
	case isRead && strings.HasPrefix(p, "/api/v1/public/library/stream/"):
		return cfg.PublicStream, true
	case isRead && strings.HasPrefix(p, "/api/v1/public/library/cover/"):
		return cfg.PublicCover, true
	case isRead && (p == "/api/v1/library" || strings.HasPrefix(p, "/api/v1/discover") || strings.HasPrefix(p, "/api/v1/portfolios/") || strings.HasPrefix(p, "/api/v1/avatars/")):
		return cfg.PublicRead, true
	case isRead && strings.HasPrefix(p, "/api/v1/spaces/") && strings.HasSuffix(p, "/chapters/suggest"):
		return cfg.ChapterSuggest, true
	case isRead && strings.HasPrefix(p, "/api/v1/spaces/") && (strings.HasSuffix(p, "/search") || strings.Contains(p, "/providers/")):
		return cfg.ProviderSearch, true
	case strings.HasPrefix(p, "/api/v1/spaces/") && (strings.HasSuffix(p, "/presence") || strings.Contains(p, "/presence/")):
		return cfg.Presence, true
	case strings.HasPrefix(p, "/api/v1/spaces/") && strings.HasSuffix(p, "/whiteboard"):
		return cfg.Whiteboard, true
	case isHeavyMutation(m, p):
		return cfg.HeavyMutation, true
	default:
		return httpx.RateLimitRule{}, false
	}
}

func isHeavyMutation(method, p string) bool {
	if method == http.MethodDelete && (p == "/api/v1/me" || (strings.HasPrefix(p, "/api/v1/spaces/") && strings.Count(strings.TrimPrefix(p, "/api/v1/spaces/"), "/") == 0)) {
		return true
	}
	if method != http.MethodPost || !strings.HasPrefix(p, "/api/v1/spaces/") {
		return false
	}
	return strings.Contains(p, "/drive/") || strings.HasSuffix(p, "/covers/upload") ||
		strings.HasSuffix(p, "/covers/copy") ||
		strings.HasSuffix(p, "/books") ||
		strings.HasSuffix(p, "/books/import") ||
		strings.HasSuffix(p, "/invites") ||
		strings.HasSuffix(p, "/pdf/upload-intent") ||
		strings.HasSuffix(p, "/pdf/complete")
}

// These are the authenticated ServeMux patterns that can remove membership
// or retire a PDF. Presence heartbeats and unrelated requests do no Drive work.
func affectsDrivePermissions(pattern string) bool {
	const space = "/api/v1/spaces/{spaceId}"
	const book = space + "/books/{bookId}"
	const edition = book + "/editions/{editionId}"
	switch pattern {
	case "DELETE /api/v1/me", "DELETE " + space, "DELETE " + space + "/members/{userId}",
		"PATCH " + space + "/members/{userId}", "POST " + space + "/leave", "POST " + space + "/transfer-ownership",
		"POST " + book + "/delete", "POST " + book + "/purge",
		"DELETE " + space + "/trash", "DELETE " + space + "/trash/{bookId}",
		"DELETE " + edition, "DELETE " + edition + "/pdf", "POST " + edition + "/pdf/complete",
		"PATCH /api/v1/admin/spaces/{spaceId}", "DELETE /api/v1/admin/spaces/{spaceId}", "DELETE /api/v1/admin/books/{bookId}":
		return true
	}
	return false
}

func newHandlerWith(database *db.DB, proxy *auth.Proxy, verifier auth.TokenVerifier, handlers Handlers) http.Handler {
	publicAPI := publicRoutes(database)
	api := protectedRoutes(database, proxy, handlers)

	rlConfig := DefaultRateLimitConfig()
	if handlers.RateLimits != nil {
		rlConfig = *handlers.RateLimits
	}
	limiter := handlers.RateLimiter
	if limiter == nil {
		limiter = httpx.NewRateLimiter()
	}
	protected := auth.Authenticate(verifier, presenceMemberRateLimit(rlConfig, limiter, enforceAccountState(database, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		api.ServeHTTP(w, r)
		if affectsDrivePermissions(r.Pattern) {
			ctx, cancel := context.WithTimeout(context.WithoutCancel(r.Context()), 4*time.Second)
			defer cancel()
			if err := pdfs.RevokeDrive(ctx, database, 8); err != nil {
				slog.Warn("Drive access cleanup queued for retry")
			}
		}
	}))))
	return httpx.RequestID(recoverMiddleware(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		isRead := r.Method == http.MethodGet || r.Method == http.MethodHead
		switch {
		case r.URL.Path == "/api/v1/health" && isRead:
			if r.Method == http.MethodHead {
				w.Header().Set("Content-Type", "application/json")
				w.WriteHeader(http.StatusOK)
				return
			}
			httpx.JSON(w, http.StatusOK, struct {
				Status string `json:"status"`
			}{"ok"})
		case r.URL.Path == "/api/v1/ready" && isRead:
			if database == nil || database.Pool == nil {
				writeReadyStatus(w, r.Method, http.StatusServiceUnavailable, "unavailable")
				return
			}
			pingCtx, cancel := context.WithTimeout(r.Context(), 2*time.Second)
			err := database.Ping(pingCtx)
			cancel()
			if err != nil {
				slog.WarnContext(r.Context(), "readiness check failed",
					"request_id", httpx.RequestIDFromContext(r.Context()),
					"err", err,
				)
				writeReadyStatus(w, r.Method, http.StatusServiceUnavailable, "unavailable")
				return
			}
			writeReadyStatus(w, r.Method, http.StatusOK, "ok")
		default:
			if rule, ok := matchRateLimitRule(rlConfig, r); ok {
				if rule == rlConfig.Presence {
					rule = rlConfig.PresenceIP
				} else if rule == rlConfig.Whiteboard {
					rule = rlConfig.WhiteboardIP
				} else if rule == rlConfig.AdminRead || rule == rlConfig.AdminMutation {
					rule = rlConfig.AdminIP
				}
				if allowed, retryAfter := limiter.Allow(rule, httpx.ClientIP(r)); !allowed {
					httpx.WriteRateLimited(w, r, retryAfter)
					return
				}
			}
			serveAppRoute(w, r, isRead, database, proxy, publicAPI, protected)
		}
	})))
}

func writeReadyStatus(w http.ResponseWriter, method string, code int, status string) {
	if method == http.MethodHead {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(code)
		return
	}
	httpx.JSON(w, code, struct {
		Status string `json:"status"`
	}{status})
}

func serveAppRoute(w http.ResponseWriter, r *http.Request, isRead bool, database *db.DB, proxy *auth.Proxy, publicAPI, protected http.Handler) {
	switch {
	case isRead && strings.HasPrefix(r.URL.Path, "/api/v1/public/library/"):
		if badAPIPath(r) {
			httpx.WriteError(w, r, httpx.Unavailable)
			return
		}
		publicAPI.ServeHTTP(w, r)
	case isRead && (r.URL.Path == "/api/v1/library" || strings.HasPrefix(r.URL.Path, "/api/v1/discover") || strings.HasPrefix(r.URL.Path, "/api/v1/portfolios/") || strings.HasPrefix(r.URL.Path, "/api/v1/avatars/")):
		if database == nil {
			httpx.WriteError(w, r, httpx.Temporary)
			return
		}
		if badAPIPath(r) {
			httpx.WriteError(w, r, httpx.Unavailable)
			return
		}
		publicAPI.ServeHTTP(w, r)
	case r.Method == http.MethodPost && r.URL.Path == "/api/v1/invites/preview":
		if database == nil {
			httpx.WriteError(w, r, httpx.Temporary)
			return
		}
		publicAPI.ServeHTTP(w, r)
	case r.URL.Path == "/api/auth" || strings.HasPrefix(r.URL.Path, "/api/auth/"):
		if proxy == nil {
			httpx.WriteError(w, r, httpx.Temporary)
			return
		}
		proxy.ServeHTTP(w, r)
	case strings.HasPrefix(r.URL.Path, "/api/v1/"):
		if database == nil || proxy == nil && (r.URL.Path == "/api/v1/me/sync" || isCreateInviteRequest(r)) {
			httpx.WriteError(w, r, httpx.Temporary)
			return
		}
		if badAPIPath(r) {
			httpx.WriteError(w, r, httpx.Unavailable)
			return
		}
		protected.ServeHTTP(w, r)
	default:
		httpx.WriteError(w, r, httpx.Unavailable)
	}
}

func publicRoutes(database *db.DB) *http.ServeMux {
	api := http.NewServeMux()
	proxy := getDefaultPublicLibraryProxy()
	api.HandleFunc("GET /api/v1/public/library/stream/{bookId}", proxy.streamHandler())
	api.HandleFunc("GET /api/v1/public/library/cover/{bookId}", proxy.coverHandler())
	if database != nil {
		api.HandleFunc("GET /api/v1/library", libraryCatalog(database))
		spaces.RegisterPublic(api, database)
		portfolio.RegisterPublic(api, database)
		invites.RegisterPublic(api, database)
	}
	api.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		httpx.WriteError(w, r, httpx.Unavailable)
	})
	return api
}

func protectedRoutes(database *db.DB, proxy *auth.Proxy, handlers Handlers) *http.ServeMux {
	api := http.NewServeMux()
	if database != nil {
		router := policy.Router{Mux: api, DB: database, Subject: auth.Subject}
		api.HandleFunc("GET /api/v1/library/manage", libraryCatalog(database))
		api.HandleFunc("PUT /api/v1/library/manage", libraryCatalog(database))
		api.HandleFunc("GET /api/v1/library/reading/{resource}", libraryReading(database))
		api.HandleFunc("PUT /api/v1/library/reading/{resource}", libraryReading(database))
		spaces.Register(router, database)
		presence.Register(router, database)
		whiteboard.Register(router, database)
		activity.Register(router, database)
		books.Register(router, database)
		progress.Register(router, database)
		reviews.Register(router, database)
		discussions.Register(router, database)
		goals.Register(router, database)
		study.Register(router, database)
		portfolio.Register(router, database)
		if handlers.FeedbackHandler == nil {
			fbCfg := feedback.ConfigFromEnv()
			fbCfg.RateLimiter = handlers.RateLimiter
			feedback.Register(router, feedback.New(database, fbCfg))
		} else {
			router.HandleFunc("POST /api/v1/feedback", handlers.FeedbackHandler.ServeHTTP)
		}
		origin := func(r *http.Request) string {
			if proxy == nil {
				return ""
			}
			return proxy.Origin(r)
		}
		invites.Register(router, database, origin)
		auth.RegisterProfiles(router, database, proxy)
		contact := os.Getenv("OPENLIBRARY_CONTACT_EMAIL")
		if strings.TrimSpace(contact) == "" {
			contact = os.Getenv("OPEN_LIBRARY_CONTACT")
		}
		providerClient := providers.New(database, providers.Config{
			OpenLibraryContact: contact,
			GoogleBooksAPIKey:  os.Getenv("GOOGLE_BOOKS_API_KEY"),
		})
		if handlers.ProvidersHandler == nil {
			providers.Register(router, providerClient)
		} else {
			router.HandleFunc("GET /api/v1/spaces/{spaceId}/search", handlers.ProvidersHandler.ServeHTTP)
			router.HandleFunc("GET /api/v1/spaces/{spaceId}/providers/{provider}/{providerId}", handlers.ProvidersHandler.ServeHTTP)
			router.HandleFunc("GET /api/v1/spaces/{spaceId}/chapters/suggest", handlers.ProvidersHandler.ServeHTTP)
		}
		var adminDeps admin.Deps
		if handlers.CoversHandler == nil {
			blob := covers.NewBlobClient(os.Getenv("BLOB_READ_WRITE_TOKEN"), os.Getenv("BLOB_PUBLIC_HOST"))
			if blob.Ready() {
				adminDeps.DeleteCover = blob.DeletePath
			}
			covers.Register(router, covers.New(database, blob, providerClient, contact))
		} else {
			router.HandleFunc("POST /api/v1/spaces/{spaceId}/covers/upload", handlers.CoversHandler.ServeHTTP)
			router.HandleFunc("POST /api/v1/spaces/{spaceId}/covers/copy", handlers.CoversHandler.ServeHTTP)
			router.HandleFunc("DELETE /api/v1/spaces/{spaceId}/covers/{coverId}", handlers.CoversHandler.ServeHTTP)
		}
		if handlers.PDFsHandler == nil {
			var pdfObjects pdfs.ObjectStore
			if cfg, configured := pdfs.StorageConfigFromEnv(); configured {
				storage, err := pdfs.NewStorage(cfg)
				if err != nil {
					log.Printf("Private PDF storage configuration is invalid: %v", err)
				} else {
					pdfObjects = storage
					adminDeps.DeletePDF = storage.Delete
				}
			}
			pdfs.Register(router, pdfs.New(database, pdfObjects))
		} else {
			const pdfBase = "/api/v1/spaces/{spaceId}/books/{bookId}/editions/{editionId}/pdf"
			router.HandleFunc("GET "+pdfBase, handlers.PDFsHandler.ServeHTTP)
			router.HandleFunc("POST "+pdfBase+"/upload-intent", handlers.PDFsHandler.ServeHTTP)
			router.HandleFunc("POST "+pdfBase+"/complete", handlers.PDFsHandler.ServeHTTP)
			router.HandleFunc("GET "+pdfBase+"/content", handlers.PDFsHandler.ServeHTTP)
			router.HandleFunc("DELETE "+pdfBase, handlers.PDFsHandler.ServeHTTP)
			router.HandleFunc("GET "+pdfBase+"/annotations", handlers.PDFsHandler.ServeHTTP)
			router.HandleFunc("PUT "+pdfBase+"/annotations", handlers.PDFsHandler.ServeHTTP)
		}
		admin.Register(router, database, adminDeps)
	}
	api.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		httpx.WriteError(w, r, httpx.Unavailable)
	})
	return api
}

// Verified identities get independent budgets, so a shared Wi-Fi does not throttle a room.
// The outer IP budget still bounds unauthenticated traffic and aggregate abuse.
func presenceMemberRateLimit(cfg RateLimitConfig, limiter *httpx.RateLimiter, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if rule, ok := matchRateLimitRule(cfg, r); ok {
			switch rule {
			case cfg.Presence, cfg.Whiteboard:
				space, _, _ := strings.Cut(strings.TrimPrefix(r.URL.Path, "/api/v1/spaces/"), "/")
				if allowed, retry := limiter.Allow(rule, strings.ToLower(space)+"\x00"+auth.Subject(r.Context())); !allowed {
					httpx.WriteRateLimited(w, r, retry)
					return
				}
			case cfg.AdminRead, cfg.AdminMutation:
				if allowed, retry := limiter.Allow(rule, auth.Subject(r.Context())); !allowed {
					httpx.WriteRateLimited(w, r, retry)
					return
				}
			}
		}
		next.ServeHTTP(w, r)
	})
}

func isInviteMutationPath(r *http.Request) bool {
	if r.Method != http.MethodPost {
		return false
	}
	return r.URL.Path == "/api/v1/invites/accept" || isCreateInviteRequest(r)
}

func enforceAccountState(database *db.DB, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if database == nil || database.Pool == nil {
			next.ServeHTTP(w, r)
			return
		}
		sub := auth.Subject(r.Context())
		if sub == "" {
			next.ServeHTTP(w, r)
			return
		}
		ctx, cancel := context.WithTimeout(r.Context(), db.Timeout)
		var suspendedAt *time.Time
		var revokedAfter *time.Time
		var lastSeenAt *time.Time
		// Check archived spaces with the existing account lookup, including
		// read-only endpoints that do not use the write middleware.
		var spaceID any
		if path, ok := strings.CutPrefix(r.URL.Path, "/api/v1/spaces/"); ok {
			part, _, _ := strings.Cut(path, "/")
			if id, valid := httpx.ParseUUID(part); valid {
				spaceID = id
			}
		}
		var archived bool
		err := database.QueryRow(ctx, `SELECT suspended_at, token_revoked_after, last_seen_at,
			EXISTS(SELECT FROM shelf.spaces WHERE id=$2 AND archived_at IS NOT NULL)
			FROM shelf.profiles WHERE id = $1`, sub, spaceID).Scan(&suspendedAt, &revokedAfter, &lastSeenAt, &archived)
		if err == nil && archived {
			cancel()
			httpx.WriteError(w, r, httpx.Unavailable)
			return
		}
		if err == nil {
			if suspendedAt != nil {
				cancel()
				httpx.WriteError(w, r, &httpx.Error{
					Status:  http.StatusForbidden,
					Code:    "account_suspended",
					Message: "This account has been suspended.",
				})
				return
			}
			if revokedAfter != nil {
				if iat, hasIat := auth.IssuedAt(r.Context()); !hasIat || iat.Before(*revokedAfter) {
					cancel()
					httpx.WriteError(w, r, &httpx.Error{
						Status:  http.StatusUnauthorized,
						Code:    "unauthenticated",
						Message: "Your session has been revoked. Please sign in again.",
					})
					return
				}
			}
			if isInviteMutationPath(r) {
				var invitesEnabled, isAdmin bool
				setErr := database.QueryRow(ctx, `SELECT
					coalesce((SELECT invites_enabled FROM shelf.platform_settings WHERE id = true), true),
					EXISTS (SELECT 1 FROM shelf.platform_admins WHERE user_id = $1)`, sub).Scan(&invitesEnabled, &isAdmin)
				if setErr != nil {
					cancel()
					httpx.WriteError(w, r, setErr)
					return
				}
				if !invitesEnabled && !isAdmin {
					cancel()
					httpx.WriteError(w, r, &httpx.Error{
						Status:  http.StatusForbidden,
						Code:    "invites_disabled",
						Message: "Invitations are currently paused by platform administrators.",
					})
					return
				}
			}
			if lastSeenAt == nil || time.Since(*lastSeenAt) >= time.Minute {
				_, _ = database.Exec(ctx, `UPDATE shelf.profiles SET last_seen_at = now()
					WHERE id = $1 AND (last_seen_at IS NULL OR last_seen_at < now() - interval '60 seconds')`, sub)
			}
			cancel()
			next.ServeHTTP(w, r)
			return
		}
		if errors.Is(err, pgx.ErrNoRows) {
			// Accepting invites and public joins can create a profile before sync.
			if isInviteMutationPath(r) || (r.Method == http.MethodPost && strings.HasSuffix(r.URL.Path, "/join")) {
				var signups, invites bool
				if err := database.QueryRow(ctx, `SELECT signups_enabled,invites_enabled FROM shelf.platform_settings WHERE id`).Scan(&signups, &invites); err != nil {
					cancel()
					httpx.WriteError(w, r, err)
					return
				}
				if !signups || (isInviteMutationPath(r) && !invites) {
					cancel()
					httpx.WriteError(w, r, httpx.Forbidden)
					return
				}
			}
			cancel()
			next.ServeHTTP(w, r)
			return
		}
		cancel()
		httpx.WriteError(w, r, err)
	})
}
