package pdfs

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"strings"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/credentials"
	"github.com/aws/aws-sdk-go-v2/service/s3"
	"github.com/aws/aws-sdk-go-v2/service/s3/types"
)

const UploadLifetime = 5 * time.Minute
const ReadLifetime = time.Minute

// MaxDeliveryChunkBytes bounds a single authenticated Range response safely
// below Vercel's 4.5 MB serverless response limit.
const MaxDeliveryChunkBytes int64 = 2 << 20

var ErrInvalidObject = errors.New("PDF object failed integrity validation")

// ObjectStore defines the private PDF object storage boundary used by HTTP
// handlers and maintenance cleanup.
type ObjectStore interface {
	PresignUpload(ctx context.Context, key string, input UploadInput) (SignedRequest, error)
	VerifyUploaded(ctx context.Context, key string, input UploadInput) (string, error)
	GetRange(ctx context.Context, key, etag string, start, end int64) (io.ReadCloser, int64, error)
	Delete(ctx context.Context, key string) error
}

// StorageConfig must refer to a private bucket with public access blocked.
// Endpoint is optional for AWS S3; other S3-compatible services must support
// SHA-256 checksums, conditional PUT, HEAD checksums and conditional Range GET.
type StorageConfig struct {
	Bucket, Region, Endpoint, AccessKeyID, SecretAccessKey string
}

// StorageConfigFromEnv reads dedicated private PDF storage settings from the
// environment. It never reads or falls back to public cover Blob variables.
// Returns configured=false only when all five variables are unset.
func StorageConfigFromEnv() (StorageConfig, bool) {
	cfg := StorageConfig{
		Bucket:          strings.TrimSpace(os.Getenv("PDF_STORAGE_BUCKET")),
		Region:          strings.TrimSpace(os.Getenv("PDF_STORAGE_REGION")),
		Endpoint:        strings.TrimSpace(os.Getenv("PDF_STORAGE_ENDPOINT")),
		AccessKeyID:     strings.TrimSpace(os.Getenv("PDF_STORAGE_ACCESS_KEY_ID")),
		SecretAccessKey: strings.TrimSpace(os.Getenv("PDF_STORAGE_SECRET_ACCESS_KEY")),
	}
	if cfg.Bucket == "" && cfg.Region == "" && cfg.Endpoint == "" && cfg.AccessKeyID == "" && cfg.SecretAccessKey == "" {
		return StorageConfig{}, false
	}
	return cfg, true
}

type Storage struct {
	client    *s3.Client
	presigner *s3.PresignClient
	bucket    string
}

func NewStorage(config StorageConfig) (*Storage, error) {
	if config.Bucket == "" || strings.ContainsAny(config.Bucket, `/\ :`) ||
		config.Region == "" || config.AccessKeyID == "" || config.SecretAccessKey == "" {
		return nil, errors.New("configure private PDF bucket, region and credentials")
	}
	if config.Endpoint != "" {
		u, err := url.Parse(config.Endpoint)
		if err != nil || u.Scheme != "https" || u.Hostname() == "" || u.User != nil ||
			u.RawQuery != "" || u.Fragment != "" || (u.Path != "" && u.Path != "/") {
			return nil, errors.New("PDF storage endpoint must be an HTTPS origin")
		}
	}
	client := s3.NewFromConfig(aws.Config{
		Region:      config.Region,
		Credentials: credentials.NewStaticCredentialsProvider(config.AccessKeyID, config.SecretAccessKey, ""),
		HTTPClient:  &http.Client{Timeout: 20 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }},
	}, func(o *s3.Options) {
		if config.Endpoint != "" {
			o.BaseEndpoint = aws.String(config.Endpoint)
			o.UsePathStyle = true
		}
	})
	return &Storage{client: client, presigner: s3.NewPresignClient(client), bucket: config.Bucket}, nil
}

// SignedRequest is a bearer capability: never log, persist in browser storage,
// or include it in public shelf/portfolio payloads. Return it only after a fresh
// membership check, with private,no-store and no-referrer response headers.
type SignedRequest struct {
	URL             string      `json:"url"`
	RequiredHeaders http.Header `json:"required_headers"`
	ExpiresAt       time.Time   `json:"expires_at"`
}

func (s *Storage) PresignUpload(ctx context.Context, key string, input UploadInput) (SignedRequest, error) {
	if err := input.Validate(); err != nil {
		return SignedRequest{}, err
	}
	if !validKey(key) {
		return SignedRequest{}, ErrInvalidObject
	}
	expiresAt := time.Now().UTC().Add(UploadLifetime)
	result, err := s.presigner.PresignPutObject(ctx, &s3.PutObjectInput{
		Bucket: aws.String(s.bucket), Key: aws.String(key),
		ContentType: aws.String("application/pdf"), ContentLength: aws.Int64(input.ByteSize),
		ChecksumSHA256: aws.String(input.checksum()), IfNoneMatch: aws.String("*"),
		CacheControl: aws.String("private, no-store"),
	}, func(o *s3.PresignOptions) { o.Expires = UploadLifetime })
	if err != nil {
		return SignedRequest{}, err
	}
	return SignedRequest{result.URL, result.SignedHeader, expiresAt}, nil
}

// VerifyUploaded checks the storage-validated SHA-256, exact length and PDF
// header without routing the entire upload through a serverless function.
// ETag pins the prefix read and later reader requests to the inspected object.
// This verifies an envelope, not PDF syntax, page count, ownership, or malware.
func (s *Storage) VerifyUploaded(ctx context.Context, key string, input UploadInput) (string, error) {
	if err := input.Validate(); err != nil {
		return "", err
	}
	if !validKey(key) {
		return "", ErrInvalidObject
	}
	head, err := s.client.HeadObject(ctx, &s3.HeadObjectInput{
		Bucket: aws.String(s.bucket), Key: aws.String(key), ChecksumMode: types.ChecksumModeEnabled,
	})
	if err != nil {
		return "", err
	}
	if aws.ToInt64(head.ContentLength) != input.ByteSize || aws.ToString(head.ChecksumSHA256) != input.checksum() ||
		aws.ToString(head.ContentType) != "application/pdf" || aws.ToString(head.ETag) == "" {
		return "", ErrInvalidObject
	}
	object, err := s.client.GetObject(ctx, &s3.GetObjectInput{
		Bucket: aws.String(s.bucket), Key: aws.String(key), Range: aws.String("bytes=0-4"), IfMatch: head.ETag,
	})
	if err != nil {
		return "", err
	}
	defer object.Body.Close()
	prefix, err := io.ReadAll(io.LimitReader(object.Body, 6))
	if err != nil {
		return "", err
	}
	if string(prefix) != "%PDF-" {
		return "", ErrInvalidObject
	}
	return aws.ToString(head.ETag), nil
}

func (s *Storage) PresignRead(ctx context.Context, key, etag string) (SignedRequest, error) {
	if !validKey(key) || etag == "" {
		return SignedRequest{}, ErrInvalidObject
	}
	expiresAt := time.Now().UTC().Add(ReadLifetime)
	result, err := s.presigner.PresignGetObject(ctx, &s3.GetObjectInput{
		Bucket: aws.String(s.bucket), Key: aws.String(key), IfMatch: aws.String(etag),
		ResponseContentType: aws.String("application/pdf"), ResponseContentDisposition: aws.String("inline"),
		ResponseCacheControl: aws.String("private, no-store"),
	}, func(o *s3.PresignOptions) { o.Expires = ReadLifetime })
	if err != nil {
		return SignedRequest{}, err
	}
	return SignedRequest{result.URL, result.SignedHeader, expiresAt}, nil
}

// GetRange streams a bounded byte range pinned to the verified ETag from the
// private bucket. Callers must close the returned ReadCloser.
func (s *Storage) GetRange(ctx context.Context, key, etag string, start, end int64) (io.ReadCloser, int64, error) {
	if !validKey(key) || etag == "" || start < 0 || end < start || end-start+1 > MaxDeliveryChunkBytes {
		return nil, 0, ErrInvalidObject
	}
	object, err := s.client.GetObject(ctx, &s3.GetObjectInput{
		Bucket:  aws.String(s.bucket),
		Key:     aws.String(key),
		IfMatch: aws.String(etag),
		Range:   aws.String(fmt.Sprintf("bytes=%d-%d", start, end)),
	})
	if err != nil {
		return nil, 0, err
	}
	return object.Body, aws.ToInt64(object.ContentLength), nil
}

func (s *Storage) Delete(ctx context.Context, key string) error {
	if !validKey(key) {
		return ErrInvalidObject
	}
	_, err := s.client.DeleteObject(ctx, &s3.DeleteObjectInput{Bucket: aws.String(s.bucket), Key: aws.String(key)})
	return err
}
