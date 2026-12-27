package covers

import (
	"context"
	"errors"
	"log/slog"
	"mime"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/AHMEDxHAGAG/Shelf/internal/auth"
	"github.com/AHMEDxHAGAG/Shelf/internal/db"
	"github.com/AHMEDxHAGAG/Shelf/internal/httpx"
	"github.com/AHMEDxHAGAG/Shelf/internal/policy"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

type ThumbnailCache interface {
	CachedGoogleThumbnail(ctx context.Context, id string) (string, error)
}

type Handler struct {
	database  *db.DB
	blob      *BlobClient
	google    ThumbnailCache
	download  *http.Client
	userAgent string
}

func buildUserAgent(contact string) string {
	contact = strings.TrimSpace(contact)
	if contact == "" {
		return "Shelf/1.0"
	}
	return "Shelf/1.0 (" + contact + ")"
}

func New(database *db.DB, blob *BlobClient, google ThumbnailCache, openLibraryContact string) *Handler {
	return &Handler{database: database, blob: blob, google: google, download: newCoverDownloader(),
		userAgent: buildUserAgent(openLibraryContact)}
}

func Register(mux policy.Registrar, handler *Handler) {
	mux.HandleFunc("POST /api/v1/spaces/{spaceId}/covers/upload", handler.HandleUpload)
	mux.HandleFunc("POST /api/v1/spaces/{spaceId}/covers/copy", handler.HandleCopy)
	mux.HandleFunc("DELETE /api/v1/spaces/{spaceId}/covers/{coverId}", handler.HandleDelete)
}

type Cover struct {
	ID        uuid.UUID `json:"id"`
	PublicURL string    `json:"public_url"`
}

func (h *Handler) HandleUpload(w http.ResponseWriter, r *http.Request) {
	spaceID, sub, err := h.actor(r)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	if r.ContentLength > maxUploadBytes {
		httpx.WriteError(w, r, imageTooLarge(maxUploadBytes))
		return
	}
	mediaType, _, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if err != nil || mediaType != "image/jpeg" && mediaType != "image/webp" && mediaType != "image/png" {
		httpx.WriteError(w, r, unsupportedUploadImage)
		return
	}
	a, ok := h.startAttempt(w, r, spaceID, sub)
	if !ok {
		return
	}
	ctx, cancel := coverWorkContext(w, r, a)
	defer cancel()
	jpeg, err := processImage(http.MaxBytesReader(w, r.Body, maxUploadBytes), mediaType, maxUploadBytes)
	if err != nil {
		if errors.Is(err, unsupportedImage) {
			err = unsupportedUploadImage
		}
		_, _ = finishAttempt(ctx, h.database, a, "", false)
		httpx.WriteError(w, r, err)
		return
	}
	h.stage(w, r.WithContext(ctx), a, jpeg)
}

var googleCoverID = regexp.MustCompile(`^[A-Za-z0-9_-]{1,128}$`)

const maxCopyBodyBytes = 4 << 10

func shouldFallbackOpenLibraryCover(ctx context.Context, err error) bool {
	if ctx.Err() != nil {
		return false
	}
	if errors.Is(err, httpx.Unavailable) {
		return true
	}
	var upstream *httpx.Error
	return hasCoverRetryBudget(ctx) && (errors.Is(err, coverDownloadFailure) ||
		(errors.As(err, &upstream) && upstream.Status == http.StatusRequestEntityTooLarge))
}

func (h *Handler) HandleCopy(w http.ResponseWriter, r *http.Request) {
	spaceID, sub, err := h.actor(r)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	a, ok := h.startAttempt(w, r, spaceID, sub)
	if !ok {
		return
	}
	ctx, cancel := coverWorkContext(w, r, a)
	defer cancel()
	staging := false
	defer func() {
		if !staging {
			_, _ = finishAttempt(ctx, h.database, a, "", false)
		}
	}()
	r = r.WithContext(ctx)

	var input struct {
		Provider string `json:"provider"`
		CoverRef string `json:"cover_ref"`
	}
	if err := httpx.DecodeJSONLimit(w, r, &input, maxCopyBodyBytes); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	var source, fallbackSource string
	switch input.Provider {
	case "ol":
		id, err := strconv.ParseInt(input.CoverRef, 10, 64)
		if err != nil || id <= 0 || strconv.FormatInt(id, 10) != input.CoverRef {
			httpx.WriteError(w, r, httpx.Invalid("cover_ref"))
			return
		}
		// Prefer large covers for sharpness and fall back to medium when large is absent.
		source = "https://covers.openlibrary.org/b/id/" + input.CoverRef + "-L.jpg?default=false"
		fallbackSource = "https://covers.openlibrary.org/b/id/" + input.CoverRef + "-M.jpg?default=false"
	case "google":
		if !googleCoverID.MatchString(input.CoverRef) {
			httpx.WriteError(w, r, httpx.Invalid("cover_ref"))
			return
		}
		if h.google != nil {
			source, err = h.google.CachedGoogleThumbnail(ctx, input.CoverRef)
			if err != nil {
				httpx.WriteError(w, r, err)
				return
			}
		}
		if source == "" {
			httpx.WriteError(w, r, httpx.Unavailable)
			return
		}
	default:
		httpx.WriteError(w, r, httpx.Invalid("provider"))
		return
	}
	jpeg, err := h.downloadImage(ctx, source, input.Provider == "ol")
	// Open Library stores sizes independently. An absent, broken or oversized
	// large rendition can have a usable medium sibling. Respect backoff.
	if fallbackSource != "" && shouldFallbackOpenLibraryCover(ctx, err) {
		medium, retryErr := h.downloadImage(ctx, fallbackSource, true)
		if !errors.Is(retryErr, httpx.Unavailable) {
			jpeg, err = medium, retryErr
		}
	}
	if err != nil {
		var rl *upstreamRateLimitError
		if errors.As(err, &rl) {
			if rl.retryAfter != "" {
				w.Header().Set("Retry-After", rl.retryAfter)
			}
			err = &httpx.Error{Status: http.StatusTooManyRequests, Code: "rate_limited",
				Message: "The cover provider is busy. Try again shortly."}
		}
		httpx.WriteError(w, r, err)
		return
	}
	staging = true
	h.stage(w, r, a, jpeg)
}

func (h *Handler) actor(r *http.Request) (uuid.UUID, string, error) {
	spaceID, err := httpx.PathUUID(r, "spaceId")
	if err != nil {
		return uuid.Nil, "", err
	}
	sub := auth.Subject(r.Context())
	if member, ok := policy.MemberFromContext(r.Context(), spaceID); ok && member.Profile.ID == sub {
		if !member.Flags.Add && !member.Flags.Edit {
			return uuid.Nil, "", httpx.Forbidden
		}
		return spaceID, sub, nil
	}
	return spaceID, sub, requireCoverAccess(r.Context(), h.database, spaceID, sub)
}

func requireCoverAccess(ctx context.Context, query db.Queryer, spaceID uuid.UUID, sub string) error {
	ctx, cancel := context.WithTimeout(ctx, db.Timeout)
	defer cancel()
	member, err := policy.Require(ctx, query, spaceID, sub, policy.Membership)
	if err != nil {
		return err
	}
	if !member.Flags.Add && !member.Flags.Edit {
		return httpx.Forbidden
	}
	return nil
}

func coverWorkContext(w http.ResponseWriter, r *http.Request, a attempt) (context.Context, context.CancelFunc) {
	ctx, cancel := context.WithDeadline(r.Context(), a.workUntil)
	// net/http body reads do not observe request context deadlines on their own.
	_ = http.NewResponseController(w).SetReadDeadline(a.workUntil)
	return ctx, cancel
}

func (h *Handler) stage(w http.ResponseWriter, r *http.Request, a attempt, jpeg []byte) {
	ctx := r.Context()
	if err := requireCoverAccess(ctx, h.database, a.spaceID, a.subject); err != nil {
		_, _ = finishAttempt(ctx, h.database, a, "", false)
		httpx.WriteError(w, r, err)
		return
	}
	if ctx.Err() != nil {
		_, _ = finishAttempt(ctx, h.database, a, "", false)
		httpx.WriteError(w, r, httpx.Temporary)
		return
	}
	object, err := h.blob.put(ctx, a.path, jpeg)
	if err != nil {
		// The PUT may still complete remotely. Leave the exact key for maintenance.
		_, _ = finishAttempt(ctx, h.database, a, "", true)
		httpx.WriteError(w, r, httpx.Temporary)
		return
	}

	if err := finalize(ctx, h.database, a, object, len(jpeg)); err != nil {
		marked, _ := finishAttempt(ctx, h.database, a, object.URL, true)
		if marked {
			_, _ = cleanupAttempt(context.WithoutCancel(ctx), h.database, h.blob.DeletePath, a.id, true, coverCleanupGrace)
		}
		httpx.WriteError(w, r, policy.Missing(err))
		return
	}
	httpx.JSON(w, http.StatusCreated, Cover{ID: a.id, PublicURL: object.URL})
}

var coverInUse = &httpx.Error{
	Status:  http.StatusConflict,
	Code:    "cover_in_use",
	Message: "The cover is attached to a book and cannot be discarded.",
}

// HandleDelete discards an unattached staged cover in spaceId.
// Covers referenced by active or trashed books are rejected with 409 cover_in_use.
func (h *Handler) HandleDelete(w http.ResponseWriter, r *http.Request) {
	spaceID, sub, err := h.actor(r)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	coverID, err := httpx.PathUUID(r, "coverId")
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}

	var publicURL string
	err = h.database.WithSpaceLock(r.Context(), spaceID, func(ctx context.Context, tx pgx.Tx, _ int64) error {
		if err := requireCoverAccess(ctx, tx, spaceID, sub); err != nil {
			return err
		}
		err := tx.QueryRow(ctx, `SELECT public_url FROM shelf.covers
			WHERE space_id=$1 AND id=$2 FOR UPDATE`, spaceID, coverID).Scan(&publicURL)
		if errors.Is(err, pgx.ErrNoRows) {
			return httpx.Unavailable
		}
		if err != nil {
			return err
		}
		var referenced bool
		if err := tx.QueryRow(ctx, `SELECT EXISTS (
			SELECT 1 FROM shelf.books WHERE space_id=$1 AND cover_id=$2)`, spaceID, coverID).Scan(&referenced); err != nil {
			return err
		}
		if referenced {
			return coverInUse
		}
		_, err = tx.Exec(ctx, `UPDATE shelf.covers
			SET retiring_at=coalesce(retiring_at, clock_timestamp())
			WHERE space_id=$1 AND id=$2`, spaceID, coverID)
		return err
	})
	if err != nil {
		httpx.WriteError(w, r, policy.Missing(err))
		return
	}

	// Best-effort immediate blob cleanup. If deletion fails or blob storage is
	// unconfigured, the row stays marked retiring_at so maintenance retries it.
	if h.blob.Ready() {
		deleteCtx, cancel := context.WithTimeout(context.WithoutCancel(r.Context()), 6*time.Second)
		deleteErr := h.blob.Delete(deleteCtx, publicURL)
		cancel()
		if deleteErr != nil {
			slog.WarnContext(r.Context(), "staged cover blob delete deferred to maintenance",
				"request_id", httpx.RequestIDFromContext(r.Context()),
				"space_id", spaceID.String(),
				"cover_id", coverID.String(),
				"err", deleteErr,
			)
		} else {
			cleanupCtx, cleanupCancel := context.WithTimeout(context.WithoutCancel(r.Context()), db.Timeout)
			_ = h.database.Transaction(cleanupCtx, pgx.TxOptions{}, func(ctx context.Context, tx pgx.Tx) error {
				var referenced bool
				if err := tx.QueryRow(ctx, `SELECT EXISTS (
					SELECT 1 FROM shelf.books WHERE space_id=$1 AND cover_id=$2)`, spaceID, coverID).Scan(&referenced); err != nil || referenced {
					return err
				}
				_, err := tx.Exec(ctx, `DELETE FROM shelf.covers
					WHERE space_id=$1 AND id=$2 AND retiring_at IS NOT NULL`, spaceID, coverID)
				return err
			})
			cleanupCancel()
		}
	}

	w.WriteHeader(http.StatusNoContent)
}
