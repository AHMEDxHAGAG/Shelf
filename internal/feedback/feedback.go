package feedback

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"strings"
	"sync"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/AHMEDxHAGAG/Shelf/internal/auth"
	"github.com/AHMEDxHAGAG/Shelf/internal/db"
	"github.com/AHMEDxHAGAG/Shelf/internal/httpx"
	"github.com/AHMEDxHAGAG/Shelf/internal/policy"
	"github.com/jackc/pgx/v5"
)

const (
	DefaultEndpoint      = "https://api.linear.app/graphql"
	MaxBodyBytes         = 16 << 10
	MaxTitleRunes        = 120
	MinTitleRunes        = 3
	MaxDescriptionRunes  = 4000
	MinDescriptionRunes  = 10
	maxUpstreamBodyBytes = 1 << 20
	labelCacheTTL        = 30 * time.Minute
	requestTimeout       = 10 * time.Second
)

var (
	viewportPattern = regexp.MustCompile(`^[0-9]{2,5}x[0-9]{2,5}$`)
	viewPattern     = regexp.MustCompile(`^/[A-Za-z0-9/_-]{0,119}$`)

	errUnconfigured = &httpx.Error{
		Status:  http.StatusServiceUnavailable,
		Code:    "temporarily_unavailable",
		Message: "Feedback submission is not configured on this server yet.",
	}
	errUpstream = &httpx.Error{
		Status:  http.StatusBadGateway,
		Code:    "provider_failure",
		Message: "Could not deliver feedback right now. Please try again shortly.",
	}
)

// Category identifies the type of feedback submitted by a reader.
type Category string

const (
	CategoryBug     Category = "bug"
	CategoryFeature Category = "feature"
	CategoryUX      Category = "ux"
)

func (c Category) valid() bool {
	return c == CategoryBug || c == CategoryFeature || c == CategoryUX
}

func (c Category) labelName() string {
	switch c {
	case CategoryBug:
		return "Bug"
	case CategoryFeature:
		return "Feature"
	default:
		return "Improvement"
	}
}

func (c Category) displayName() string {
	switch c {
	case CategoryBug:
		return "Bug report"
	case CategoryFeature:
		return "Feature suggestion"
	default:
		return "UX / General feedback"
	}
}

// Config configures the server-side Linear GraphQL integration.
type Config struct {
	APIKey             string
	TeamID             string
	StateID            string
	LabelBugID         string
	LabelFeatureID     string
	LabelImprovementID string
	Endpoint           string
	HTTPClient         *http.Client
	RateLimit          httpx.RateLimitRule
	RateLimiter        *httpx.RateLimiter
}

// ConfigFromEnv loads Linear feedback configuration from environment variables.
// Unset credentials do not crash startup; requests return 503 feedback_unconfigured.
func ConfigFromEnv() Config {
	return Config{
		APIKey:             strings.TrimSpace(os.Getenv("LINEAR_API_KEY")),
		TeamID:             strings.TrimSpace(os.Getenv("LINEAR_TEAM_ID")),
		StateID:            strings.TrimSpace(os.Getenv("LINEAR_FEEDBACK_STATE_ID")),
		LabelBugID:         strings.TrimSpace(os.Getenv("LINEAR_LABEL_BUG_ID")),
		LabelFeatureID:     strings.TrimSpace(os.Getenv("LINEAR_LABEL_FEATURE_ID")),
		LabelImprovementID: strings.TrimSpace(os.Getenv("LINEAR_LABEL_IMPROVEMENT_ID")),
		Endpoint:           DefaultEndpoint,
		RateLimit: httpx.RateLimitRule{
			Name:   "feedback_user",
			Limit:  5,
			Window: 10 * time.Minute,
		},
	}
}

func (c Config) configured() bool {
	return c.APIKey != "" && c.TeamID != ""
}

func (c Config) explicitLabelID(cat Category) string {
	switch cat {
	case CategoryBug:
		return c.LabelBugID
	case CategoryFeature:
		return c.LabelFeatureID
	default:
		return c.LabelImprovementID
	}
}

// Diagnostics holds strictly non-sensitive, opt-in client metadata.
type Diagnostics struct {
	Viewport   string `json:"viewport,omitempty"`
	CameraMode string `json:"camera_mode,omitempty"`
	Graphics   string `json:"graphics,omitempty"`
	View       string `json:"view,omitempty"`
}

// Request is the JSON payload accepted by POST /api/v1/feedback.
type Request struct {
	Category           string       `json:"category"`
	Title              string       `json:"title"`
	Description        string       `json:"description"`
	IncludeDiagnostics bool         `json:"include_diagnostics"`
	Diagnostics        *Diagnostics `json:"diagnostics,omitempty"`
}

// Response is returned when a feedback issue is created in Linear.
type Response struct {
	ID         string `json:"id"`
	Identifier string `json:"identifier"`
	URL        string `json:"url"`
	Category   string `json:"category"`
}

// ProfileInfo carries non-sensitive submitter attribution for the Linear issue body.
type ProfileInfo struct {
	UserID      string
	DisplayName string
	Handle      string
}

// ProfileLookup resolves display attribution for an authenticated Shelf user.
type ProfileLookup func(ctx context.Context, userID string) (ProfileInfo, error)

// Service handles authenticated feedback submissions and Linear GraphQL calls.
type Service struct {
	cfg           Config
	client        *http.Client
	lookupProfile ProfileLookup
	limiter       *httpx.RateLimiter
	now           func() time.Time

	mu           sync.Mutex
	labelCache   map[string]string
	labelCacheAt time.Time
}

// New creates a feedback Service backed by optional Postgres profile attribution.
func New(database *db.DB, cfg Config) *Service {
	if strings.TrimSpace(cfg.Endpoint) == "" {
		cfg.Endpoint = DefaultEndpoint
	}
	httpClient := cfg.HTTPClient
	if httpClient == nil {
		httpClient = &http.Client{Timeout: requestTimeout}
	}
	limiter := cfg.RateLimiter
	if limiter == nil && cfg.RateLimit.Limit > 0 && cfg.RateLimit.Window > 0 {
		limiter = httpx.NewRateLimiter()
	}
	var lookup ProfileLookup
	if database != nil && database.Pool != nil {
		lookup = func(ctx context.Context, userID string) (ProfileInfo, error) {
			info := ProfileInfo{UserID: userID}
			err := database.Snapshot(ctx, func(ctx context.Context, tx pgx.Tx) error {
				var displayName string
				var handle *string
				if err := tx.QueryRow(ctx, `
					SELECT COALESCE(NULLIF(BTRIM(custom_display_name), ''), display_name), handle
					FROM shelf.profiles
					WHERE id = $1`, userID).Scan(&displayName, &handle); err != nil {
					if errors.Is(err, pgx.ErrNoRows) {
						return nil
					}
					return err
				}
				info.DisplayName = displayName
				if handle != nil {
					info.Handle = *handle
				}
				return nil
			})
			return info, err
		}
	}
	return NewWithLookup(cfg, httpClient, limiter, lookup)
}

// NewWithLookup constructs a Service with injected HTTP client, rate limiter, and profile lookup.
func NewWithLookup(cfg Config, httpClient *http.Client, limiter *httpx.RateLimiter, lookup ProfileLookup) *Service {
	if strings.TrimSpace(cfg.Endpoint) == "" {
		cfg.Endpoint = DefaultEndpoint
	}
	if httpClient == nil {
		httpClient = &http.Client{Timeout: requestTimeout}
	}
	return &Service{
		cfg:           cfg,
		client:        httpClient,
		lookupProfile: lookup,
		limiter:       limiter,
		now:           time.Now,
		labelCache:    make(map[string]string),
	}
}

// Register wires POST /api/v1/feedback onto the protected router.
func Register(mux policy.Registrar, svc *Service) {
	mux.HandleFunc("POST /api/v1/feedback", svc.HandleCreate)
}

// HandleCreate validates, rate-limits, and forwards an authenticated feedback submission to Linear.
func (s *Service) HandleCreate(w http.ResponseWriter, r *http.Request) {
	userID := strings.TrimSpace(auth.Subject(r.Context()))
	if userID == "" {
		httpx.WriteError(w, r, httpx.Unauthenticated)
		return
	}

	var req Request
	if err := httpx.DecodeJSONLimit(w, r, &req, MaxBodyBytes); err != nil {
		httpx.WriteError(w, r, err)
		return
	}

	cat, title, desc, diag, invalidFields := validateRequest(req)
	if len(invalidFields) > 0 {
		httpx.WriteError(w, r, httpx.Invalid(invalidFields...))
		return
	}

	if !s.cfg.configured() {
		httpx.WriteError(w, r, errUnconfigured)
		return
	}

	if s.limiter != nil && s.cfg.RateLimit.Limit > 0 && s.cfg.RateLimit.Window > 0 {
		if allowed, retryAfter := s.limiter.Allow(s.cfg.RateLimit, userID); !allowed {
			httpx.WriteRateLimited(w, r, retryAfter)
			return
		}
	}

	profile := ProfileInfo{UserID: userID}
	if s.lookupProfile != nil {
		lookedUp, err := s.lookupProfile(r.Context(), userID)
		if err != nil {
			slog.WarnContext(r.Context(), "feedback profile lookup failed",
				"request_id", httpx.RequestIDFromContext(r.Context()),
				"err", err,
			)
		} else {
			if lookedUp.UserID == "" {
				lookedUp.UserID = userID
			}
			profile = lookedUp
		}
	}

	labelID := s.resolveLabelID(r.Context(), cat)
	body := buildIssueMarkdown(cat, desc, profile, req.IncludeDiagnostics, diag)
	created, err := s.createLinearIssue(r.Context(), title, body, labelID)
	if err != nil {
		slog.ErrorContext(r.Context(), "linear feedback creation failed",
			"request_id", httpx.RequestIDFromContext(r.Context()),
			"category", string(cat),
			"err", err,
		)
		httpx.WriteError(w, r, errUpstream)
		return
	}

	httpx.JSON(w, http.StatusCreated, Response{
		ID:         created.ID,
		Identifier: created.Identifier,
		URL:        created.URL,
		Category:   string(cat),
	})
}

func validateRequest(req Request) (Category, string, string, *Diagnostics, []string) {
	var fields []string

	cat := Category(strings.TrimSpace(strings.ToLower(req.Category)))
	if !cat.valid() {
		fields = append(fields, "category")
	}

	title := sanitizeSingleLine(req.Title)
	titleRunes := utf8.RuneCountInString(title)
	if !utf8.ValidString(title) || titleRunes < MinTitleRunes || titleRunes > MaxTitleRunes {
		fields = append(fields, "title")
	}

	desc := sanitizeMultiline(req.Description)
	descRunes := utf8.RuneCountInString(desc)
	if !utf8.ValidString(desc) || descRunes < MinDescriptionRunes || descRunes > MaxDescriptionRunes {
		fields = append(fields, "description")
	}

	var diag *Diagnostics
	if req.IncludeDiagnostics && req.Diagnostics != nil {
		cleaned, bad := sanitizeDiagnostics(req.Diagnostics)
		fields = append(fields, bad...)
		diag = cleaned
	}

	return cat, title, desc, diag, fields
}

func sanitizeSingleLine(raw string) string {
	var b strings.Builder
	b.Grow(len(raw))
	for _, r := range raw {
		if r == '\r' || r == '\n' || r == '\t' {
			b.WriteByte(' ')
			continue
		}
		if unicode.IsControl(r) {
			continue
		}
		b.WriteRune(r)
	}
	return strings.Join(strings.Fields(b.String()), " ")
}

func sanitizeMultiline(raw string) string {
	normalized := strings.ReplaceAll(strings.ReplaceAll(raw, "\r\n", "\n"), "\r", "\n")
	var b strings.Builder
	b.Grow(len(normalized))
	for _, r := range normalized {
		if r == '\n' || r == '\t' {
			b.WriteRune(r)
			continue
		}
		if unicode.IsControl(r) {
			continue
		}
		b.WriteRune(r)
	}
	return strings.TrimSpace(b.String())
}

func sanitizeDiagnostics(in *Diagnostics) (*Diagnostics, []string) {
	var bad []string
	out := &Diagnostics{}

	if v := strings.TrimSpace(in.Viewport); v != "" {
		if !viewportPattern.MatchString(v) {
			bad = append(bad, "diagnostics.viewport")
		} else {
			out.Viewport = v
		}
	}

	if v := strings.TrimSpace(strings.ToLower(in.CameraMode)); v != "" {
		if v != "first-person" && v != "third-person" {
			bad = append(bad, "diagnostics.camera_mode")
		} else {
			out.CameraMode = v
		}
	}

	if v := strings.TrimSpace(strings.ToLower(in.Graphics)); v != "" {
		if v != "high" && v != "standard" && v != "low" && v != "medium" {
			bad = append(bad, "diagnostics.graphics")
		} else {
			out.Graphics = v
		}
	}

	if v := strings.TrimSpace(in.View); v != "" {
		if !viewPattern.MatchString(v) || strings.Contains(v, "..") {
			bad = append(bad, "diagnostics.view")
		} else {
			out.View = v
		}
	}

	return out, bad
}

func buildIssueMarkdown(cat Category, desc string, profile ProfileInfo, includeDiag bool, diag *Diagnostics) string {
	var b strings.Builder
	b.WriteString("## Feedback\n\n")
	b.WriteString(desc)
	b.WriteString("\n\n---\n\n")
	b.WriteString("## Submitter\n\n")
	b.WriteString("- **Type:** ")
	b.WriteString(cat.displayName())
	b.WriteByte('\n')

	displayName := sanitizeSingleLine(profile.DisplayName)
	if displayName != "" {
		b.WriteString("- **Display name:** ")
		b.WriteString(escapeInline(displayName))
		b.WriteByte('\n')
	}
	handle := sanitizeSingleLine(profile.Handle)
	if handle != "" {
		b.WriteString("- **Handle:** @")
		b.WriteString(escapeInline(strings.TrimPrefix(handle, "@")))
		b.WriteByte('\n')
	}
	b.WriteString("- **User ID:** `")
	b.WriteString(strings.ReplaceAll(sanitizeSingleLine(profile.UserID), "`", ""))
	b.WriteString("`\n")

	if includeDiag && diag != nil && (diag.Viewport != "" || diag.CameraMode != "" || diag.Graphics != "" || diag.View != "") {
		b.WriteString("\n## Client Diagnostics (Opt-In)\n\n")
		if diag.Viewport != "" {
			fmt.Fprintf(&b, "- **Viewport:** `%s`\n", diag.Viewport)
		}
		if diag.CameraMode != "" {
			fmt.Fprintf(&b, "- **Camera mode:** `%s`\n", diag.CameraMode)
		}
		if diag.Graphics != "" {
			fmt.Fprintf(&b, "- **Graphics:** `%s`\n", diag.Graphics)
		}
		if diag.View != "" {
			fmt.Fprintf(&b, "- **View:** `%s`\n", diag.View)
		}
	}
	return b.String()
}

func escapeInline(s string) string {
	return strings.NewReplacer("`", "'", "*", "", "_", "", "[", "(", "]", ")", "<", "", ">", "").Replace(s)
}

type graphQLRequest struct {
	Query     string         `json:"query"`
	Variables map[string]any `json:"variables,omitempty"`
}

type graphQLError struct {
	Message string `json:"message"`
}

type createdLinearIssue struct {
	ID         string `json:"id"`
	Identifier string `json:"identifier"`
	URL        string `json:"url"`
}

func (s *Service) doGraphQL(ctx context.Context, query string, variables map[string]any, dst any) error {
	payload, err := json.Marshal(graphQLRequest{Query: query, Variables: variables})
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, s.cfg.Endpoint, bytes.NewReader(payload))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json")
	// Linear personal API keys are sent directly in the Authorization header.
	req.Header.Set("Authorization", s.cfg.APIKey)

	resp, err := s.client.Do(req)
	if err != nil {
		return fmt.Errorf("linear request failed: %w", err)
	}
	defer resp.Body.Close()

	body, err := io.ReadAll(io.LimitReader(resp.Body, maxUpstreamBodyBytes+1))
	if err != nil {
		return fmt.Errorf("linear response read failed: %w", err)
	}
	if len(body) > maxUpstreamBodyBytes {
		return errors.New("linear response exceeded size limit")
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return fmt.Errorf("linear returned status %d", resp.StatusCode)
	}

	var envelope struct {
		Data   json.RawMessage `json:"data"`
		Errors []graphQLError  `json:"errors"`
	}
	if err := json.Unmarshal(body, &envelope); err != nil {
		return fmt.Errorf("linear returned invalid JSON: %w", err)
	}
	if len(envelope.Errors) > 0 {
		return fmt.Errorf("linear graphql error: %s", sanitizeSingleLine(envelope.Errors[0].Message))
	}
	if len(envelope.Data) == 0 {
		return errors.New("linear response missing data")
	}
	return json.Unmarshal(envelope.Data, dst)
}

func (s *Service) resolveLabelID(ctx context.Context, cat Category) string {
	if explicit := s.cfg.explicitLabelID(cat); explicit != "" {
		return explicit
	}
	target := strings.ToLower(cat.labelName())

	s.mu.Lock()
	if !s.labelCacheAt.IsZero() && s.now().Sub(s.labelCacheAt) < labelCacheTTL {
		id := s.labelCache[target]
		s.mu.Unlock()
		return id
	}
	s.mu.Unlock()

	const query = `query TeamLabels($teamId: String!) {
		team(id: $teamId) {
			labels(first: 100) {
				nodes { id name }
			}
		}
	}`
	var data struct {
		Team struct {
			Labels struct {
				Nodes []struct {
					ID   string `json:"id"`
					Name string `json:"name"`
				} `json:"nodes"`
			} `json:"labels"`
		} `json:"team"`
	}
	if err := s.doGraphQL(ctx, query, map[string]any{"teamId": s.cfg.TeamID}, &data); err != nil {
		slog.WarnContext(ctx, "linear label lookup failed; submitting without label", "err", err)
		return ""
	}

	fresh := make(map[string]string, len(data.Team.Labels.Nodes))
	for _, node := range data.Team.Labels.Nodes {
		name := strings.ToLower(strings.TrimSpace(node.Name))
		id := strings.TrimSpace(node.ID)
		if name != "" && id != "" {
			fresh[name] = id
		}
	}

	s.mu.Lock()
	s.labelCache = fresh
	s.labelCacheAt = s.now()
	s.mu.Unlock()

	return fresh[target]
}

func (s *Service) createLinearIssue(ctx context.Context, title, description, labelID string) (createdLinearIssue, error) {
	input := map[string]any{
		"teamId":      s.cfg.TeamID,
		"title":       title,
		"description": description,
	}
	if s.cfg.StateID != "" {
		input["stateId"] = s.cfg.StateID
	}
	if labelID != "" {
		input["labelIds"] = []string{labelID}
	}

	const mutation = `mutation CreateFeedbackIssue($input: IssueCreateInput!) {
		issueCreate(input: $input) {
			success
			issue {
				id
				identifier
				url
			}
		}
	}`
	var data struct {
		IssueCreate struct {
			Success bool               `json:"success"`
			Issue   createdLinearIssue `json:"issue"`
		} `json:"issueCreate"`
	}
	if err := s.doGraphQL(ctx, mutation, map[string]any{"input": input}, &data); err != nil {
		return createdLinearIssue{}, err
	}
	if !data.IssueCreate.Success || data.IssueCreate.Issue.Identifier == "" {
		return createdLinearIssue{}, errors.New("linear did not confirm issue creation")
	}
	parsedURL, err := url.Parse(data.IssueCreate.Issue.URL)
	if err != nil || parsedURL.Scheme != "https" || parsedURL.Host == "" {
		return createdLinearIssue{}, errors.New("linear returned an invalid issue URL")
	}
	return data.IssueCreate.Issue, nil
}
