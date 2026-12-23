package auth

import (
	"context"
	"errors"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/AHMEDxHAGAG/Shelf/internal/httpx"
	"github.com/MicahParks/keyfunc/v3"
	"github.com/golang-jwt/jwt/v5"
)

type Verifier struct {
	parser *jwt.Parser
	keys   keyfunc.Keyfunc
}

func NewVerifier(ctx context.Context, base *url.URL, client *http.Client) (*Verifier, error) {
	origin := base.Scheme + "://" + base.Host
	keys, err := keyfunc.NewDefaultOverrideCtx(ctx, []string{base.JoinPath(".well-known/jwks.json").String()}, keyfunc.Override{
		Client:           client,
		HTTPTimeout:      4 * time.Second,
		RateLimitWaitMax: 25 * time.Millisecond,
	})
	if err != nil {
		return nil, err
	}

	return &Verifier{
		parser: jwt.NewParser(jwt.WithValidMethods([]string{"EdDSA"}), jwt.WithIssuer(origin),
			jwt.WithAudience(origin), jwt.WithExpirationRequired(), jwt.WithIssuedAt(), jwt.WithLeeway(30*time.Second),
			jwt.WithStrictDecoding()),
		keys: keys,
	}, nil
}

func (v *Verifier) Verify(ctx context.Context, raw string) (string, error) {
	if len(raw) > 8192 {
		return "", httpx.Unauthenticated
	}
	claims := struct {
		jwt.RegisteredClaims
		Banned bool `json:"banned"`
	}{}
	token, err := v.parser.ParseWithClaims(raw, &claims, v.keys.KeyfuncCtx(ctx))
	if err != nil || !token.Valid || !httpx.ValidText(claims.Subject, 256) || claims.IssuedAt == nil ||
		len(claims.Audience) != 1 || claims.Banned {
		return "", httpx.Unauthenticated
	}
	lifetime := claims.ExpiresAt.Sub(claims.IssuedAt.Time)
	if lifetime <= 0 || lifetime > 16*time.Minute {
		return "", httpx.Unauthenticated
	}
	return claims.Subject, nil
}

type TokenVerifier interface {
	Verify(context.Context, string) (string, error)
}

type subjectKey struct{}

func Subject(ctx context.Context) string {
	value, _ := ctx.Value(subjectKey{}).(string)
	return value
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
		sub, err := verifier.Verify(r.Context(), token)
		if err != nil || sub == "" {
			if !errors.Is(err, httpx.Temporary) {
				err = httpx.Unauthenticated
			}
			httpx.WriteError(w, r, err)
			return
		}
		next.ServeHTTP(w, r.WithContext(context.WithValue(r.Context(), subjectKey{}, sub)))
	})
}
