package app

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"testing"
	"time"

	migrations "github.com/AHMEDxHAGAG/Shelf/db"
	"github.com/AHMEDxHAGAG/Shelf/internal/activity"
	"github.com/AHMEDxHAGAG/Shelf/internal/books"
	"github.com/AHMEDxHAGAG/Shelf/internal/policy"
	"github.com/AHMEDxHAGAG/Shelf/internal/presence"
	"github.com/AHMEDxHAGAG/Shelf/internal/spaces"
	"github.com/AHMEDxHAGAG/Shelf/internal/whiteboard"
)

func setMemberRole(t *testing.T, p phase4, spacePath, actor, target, body string) policy.Member {
	t.Helper()
	return readJSON[policy.Member](t, p.expect("PATCH", spacePath+"/members/"+target, actor, http.StatusOK, body))
}

func memberVersion(t *testing.T, p phase4, spacePath, viewer, target string) string {
	t.Helper()
	members := readJSON[[]policy.Member](t, p.expect("GET", spacePath+"/members", viewer, http.StatusOK, ""))
	for _, m := range members {
		if m.Profile.ID == target {
			return m.Version
		}
	}
	t.Fatalf("member %q not found", target)
	return ""
}

// @tier durable
func TestSpaceRolesHierarchyAndPermissions(t *testing.T) {
	p := setupPhase4(t)
	p.profiles("owner", "co1", "co2", "editor", "edmod", "member", "guest")
	space, path := p.createSpace("owner")
	for _, u := range []string{"co1", "co2", "editor", "edmod", "member", "guest"} {
		p.joinReader(path, "owner", u)
	}

	// Owner creates space with role=owner, can_moderate=true.
	if space.Membership.Role != policy.RoleOwner || !space.Membership.CanModerate || !space.Membership.Owner {
		t.Fatalf("unexpected creator membership: %+v", space.Membership)
	}

	// Primary Owner promotes co1 & co2 to co_owner, editor to editor, edmod to editor+can_moderate, guest to guest.
	co1 := setMemberRole(t, p, path, "owner", "co1", `{"version":"1","role":"co_owner"}`)
	if co1.Role != policy.RoleCoOwner || co1.Owner || !co1.CanModerate || !policy.AllFlagsTrue(co1.Flags) {
		t.Fatalf("unexpected co_owner membership: %+v", co1)
	}
	setMemberRole(t, p, path, "owner", "co2", `{"version":"1","role":"co_owner"}`)
	ed := setMemberRole(t, p, path, "owner", "editor", `{"version":"1","role":"editor"}`)
	if ed.Role != policy.RoleEditor || ed.CanModerate || !ed.Flags.Add || !ed.Flags.Edit || !ed.Flags.Trash || ed.Flags.Invite || !ed.Flags.Track {
		t.Fatalf("unexpected editor membership: %+v", ed)
	}
	edMod := setMemberRole(t, p, path, "owner", "edmod", `{"version":"1","role":"editor","can_moderate":true}`)
	if edMod.Role != policy.RoleEditor || !edMod.CanModerate {
		t.Fatalf("unexpected editor+mod membership: %+v", edMod)
	}
	guest := setMemberRole(t, p, path, "owner", "guest", `{"version":"1","role":"guest"}`)
	if guest.Role != policy.RoleGuest || guest.CanModerate || guest.Flags.Track || guest.Flags.Add {
		t.Fatalf("unexpected guest membership: %+v", guest)
	}

	// Co-Owner shares space rename, invites, and role management strictly below rank 4.
	renamed := readJSON[spaces.Space](t, p.expect("PATCH", path, "co1", http.StatusOK, `{"name":"Shared Circle","revision":"`+readJSON[spaces.Space](t, p.expect("GET", path, "co1", http.StatusOK, "")).Revision+`"}`))
	if renamed.Name != "Shared Circle" {
		t.Fatalf("co-owner rename failed: %+v", renamed)
	}
	ownerInvite := p.issue(path, "owner", `{"max_uses":2,"hours":24}`)
	coInvites := readJSON[[]map[string]any](t, p.expect("GET", path+"/invites", "co1", http.StatusOK, ""))
	if len(coInvites) == 0 {
		t.Fatal("co-owner could not list all invites")
	}
	p.expect("DELETE", path+"/invites/"+ownerInvite.ID.String(), "co1", http.StatusNoContent, "")

	// Co-Owner can promote member -> editor and demote back, and toggle can_moderate on editor.
	memVer := memberVersion(t, p, path, "co1", "member")
	promoted := setMemberRole(t, p, path, "co1", "member", fmt.Sprintf(`{"version":%q,"role":"editor"}`, memVer))
	demoted := setMemberRole(t, p, path, "co1", "member", fmt.Sprintf(`{"version":%q,"role":"member"}`, promoted.Version))
	if demoted.Role != policy.RoleMember {
		t.Fatalf("expected member after demotion, got %+v", demoted)
	}
	edVer := memberVersion(t, p, path, "co1", "editor")
	edToggled := setMemberRole(t, p, path, "co1", "editor", fmt.Sprintf(`{"version":%q,"can_moderate":true}`, edVer))
	if !edToggled.CanModerate {
		t.Fatal("co-owner failed to grant can_moderate to editor")
	}
	setMemberRole(t, p, path, "co1", "editor", fmt.Sprintf(`{"version":%q,"can_moderate":false}`, edToggled.Version))

	// Strict rank invariant: Co-Owner cannot promote to co_owner, modify/remove/kick/ban/restrict equal/higher ranks, delete space, or transfer ownership.
	curSpace := readJSON[spaces.Space](t, p.expect("GET", path, "co1", http.StatusOK, ""))
	p.expect("PATCH", path+"/members/member", "co1", http.StatusForbidden, fmt.Sprintf(`{"version":%q,"role":"co_owner"}`, demoted.Version))
	p.expect("PATCH", path+"/members/co2", "co1", http.StatusForbidden, fmt.Sprintf(`{"version":%q,"role":"editor"}`, memberVersion(t, p, path, "co1", "co2")))
	p.expect("PATCH", path+"/members/owner", "co1", http.StatusForbidden, fmt.Sprintf(`{"version":%q,"role":"editor"}`, memberVersion(t, p, path, "co1", "owner")))
	p.expect("DELETE", path+"/members/co2?version="+memberVersion(t, p, path, "co1", "co2"), "co1", http.StatusForbidden, "")
	p.expect("DELETE", path+"/members/owner?version=1", "co1", http.StatusForbidden, "")
	p.expect("DELETE", path+"?revision="+curSpace.Revision, "co1", http.StatusForbidden, "")
	p.expect("POST", path+"/transfer-ownership", "co1", http.StatusForbidden, fmt.Sprintf(`{"revision":%q,"target_user_id":"member","target_version":%q,"previous_owner_action":"reader"}`, curSpace.Revision, demoted.Version))
	p.expect("GET", path+"/drive", "co1", http.StatusForbidden, "")
	p.expect("POST", path+"/members/co2/kick", "co1", http.StatusForbidden, `{}`)
	p.expect("POST", path+"/members/owner/ban", "co1", http.StatusForbidden, `{}`)
	p.expect("PUT", path+"/members/co2/restrictions", "co1", http.StatusForbidden, `{"voice_muted_forever":true}`)
	p.expect("PUT", path+"/members/owner/restrictions", "co1", http.StatusForbidden, `{"chat_muted_forever":true}`)
	p.expect("PUT", path+"/members/co1/restrictions", "co1", http.StatusForbidden, `{"chat_muted_forever":true}`)
	p.expect("PATCH", path+"/members/co1", "co1", http.StatusForbidden, fmt.Sprintf(`{"version":%q,"role":"member"}`, co1.Version))

	// Invalid role/can_moderate values rejected with 422.
	p.expect("PATCH", path+"/members/member", "owner", http.StatusUnprocessableEntity, fmt.Sprintf(`{"version":%q,"role":"owner"}`, demoted.Version))
	p.expect("PATCH", path+"/members/member", "owner", http.StatusUnprocessableEntity, fmt.Sprintf(`{"version":%q,"role":"member","can_moderate":true}`, demoted.Version))
	p.expect("PATCH", path+"/members/member", "owner", http.StatusUnprocessableEntity, fmt.Sprintf(`{"version":%q,"role":"co_owner","can_moderate":false}`, demoted.Version))

	// Cannot kick/ban/restrict primary Owner even via owner self-call.
	p.expect("POST", path+"/members/owner/kick", "owner", http.StatusForbidden, `{}`)
	p.expect("POST", path+"/members/owner/ban", "owner", http.StatusForbidden, `{}`)

	// Primary Owner CAN demote and manage Co-Owner.
	demotedCo2 := setMemberRole(t, p, path, "owner", "co2", fmt.Sprintf(`{"version":%q,"role":"editor"}`, memberVersion(t, p, path, "owner", "co2")))
	if demotedCo2.Role != policy.RoleEditor || demotedCo2.CanModerate {
		t.Fatalf("primary owner failed to demote co-owner: %+v", demotedCo2)
	}

	// Guest read-only checks (reviews, discussions, notes, whiteboard write, radio).
	book := readJSON[books.Book](t, p.expect("POST", path+"/books", "owner", http.StatusCreated, draft("ReadOnlyBook", "", "", "", `{"title":"Ch1"}`)))
	bookPath := path + "/books/" + book.ID.String()
	edID := book.Editions[0].ID.String()
	edition := readJSON[books.Edition](t, p.expect("GET", bookPath+"/editions/"+edID, "owner", http.StatusOK, ""))
	chID := edition.Chapters[0].ID.String()
	p.expect("GET", bookPath, "guest", http.StatusOK, "")
	p.expect("GET", path+"/whiteboard", "guest", http.StatusOK, "")
	wbGuest := readJSON[whiteboard.Snapshot](t, p.expect("GET", path+"/whiteboard", "guest", http.StatusOK, ""))
	if !wbGuest.WriteLocked {
		t.Fatal("expected write_locked=true on shared whiteboard for guest")
	}
	p.expect("PATCH", path+"/whiteboard", "guest", http.StatusForbidden, `{"upserts":[{"id":"g1","version":1,"version_nonce":1,"is_deleted":false,"data":{"type":"rectangle"}}]}`)
	p.expect("PATCH", bookPath+"/whiteboard", "guest", http.StatusForbidden, `{"revision":"0","elements":[{"id":"p1","type":"rectangle"}]}`)
	p.expect("PUT", bookPath+"/reviews/me", "guest", http.StatusForbidden, `{"rating":5}`)
	p.expect("POST", bookPath+"/editions/"+edID+"/chapters/"+chID+"/comments", "guest", http.StatusForbidden, `{"body":"hi"}`)
	p.expect("POST", bookPath+"/notes", "guest", http.StatusForbidden, `{"kind":"note","body":"hi"}`)
	p.expect("PUT", path+"/presence/guest-session-12345", "guest", http.StatusForbidden,
		`{"state":"browsing","seq":1,"station":"lofi","pose":{"x":8.55,"z":7.81,"yaw":0,"zone":"lounge"}}`)

	// Co-Owner can delete another member's discussion comment and clear the whiteboard.
	comment := readJSON[struct{ ID string }](t, p.expect("POST", bookPath+"/editions/"+edID+"/chapters/"+chID+"/comments", "member", http.StatusCreated, `{"body":"hello"}`))
	p.expect("DELETE", bookPath+"/comments/"+comment.ID, "co1", http.StatusNoContent, "")
	p.expect("DELETE", path+"/whiteboard", "co1", http.StatusOK, "")

	// Member & Guest cannot moderate or edit roles.
	for _, low := range []string{"member", "guest"} {
		p.expect("POST", path+"/members/guest/kick", low, http.StatusForbidden, `{}`)
		p.expect("POST", path+"/members/guest/ban", low, http.StatusForbidden, `{}`)
		p.expect("GET", path+"/bans", low, http.StatusForbidden, "")
		p.expect("PUT", path+"/members/guest/restrictions", low, http.StatusForbidden, `{"chat_muted_forever":true}`)
		p.expect("PATCH", path+"/members/guest", low, http.StatusForbidden, fmt.Sprintf(`{"version":%q,"role":"member"}`, guest.Version))
	}

	// Editor without can_moderate can soft-moderate lower ranks, NOT kick/ban or touch editors+.
	p.expect("POST", path+"/members/member/kick", "editor", http.StatusForbidden, `{}`)
	p.expect("POST", path+"/members/member/ban", "editor", http.StatusForbidden, `{}`)
	p.expect("GET", path+"/bans", "editor", http.StatusForbidden, "")
	p.expect("PUT", path+"/members/edmod/restrictions", "editor", http.StatusForbidden, `{"chat_muted_forever":true}`)
	p.expect("PUT", path+"/members/co1/restrictions", "editor", http.StatusForbidden, `{"chat_muted_forever":true}`)
	p.expect("PUT", path+"/members/member/restrictions", "editor", http.StatusOK, `{"chat_muted_forever":true,"reason":"quiet time"}`)

	// Editor WITH can_moderate can kick/ban/unban lower ranks, NOT equal/higher ranks.
	p.expect("POST", path+"/members/editor/kick", "edmod", http.StatusForbidden, `{}`)
	p.expect("POST", path+"/members/co1/ban", "edmod", http.StatusForbidden, `{}`)
	p.expect("PUT", path+"/members/editor/restrictions", "edmod", http.StatusForbidden, `{"voice_muted_forever":true}`)
	p.expect("POST", path+"/members/guest/kick", "edmod", http.StatusNoContent, `{"reason":"disruptive"}`)
}

// @tier durable
func TestSpaceModerationKickBanAndRealTimeRestrictions(t *testing.T) {
	p := setupPhase4(t)
	p.profiles("owner", "co1", "mod", "target", "peer")
	space, path := p.createSpace("owner")
	for _, u := range []string{"co1", "mod", "target", "peer"} {
		p.joinReader(path, "owner", u)
	}
	setMemberRole(t, p, path, "owner", "co1", `{"version":"1","role":"co_owner"}`)
	setMemberRole(t, p, path, "owner", "mod", `{"version":"1","role":"editor","can_moderate":true}`)

	// Target joins presence with voice/mic and local radio.
	const targetSess = "target-session-123456"
	const peerSess = "peer-session-1234567"
	const targetVoice = "target-voice-1234567"
	const peerVoice = "peer-voice-123456789"
	p.expect("PUT", path+"/presence/"+peerSess, "peer", http.StatusOK,
		fmt.Sprintf(`{"state":"browsing","seq":1,"pose":{"x":8.55,"z":7.81,"yaw":0,"zone":"lounge","voice":%q,"mic":true}}`, peerVoice))
	p.expect("PUT", path+"/presence/"+targetSess, "target", http.StatusOK,
		fmt.Sprintf(`{"state":"browsing","seq":1,"station":"local","pose":{"x":8.55,"z":7.81,"yaw":0,"zone":"lounge","voice":%q,"mic":true,"camera":true}}`, targetVoice))

	// Apply voice mute, chat mute, whiteboard lock, and radio lock.
	until := time.Now().UTC().Add(30 * time.Minute).Format(time.RFC3339)
	restricted := readJSON[policy.Member](t, p.expect("PUT", path+"/members/target/restrictions", "co1", http.StatusOK,
		fmt.Sprintf(`{"voice_muted_forever":true,"chat_muted_until":%q,"whiteboard_locked":true,"radio_locked":true,"reason":"too loud"}`, until)))
	if restricted.Restrictions == nil || !restricted.Restrictions.VoiceMutedForever || !restricted.Restrictions.WhiteboardLocked || !restricted.Restrictions.RadioLocked || restricted.Restrictions.Reason != "too loud" {
		t.Fatalf("unexpected restrictions on updated member: %+v", restricted.Restrictions)
	}

	// Non-moderator peer must NOT see target's moderation reason in GET /members.
	peerMembers := readJSON[[]policy.Member](t, p.expect("GET", path+"/members", "peer", http.StatusOK, ""))
	for _, m := range peerMembers {
		if m.Profile.ID == "target" && m.Restrictions != nil && m.Restrictions.Reason != "" {
			t.Fatalf("peer leaked moderation reason: %+v", m.Restrictions)
		}
	}

	// Peer's presence roster immediately sees voice_muted=true and stripped mic/voice/camera.
	peerSnap := readJSON[presence.Snapshot](t, p.expect("GET", path+"/presence", "peer", http.StatusOK, ""))
	foundTarget := false
	for _, entry := range peerSnap.Members {
		if entry.UserID == "target" {
			foundTarget = true
			if !entry.VoiceMuted {
				t.Fatal("expected voice_muted=true on target in presence snapshot")
			}
			if entry.Pose != nil && (entry.Pose.Mic || entry.Pose.Voice != "" || entry.Pose.Camera) {
				t.Fatalf("voice-muted pose still exposed mic/voice/camera: %+v", entry.Pose)
			}
			if entry.Link != nil {
				t.Fatalf("voice-muted entry exposed WebRTC link: %+v", entry.Link)
			}
		}
	}
	if !foundTarget {
		t.Fatal("target missing from presence roster while voice-muted")
	}
	// Local radio hosted by muted user must have been cleared.
	if peerSnap.Radio != nil && peerSnap.Radio.HostUser == "target" {
		t.Fatalf("muted host kept local radio stream: %+v", peerSnap.Radio)
	}

	// Target's presence snapshot exposes my_restrictions.
	targetSnap := readJSON[presence.Snapshot](t, p.expect("GET", path+"/presence", "target", http.StatusOK, ""))
	if targetSnap.MyRestrictions == nil || !targetSnap.MyRestrictions.VoiceMutedForever || !targetSnap.MyRestrictions.RadioLocked || !targetSnap.MyRestrictions.WhiteboardLocked {
		t.Fatalf("missing my_restrictions in target presence snapshot: %+v", targetSnap.MyRestrictions)
	}

	// Voice mute rejects WebRTC links with 403 voice_muted, while stripping pose mic/voice on regular heartbeat.
	linkBody := fmt.Sprintf(`{"state":"browsing","seq":2,"pose":{"x":8.5,"z":7.8,"yaw":0,"zone":"lounge","voice":%q,"mic":true},"links":{"peer":{"from":%q,"to":%q,"id":"link-id-1234567890","type":"offer","sdp":"v=0\r\n"}}}`,
		targetVoice, targetVoice, peerVoice)
	failure(t, p.expect("PUT", path+"/presence/"+targetSess, "target", http.StatusForbidden, linkBody), "voice_muted")

	hbSnap := readJSON[presence.Snapshot](t, p.expect("PUT", path+"/presence/"+targetSess, "target", http.StatusOK,
		fmt.Sprintf(`{"state":"browsing","seq":2,"typing":true,"pose":{"x":8.6,"z":7.8,"yaw":0,"zone":"lounge","voice":%q,"mic":true,"camera":true}}`, targetVoice)))
	for _, entry := range hbSnap.Members {
		if entry.UserID == "target" {
			if entry.Pose == nil || entry.Pose.Mic || entry.Pose.Voice != "" || entry.Pose.Camera {
				t.Fatalf("heartbeat failed to strip voice/mic/camera: %+v", entry.Pose)
			}
			if entry.TypingUntil != nil {
				t.Fatalf("chat-muted typing indicator was not suppressed: %+v", entry.TypingUntil)
			}
		}
	}

	// Chat mute rejects message with 403 chat_muted.
	failure(t, p.expect("PUT", path+"/presence/"+targetSess, "target", http.StatusForbidden,
		`{"state":"browsing","seq":3,"message":"hello"}`), "chat_muted")

	// Radio lock rejects station change with 403 radio_locked.
	failure(t, p.expect("PUT", path+"/presence/"+targetSess, "target", http.StatusForbidden,
		`{"state":"browsing","seq":3,"station":"lofi","pose":{"x":8.55,"z":7.81,"yaw":0,"zone":"lounge"}}`), "radio_locked")

	// Whiteboard lock rejects PATCH with 403 whiteboard_locked, keeping read-only GET intact.
	wbSnap := readJSON[whiteboard.Snapshot](t, p.expect("GET", path+"/whiteboard", "target", http.StatusOK, ""))
	if !wbSnap.WriteLocked {
		t.Fatal("expected write_locked=true for whiteboard-locked user")
	}
	failure(t, p.expect("PATCH", path+"/whiteboard", "target", http.StatusForbidden,
		`{"upserts":[{"id":"t1","version":1,"version_nonce":1,"is_deleted":false,"data":{"type":"rectangle"}}]}`), "whiteboard_locked")

	// Expired timed restriction stops enforcing automatically.
	if _, err := p.database.Exec(t.Context(), `UPDATE shelf.member_restrictions
		SET chat_muted_until=now()-interval '1 minute' WHERE space_id=$1 AND user_id='target'`, space.ID); err != nil {
		t.Fatal(err)
	}
	p.expect("PUT", path+"/presence/"+targetSess, "target", http.StatusOK,
		`{"state":"browsing","seq":3,"message":"back now"}`)

	// Clearing restrictions restores whiteboard/radio/voice access.
	p.expect("PUT", path+"/members/target/restrictions", "co1", http.StatusOK, `{}`)
	p.expect("PATCH", path+"/whiteboard", "target", http.StatusOK,
		`{"upserts":[{"id":"t1","version":1,"version_nonce":1,"is_deleted":false,"data":{"type":"rectangle"}}]}`)
	p.expect("PUT", path+"/presence/"+targetSess, "target", http.StatusOK,
		`{"state":"browsing","seq":4,"station":"lofi","pose":{"x":8.55,"z":7.81,"yaw":0,"zone":"lounge"}}`)

	// Target issues an invite; kicking target must clear presence leases, free room_slot, revoke invites, and log member_kicked.
	setMemberRole(t, p, path, "owner", "target", fmt.Sprintf(`{"version":%q,"role":"editor"}`, memberVersion(t, p, path, "owner", "target")))
	p.expect("PATCH", path+"/members/target", "owner", http.StatusOK,
		memberPatch(memberVersion(t, p, path, "owner", "target"), false, true, true, true, true, true))
	targetInvite := p.issue(path, "target", `{"max_uses":2,"hours":24}`)
	revBeforeKick := readJSON[spaces.Space](t, p.expect("GET", path, "owner", http.StatusOK, "")).Revision
	// Equal-rank editor+mod cannot kick another editor; co-owner can.
	p.expect("POST", path+"/members/target/kick", "mod", http.StatusForbidden, `{"reason":"same rank"}`)
	p.expect("POST", path+"/members/target/kick", "co1", http.StatusNoContent, `{"reason":"cool off"}`)

	var leaseCount int
	if err := p.database.QueryRow(t.Context(), `SELECT count(*) FROM shelf.presence_leases WHERE space_id=$1 AND user_id='target'`, space.ID).Scan(&leaseCount); err != nil || leaseCount != 0 {
		t.Fatalf("kick did not clear presence leases: count=%d err=%v", leaseCount, err)
	}
	var left bool
	var slot *int
	if err := p.database.QueryRow(t.Context(), `SELECT left_at IS NOT NULL, room_slot FROM shelf.members WHERE space_id=$1 AND user_id='target'`, space.ID).Scan(&left, &slot); err != nil || !left || slot != nil {
		t.Fatalf("kick left bad member row: left=%v slot=%v err=%v", left, slot, err)
	}
	revAfterKick := readJSON[spaces.Space](t, p.expect("GET", path, "owner", http.StatusOK, "")).Revision
	if revAfterKick == revBeforeKick {
		t.Fatal("kick did not bump space revision")
	}
	p.expect("GET", path+"/presence", "target", http.StatusNotFound, "")
	// Verify targetInvite was revoked when kicked.
	p.profiles("outside")
	failure(t, p.expect("POST", "/api/v1/invites/accept", "outside", http.StatusNotFound, targetInvite.body()), "invite_unavailable")

	// Rejoin via owner invite works after kick (not banned), resetting role to member.
	rejoinInvite := p.issue(path, "owner", `{"max_uses":5,"hours":24}`)
	rejoined := p.join(rejoinInvite, "target")
	if rejoined.Membership.Role != policy.RoleMember || rejoined.Membership.CanModerate {
		t.Fatalf("rejoin did not reset role to member: %+v", rejoined.Membership)
	}

	// Ban target -> kicks, removes presence lease, rejects invite accept with 403 space_banned.
	ban := readJSON[spaces.SpaceBan](t, p.expect("POST", path+"/members/target/ban", "mod", http.StatusOK, `{"reason":"spam"}`))
	if ban.UserID != "target" || ban.Reason != "spam" || ban.ExpiresAt != nil {
		t.Fatalf("unexpected ban record: %+v", ban)
	}
	failure(t, p.expect("POST", "/api/v1/invites/accept", "target", http.StatusForbidden, rejoinInvite.body()), "space_banned")
	// Invalid invite token must still return invite_unavailable (no leak).
	failure(t, p.expect("POST", "/api/v1/invites/accept", "target", http.StatusNotFound, `{"token":"bad"}`), "invite_unavailable")

	// Active bans listed; unban lifts ban and permits rejoin.
	bans := readJSON[[]spaces.SpaceBan](t, p.expect("GET", path+"/bans", "mod", http.StatusOK, ""))
	if len(bans) != 1 || bans[0].UserID != "target" {
		t.Fatalf("unexpected active bans list: %+v", bans)
	}
	p.expect("DELETE", path+"/bans/target", "mod", http.StatusNoContent, "")
	bansAfter := readJSON[[]spaces.SpaceBan](t, p.expect("GET", path+"/bans", "mod", http.StatusOK, ""))
	if len(bansAfter) != 0 {
		t.Fatalf("expected empty bans after unban, got %+v", bansAfter)
	}
	p.join(rejoinInvite, "target")

	// Verify all 4 moderation activity event kinds were recorded.
	page := readJSON[activity.Page](t, p.expect("GET", path+"/activity?limit=50", "owner", http.StatusOK, ""))
	kinds := map[activity.Kind]bool{}
	for _, item := range page.Items {
		kinds[item.Kind] = true
	}
	for _, want := range []activity.Kind{
		activity.KindMemberKicked,
		activity.KindMemberBanned,
		activity.KindMemberUnbanned,
		activity.KindMemberRestricted,
	} {
		if !kinds[want] {
			t.Errorf("missing expected activity event kind %q", want)
		}
	}
}

// @tier durable
func TestMigration0037ReversibleAndBackfill(t *testing.T) {
	p := setupPhase4(t)
	ctx := t.Context()
	p.profiles("creator", "legacy_admin", "legacy_editor", "legacy_reader", "legacy_viewer")
	space, path := p.createSpace("creator")
	for _, u := range []string{"legacy_admin", "legacy_editor", "legacy_reader", "legacy_viewer"} {
		p.joinReader(path, "creator", u)
	}
	// Record ban, restriction, and moderation activity before migrating down.
	p.expect("PUT", path+"/members/legacy_reader/restrictions", "creator", http.StatusOK, `{"chat_muted_forever":true,"reason":"test"}`)
	p.expect("POST", path+"/members/legacy_viewer/ban", "creator", http.StatusOK, `{"reason":"test"}`)

	readScript := func(dir string) string {
		t.Helper()
		raw, err := migrations.Migrations.ReadFile("migrations/0037_space_roles_and_moderation." + dir + ".sql")
		if err != nil {
			t.Fatal(err)
		}
		return string(raw)
	}

	if _, err := p.database.Exec(ctx, readScript("down")); err != nil {
		t.Fatalf("0037 down failed: %v", err)
	}
	// Set legacy boolean flags while 0037 is down.
	for _, stmt := range []string{
		`UPDATE shelf.members SET can_add_books=true, can_edit_books=true, can_delete_books=true, can_invite=true, can_track_progress=true WHERE space_id=$1 AND user_id='legacy_admin'`,
		`UPDATE shelf.members SET can_add_books=true, can_edit_books=true, can_delete_books=false, can_invite=false, can_track_progress=true WHERE space_id=$1 AND user_id='legacy_editor'`,
		`UPDATE shelf.members SET can_add_books=false, can_edit_books=false, can_delete_books=false, can_invite=false, can_track_progress=true WHERE space_id=$1 AND user_id='legacy_reader'`,
		`UPDATE shelf.members SET can_add_books=false, can_edit_books=false, can_delete_books=false, can_invite=false, can_track_progress=false WHERE space_id=$1 AND user_id='legacy_viewer'`,
	} {
		if _, err := p.database.Exec(ctx, stmt, space.ID); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := p.database.Exec(ctx, readScript("up")); err != nil {
		t.Fatalf("0037 up failed: %v", err)
	}

	rows, err := p.database.Query(ctx, `SELECT user_id, role, can_moderate, is_owner FROM shelf.members WHERE space_id=$1`, space.ID)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	got := map[string]struct {
		role   string
		canMod bool
		owner  bool
	}{}
	for rows.Next() {
		var uid, role string
		var canMod, owner bool
		if err := rows.Scan(&uid, &role, &canMod, &owner); err != nil {
			t.Fatal(err)
		}
		got[uid] = struct {
			role   string
			canMod bool
			owner  bool
		}{role, canMod, owner}
	}
	if err := rows.Err(); err != nil {
		t.Fatal(err)
	}
	if got["creator"].role != "owner" || !got["creator"].canMod || !got["creator"].owner {
		t.Fatalf("creator backfill wrong: %+v", got["creator"])
	}
	// Least-privilege backfill: legacy_admin stays editor (not auto-escalated to co_owner).
	if got["legacy_admin"].role != "editor" || got["legacy_admin"].canMod {
		t.Fatalf("legacy_admin backfill wrong: %+v", got["legacy_admin"])
	}
	if got["legacy_editor"].role != "editor" || got["legacy_editor"].canMod {
		t.Fatalf("legacy_editor backfill wrong: %+v", got["legacy_editor"])
	}
	if got["legacy_reader"].role != "member" || got["legacy_reader"].canMod {
		t.Fatalf("legacy_reader backfill wrong: %+v", got["legacy_reader"])
	}
	if got["legacy_viewer"].role != "guest" || got["legacy_viewer"].canMod {
		t.Fatalf("legacy_viewer backfill wrong: %+v", got["legacy_viewer"])
	}
	// Verify JSON encoding check of spaces list still succeeds.
	raw := p.expect("GET", spaceRoot, "creator", http.StatusOK, "")
	var list []json.RawMessage
	if err := json.Unmarshal(raw.Body.Bytes(), &list); err != nil || len(list) != 1 {
		t.Fatalf("spaces list failed after re-upgrade: %s", strings.TrimSpace(raw.Body.String()))
	}
}
