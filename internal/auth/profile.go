package auth

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"strings"
	"unicode/utf8"

	"github.com/AHMEDxHAGAG/Shelf/internal/db"
	"github.com/AHMEDxHAGAG/Shelf/internal/httpx"
	"github.com/AHMEDxHAGAG/Shelf/internal/policy"
	"github.com/jackc/pgx/v5"
)

const (
	maxDisplayNameRunes = 120
	defaultDisplayName  = "Shelf reader"
)

type rateLimitedError struct {
	err        *httpx.Error
	retryAfter string
}

func (e *rateLimitedError) Error() string { return e.err.Error() }
func (e *rateLimitedError) Unwrap() error { return e.err }

func RegisterProfiles(mux policy.Registrar, database *db.DB, proxy *Proxy) {
	mux.HandleFunc("GET /api/v1/me", func(w http.ResponseWriter, r *http.Request) {
		ctx, cancel := context.WithTimeout(r.Context(), db.Timeout)
		defer cancel()
		var profile policy.Profile
		var isAdmin bool
		var banner *string
		err := database.QueryRow(ctx, `SELECT p.id, p.display_name, p.avatar_url,
				EXISTS (SELECT 1 FROM shelf.platform_admins pa WHERE pa.user_id = p.id),
				(SELECT nullif(ps.maintenance_banner, '') FROM shelf.platform_settings ps WHERE ps.id = true)
			FROM shelf.profiles p WHERE p.id = $1`,
			Subject(ctx)).Scan(&profile.ID, &profile.DisplayName, &profile.AvatarURL, &isAdmin, &banner)
		if err != nil {
			httpx.WriteError(w, r, policy.Missing(err))
			return
		}
		profile.IsPlatformAdmin = &isAdmin
		profile.MaintenanceBanner = banner
		httpx.JSON(w, http.StatusOK, profile)
	})
	mux.HandleFunc("DELETE /api/v1/me", deleteAccountHandler(database, proxy))
	mux.HandleFunc("POST /api/v1/me/sync", func(w http.ResponseWriter, r *http.Request) {
		profile, email, err := proxy.sessionProfileWithEmail(r)
		if err == nil {
			ctx, cancel := context.WithTimeout(r.Context(), db.Timeout)
			defer cancel()
			err = database.Transaction(ctx, pgx.TxOptions{IsoLevel: pgx.ReadCommitted}, func(ctx context.Context, tx pgx.Tx) error {
				var exists bool
				if err := tx.QueryRow(ctx, "SELECT EXISTS (SELECT 1 FROM shelf.profiles WHERE id = $1)", profile.ID).Scan(&exists); err != nil {
					return err
				}
				if !exists {
					var signupsEnabled bool
					err := tx.QueryRow(ctx, "SELECT signups_enabled FROM shelf.platform_settings WHERE id = true").Scan(&signupsEnabled)
					if err != nil && !errors.Is(err, pgx.ErrNoRows) {
						return err
					}
					if err == nil && !signupsEnabled {
						return &httpx.Error{
							Status:  http.StatusForbidden,
							Code:    "signups_disabled",
							Message: "New account sign-ups are currently paused.",
						}
					}
				}
				var isAdmin bool
				var banner *string
				if err := tx.QueryRow(ctx, `INSERT INTO shelf.profiles AS current (id, display_name, avatar_url, email, last_seen_at)
					VALUES ($1, $2, $3, nullif($4, ''), now()) ON CONFLICT (id) DO UPDATE
					SET display_name = CASE WHEN current.custom_display_name THEN current.display_name ELSE EXCLUDED.display_name END,
						avatar_url = CASE WHEN current.avatar_id IS NOT NULL THEN current.avatar_url ELSE EXCLUDED.avatar_url END,
						email = COALESCE(EXCLUDED.email, current.email),
						last_seen_at = now(),
						synced_at = now()
					RETURNING display_name, avatar_url,
						EXISTS (SELECT 1 FROM shelf.platform_admins pa WHERE pa.user_id = current.id),
						(SELECT nullif(ps.maintenance_banner, '') FROM shelf.platform_settings ps WHERE ps.id = true)`,
					profile.ID, profile.DisplayName, profile.AvatarURL, email).
					Scan(&profile.DisplayName, &profile.AvatarURL, &isAdmin, &banner); err != nil {
					return err
				}
				profile.IsPlatformAdmin = &isAdmin
				profile.MaintenanceBanner = banner
				return nil
			})
		}
		if err != nil {
			var limited *rateLimitedError
			if errors.As(err, &limited) && limited.retryAfter != "" {
				w.Header().Set("Retry-After", limited.retryAfter)
			}
			httpx.WriteError(w, r, err)
			return
		}
		httpx.JSON(w, http.StatusOK, profile)
	})
}

func (p *Proxy) sessionProfile(r *http.Request) (policy.Profile, error) {
	profile, _, err := p.sessionProfileWithEmail(r)
	return profile, err
}

func (p *Proxy) sessionProfileWithEmail(r *http.Request) (policy.Profile, string, error) {
	// Bearer authentication protects this endpoint. Validate an Origin if the
	// caller sends one, and supply the configured app origin to Neon.
	origin := p.origins[strings.ToLower(r.Host)]
	if origin == "" || r.Header.Get("Origin") != "" && r.Header.Get("Origin") != origin ||
		strings.EqualFold(r.Header.Get("Sec-Fetch-Site"), "cross-site") {
		return policy.Profile{}, "", httpx.Forbidden
	}
	endpoint := p.base.JoinPath("get-session")
	endpoint.RawQuery = "disableCookieCache=true"
	upstream, err := http.NewRequestWithContext(r.Context(), http.MethodGet, endpoint.String(), nil)
	if err != nil {
		return policy.Profile{}, "", err
	}
	copyCookies(upstream.Header, r)
	if upstream.Header.Get("Cookie") == "" {
		return policy.Profile{}, "", httpx.Unauthenticated
	}
	upstream.Header.Set("Origin", origin)
	upstream.Header.Set(middlewareHeader, "true")
	upstream.Header.Set("Accept", "application/json")
	res, err := p.client.Do(upstream)
	if err != nil {
		return policy.Profile{}, "", httpx.Temporary
	}
	defer res.Body.Close()
	switch res.StatusCode {
	case http.StatusUnauthorized:
		return policy.Profile{}, "", httpx.Unauthenticated
	case http.StatusForbidden:
		return policy.Profile{}, "", httpx.Forbidden
	case http.StatusTooManyRequests:
		retryAfter := strings.TrimSpace(res.Header.Get("Retry-After"))
		if strings.ContainsAny(retryAfter, "\r\n") {
			retryAfter = ""
		}
		return policy.Profile{}, "", &rateLimitedError{
			err: &httpx.Error{
				Status:  http.StatusTooManyRequests,
				Code:    "rate_limited",
				Message: "Too many authentication requests. Try again shortly.",
			},
			retryAfter: retryAfter,
		}
	case http.StatusOK:
	default:
		return policy.Profile{}, "", httpx.Temporary
	}
	var session *struct {
		Session *struct {
			UserID string `json:"userId"`
		} `json:"session"`
		User *struct {
			ID    string  `json:"id"`
			Name  string  `json:"name"`
			Email string  `json:"email"`
			Image *string `json:"image"`
		} `json:"user"`
	}
	decoder := json.NewDecoder(io.LimitReader(res.Body, 64<<10))
	if decoder.Decode(&session) != nil || decoder.Decode(new(any)) != io.EOF {
		return policy.Profile{}, "", httpx.Temporary
	}
	if session == nil || session.Session == nil || session.User == nil {
		return policy.Profile{}, "", httpx.Unauthenticated
	}
	user := session.User
	if user.ID != Subject(r.Context()) || session.Session.UserID != user.ID {
		return policy.Profile{}, "", httpx.Forbidden
	}
	name := normalizeDisplayName(user.Name, user.Email)
	email := normalizeEmail(user.Email)
	return policy.Profile{ID: user.ID, DisplayName: name, AvatarURL: googleAvatar(user.Image)}, email, nil
}

func normalizeEmail(raw string) string {
	email := strings.ToLower(strings.TrimSpace(strings.ReplaceAll(raw, "\x00", "")))
	if email == "" || len(email) > 320 || !utf8.ValidString(email) {
		return ""
	}
	local, domain, ok := strings.Cut(email, "@")
	if !ok || local == "" || domain == "" || strings.Contains(domain, "@") || strings.ContainsAny(email, " \t\r\n") {
		return ""
	}
	return email
}

func normalizeDisplayName(name, email string) string {
	if cleaned := cleanProfileText(name, maxDisplayNameRunes); cleaned != "" {
		return cleaned
	}
	if local, _, ok := strings.Cut(email, "@"); ok {
		if cleaned := cleanProfileText(local, maxDisplayNameRunes); cleaned != "" {
			return cleaned
		}
	}
	return defaultDisplayName
}

func cleanProfileText(value string, maxRunes int) string {
	value = strings.TrimSpace(strings.ReplaceAll(value, "\x00", ""))
	if value == "" {
		return ""
	}
	if utf8.RuneCountInString(value) > maxRunes {
		runes := []rune(value)
		value = strings.TrimSpace(string(runes[:maxRunes]))
	}
	if !httpx.ValidText(value, maxRunes) {
		return ""
	}
	return value
}

func googleAvatar(value *string) *string {
	if value == nil {
		return nil
	}
	u, err := url.Parse(*value)
	if err != nil || u.Scheme != "https" || u.User != nil || u.Fragment != "" || len(*value) > 2048 {
		return nil
	}
	switch u.Host {
	case "lh3.googleusercontent.com", "lh4.googleusercontent.com", "lh5.googleusercontent.com", "lh6.googleusercontent.com":
		return value
	}
	return nil
}

// Ensure callers can distinguish a missing synchronized profile from a DB failure.
func RequireProfile(ctx context.Context, q db.Queryer, sub string) error {
	var exists int
	err := q.QueryRow(ctx, "SELECT 1 FROM shelf.profiles WHERE id = $1", sub).Scan(&exists)
	return policy.Missing(err)
}
