package reviews

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/AHMEDxHAGAG/Shelf/internal/auth"
	"github.com/AHMEDxHAGAG/Shelf/internal/db"
	"github.com/AHMEDxHAGAG/Shelf/internal/httpx"
	"github.com/AHMEDxHAGAG/Shelf/internal/policy"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

const MaxBodyRunes = 4000

type Review struct {
	UserID      string    `json:"user_id"`
	DisplayName string    `json:"display_name"`
	AvatarURL   *string   `json:"avatar_url"`
	Handle      *string   `json:"handle"`
	Rating      float64   `json:"rating"`
	Body        string    `json:"body"`
	HasSpoilers bool      `json:"has_spoilers"`
	Version     string    `json:"version"`
	CreatedAt   time.Time `json:"created_at"`
	UpdatedAt   time.Time `json:"updated_at"`
}

type BookReviews struct {
	AverageRating *float64 `json:"average_rating"`
	RatingCount   int      `json:"rating_count"`
	Mine          *Review  `json:"mine"`
	Reviews       []Review `json:"reviews"`
}

type optional[T any] struct {
	present bool
	value   *T
}

func (o *optional[T]) UnmarshalJSON(data []byte) error {
	o.present = true
	return json.Unmarshal(data, &o.value)
}

type upsertInput struct {
	Rating      optional[float64] `json:"rating"`
	Body        optional[string]  `json:"body"`
	HasSpoilers optional[bool]    `json:"has_spoilers"`
	Version     optional[string]  `json:"version"`
}

type parsedUpsert struct {
	rating             float64
	bodyPresent        bool
	body               string
	hasSpoilersPresent bool
	hasSpoilers        bool
	versionPresent     bool
	version            int64
}

func ValidRating(r float64) bool {
	if math.IsNaN(r) || math.IsInf(r, 0) {
		return false
	}
	if r < 0.5 || r > 5.0 {
		return false
	}
	return r*2 == math.Floor(r*2)
}

func ValidBody(body string) bool {
	return utf8.ValidString(body) &&
		!strings.ContainsRune(body, 0) &&
		utf8.RuneCountInString(body) <= MaxBodyRunes
}

func AverageFromHalfStars(halfStarSum, count int) *float64 {
	if count <= 0 {
		return nil
	}
	avg := math.Round(float64(halfStarSum)*100.0/float64(count*2)) / 100.0
	return &avg
}

func parseUpsertInput(input upsertInput) (parsedUpsert, []string) {
	var parsed parsedUpsert
	var invalid []string

	if !input.Rating.present || input.Rating.value == nil || !ValidRating(*input.Rating.value) {
		invalid = append(invalid, "rating")
	} else {
		parsed.rating = *input.Rating.value
	}

	if input.Body.present {
		if input.Body.value == nil {
			invalid = append(invalid, "body")
		} else {
			trimmed := strings.TrimSpace(*input.Body.value)
			if !ValidBody(trimmed) {
				invalid = append(invalid, "body")
			} else {
				parsed.bodyPresent = true
				parsed.body = trimmed
			}
		}
	}

	if input.HasSpoilers.present {
		if input.HasSpoilers.value == nil {
			invalid = append(invalid, "has_spoilers")
		} else {
			parsed.hasSpoilersPresent = true
			parsed.hasSpoilers = *input.HasSpoilers.value
		}
	}

	if input.Version.present {
		if input.Version.value == nil {
			invalid = append(invalid, "version")
		} else if ver, ok := httpx.ParseVersion(*input.Version.value, true); !ok {
			invalid = append(invalid, "version")
		} else {
			parsed.versionPresent = true
			parsed.version = ver
		}
	}

	return parsed, invalid
}

func staleVersion(current int64) *httpx.Error {
	err := httpx.Stale(current)
	err.Message = "Your review changed since it was read."
	return err
}

type routes struct{ database *db.DB }

func Register(mux policy.Registrar, database *db.DB) {
	r := routes{database}
	mux.HandleFunc("GET /api/v1/spaces/{spaceId}/books/{bookId}/reviews", r.list)
	mux.HandleFunc("PUT /api/v1/spaces/{spaceId}/books/{bookId}/reviews/me", r.upsertMine)
	mux.HandleFunc("DELETE /api/v1/spaces/{spaceId}/books/{bookId}/reviews/me", r.deleteMine)
}

func bookPath(r *http.Request) (uuid.UUID, uuid.UUID, error) {
	spaceID, err := httpx.PathUUID(r, "spaceId")
	if err != nil {
		return uuid.Nil, uuid.Nil, err
	}
	bookID, err := httpx.PathUUID(r, "bookId")
	return spaceID, bookID, err
}

func ensureActiveBook(ctx context.Context, q db.Queryer, spaceID, bookID uuid.UUID) error {
	var exists int
	return q.QueryRow(ctx, `SELECT 1 FROM shelf.books WHERE space_id = $1 AND id = $2 AND active`,
		spaceID, bookID).Scan(&exists)
}

func getMine(ctx context.Context, q db.Queryer, spaceID, bookID uuid.UUID, sub string) (*Review, error) {
	var rev Review
	err := q.QueryRow(ctx, `
		SELECT r.user_id, p.display_name, p.avatar_url,
			CASE WHEN p.portfolio_public THEN p.handle ELSE NULL END,
			r.rating::double precision, r.body, r.has_spoilers,
			r.version::text, r.created_at, r.updated_at
		FROM shelf.book_reviews r
		JOIN shelf.profiles p ON p.id = r.user_id
		WHERE r.space_id = $1 AND r.book_id = $2 AND r.user_id = $3`,
		spaceID, bookID, sub).Scan(
		&rev.UserID, &rev.DisplayName, &rev.AvatarURL, &rev.Handle,
		&rev.Rating, &rev.Body, &rev.HasSpoilers,
		&rev.Version, &rev.CreatedAt, &rev.UpdatedAt,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	rev.CreatedAt = rev.CreatedAt.UTC()
	rev.UpdatedAt = rev.UpdatedAt.UTC()
	return &rev, nil
}

func (r routes) list(w http.ResponseWriter, req *http.Request) {
	spaceID, bookID, err := bookPath(req)
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	sub := auth.Subject(req.Context())
	result := BookReviews{Reviews: []Review{}}
	err = r.database.Snapshot(req.Context(), func(ctx context.Context, tx pgx.Tx) error {
		if _, err := policy.RequireRoute(ctx, tx, spaceID, sub, req); err != nil {
			return err
		}
		if err := ensureActiveBook(ctx, tx, spaceID, bookID); err != nil {
			return err
		}
		rows, err := tx.Query(ctx, `
			SELECT r.user_id, p.display_name, p.avatar_url,
				CASE WHEN p.portfolio_public THEN p.handle ELSE NULL END,
				r.rating::double precision, r.body, r.has_spoilers,
				r.version::text, r.created_at, r.updated_at
			FROM shelf.book_reviews r
			JOIN shelf.members m ON m.space_id = r.space_id AND m.user_id = r.user_id
			JOIN shelf.profiles p ON p.id = r.user_id
			WHERE r.space_id = $1 AND r.book_id = $2 AND m.left_at IS NULL
			ORDER BY r.updated_at DESC, r.user_id ASC`, spaceID, bookID)
		if err != nil {
			return err
		}
		defer rows.Close()

		halfStarSum := 0
		for rows.Next() {
			var rev Review
			if err := rows.Scan(
				&rev.UserID, &rev.DisplayName, &rev.AvatarURL, &rev.Handle,
				&rev.Rating, &rev.Body, &rev.HasSpoilers,
				&rev.Version, &rev.CreatedAt, &rev.UpdatedAt,
			); err != nil {
				return err
			}
			rev.CreatedAt = rev.CreatedAt.UTC()
			rev.UpdatedAt = rev.UpdatedAt.UTC()
			halfStarSum += int(math.Round(rev.Rating * 2))
			if rev.UserID == sub {
				mine := rev
				result.Mine = &mine
			}
			result.Reviews = append(result.Reviews, rev)
		}
		if err := rows.Err(); err != nil {
			return err
		}
		result.RatingCount = len(result.Reviews)
		result.AverageRating = AverageFromHalfStars(halfStarSum, result.RatingCount)
		return nil
	})
	if err != nil {
		httpx.WriteError(w, req, policy.Missing(err))
		return
	}
	httpx.JSON(w, http.StatusOK, result)
}

func (r routes) upsertMine(w http.ResponseWriter, req *http.Request) {
	spaceID, bookID, err := bookPath(req)
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	var input upsertInput
	if err := httpx.DecodeJSON(w, req, &input); err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	parsed, invalidFields := parseUpsertInput(input)
	if len(invalidFields) > 0 {
		httpx.WriteError(w, req, httpx.Invalid(invalidFields...))
		return
	}

	sub := auth.Subject(req.Context())
	ratingStr := fmt.Sprintf("%.1f", parsed.rating)
	var saved *Review
	err = r.database.WithSpaceLock(req.Context(), spaceID, func(ctx context.Context, tx pgx.Tx, _ int64) error {
		member, err := policy.RequireRoute(ctx, tx, spaceID, sub, req)
		if err != nil {
			return err
		}
		if member.EffectiveRole() == policy.RoleGuest {
			return httpx.Forbidden
		}
		if err := ensureActiveBook(ctx, tx, spaceID, bookID); err != nil {
			return err
		}

		var existingRating float64
		var existingBody string
		var existingSpoilers bool
		var existingVersion int64
		err = tx.QueryRow(ctx, `
			SELECT rating::double precision, body, has_spoilers, version
			FROM shelf.book_reviews
			WHERE space_id = $1 AND book_id = $2 AND user_id = $3
			FOR UPDATE`, spaceID, bookID, sub).
			Scan(&existingRating, &existingBody, &existingSpoilers, &existingVersion)
		if errors.Is(err, pgx.ErrNoRows) {
			if parsed.versionPresent && parsed.version != 0 {
				return staleVersion(0)
			}
			_, err = tx.Exec(ctx, `
				INSERT INTO shelf.book_reviews (space_id, book_id, user_id, rating, body, has_spoilers)
				VALUES ($1, $2, $3, $4::numeric(2,1), $5, $6)`,
				spaceID, bookID, sub, ratingStr, parsed.body, parsed.hasSpoilers)
			if err != nil {
				return err
			}
		} else if err != nil {
			return err
		} else {
			if parsed.versionPresent && existingVersion != parsed.version {
				return staleVersion(existingVersion)
			}
			nextBody := existingBody
			if parsed.bodyPresent {
				nextBody = parsed.body
			}
			nextSpoilers := existingSpoilers
			if parsed.hasSpoilersPresent {
				nextSpoilers = parsed.hasSpoilers
			}
			if existingRating != parsed.rating || nextBody != existingBody || nextSpoilers != existingSpoilers {
				_, err = tx.Exec(ctx, `
					UPDATE shelf.book_reviews
					SET rating = $4::numeric(2,1),
						body = $5,
						has_spoilers = $6,
						version = version + 1,
						updated_at = now()
					WHERE space_id = $1 AND book_id = $2 AND user_id = $3`,
					spaceID, bookID, sub, ratingStr, nextBody, nextSpoilers)
				if err != nil {
					return err
				}
			}
		}

		saved, err = getMine(ctx, tx, spaceID, bookID, sub)
		if err == nil && saved == nil {
			return httpx.Internal
		}
		return err
	})
	if err != nil {
		httpx.WriteError(w, req, policy.Missing(err))
		return
	}
	httpx.JSON(w, http.StatusOK, saved)
}

func (r routes) deleteMine(w http.ResponseWriter, req *http.Request) {
	spaceID, bookID, err := bookPath(req)
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	sub := auth.Subject(req.Context())
	err = r.database.WithSpaceLock(req.Context(), spaceID, func(ctx context.Context, tx pgx.Tx, _ int64) error {
		member, err := policy.RequireRoute(ctx, tx, spaceID, sub, req)
		if err != nil {
			return err
		}
		if member.EffectiveRole() == policy.RoleGuest {
			return httpx.Forbidden
		}
		if err := ensureActiveBook(ctx, tx, spaceID, bookID); err != nil {
			return err
		}
		_, err = tx.Exec(ctx, `DELETE FROM shelf.book_reviews
			WHERE space_id = $1 AND book_id = $2 AND user_id = $3`, spaceID, bookID, sub)
		return err
	})
	if err != nil {
		httpx.WriteError(w, req, policy.Missing(err))
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
