package policy

import (
	"context"
	"errors"
	"time"

	"github.com/AHMEDxHAGAG/Shelf/internal/db"
	"github.com/AHMEDxHAGAG/Shelf/internal/httpx"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

type Flags struct {
	Add    bool `json:"can_add_books"`
	Edit   bool `json:"can_edit_books"`
	Trash  bool `json:"can_delete_books"`
	Invite bool `json:"can_invite"`
	Track  bool `json:"can_track_progress"`
}

type Profile struct {
	ID                string  `json:"id"`
	DisplayName       string  `json:"display_name"`
	AvatarURL         *string `json:"avatar_url"`
	Handle            *string `json:"handle,omitempty"`
	PortfolioPublic   *bool   `json:"portfolio_public,omitempty"`
	IsPlatformAdmin   *bool   `json:"is_platform_admin,omitempty"`
	MaintenanceBanner *string `json:"maintenance_banner,omitempty"`
}

type Permissions struct {
	VoiceBlocked bool `json:"voice_blocked,omitempty"`
	Chat         bool `json:"chat"`
	Emotes       bool `json:"emotes"`
	Mic          bool `json:"mic"`
	Camera       bool `json:"camera"`
	Board        bool `json:"board"`
	Radio        bool `json:"radio"`
}
type Member struct {
	Permissions *Permissions `json:"permissions,omitempty"`

	Profile  Profile   `json:"profile"`
	Owner    bool      `json:"is_owner"`
	Flags    Flags     `json:"flags"`
	Version  string    `json:"version"`
	JoinedAt time.Time `json:"joined_at"`
	RoomSlot *int      `json:"room_slot"`
}

const MemberColumns = `p.id, p.display_name, p.avatar_url,
	CASE WHEN p.portfolio_public THEN p.handle ELSE NULL END, p.portfolio_public,
	m.is_owner, m.can_add_books, m.can_edit_books, m.can_delete_books,
	m.can_invite, m.can_track_progress, m.version::text, m.joined_at, m.room_slot,
 CASE WHEN NOT m.is_owner THEN (SELECT
 CASE WHEN sc.community->>'public' IS DISTINCT FROM 'true' THEN COALESCE(m.permissions, sc.community->'defaults')
 WHEN sc.community->>'social_paused'='true' THEN '{"voice_blocked":true}'::jsonb
 WHEN m.permissions IS NOT NULL THEN m.permissions || jsonb_build_object('voice_blocked',
   NOT (m.permissions @> '{"mic":true}' OR m.permissions @> '{"camera":true}'))
 WHEN m.joined_at <= now()-interval '1 day' AND EXISTS (
   SELECT FROM shelf.tracking t WHERE t.space_id=m.space_id AND t.user_id=m.user_id
    AND t.updated_at>=m.joined_at AND (t.current_page>0 OR EXISTS (
     SELECT FROM shelf.chapter_checks cc WHERE cc.space_id=t.space_id AND cc.user_id=t.user_id
       AND cc.edition_id=t.edition_id)))
 THEN jsonb_build_object('chat',sc.community->'defaults'->'chat','emotes',sc.community->'defaults'->'emotes','voice_blocked',true)
 ELSE '{"voice_blocked":true}'::jsonb END FROM shelf.spaces sc WHERE sc.id=m.space_id) END`

func (m *Member) ScanTargets() []any {
	return []any{&m.Profile.ID, &m.Profile.DisplayName, &m.Profile.AvatarURL,
		&m.Profile.Handle, &m.Profile.PortfolioPublic,
		&m.Owner, &m.Flags.Add, &m.Flags.Edit, &m.Flags.Trash,
		&m.Flags.Invite, &m.Flags.Track, &m.Version, &m.JoinedAt, &m.RoomSlot, &m.Permissions}
}

type Capability int

const (
	NoMembership Capability = iota
	Membership
	AddBooks
	EditBooks
	DeleteBooks
	Invite
	TrackProgress
	Manage
	AddOrEdit
	InviteOrManage
	OwnerOrEdit
	EditOrDelete
	PlatformAdminCap
)

// CanDeleteBooks reports whether the member has Editor+ deletion access.
func (m Member) CanDeleteBooks() bool {
	return m.Owner || m.Flags.Edit || m.Flags.Trash
}

func Require(ctx context.Context, q db.Queryer, spaceID uuid.UUID, sub string, capability Capability) (Member, error) {
	if sub == "" {
		return Member{}, httpx.Unauthenticated
	}
	var member Member
	err := q.QueryRow(ctx, `SELECT `+MemberColumns+`
		FROM shelf.members m JOIN shelf.profiles p ON p.id = m.user_id
		WHERE m.space_id = $1 AND m.user_id = $2 AND m.left_at IS NULL`, spaceID, sub).Scan(member.ScanTargets()...)
	if err != nil {
		return Member{}, Missing(err)
	}
	allowed := false
	switch capability {
	case Membership:
		allowed = true
	case AddBooks:
		allowed = member.Flags.Add
	case EditBooks:
		allowed = member.Flags.Edit
	case DeleteBooks:
		allowed = member.Flags.Trash
	case Invite:
		allowed = member.Flags.Invite
	case TrackProgress:
		allowed = member.Flags.Track
	case Manage:
		allowed = member.Owner
	case AddOrEdit:
		allowed = member.Flags.Add || member.Flags.Edit
	case InviteOrManage:
		allowed = member.Flags.Invite || member.Owner
	case OwnerOrEdit:
		allowed = member.Owner || member.Flags.Edit
	case EditOrDelete:
		allowed = member.CanDeleteBooks()
	}
	if !allowed {
		return Member{}, httpx.Forbidden
	}
	member.JoinedAt = member.JoinedAt.UTC()
	return member, nil
}

func Missing(err error) error {
	if errors.Is(err, pgx.ErrNoRows) {
		return httpx.Unavailable
	}
	return err
}
