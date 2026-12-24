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
	"github.com/AHMEDxHAGAG/Shelf/internal/covers"
	"github.com/AHMEDxHAGAG/Shelf/internal/db"
	"github.com/AHMEDxHAGAG/Shelf/internal/httpx"
	"github.com/AHMEDxHAGAG/Shelf/internal/invites"
	"github.com/AHMEDxHAGAG/Shelf/internal/pdfs"
	"github.com/AHMEDxHAGAG/Shelf/internal/policy"
	"github.com/AHMEDxHAGAG/Shelf/internal/portfolio"
	"github.com/AHMEDxHAGAG/Shelf/internal/progress"
	"github.com/AHMEDxHAGAG/Shelf/internal/providers"
	"github.com/AHMEDxHAGAG/Shelf/internal/spaces"
)

type verifyFunc func(context.Context, string) (string, error)

func (f verifyFunc) Verify(ctx context.Context, raw string) (string, error) { return f(ctx, raw) }

type Handlers struct {
	ProvidersHandler http.Handler
	CoversHandler    http.Handler
	PDFsHandler      http.Handler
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

func newHandlerWith(database *db.DB, proxy *auth.Proxy, verifier auth.TokenVerifier, handlers Handlers) http.Handler {
	publicAPI := publicRoutes(database)
	api := protectedRoutes(database, proxy, handlers)
	protected := auth.Authenticate(verifier, api)
	return httpx.RequestID(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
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
		case isRead && (strings.HasPrefix(r.URL.Path, "/api/v1/portfolios/") || strings.HasPrefix(r.URL.Path, "/api/v1/avatars/")):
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
	}))
}

func publicRoutes(database *db.DB) *http.ServeMux {
	api := http.NewServeMux()
	if database != nil {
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
		spaces.Register(router, database)
		books.Register(router, database)
		progress.Register(router, database)
		portfolio.Register(router, database)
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
		if handlers.CoversHandler == nil {
			blob := covers.NewBlobClient(os.Getenv("BLOB_READ_WRITE_TOKEN"), os.Getenv("BLOB_PUBLIC_HOST"))
			covers.Register(router, covers.New(database, blob, providerClient, contact))
		} else {
			router.HandleFunc("POST /api/v1/spaces/{spaceId}/covers/upload", handlers.CoversHandler.ServeHTTP)
			router.HandleFunc("POST /api/v1/spaces/{spaceId}/covers/copy", handlers.CoversHandler.ServeHTTP)
		}
		if handlers.PDFsHandler == nil {
			var pdfObjects pdfs.ObjectStore
			if cfg, configured := pdfs.StorageConfigFromEnv(); configured {
				storage, err := pdfs.NewStorage(cfg)
				if err != nil {
					log.Printf("Private PDF storage configuration is invalid: %v", err)
				} else {
					pdfObjects = storage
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
		}
	}
	api.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		httpx.WriteError(w, r, httpx.Unavailable)
	})
	return api
}
