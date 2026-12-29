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

type Role string

const (
	RoleOwner   Role = "owner"
	RoleCoOwner Role = "co_owner"
	RoleEditor  Role = "editor"
	RoleMember  Role = "member"
	RoleGuest   Role = "guest"
)

func (r Role) Valid() bool {
	switch r {
	case RoleOwner, RoleCoOwner, RoleEditor, RoleMember, RoleGuest:
		return true
	}
	return false
}

func (r Role) Rank() int {
	switch r {
	case RoleOwner:
		return 5
	case RoleCoOwner:
		return 4
	case RoleEditor:
		return 3
	case RoleMember:
		return 2
	case RoleGuest:
		return 1
	default:
		return 0
	}
}

func DefaultFlagsForRole(role Role) Flags {
	switch role {
	case RoleOwner, RoleCoOwner:
		return Flags{Add: true, Edit: true, Trash: true, Invite: true, Track: true}
	case RoleEditor:
		return Flags{Add: true, Edit: true, Trash: true, Invite: false, Track: true}
	case RoleMember:
		return Flags{Track: true}
	default:
		return Flags{}
	}
}

func DeriveRole(owner bool, flags Flags) Role {
	if owner {
		return RoleOwner
	}
	if flags.Add || flags.Edit || flags.Trash {
		return RoleEditor
	}
	if flags.Track {
		return RoleMember
	}
	return RoleGuest
}

type Flags struct {
	Add    bool `json:"can_add_books"`
	Edit   bool `json:"can_edit_books"`
	Trash  bool `json:"can_delete_books"`
	Invite bool `json:"can_invite"`
	Track  bool `json:"can_track_progress"`
}

func AllFlagsTrue(f Flags) bool {
	return f.Add && f.Edit && f.Trash && f.Invite && f.Track
}

type Restrictions struct {
	VoiceMutedUntil   *time.Time `json:"voice_muted_until"`
	VoiceMutedForever bool       `json:"voice_muted_forever"`
	ChatMutedUntil    *time.Time `json:"chat_muted_until"`
	ChatMutedForever  bool       `json:"chat_muted_forever"`
	WhiteboardLocked  bool       `json:"whiteboard_locked"`
	RadioLocked       bool       `json:"radio_locked"`
	Reason            string     `json:"reason,omitempty"`
	UpdatedBy         *string    `json:"updated_by,omitempty"`
	UpdatedAt         *time.Time `json:"updated_at,omitempty"`
}

func (r *Restrictions) IsVoiceMuted(now time.Time) bool {
	return r != nil && (r.VoiceMutedForever || (r.VoiceMutedUntil != nil && r.VoiceMutedUntil.After(now)))
}

func (r *Restrictions) IsChatMuted(now time.Time) bool {
	return r != nil && (r.ChatMutedForever || (r.ChatMutedUntil != nil && r.ChatMutedUntil.After(now)))
}

func (r *Restrictions) IsWhiteboardLocked() bool {
	return r != nil && r.WhiteboardLocked
}

func (r *Restrictions) IsRadioLocked() bool {
	return r != nil && r.RadioLocked
}

func (r *Restrictions) HasActive(now time.Time) bool {
	return r.IsVoiceMuted(now) || r.IsChatMuted(now) || r.IsWhiteboardLocked() || r.IsRadioLocked()
}

// ActiveCopy returns a normalized UTC copy containing only active restrictions,
// or nil if no restriction is currently in effect.
func (r *Restrictions) ActiveCopy(now time.Time) *Restrictions {
	if r == nil {
		return nil
	}
	out := &Restrictions{
		VoiceMutedForever: r.VoiceMutedForever,
		ChatMutedForever:  r.ChatMutedForever,
		WhiteboardLocked:  r.WhiteboardLocked,
		RadioLocked:       r.RadioLocked,
		Reason:            r.Reason,
		UpdatedBy:         r.UpdatedBy,
	}
	if !out.VoiceMutedForever && r.VoiceMutedUntil != nil && r.VoiceMutedUntil.After(now) {
		t := r.VoiceMutedUntil.UTC()
		out.VoiceMutedUntil = &t
	}
	if !out.ChatMutedForever && r.ChatMutedUntil != nil && r.ChatMutedUntil.After(now) {
		t := r.ChatMutedUntil.UTC()
		out.ChatMutedUntil = &t
	}
	if !out.HasActive(now) {
		return nil
	}
	if r.UpdatedAt != nil {
		t := r.UpdatedAt.UTC()
		out.UpdatedAt = &t
	}
	return out
}

type Profile struct {
	ID              string  `json:"id"`
	DisplayName     string  `json:"display_name"`
	AvatarURL       *string `json:"avatar_url"`
	Handle          *string `json:"handle,omitempty"`
	PortfolioPublic *bool   `json:"portfolio_public,omitempty"`
}

type Member struct {
	Profile      Profile       `json:"profile"`
	Owner        bool          `json:"is_owner"`
	Role         Role          `json:"role"`
	CanModerate  bool          `json:"can_moderate"`
	Flags        Flags         `json:"flags"`
	Version      string        `json:"version"`
	JoinedAt     time.Time     `json:"joined_at"`
	RoomSlot     *int          `json:"room_slot"`
	Restrictions *Restrictions `json:"restrictions,omitempty"`
}

func (m Member) EffectiveRole() Role {
	if m.Role.Valid() {
		return m.Role
	}
	return DeriveRole(m.Owner, m.Flags)
}

func (m Member) Rank() int {
	return m.EffectiveRole().Rank()
}

func (m Member) IsOwnerOrCoOwner() bool {
	role := m.EffectiveRole()
	return m.Owner || role == RoleOwner || role == RoleCoOwner
}

// CanManageRoleChange enforces owner(5) > co_owner(4) > editor(3) > member(2) > guest(1).
// Only the primary Owner may promote or demote Co-Owners. Primary Owner cannot be changed here.
func (m Member) CanManageRoleChange(targetRole, nextRole Role) bool {
	if targetRole == RoleOwner || nextRole == RoleOwner {
		return false
	}
	actorRole := m.EffectiveRole()
	switch actorRole {
	case RoleOwner:
		return true
	case RoleCoOwner:
		return targetRole.Rank() < actorRole.Rank() && nextRole.Rank() < actorRole.Rank()
	default:
		return false
	}
}

func (m Member) CanToggleModerate(targetRole Role) bool {
	if targetRole == RoleOwner || targetRole == RoleCoOwner {
		return false
	}
	actorRole := m.EffectiveRole()
	return actorRole == RoleOwner || (actorRole == RoleCoOwner && targetRole.Rank() < actorRole.Rank())
}

// CanSoftModerate returns whether actor may mute/lock targetRole.
// Owner(5) -> Co-Owner/Editor/Member/Guest; Co-Owner(4) -> Editor/Member/Guest;
// Editor(3) -> Member/Guest.
func (m Member) CanSoftModerate(targetRole Role) bool {
	actorRole := m.EffectiveRole()
	if actorRole.Rank() < RoleEditor.Rank() {
		return false
	}
	return actorRole.Rank() > targetRole.Rank()
}

// CanKickOrBan returns whether actor may kick/ban targetRole.
// Owner(5) and Co-Owner(4) may act on strictly lower ranks; Editors only when can_moderate=true.
func (m Member) CanKickOrBan(targetRole Role) bool {
	actorRole := m.EffectiveRole()
	if actorRole == RoleOwner || actorRole == RoleCoOwner {
		return actorRole.Rank() > targetRole.Rank()
	}
	if actorRole == RoleEditor && m.CanModerate {
		return actorRole.Rank() > targetRole.Rank()
	}
	return false
}

func (m Member) CanManageBans() bool {
	actorRole := m.EffectiveRole()
	return actorRole == RoleOwner || actorRole == RoleCoOwner || (actorRole == RoleEditor && m.CanModerate)
}

const MemberColumns = `p.id, p.display_name, p.avatar_url,
	CASE WHEN p.portfolio_public THEN p.handle ELSE NULL END, p.portfolio_public,
	m.is_owner, m.role, m.can_moderate, m.can_add_books, m.can_edit_books, m.can_delete_books,
	m.can_invite, m.can_track_progress, m.version::text, m.joined_at, m.room_slot`

func (m *Member) ScanTargets() []any {
	return []any{&m.Profile.ID, &m.Profile.DisplayName, &m.Profile.AvatarURL,
		&m.Profile.Handle, &m.Profile.PortfolioPublic,
		&m.Owner, &m.Role, &m.CanModerate, &m.Flags.Add, &m.Flags.Edit, &m.Flags.Trash,
		&m.Flags.Invite, &m.Flags.Track, &m.Version, &m.JoinedAt, &m.RoomSlot}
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
	ManageSpace
	Moderate
	SoftModerate
	AddOrEdit
	InviteOrManage
	OwnerOrEdit
)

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
	member.Role = member.EffectiveRole()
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
	case ManageSpace:
		allowed = member.IsOwnerOrCoOwner()
	case Moderate:
		allowed = member.CanManageBans()
	case SoftModerate:
		allowed = member.EffectiveRole().Rank() >= RoleEditor.Rank()
	case AddOrEdit:
		allowed = member.Flags.Add || member.Flags.Edit
	case InviteOrManage:
		allowed = member.Flags.Invite || member.IsOwnerOrCoOwner()
	case OwnerOrEdit:
		allowed = member.IsOwnerOrCoOwner() || member.Flags.Edit
	}
	if !allowed {
		return Member{}, httpx.Forbidden
	}
	member.JoinedAt = member.JoinedAt.UTC()
	return member, nil
}

// LoadRestriction loads the active restriction row for a single user in a space.
// Returns (nil, nil) if none exists or all timed restrictions have expired.
func LoadRestriction(ctx context.Context, q db.Queryer, spaceID uuid.UUID, userID string) (*Restrictions, error) {
	var r Restrictions
	var serverNow time.Time
	err := q.QueryRow(ctx, `SELECT now(), voice_muted_until, voice_muted_forever,
		chat_muted_until, chat_muted_forever, whiteboard_locked, radio_locked,
		reason, updated_by, updated_at
		FROM shelf.member_restrictions
		WHERE space_id = $1 AND user_id = $2`, spaceID, userID).Scan(
		&serverNow,
		&r.VoiceMutedUntil,
		&r.VoiceMutedForever,
		&r.ChatMutedUntil,
		&r.ChatMutedForever,
		&r.WhiteboardLocked,
		&r.RadioLocked,
		&r.Reason,
		&r.UpdatedBy,
		&r.UpdatedAt,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return r.ActiveCopy(serverNow), nil
}

// AttachRestrictions attaches active restrictions for self and any member the
// viewer is allowed to soft-moderate.
func AttachRestrictions(ctx context.Context, q db.Queryer, spaceID uuid.UUID, members []Member, viewer Member) error {
	if len(members) == 0 {
		return nil
	}
	ids := make([]string, 0, len(members))
	for _, m := range members {
		if m.Profile.ID == viewer.Profile.ID || viewer.CanSoftModerate(m.EffectiveRole()) {
			ids = append(ids, m.Profile.ID)
		}
	}
	if len(ids) == 0 {
		return nil
	}
	rows, err := q.Query(ctx, `SELECT now(), user_id, voice_muted_until, voice_muted_forever,
		chat_muted_until, chat_muted_forever, whiteboard_locked, radio_locked,
		reason, updated_by, updated_at
		FROM shelf.member_restrictions
		WHERE space_id = $1 AND user_id = ANY($2::text[])`, spaceID, ids)
	if err != nil {
		return err
	}
	defer rows.Close()
	byUser := make(map[string]*Restrictions)
	for rows.Next() {
		var serverNow time.Time
		var userID string
		var r Restrictions
		if err := rows.Scan(
			&serverNow,
			&userID,
			&r.VoiceMutedUntil,
			&r.VoiceMutedForever,
			&r.ChatMutedUntil,
			&r.ChatMutedForever,
			&r.WhiteboardLocked,
			&r.RadioLocked,
			&r.Reason,
			&r.UpdatedBy,
			&r.UpdatedAt,
		); err != nil {
			return err
		}
		if active := r.ActiveCopy(serverNow); active != nil {
			byUser[userID] = active
		}
	}
	if err := rows.Err(); err != nil {
		return err
	}
	for i := range members {
		if active, ok := byUser[members[i].Profile.ID]; ok {
			members[i].Restrictions = active
		}
	}
	return nil
}

func Missing(err error) error {
	if errors.Is(err, pgx.ErrNoRows) {
		return httpx.Unavailable
	}
	return err
}
