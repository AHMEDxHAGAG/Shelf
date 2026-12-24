package httpx

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"mime"
	"net/http"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgconn"
)

const MaxBodyBytes = 3 << 20

type requestIDKey struct{}

func RequestID(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		id := uuid.NewString()
		w.Header().Set("X-Request-ID", id)
		next.ServeHTTP(w, r.WithContext(context.WithValue(r.Context(), requestIDKey{}, id)))
	})
}

func RequestIDFromContext(ctx context.Context) string {
	id, _ := ctx.Value(requestIDKey{}).(string)
	return id
}

type Error struct {
	Status  int    `json:"-"`
	Code    string `json:"code"`
	Message string `json:"message"`
	Details any    `json:"details,omitempty"`
}

func (e *Error) Error() string { return e.Code }

var (
	Malformed       = &Error{Status: 400, Code: "malformed", Message: "The request could not be parsed."}
	Unauthenticated = &Error{Status: 401, Code: "unauthenticated", Message: "Authentication is required."}
	Forbidden       = &Error{Status: 403, Code: "forbidden", Message: "You do not have permission to perform this action."}
	Unavailable     = &Error{Status: 404, Code: "unavailable", Message: "The resource is unavailable."}
	TooLarge        = &Error{Status: 413, Code: "too_large", Message: "The request exceeds 3 MiB."}
	Unsupported     = &Error{Status: 415, Code: "unsupported_media", Message: "Use application/json."}
	Internal        = &Error{Status: 500, Code: "internal_error", Message: "An internal error occurred."}
	ProviderFailure = &Error{Status: 502, Code: "provider_failure", Message: "The authentication provider failed to respond."}
	Temporary       = &Error{Status: 503, Code: "temporarily_unavailable", Message: "The service is temporarily unavailable."}
)

func Invalid(fields ...string) *Error {
	return &Error{Status: 422, Code: "invalid_input", Message: "Some input fields are invalid.", Details: struct {
		Fields []string `json:"fields"`
	}{fields}}
}

func Version(version int64) string { return strconv.FormatInt(version, 10) }

func ParseVersion(version string, allowZero bool) (int64, bool) {
	value, err := strconv.ParseInt(version, 10, 64)
	return value, err == nil && Version(value) == version && (value > 0 || allowZero && value == 0)
}

func Stale(current int64) *Error {
	return &Error{Status: 409, Code: "stale_version", Message: "The resource changed since it was read.", Details: struct {
		Current string `json:"current_version"`
	}{Version(current)}}
}

func WriteError(w http.ResponseWriter, r *http.Request, err error) {
	var apiErr *Error
	if !errors.As(err, &apiErr) {
		apiErr = Internal
		var pgErr *pgconn.PgError
		if errors.Is(err, context.DeadlineExceeded) || (errors.As(err, &pgErr) && pgErr.Code == "57014") {
			apiErr = Temporary
		}
	}
	id, ok := r.Context().Value(requestIDKey{}).(string)
	if !ok {
		id = uuid.NewString()
		w.Header().Set("X-Request-ID", id)
	}
	if apiErr.Status == http.StatusInternalServerError {
		slog.ErrorContext(r.Context(), "unexpected server error",
			"request_id", id,
			"method", r.Method,
			"path", r.URL.Path,
			"status", apiErr.Status,
			"code", apiErr.Code,
			"err", err,
		)
	}
	if apiErr.Status == http.StatusUnauthorized && strings.HasPrefix(r.URL.Path, "/api/v1/") {
		w.Header().Set("WWW-Authenticate", "Bearer")
	}
	w.Header().Set("Cache-Control", "no-store")
	JSON(w, apiErr.Status, struct {
		Error struct {
			*Error
			RequestID string `json:"request_id"`
		} `json:"error"`
	}{Error: struct {
		*Error
		RequestID string `json:"request_id"`
	}{apiErr, id}})
}

func JSON(w http.ResponseWriter, status int, data any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(data)
}

func DecodeJSON(w http.ResponseWriter, r *http.Request, dst any) error {
	return DecodeJSONLimit(w, r, dst, MaxBodyBytes)
}

func tooLargeError(limit int64) *Error {
	if limit == MaxBodyBytes {
		return TooLarge
	}
	var message string
	switch {
	case limit >= 1<<20 && limit%(1<<20) == 0:
		message = fmt.Sprintf("The request exceeds %d MiB.", limit/(1<<20))
	case limit >= 1<<10 && limit%(1<<10) == 0:
		message = fmt.Sprintf("The request exceeds %d KiB.", limit/(1<<10))
	default:
		message = fmt.Sprintf("The request exceeds %d bytes.", limit)
	}
	return &Error{Status: http.StatusRequestEntityTooLarge, Code: "too_large", Message: message}
}

func DecodeJSONLimit(w http.ResponseWriter, r *http.Request, dst any, limit int64) error {
	mediaType, _, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if err != nil || mediaType != "application/json" {
		return Unsupported
	}
	if r.ContentLength > limit {
		return tooLargeError(limit)
	}
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, limit))
	var limitErr *http.MaxBytesError
	if errors.As(err, &limitErr) {
		return tooLargeError(limit)
	}
	body = bytes.TrimSpace(body)
	if err != nil || len(body) == 0 || body[0] != '{' || !utf8.Valid(body) {
		return Malformed
	}
	decoder := json.NewDecoder(bytes.NewReader(body))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(dst); err != nil || decoder.Decode(new(any)) != io.EOF {
		return Malformed
	}
	return nil
}

func ValidText(value string, maxRunes int) bool {
	return utf8.ValidString(value) && strings.TrimSpace(value) != "" && !strings.ContainsRune(value, 0) && utf8.RuneCountInString(value) <= maxRunes
}

func ParseUUID(value string) (uuid.UUID, bool) {
	if len(value) != 36 {
		return uuid.Nil, false
	}
	id, err := uuid.Parse(value)
	return id, err == nil
}

func PathUUID(r *http.Request, key string) (uuid.UUID, error) {
	id, ok := ParseUUID(r.PathValue(key))
	if !ok {
		return uuid.Nil, Malformed
	}
	return id, nil
}
