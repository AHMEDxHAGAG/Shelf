package auth

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/AHMEDxHAGAG/Shelf/internal/httpx"
	"github.com/MicahParks/keyfunc/v3"
	"github.com/golang-jwt/jwt/v5"
)

const jwksHTTPTimeout = 4 * time.Second

type jwksRefreshErrorKey struct{}

type jwksRefreshError struct {
	mu  sync.Mutex
	err error
}

func (s *jwksRefreshError) set(err error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.err == nil {
		s.err = err
	}
}

func (s *jwksRefreshError) get() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.err
}

type Verifier struct {
	parser            *jwt.Parser
	keys              keyfunc.Keyfunc
	cancel            context.CancelFunc
	lastRefreshFailed atomic.Bool
}

type jwksRoundTripper struct {
	base   http.RoundTripper
	failed *atomic.Bool
}

func (rt jwksRoundTripper) RoundTrip(req *http.Request) (*http.Response, error) {
	base := rt.base
	if base == nil {
		base = http.DefaultTransport
	}
	resp, err := base.RoundTrip(req)
	if err != nil || resp.StatusCode != http.StatusOK {
		rt.failed.Store(true)
		return resp, err
	}
	rt.failed.Store(false)
	return resp, nil
}

func NewVerifier(ctx context.Context, base *url.URL, client *http.Client) (*Verifier, error) {
	origin := base.Scheme + "://" + base.Host
	v := &Verifier{
		parser: jwt.NewParser(jwt.WithValidMethods([]string{"EdDSA"}), jwt.WithIssuer(origin),
			jwt.WithAudience(origin), jwt.WithExpirationRequired(), jwt.WithIssuedAt(), jwt.WithLeeway(30*time.Second),
			jwt.WithStrictDecoding()),
	}
	jwksClient := http.Client{}
	if client != nil {
		jwksClient = *client
	}
	jwksClient.Transport = jwksRoundTripper{
		base:   jwksClient.Transport,
		failed: &v.lastRefreshFailed,
	}
	kfCtx, cancel := context.WithCancel(ctx)
	noErrorReturnFirstHTTPReq := false
	keys, err := keyfunc.NewDefaultOverrideCtx(kfCtx, []string{base.JoinPath(".well-known/jwks.json").String()}, keyfunc.Override{
		Client:                    &jwksClient,
		HTTPTimeout:               jwksHTTPTimeout,
		RateLimitWaitMax:          jwksHTTPTimeout,
		NoErrorReturnFirstHTTPReq: &noErrorReturnFirstHTTPReq,
		RefreshErrorHandlerFunc: func(u string) func(context.Context, error) {
			return func(reqCtx context.Context, err error) {
				v.lastRefreshFailed.Store(true)
				if state, ok := reqCtx.Value(jwksRefreshErrorKey{}).(*jwksRefreshError); ok {
					state.set(err)
				}
				slog.Default().ErrorContext(reqCtx, "Failed to refresh HTTP JWK Set from remote HTTP resource.",
					"error", err,
					"url", u,
				)
			}
		},
	})
	if err != nil {
		cancel()
		return nil, err
	}
	v.keys = keys
	v.cancel = cancel
	return v, nil
}

func (v *Verifier) Verify(ctx context.Context, raw string) (string, error) {
	sub, _, err := v.VerifyClaims(ctx, raw)
	return sub, err
}

func (v *Verifier) VerifyClaims(ctx context.Context, raw string) (string, time.Time, error) {
	if len(raw) > 8192 {
		return "", time.Time{}, httpx.Unauthenticated
	}
	claims := struct {
		jwt.RegisteredClaims
		Banned bool `json:"banned"`
	}{}
	refreshErr := &jwksRefreshError{}
	verifyCtx := context.WithValue(ctx, jwksRefreshErrorKey{}, refreshErr)
	token, err := v.parser.ParseWithClaims(raw, &claims, v.keys.KeyfuncCtx(verifyCtx))
	if err != nil {
		if errors.Is(err, jwt.ErrTokenUnverifiable) {
			if refreshErr.get() != nil ||
				ctx.Err() != nil ||
				errors.Is(err, context.DeadlineExceeded) ||
				errors.Is(err, context.Canceled) {
				return "", time.Time{}, httpx.Temporary
			}
			if strings.Contains(err.Error(), "refresh rate limiter") {
				if v.lastRefreshFailed.Load() {
					return "", time.Time{}, httpx.Temporary
				}
				if ks, readErr := v.keys.VerificationKeySet(ctx); readErr != nil || len(ks.Keys) == 0 {
					return "", time.Time{}, httpx.Temporary
				}
			}
		}
		return "", time.Time{}, httpx.Unauthenticated
	}
	if !token.Valid || !httpx.ValidText(claims.Subject, 256) || claims.IssuedAt == nil ||
		len(claims.Audience) != 1 || claims.Banned {
		return "", time.Time{}, httpx.Unauthenticated
	}
	lifetime := claims.ExpiresAt.Sub(claims.IssuedAt.Time)
	if lifetime <= 0 || lifetime > 16*time.Minute {
		return "", time.Time{}, httpx.Unauthenticated
	}
	return claims.Subject, claims.IssuedAt.Time.UTC(), nil
}

type TokenVerifier interface {
	Verify(context.Context, string) (string, error)
}

// ClaimsVerifier is optionally implemented by verifiers that expose JWT issued-at
// timestamps for session revocation enforcement.
type ClaimsVerifier interface {
	VerifyClaims(context.Context, string) (sub string, iat time.Time, err error)
}

type subjectKey struct{}
type issuedAtKey struct{}

func Subject(ctx context.Context) string {
	value, _ := ctx.Value(subjectKey{}).(string)
	return value
}

func WithIssuedAt(ctx context.Context, iat time.Time) context.Context {
	return context.WithValue(ctx, issuedAtKey{}, iat.UTC())
}

func IssuedAt(ctx context.Context) (time.Time, bool) {
	value, ok := ctx.Value(issuedAtKey{}).(time.Time)
	return value, ok
}

func Authenticate(verifier TokenVerifier, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		values := r.Header.Values("Authorization")
		if len(values) != 1 {
			httpx.WriteError(w, r, httpx.Unauthenticated)
			return
		}
		scheme, token, ok := strings.Cut(values[0], " ")
		if !ok || !strings.EqualFold(scheme, "Bearer") || token == "" || strings.ContainsAny(token, " \t,") {
			httpx.WriteError(w, r, httpx.Unauthenticated)
			return
		}
		var (
			sub string
			iat time.Time
			err error
		)
		if cv, hasClaims := verifier.(ClaimsVerifier); hasClaims {
			sub, iat, err = cv.VerifyClaims(r.Context(), token)
		} else {
			sub, err = verifier.Verify(r.Context(), token)
		}
		if err != nil || sub == "" {
			if !errors.Is(err, httpx.Temporary) {
				err = httpx.Unauthenticated
			}
			httpx.WriteError(w, r, err)
			return
		}
		ctx := context.WithValue(r.Context(), subjectKey{}, sub)
		if !iat.IsZero() {
			ctx = WithIssuedAt(ctx, iat)
		}
		next.ServeHTTP(w, r.WithContext(ctx))
	})
}
