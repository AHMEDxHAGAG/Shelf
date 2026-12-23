package app

import (
	"context"
	"log"
	"net/http"
	"os"
	"strings"
	"sync"

	"github.com/AHMEDxHAGAG/Shelf/internal/auth"
	"github.com/AHMEDxHAGAG/Shelf/internal/books"
	"github.com/AHMEDxHAGAG/Shelf/internal/db"
	"github.com/AHMEDxHAGAG/Shelf/internal/httpx"
	"github.com/AHMEDxHAGAG/Shelf/internal/progress"
	"github.com/AHMEDxHAGAG/Shelf/internal/spaces"
)

type verifyFunc func(context.Context, string) (string, error)

func (f verifyFunc) Verify(ctx context.Context, raw string) (string, error) { return f(ctx, raw) }

func NewHandler() http.Handler {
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
	getVerifier := sync.OnceValues(func() (*auth.Verifier, error) {
		if baseErr != nil {
			return nil, baseErr
		}
		return auth.NewVerifier(ctx, base, client)
	})
	verifier := verifyFunc(func(reqCtx context.Context, raw string) (string, error) {
		v, err := getVerifier()
		if err != nil {
			return "", httpx.Temporary
		}
		return v.Verify(reqCtx, raw)
	})
	database, err := db.Open(ctx, os.Getenv("DATABASE_URL"))
	if err != nil {
		log.Print("Shelf database configuration is unavailable")
	}
	return newHandler(database, proxy, verifier)
}

func newHandler(database *db.DB, proxy *auth.Proxy, verifier auth.TokenVerifier) http.Handler {
	api := http.NewServeMux()
	if database != nil {
		spaces.Register(api, database)
		books.Register(api, database)
		progress.Register(api, database)
		if proxy != nil {
			auth.RegisterProfiles(api, database, proxy)
		}
	}
	api.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		httpx.WriteError(w, r, httpx.Unavailable)
	})
	protected := auth.Authenticate(verifier, api)
	return httpx.RequestID(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		switch {
		case r.URL.Path == "/api/v1/health" && r.Method == http.MethodGet:
			httpx.JSON(w, http.StatusOK, struct {
				Status string `json:"status"`
			}{"ok"})
		case r.URL.Path == "/api/auth" || strings.HasPrefix(r.URL.Path, "/api/auth/"):
			if proxy == nil {
				httpx.WriteError(w, r, httpx.Temporary)
				return
			}
			proxy.ServeHTTP(w, r)
		case strings.HasPrefix(r.URL.Path, "/api/v1/"):
			if database == nil || proxy == nil && (r.URL.Path == "/api/v1/me" || r.URL.Path == "/api/v1/me/sync") {
				httpx.WriteError(w, r, httpx.Temporary)
				return
			}
			if r.URL.RawPath != "" || r.URL.IsAbs() || strings.Contains(r.URL.Path, "//") ||
				strings.Contains(r.URL.Path, "/./") || strings.Contains(r.URL.Path, "/../") {
				httpx.WriteError(w, r, httpx.Unavailable)
				return
			}
			protected.ServeHTTP(w, r)
		default:
			httpx.WriteError(w, r, httpx.Unavailable)
		}
	}))
}
