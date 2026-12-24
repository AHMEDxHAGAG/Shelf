package covers

import (
	"context"
	"errors"
	"mime"
	"net/http"
	"regexp"
	"strconv"
	"strings"

	"github.com/AHMEDxHAGAG/Shelf/internal/auth"
	"github.com/AHMEDxHAGAG/Shelf/internal/db"
	"github.com/AHMEDxHAGAG/Shelf/internal/httpx"
	"github.com/AHMEDxHAGAG/Shelf/internal/policy"
	"github.com/google/uuid"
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
	if err != nil || mediaType != "image/jpeg" && mediaType != "image/webp" {
		httpx.WriteError(w, r, &httpx.Error{Status: http.StatusUnsupportedMediaType, Code: "unsupported_media",
			Message: "Upload a static JPEG or WebP image."})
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
	var source string
	switch input.Provider {
	case "ol":
		id, err := strconv.ParseInt(input.CoverRef, 10, 64)
		if err != nil || id <= 0 || strconv.FormatInt(id, 10) != input.CoverRef {
			httpx.WriteError(w, r, httpx.Invalid("cover_ref"))
			return
		}
		// Match the search preview size. Large covers can require an archive download.
		source = "https://covers.openlibrary.org/b/id/" + input.CoverRef + "-M.jpg?default=false"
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
