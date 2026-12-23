package covers

import (
	"context"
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

func New(database *db.DB, blob *BlobClient, google ThumbnailCache, openLibraryContact string) *Handler {
	return &Handler{database: database, blob: blob, google: google, download: newCoverDownloader(),
		userAgent: "Shelf/1.0 (" + strings.TrimSpace(openLibraryContact) + ")"}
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
	jpeg, err := processImage(r.Body, mediaType, maxUploadBytes)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	h.stage(w, r, spaceID, sub, jpeg)
}

var googleCoverID = regexp.MustCompile(`^[A-Za-z0-9_-]{1,128}$`)

func (h *Handler) HandleCopy(w http.ResponseWriter, r *http.Request) {
	spaceID, sub, err := h.actor(r)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	var input struct {
		Provider string `json:"provider"`
		CoverRef string `json:"cover_ref"`
	}
	if err := httpx.DecodeJSON(w, r, &input); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	ctx := r.Context()
	var source string
	switch input.Provider {
	case "ol":
		id, err := strconv.ParseInt(input.CoverRef, 10, 64)
		if err != nil || id <= 0 || strconv.FormatInt(id, 10) != input.CoverRef {
			httpx.WriteError(w, r, httpx.Invalid("cover_ref"))
			return
		}
		source = "https://covers.openlibrary.org/b/id/" + input.CoverRef + "-L.jpg?default=false"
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
	if !h.blob.Ready() {
		httpx.WriteError(w, r, httpx.Temporary)
		return
	}
	jpeg, err := h.downloadImage(ctx, source, input.Provider == "ol")
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	h.stage(w, r, spaceID, sub, jpeg)
}

func (h *Handler) actor(r *http.Request) (uuid.UUID, string, error) {
	spaceID, err := httpx.PathUUID(r, "spaceId")
	if err != nil {
		return uuid.Nil, "", err
	}
	sub := auth.Subject(r.Context())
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

func (h *Handler) stage(w http.ResponseWriter, r *http.Request, spaceID uuid.UUID, sub string, jpeg []byte) {
	ctx := r.Context()
	if !h.blob.Ready() {
		httpx.WriteError(w, r, httpx.Temporary)
		return
	}
	if err := requireCoverAccess(ctx, h.database, spaceID, sub); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	id := uuid.New()
	pathname := "covers/" + spaceID.String() + "/" + id.String() + ".jpg"
	object, err := h.blob.put(ctx, pathname, jpeg)
	if err != nil {
		httpx.WriteError(w, r, httpx.Temporary)
		return
	}

	inserted := false
	err = h.database.WithSpaceLock(ctx, spaceID, func(ctx context.Context, tx pgx.Tx, _ int64) error {
		if err := requireCoverAccess(ctx, tx, spaceID, sub); err != nil {
			return err
		}
		_, err := tx.Exec(ctx, `INSERT INTO shelf.covers (id,space_id,uploader,blob_path,public_url,mime,bytes)
			VALUES ($1,$2,$3,$4,$5,'image/jpeg',$6)`, id, spaceID, sub, object.Pathname, object.URL, len(jpeg))
		inserted = err == nil
		return err
	})
	if err != nil {
		cleanup, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
		defer cancel()
		if inserted {
			// The server may have committed before a client-side connection failure.
			var exists bool
			queryErr := h.database.QueryRow(cleanup, "SELECT EXISTS (SELECT 1 FROM shelf.covers WHERE id=$1)", id).Scan(&exists)
			if queryErr != nil || exists {
				httpx.WriteError(w, r, err)
				return
			}
		}
		_ = h.blob.Delete(cleanup, object.URL)
		httpx.WriteError(w, r, policy.Missing(err))
		return
	}
	httpx.JSON(w, http.StatusCreated, Cover{ID: id, PublicURL: object.URL})
}
