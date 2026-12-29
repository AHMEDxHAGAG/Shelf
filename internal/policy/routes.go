package policy

import (
	"context"
	"net/http"
	"strings"

	"github.com/AHMEDxHAGAG/Shelf/internal/db"
	"github.com/AHMEDxHAGAG/Shelf/internal/httpx"
	"github.com/google/uuid"
)

const (
	space   = "/api/v1/spaces/{spaceId}"
	book    = space + "/books/{bookId}"
	edition = book + "/editions/{editionId}"
)

type routeRule struct {
	wire string
	gate Capability
}

// routeRules mirrors x-shelf-permission. Session verification, token validation,
// and creator checks are performed by their owning handlers.
var routeRules = map[string]routeRule{
	"GET /api/v1/discover":                       {"public", NoMembership},
	"GET /api/v1/discover/{slug}":                {"public", NoMembership},
	"GET /api/v1/public/library/stream/{bookId}": {"public", NoMembership},
	"GET /api/v1/public/library/cover/{bookId}":  {"public", NoMembership},
	"POST /api/v1/spaces/{spaceId}/join":       {"U", NoMembership},
	"PATCH /api/v1/spaces/{spaceId}/community": {"O", Manage},
	"POST /api/v1/spaces/{spaceId}/moderate":   {"O", Manage},
	"GET /api/v1/spaces/{spaceId}/moderation":  {"O", Manage},
	"POST /api/v1/spaces/{spaceId}/report":     {"M", Membership},
	"POST /api/v1/spaces/{spaceId}/open-books": {"A", AddBooks},

	"GET " + space + "/drive/transfer":                               {"M", Membership},
	"POST " + space + "/drive/transfer":                              {"M", Membership},
	"GET " + space + "/drive":                                        {"O", Manage},
	"POST " + space + "/drive/connect":                               {"O", Manage},
	"POST " + space + "/drive/copy":                                  {"O", Manage},
	"POST " + space + "/drive/verify":                                {"O", Manage},
	"POST " + space + "/drive/read":                                  {"M", Membership},
	"GET /api/v1/health":                                             {"public", NoMembership},
	"GET /api/v1/ready":                                              {"public", NoMembership},
	"GET /api/v1/me":                                                 {"U", NoMembership},
	"DELETE /api/v1/me":                                              {"U", NoMembership},
	"POST /api/v1/me/sync":                                           {"U + matching session", NoMembership},
	"POST /api/v1/feedback":                                          {"U", NoMembership},
	"GET /api/v1/me/portfolio":                                       {"U", NoMembership},
	"PATCH /api/v1/me/portfolio":                                     {"U", NoMembership},
	"GET /api/v1/me/reading-goals":                                   {"U", NoMembership},
	"PUT /api/v1/me/reading-goals/{year}":                            {"U", NoMembership},
	"DELETE /api/v1/me/reading-goals/{year}":                         {"U", NoMembership},
	"POST /api/v1/me/reading-runs":                                   {"U", NoMembership},
	"PATCH /api/v1/me/reading-runs/{runId}":                          {"U", NoMembership},
	"DELETE /api/v1/me/reading-runs/{runId}":                         {"U", NoMembership},
	"GET /api/v1/study/active":                                       {"U", NoMembership},
	"GET /api/v1/study/sessions":                                     {"U", NoMembership},
	"POST /api/v1/study/sessions":                                    {"U", NoMembership},
	"POST /api/v1/study/sessions/{id}/pause":                         {"U", NoMembership},
	"POST /api/v1/study/sessions/{id}/resume":                        {"U", NoMembership},
	"POST /api/v1/study/sessions/{id}/finish":                        {"U", NoMembership},
	"DELETE /api/v1/study/sessions/{id}":                             {"U", NoMembership},
	"PATCH /api/v1/study/privacy":                                    {"U", NoMembership},
	"GET /api/v1/portfolios/{handle}":                                {"public", NoMembership},
	"GET /api/v1/portfolios/{handle}/recap.png":                      {"public", NoMembership},
	"GET /api/v1/portfolios/{handle}/preview":                        {"public", NoMembership},
	"GET /api/v1/avatars/{avatarId}":                                 {"public", NoMembership},
	"GET /api/v1/spaces":                                             {"U", NoMembership},
	"POST /api/v1/spaces":                                            {"U", NoMembership},
	"GET " + space:                                                   {"M", Membership},
	"GET " + space + "/activity":                                     {"M", Membership},
	"GET " + space + "/study-leaderboard":                            {"M", Membership},
	"GET " + space + "/study-room":                                   {"M", Membership},
	"POST " + space + "/study-room/sprint":                           {"M", Membership},
	"POST " + space + "/study-room/sessions":                         {"E | O", OwnerOrEdit},
	"PUT " + space + "/study-room/sessions/{id}":                     {"E | O", OwnerOrEdit},
	"DELETE " + space + "/study-room/sessions/{id}":                  {"E | O", OwnerOrEdit},
	"PUT " + space + "/study-room/sessions/{id}/rsvp":                {"M", Membership},
	"PATCH " + space:                                                 {"O", Manage},
	"DELETE " + space:                                                {"O", Manage},
	"POST " + space + "/transfer-ownership":                          {"O", Manage},
	"GET " + space + "/members":                                      {"M", Membership},
	"PATCH " + space + "/members/{userId}":                           {"O", Manage},
	"DELETE " + space + "/members/{userId}":                          {"O", Manage},
	"POST " + space + "/leave":                                       {"M", Membership},
	"GET " + space + "/presence":                                     {"M", Membership},
	"PUT " + space + "/presence/{sessionId}":                         {"M", Membership},
	"DELETE " + space + "/presence/{sessionId}":                      {"M", Membership},
	"GET " + space + "/whiteboard":                                   {"M", Membership},
	"PATCH " + space + "/whiteboard":                                 {"M", Membership},
	"DELETE " + space + "/whiteboard":                                {"E | O", OwnerOrEdit},
	"GET " + space + "/invites":                                      {"I (own) | O", InviteOrManage},
	"POST " + space + "/invites":                                     {"I", Invite},
	"DELETE " + space + "/invites/{inviteId}":                        {"(I & creator) | O", InviteOrManage},
	"POST /api/v1/invites/preview":                                   {"public", NoMembership},
	"POST /api/v1/invites/accept":                                    {"U + valid token", NoMembership},
	"GET " + space + "/search":                                       {"A|E", AddOrEdit},
	"GET " + space + "/providers/{provider}/{providerId}":            {"A|E", AddOrEdit},
	"GET " + space + "/chapters/suggest":                             {"A|E", AddOrEdit},
	"POST " + space + "/covers/upload":                               {"A|E", AddOrEdit},
	"POST " + space + "/covers/copy":                                 {"A|E", AddOrEdit},
	"DELETE " + space + "/covers/{coverId}":                          {"A|E", AddOrEdit},
	"GET " + space + "/shelf":                                        {"M", Membership},
	"GET " + space + "/shelf/labels":                                 {"M", Membership},
	"PUT " + space + "/shelf/labels":                                 {"E", EditBooks},
	"PUT " + space + "/shelf":                                        {"E", EditBooks},
	"GET " + space + "/export":                                       {"E | O", OwnerOrEdit},
	"GET " + space + "/books":                                        {"M", Membership},
	"POST " + space + "/books":                                       {"A", AddBooks},
	"POST " + space + "/books/import":                                {"A", AddBooks},
	"GET " + book:                                                    {"M", Membership},
	"PATCH " + book:                                                  {"E", EditBooks},
	"POST " + book + "/delete":                                       {"E | D | O", EditOrDelete},
	"POST " + book + "/purge":                                        {"E | D | O", EditOrDelete},
	"GET " + space + "/trash":                                        {"E | D | O", EditOrDelete},
	"DELETE " + space + "/trash":                                     {"E | D | O", EditOrDelete},
	"DELETE " + space + "/trash/{bookId}":                            {"E | D | O", EditOrDelete},
	"POST " + book + "/restore":                                      {"E | D | O", EditOrDelete},
	"POST " + book + "/editions":                                     {"A|E", AddOrEdit},
	"GET " + edition:                                                 {"M", Membership},
	"PATCH " + edition:                                               {"E", EditBooks},
	"DELETE " + edition:                                              {"E", EditBooks},
	"PUT " + edition + "/chapters":                                   {"E", EditBooks},
	"POST " + edition + "/chapters":                                  {"E", EditBooks},
	"PATCH " + edition + "/chapters/{chapterId}":                     {"E", EditBooks},
	"DELETE " + edition + "/chapters/{chapterId}":                    {"E", EditBooks},
	"GET " + book + "/whiteboard":                                    {"M", Membership},
	"PATCH " + book + "/whiteboard":                                  {"M", Membership},
	"GET " + book + "/progress":                                      {"M", Membership},
	"PUT " + book + "/progress/me":                                   {"T", TrackProgress},
	"DELETE " + book + "/progress/me":                                {"T", TrackProgress},
	"GET " + book + "/reviews":                                       {"M", Membership},
	"PUT " + book + "/reviews/me":                                    {"M", Membership},
	"DELETE " + book + "/reviews/me":                                 {"M", Membership},
	"GET " + book + "/discussions":                                   {"M", Membership},
	"POST " + edition + "/chapters/{chapterId}/comments":             {"M", Membership},
	"DELETE " + book + "/comments/{commentId}":                       {"M", Membership},
	"PUT " + book + "/comments/{commentId}/reactions":                {"M", Membership},
	"POST " + book + "/notes":                                        {"M", Membership},
	"PATCH " + book + "/notes/{noteId}":                              {"M", Membership},
	"DELETE " + book + "/notes/{noteId}":                             {"M", Membership},
	"PUT " + edition + "/chapters/{chapterId}/check":                 {"T", TrackProgress},
	"PUT " + edition + "/progress/position":                          {"T", TrackProgress},
	"GET " + space + "/collections":                                  {"M", Membership},
	"POST " + space + "/collections":                                 {"E", EditBooks},
	"PATCH " + space + "/collections/{collectionId}":                 {"E", EditBooks},
	"DELETE " + space + "/collections/{collectionId}":                {"E", EditBooks},
	"PUT " + space + "/collections/{collectionId}/books/{bookId}":    {"E", EditBooks},
	"DELETE " + space + "/collections/{collectionId}/books/{bookId}": {"E", EditBooks},
	"GET " + edition + "/pdf":                                        {"M", Membership},
	"POST " + edition + "/pdf/upload-intent":                         {"A|E", AddOrEdit},
	"POST " + edition + "/pdf/complete":                              {"A|E", AddOrEdit},
	"GET " + edition + "/pdf/content":                                {"M", Membership},
	"DELETE " + edition + "/pdf":                                     {"(M & uploader) | E | D | O", Membership},
	"GET " + edition + "/pdf/annotations":                            {"M", Membership},
	"PUT " + edition + "/pdf/position":                               {"M", Membership},
	"PUT " + edition + "/pdf/annotations":                            {"M", Membership},
	"POST /api/auth/sign-in/social":                                  {"public", NoMembership},
	"GET /api/auth/get-session":                                      {"public", NoMembership},
	"GET /api/auth/token":                                            {"session", NoMembership},
	"POST /api/auth/sign-out":                                        {"session", NoMembership},
	"GET /api/v1/admin/stats":                                        {"S", PlatformAdminCap},
	"GET /api/v1/admin/users":                                        {"S", PlatformAdminCap},
	"GET /api/v1/admin/users/{userId}":                               {"S", PlatformAdminCap},
	"POST /api/v1/admin/users/{userId}/revoke-sessions":              {"S", PlatformAdminCap},
	"POST /api/v1/admin/users/{userId}/suspend":                      {"S", PlatformAdminCap},
	"POST /api/v1/admin/users/{userId}/unsuspend":                    {"S", PlatformAdminCap},
	"PUT /api/v1/admin/users/{userId}/platform-admin":                {"S", PlatformAdminCap},
	"GET /api/v1/admin/spaces":                                       {"S", PlatformAdminCap},
	"GET /api/v1/admin/spaces/{spaceId}":                             {"S", PlatformAdminCap},
	"PATCH /api/v1/admin/spaces/{spaceId}":                           {"S", PlatformAdminCap},
	"DELETE /api/v1/admin/spaces/{spaceId}":                          {"S", PlatformAdminCap},
	"GET /api/v1/admin/books":                                        {"S", PlatformAdminCap},
	"DELETE /api/v1/admin/books/{bookId}":                            {"S", PlatformAdminCap},
	"GET /api/v1/admin/storage/orphans":                              {"S", PlatformAdminCap},
	"POST /api/v1/admin/storage/cleanup":                             {"S", PlatformAdminCap},
	"GET /api/v1/admin/toc/summary":                                  {"S", PlatformAdminCap},
	"GET /api/v1/admin/audit-log":                                    {"S", PlatformAdminCap},
	"GET /api/v1/admin/settings":                                     {"S", PlatformAdminCap},
	"PATCH /api/v1/admin/settings":                                   {"S", PlatformAdminCap},
}

func Permission(pattern string) string { return routeRules[pattern].wire }

func RequireRoute(ctx context.Context, q db.Queryer, spaceID uuid.UUID, sub string, req *http.Request) (Member, error) {
	rule, ok := routeRules[req.Pattern]
	if !ok || rule.gate == NoMembership {
		return Member{}, httpx.Forbidden
	}
	return Require(ctx, q, spaceID, sub, rule.gate)
}

type Registrar interface {
	HandleFunc(string, func(http.ResponseWriter, *http.Request))
}

// Router checks scoped mutations before decoding their payloads. The handlers
// recheck the same policy inside the transaction that owns the space lock.
type Router struct {
	Mux     *http.ServeMux
	DB      *db.DB
	Subject func(context.Context) string
}

type memberContextKey struct{}

type scopedMember struct {
	spaceID uuid.UUID
	member  Member
}

// WithMember stores an already verified active member for spaceID in ctx.
func WithMember(ctx context.Context, spaceID uuid.UUID, member Member) context.Context {
	return context.WithValue(ctx, memberContextKey{}, scopedMember{spaceID: spaceID, member: member})
}

// MemberFromContext returns the verified active member stored by Router for spaceID.
func MemberFromContext(ctx context.Context, spaceID uuid.UUID) (Member, bool) {
	entry, ok := ctx.Value(memberContextKey{}).(scopedMember)
	if !ok || entry.spaceID != spaceID {
		return Member{}, false
	}
	return entry.member, true
}

func (r Router) HandleFunc(pattern string, handler func(http.ResponseWriter, *http.Request)) {
	rule, ok := routeRules[pattern]
	if !ok {
		panic("missing permission for " + pattern)
	}
	if rule.gate == PlatformAdminCap {
		r.Mux.HandleFunc(pattern, func(w http.ResponseWriter, req *http.Request) {
			ctx, cancel := context.WithTimeout(req.Context(), db.Timeout)
			admin, err := RequirePlatformAdmin(ctx, r.DB, r.Subject(ctx))
			cancel()
			if err != nil {
				httpx.WriteError(w, req, err)
				return
			}
			handler(w, req.WithContext(WithPlatformAdmin(req.Context(), admin)))
		})
		return
	}
	if rule.gate == NoMembership || rule.gate != AddOrEdit && strings.HasPrefix(pattern, "GET ") {
		r.Mux.HandleFunc(pattern, handler)
		return
	}
	r.Mux.HandleFunc(pattern, func(w http.ResponseWriter, req *http.Request) {
		var member Member
		id, err := httpx.PathUUID(req, "spaceId")
		if err == nil {
			ctx, cancel := context.WithTimeout(req.Context(), db.Timeout)
			member, err = Require(ctx, r.DB, id, r.Subject(ctx), rule.gate)
			cancel()
		}
		if err != nil {
			httpx.WriteError(w, req, err)
			return
		}
		handler(w, req.WithContext(WithMember(req.Context(), id, member)))
	})
}
