package main

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"os/exec"
	"time"

	"github.com/AHMEDxHAGAG/Shelf/internal/pdfs"
	"github.com/google/uuid"
)

func browserCheck(ctx context.Context, s *pdfs.Storage) (err error) {
	const payload = "%PDF-1.7\n% Shelf CORS check\n%%EOF\n"
	hash := sha256.Sum256([]byte(payload))
	input := pdfs.UploadInput{OriginalFilename: "cors.pdf", ByteSize: int64(len(payload)), SHA256: hex.EncodeToString(hash[:]), LegalAttestation: true}
	key := pdfs.ObjectKey(uuid.New(), uuid.New())
	signed, err := s.PresignUpload(ctx, key, input)
	if err != nil {
		return errors.New("cannot sign CORS probe")
	}
	defer func() {
		cleanup, cancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer cancel()
		if s.Delete(cleanup, key) != nil {
			err = errors.Join(err, errors.New("probe cleanup failed"))
		}
	}()
	data, err := json.Marshal(struct {
		pdfs.SignedRequest
		Payload string `json:"payload"`
	}{signed, payload})
	if err != nil {
		return err
	}
	cmd := exec.CommandContext(ctx, "node", "scripts/check-storage.mjs")
	cmd.Env = []string{"PATH=/usr/local/bin:/usr/bin:/bin", "HOME=/tmp"}
	cmd.Stdin = bytes.NewReader(data)
	if err = cmd.Run(); err != nil {
		return errors.New("browser upload failed or ETag not exposed")
	}
	if _, err = s.VerifyUploaded(ctx, key, input); err != nil {
		return errors.New("browser upload verification failed")
	}
	return nil
}
