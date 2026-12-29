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

	"github.com/AHMEDxHAGAG/Shelf/internal/httpx"
	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/credentials"
	"github.com/aws/aws-sdk-go-v2/service/s3"
	"github.com/aws/aws-sdk-go-v2/service/s3/types"
)

const UploadLifetime = 5 * time.Minute
const ReadLifetime = time.Minute

// DefaultNeonPrivateBucket matches the private bucket declared in neon.ts.
// Override with PDF_STORAGE_BUCKET when using a different bucket name.
const DefaultNeonPrivateBucket = "shelf-private-pdfs"

// MaxDeliveryChunkBytes bounds a single authenticated Range response safely
// below Vercel's 4.5 MB serverless response limit.
const MaxDeliveryChunkBytes int64 = 2 << 20

var ErrInvalidObject = errors.New("PDF object failed integrity validation")

var ErrStorageUnavailable = &httpx.Error{
	Status:  http.StatusServiceUnavailable,
	Code:    "temporarily_unavailable",
	Message: "Private PDF storage is not configured for this environment.",
}

// ObjectStore defines the private PDF object storage boundary used by HTTP
// handlers and maintenance cleanup.
type ObjectStore interface {
	PresignUpload(ctx context.Context, key string, input UploadInput) (SignedRequest, error)
	VerifyUploaded(ctx context.Context, key string, input UploadInput) (string, error)
	GetRange(ctx context.Context, key, etag string, start, end int64) (io.ReadCloser, int64, error)
	Delete(ctx context.Context, key string) error
}

// StorageConfig must refer to a private bucket with public access blocked.
// Endpoint is optional for AWS S3; other S3-compatible services (such as Neon
// Object Storage) must support SHA-256 checksums, conditional PUT, HEAD
// checksums and conditional Range GET.
type StorageConfig struct {
	Bucket          string
	Region          string
	Endpoint        string
	AccessKeyID     string
	SecretAccessKey string
	SessionToken    string
}

// StorageConfigFromEnv reads dedicated private PDF storage settings from the
// environment.
//
// Resolution rules:
//   - Explicit PDF_STORAGE_* variables always take precedence.
//   - Neon S3 variables (AWS_ENDPOINT_URL_S3, AWS_REGION, AWS_ACCESS_KEY_ID,
//     AWS_SECRET_ACCESS_KEY, and optional AWS_SESSION_TOKEN) are used ONLY when
//     a private S3 endpoint is explicitly configured via PDF_STORAGE_ENDPOINT
//     or AWS_ENDPOINT_URL_S3. When using Neon S3 without PDF_STORAGE_BUCKET,
//     Bucket defaults to DefaultNeonPrivateBucket ("shelf-private-pdfs").
//   - Never infers credentials from DATABASE_URL, never reads or falls back to
//     public cover Blob variables, and never falls through to unrelated default
//     AWS credentials or profiles.
//   - Returns configured=false only when neither PDF_STORAGE_* nor an explicit
//     S3 endpoint (AWS_ENDPOINT_URL_S3) is set.
func StorageConfigFromEnv() (StorageConfig, bool) {
	pdfBucket := strings.TrimSpace(os.Getenv("PDF_STORAGE_BUCKET"))
	pdfRegion := strings.TrimSpace(os.Getenv("PDF_STORAGE_REGION"))
	pdfEndpoint := strings.TrimSpace(os.Getenv("PDF_STORAGE_ENDPOINT"))
	pdfAccessKey := strings.TrimSpace(os.Getenv("PDF_STORAGE_ACCESS_KEY_ID"))
	pdfSecretKey := strings.TrimSpace(os.Getenv("PDF_STORAGE_SECRET_ACCESS_KEY"))
	pdfSessionToken := strings.TrimSpace(os.Getenv("PDF_STORAGE_SESSION_TOKEN"))
	neonEndpoint := strings.TrimSpace(os.Getenv("AWS_ENDPOINT_URL_S3"))

	hasExplicitPDF := pdfBucket != "" || pdfRegion != "" || pdfEndpoint != "" ||
		pdfAccessKey != "" || pdfSecretKey != "" || pdfSessionToken != ""
	hasExplicitEndpoint := pdfEndpoint != "" || neonEndpoint != ""

	if !hasExplicitPDF && !hasExplicitEndpoint {
		return StorageConfig{}, false
	}

	cfg := StorageConfig{
		Bucket:          pdfBucket,
		Region:          pdfRegion,
		Endpoint:        pdfEndpoint,
		AccessKeyID:     pdfAccessKey,
		SecretAccessKey: pdfSecretKey,
		SessionToken:    pdfSessionToken,
	}

	if hasExplicitEndpoint {
		if cfg.Endpoint == "" {
			cfg.Endpoint = neonEndpoint
		}
		if cfg.Bucket == "" {
			cfg.Bucket = DefaultNeonPrivateBucket
		}
		if cfg.Region == "" {
			cfg.Region = strings.TrimSpace(os.Getenv("AWS_REGION"))
		}
		explicitStaticCreds := pdfAccessKey != "" || pdfSecretKey != ""
		if cfg.AccessKeyID == "" {
			cfg.AccessKeyID = strings.TrimSpace(os.Getenv("AWS_ACCESS_KEY_ID"))
		}
		if cfg.SecretAccessKey == "" {
			cfg.SecretAccessKey = strings.TrimSpace(os.Getenv("AWS_SECRET_ACCESS_KEY"))
		}
		if cfg.SessionToken == "" && !explicitStaticCreds {
			cfg.SessionToken = strings.TrimSpace(os.Getenv("AWS_SESSION_TOKEN"))
		}
	}

	return cfg, true
}

type Storage struct {
	client     *s3.Client
	presigner  *s3.PresignClient
	httpClient *http.Client
	bucket     string
	endpoint   string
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
	httpClient := &http.Client{
		Timeout: 20 * time.Second,
		CheckRedirect: func(*http.Request, []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}
	client := s3.NewFromConfig(aws.Config{
		Region:      config.Region,
		Credentials: credentials.NewStaticCredentialsProvider(config.AccessKeyID, config.SecretAccessKey, config.SessionToken),
		HTTPClient:  httpClient,
	}, func(o *s3.Options) {
		if config.Endpoint != "" {
			o.BaseEndpoint = aws.String(config.Endpoint)
			o.UsePathStyle = true
		}
	})
	return &Storage{
		client:     client,
		presigner:  s3.NewPresignClient(client),
		httpClient: httpClient,
		bucket:     config.Bucket,
		endpoint:   strings.TrimRight(config.Endpoint, "/"),
	}, nil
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
	if !validKey(key) || fileType(input.OriginalFilename) != fileType(key) {
		return SignedRequest{}, ErrInvalidObject
	}
	expiresAt := time.Now().UTC().Add(UploadLifetime)
	result, err := s.presigner.PresignPutObject(ctx, &s3.PutObjectInput{
		Bucket: aws.String(s.bucket), Key: aws.String(key),
		ContentType: aws.String(fileType(key)), ContentLength: aws.Int64(input.ByteSize),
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
	if !validKey(key) || fileType(input.OriginalFilename) != fileType(key) {
		return "", ErrInvalidObject
	}
	head, err := s.client.HeadObject(ctx, &s3.HeadObjectInput{
		Bucket: aws.String(s.bucket), Key: aws.String(key), ChecksumMode: types.ChecksumModeEnabled,
	})
	if err != nil {
		return "", err
	}
	if aws.ToInt64(head.ContentLength) != input.ByteSize || aws.ToString(head.ChecksumSHA256) != input.checksum() ||
		aws.ToString(head.ContentType) != fileType(key) || aws.ToString(head.ETag) == "" {
		return "", ErrInvalidObject
	}
	prefixRange := aws.String("bytes=0-4")
	if fileType(key) == epubMIME {
		prefixRange = nil
	}
	object, err := s.client.GetObject(ctx, &s3.GetObjectInput{
		Bucket: aws.String(s.bucket), Key: aws.String(key), Range: prefixRange, IfMatch: head.ETag,
	})
	if err != nil {
		return "", err
	}
	defer object.Body.Close()
	if prefixRange == nil {
		if err := validateEPUB(object.Body, input); err != nil {
			return "", err
		}
		return aws.ToString(head.ETag), nil
	}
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
		ResponseContentType: aws.String(fileType(key)), ResponseContentDisposition: aws.String("inline"),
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
