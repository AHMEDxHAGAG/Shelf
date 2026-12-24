package portfolio

import (
	"bytes"
	"context"
	"encoding/base64"
	"image/jpeg"
	"net/http"

	"github.com/AHMEDxHAGAG/Shelf/internal/db"
	"github.com/AHMEDxHAGAG/Shelf/internal/httpx"
	"github.com/AHMEDxHAGAG/Shelf/internal/policy"
)

const avatarPath = "/api/v1/avatars/"
const maxAvatarBytes = 96_000

func normalizeAvatar(encoded string) ([]byte, bool) {
	if len(encoded) > base64.StdEncoding.EncodedLen(maxAvatarBytes) {
		return nil, false
	}
	raw, err := base64.StdEncoding.DecodeString(encoded)
	if err != nil || len(raw) > maxAvatarBytes {
		return nil, false
	}
	config, err := jpeg.DecodeConfig(bytes.NewReader(raw))
	if err != nil || config.Width < 1 || config.Height < 1 || config.Width > 384 || config.Height > 384 {
		return nil, false
	}
	image, err := jpeg.Decode(bytes.NewReader(raw))
	if err != nil {
		return nil, false
	}
	for _, quality := range []int{80, 70, 60, 50} {
		var clean bytes.Buffer
		if err := jpeg.Encode(&clean, image, &jpeg.Options{Quality: quality}); err != nil {
			return nil, false
		}
		if clean.Len() <= maxAvatarBytes {
			return clean.Bytes(), true
		}
	}
	return nil, false
}

func (r routes) getAvatar(w http.ResponseWriter, req *http.Request) {
	id, err := httpx.PathUUID(req, "avatarId")
	if err != nil {
		httpx.WriteError(w, req, httpx.Unavailable)
		return
	}
	ctx, cancel := context.WithTimeout(req.Context(), db.Timeout)
	defer cancel()
	var image []byte
	if err := r.database.QueryRow(ctx, "SELECT avatar_image FROM shelf.profiles WHERE avatar_id = $1", id).Scan(&image); err != nil {
		httpx.WriteError(w, req, policy.Missing(err))
		return
	}
	w.Header().Set("Content-Type", "image/jpeg")
	w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
	_, _ = w.Write(image)
}
