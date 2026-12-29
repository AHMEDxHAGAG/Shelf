// Package pdfs implements Shelf's private, user-provided PDF storage boundary.
// It contains no Folio source or assets. HTTP routes are added in a later slice.
package pdfs

import (
	"encoding/base64"
	"encoding/hex"
	"path"
	"strings"
	"unicode"

	"github.com/AHMEDxHAGAG/Shelf/internal/httpx"
	"github.com/google/uuid"
)

const MaxPDFBytes int64 = 50 << 20

type UploadInput struct {
	OriginalFilename string `json:"original_filename"`
	ByteSize         int64  `json:"byte_size"`
	SHA256           string `json:"sha256"`
	LegalAttestation bool   `json:"legal_attestation"`
}

func (u UploadInput) Validate() error {
	if !u.LegalAttestation {
		return httpx.Invalid("legal_attestation")
	}
	if u.ByteSize < 5 || u.ByteSize > MaxPDFBytes {
		return httpx.Invalid("byte_size")
	}
	if !httpx.ValidText(u.OriginalFilename, 255) || strings.ContainsAny(u.OriginalFilename, `/\`) ||
		strings.IndexFunc(u.OriginalFilename, unicode.IsControl) >= 0 ||
		(!strings.HasSuffix(strings.ToLower(u.OriginalFilename), ".pdf") && fileType(u.OriginalFilename) != epubMIME) {
		return httpx.Invalid("original_filename")
	}
	digest, err := hex.DecodeString(u.SHA256)
	if err != nil || len(digest) != 32 || strings.ToLower(u.SHA256) != u.SHA256 {
		return httpx.Invalid("sha256")
	}
	return nil
}

func (u UploadInput) checksum() string {
	digest, _ := hex.DecodeString(u.SHA256)
	return base64.StdEncoding.EncodeToString(digest)
}

// ObjectKey uses server-generated IDs only; filenames and user input never form paths.
func ObjectKey(spaceID, attemptID uuid.UUID) string {
	return "pdfs/" + spaceID.String() + "/" + attemptID.String() + ".pdf"
}

func validKey(key string) bool {
	parts := strings.Split(key, "/")
	if len(parts) != 3 || parts[0] != "pdfs" || (path.Ext(parts[2]) != ".pdf" && path.Ext(parts[2]) != ".epub") {
		return false
	}
	spaceID, ok := httpx.ParseUUID(parts[1])
	if !ok || spaceID == uuid.Nil {
		return false
	}
	attemptID, ok := httpx.ParseUUID(strings.TrimSuffix(parts[2], path.Ext(parts[2])))
	return ok && attemptID != uuid.Nil
}
