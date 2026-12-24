package main

import (
	"context"
	"log"
	"os"
	"time"

	"github.com/AHMEDxHAGAG/Shelf/internal/pdfs"
)

// Opt-in live compatibility check for Shelf's private PDF object storage.
// Verifies presigned PUT (SHA-256 + Content-Length + If-None-Match: *),
// HEAD checksum, If-Match Range GET, denied anonymous reads, and cleanup deletion.
func main() {
	cfg, configured := pdfs.StorageConfigFromEnv()
	if !configured {
		log.Fatal("private PDF storage is not configured in the environment (set PDF_STORAGE_* or AWS_ENDPOINT_URL_S3 + AWS_*)")
	}
	storage, err := pdfs.NewStorage(cfg)
	if err != nil {
		log.Fatalf("invalid private PDF storage configuration: %v", err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	if err := storage.RunLiveCompatibilityCheck(ctx); err != nil {
		log.Fatalf("private PDF storage compatibility check failed: %v", err)
	}
	log.Printf("private PDF storage compatibility check passed (bucket=%s)", cfg.Bucket)
	os.Exit(0)
}
