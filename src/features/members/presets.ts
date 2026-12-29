import type { components } from "@/api/generated/schema";

type Flags = components["schemas"]["Flags"];
export type SpaceRole = components["schemas"]["SpaceRole"];
export type MemberRestrictions = components["schemas"]["MemberRestrictions"];
export type Member = components["schemas"]["Member"];
export type SpaceBan = components["schemas"]["SpaceBan"];

export type MemberPresetName = "Admin" | "Editor" | "Reader" | "Viewer";
export type MemberPresetLabel =
  | "Owner"
  | "Co-Owner"
  | "Editor"
  | "Member"
  | "Guest"
  | "Admin"
  | "Reader"
  | "Viewer"
  | "Custom";

export const ROLE_ORDER: readonly SpaceRole[] = [
  "owner",
  "co_owner",
  "editor",
  "member",
  "guest",
] as const;

export const ROLE_RANK: Record<SpaceRole, number> = {
  owner: 5,
  co_owner: 4,
  editor: 3,
  member: 2,
  guest: 1,
};

export const ROLE_LABELS: Record<SpaceRole, string> = {
  owner: "Owner",
  co_owner: "Co-Owner",
  editor: "Editor",
  member: "Member",
  guest: "Guest",
};

export const ROLE_DESCRIPTIONS: Record<SpaceRole, string> = {
  owner: "Full control including Drive storage, ownership transfer, Co-Owners, and space deletion.",
  co_owner: "Manage settings, invites, books, lower-rank roles, and moderation.",
  editor: "Manage books and whiteboard, and soft-moderate Members and Guests.",
  member: "Read books, track progress, review, discuss, and participate in the room.",
  guest: "View-only access to the shelf and whiteboard.",
};

export const ROLE_DEFAULT_FLAGS: Record<SpaceRole, Flags> = {
  owner: {
    can_add_books: true,
    can_edit_books: true,
    can_delete_books: true,
    can_invite: true,
    can_track_progress: true,
  },
  co_owner: {
    can_add_books: true,
    can_edit_books: true,
    can_delete_books: true,
    can_invite: true,
    can_track_progress: true,
  },
  editor: {
    can_add_books: true,
    can_edit_books: true,
    can_delete_books: true,
    can_invite: false,
    can_track_progress: true,
  },
  member: {
    can_add_books: false,
    can_edit_books: false,
    can_delete_books: false,
    can_invite: false,
    can_track_progress: true,
  },
  guest: {
    can_add_books: false,
    can_edit_books: false,
    can_delete_books: false,
    can_invite: false,
    can_track_progress: false,
  },
};

export function deriveRoleFromFlags(isOwner: boolean, flags: Flags): SpaceRole {
  if (isOwner) return "owner";
  if (flags.can_add_books || flags.can_edit_books || flags.can_delete_books) return "editor";
  if (flags.can_track_progress) return "member";
  return "guest";
}

export function getEffectiveRole(
  member: Pick<Member, "is_owner" | "flags"> & { role?: SpaceRole | null },
): SpaceRole {
  if (member.role && member.role in ROLE_RANK) {
    return member.role;
  }
  return deriveRoleFromFlags(member.is_owner, member.flags);
}

export function isOwnerOrCoOwner(
  member: Pick<Member, "is_owner" | "flags"> & { role?: SpaceRole | null },
): boolean {
  const role = getEffectiveRole(member);
  return member.is_owner || role === "owner" || role === "co_owner";
}

export function canManageRoleChange(
  actorRole: SpaceRole,
  targetRole: SpaceRole,
  nextRole: SpaceRole,
): boolean {
  if (targetRole === "owner" || nextRole === "owner") return false;
  if (actorRole === "owner") return true;
  if (actorRole === "co_owner") {
    return ROLE_RANK[targetRole] < ROLE_RANK[actorRole] && ROLE_RANK[nextRole] < ROLE_RANK[actorRole];
  }
  return false;
}

export function canToggleModerate(actorRole: SpaceRole, targetRole: SpaceRole): boolean {
  if (targetRole === "owner" || targetRole === "co_owner") return false;
  if (targetRole !== "editor") return false;
  return actorRole === "owner" || actorRole === "co_owner";
}

export function canSoftModerate(actorRole: SpaceRole, targetRole: SpaceRole): boolean {
  if (ROLE_RANK[actorRole] < ROLE_RANK.editor) return false;
  return ROLE_RANK[actorRole] > ROLE_RANK[targetRole];
}

export function canKickOrBan(
  actorRole: SpaceRole,
  actorCanModerate: boolean,
  targetRole: SpaceRole,
): boolean {
  if (actorRole === "owner" || actorRole === "co_owner") {
    return ROLE_RANK[actorRole] > ROLE_RANK[targetRole];
  }
  if (actorRole === "editor" && actorCanModerate) {
    return ROLE_RANK[actorRole] > ROLE_RANK[targetRole];
  }
  return false;
}

export function canManageBans(actorRole: SpaceRole, actorCanModerate: boolean): boolean {
  return actorRole === "owner" || actorRole === "co_owner" || (actorRole === "editor" && actorCanModerate);
}

export function assignableRolesFor(actorRole: SpaceRole): SpaceRole[] {
  if (actorRole === "owner") return ["co_owner", "editor", "member", "guest"];
  if (actorRole === "co_owner") return ["editor", "member", "guest"];
  return [];
}

export function isVoiceMuted(
  restrictions: MemberRestrictions | null | undefined,
  nowMs = Date.now(),
): boolean {
  if (!restrictions) return false;
  if (restrictions.voice_muted_forever) return true;
  if (!restrictions.voice_muted_until) return false;
  const ts = Date.parse(restrictions.voice_muted_until);
  return Number.isFinite(ts) && ts > nowMs;
}

export function isChatMuted(
  restrictions: MemberRestrictions | null | undefined,
  nowMs = Date.now(),
): boolean {
  if (!restrictions) return false;
  if (restrictions.chat_muted_forever) return true;
  if (!restrictions.chat_muted_until) return false;
  const ts = Date.parse(restrictions.chat_muted_until);
  return Number.isFinite(ts) && ts > nowMs;
}

export function hasActiveRestriction(
  restrictions: MemberRestrictions | null | undefined,
  nowMs = Date.now(),
): boolean {
  if (!restrictions) return false;
  return (
    isVoiceMuted(restrictions, nowMs) ||
    isChatMuted(restrictions, nowMs) ||
    restrictions.whiteboard_locked ||
    restrictions.radio_locked
  );
}

export function formatRestrictionExpiry(
  until: string | null | undefined,
  forever: boolean,
): string {
  if (forever) return "until unmuted";
  if (!until) return "";
  const date = new Date(until);
  if (Number.isNaN(date.getTime())) return "";
  const diffMs = date.getTime() - Date.now();
  if (diffMs <= 0) return "expired";
  const mins = Math.ceil(diffMs / 60_000);
  if (mins < 60) return `for ${mins}m`;
  const hrs = Math.ceil(mins / 60);
  if (hrs <= 48) return `until ${date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}`;
  return `until ${date.toLocaleDateString(undefined, { month: "short", day: "numeric" })}`;
}

export interface MemberPreset {
  name: MemberPresetName;
  description: string;
  is_owner: boolean;
  flags: Flags;
}

export const MEMBER_PRESETS: readonly MemberPreset[] = [
  {
    name: "Admin",
    description: "Manage books and send invitations. Only the owner controls members and storage.",
    is_owner: false,
    flags: {
      can_add_books: true,
      can_edit_books: true,
      can_delete_books: true,
      can_invite: true,
      can_track_progress: true,
    },
  },
  {
    name: "Editor",
    description: "Add, edit, delete books, and track progress",
    is_owner: false,
    flags: {
      can_add_books: true,
      can_edit_books: true,
      can_delete_books: true,
      can_invite: false,
      can_track_progress: true,
    },
  },
  {
    name: "Reader",
    description: "View shelf and track reading progress",
    is_owner: false,
    flags: {
      can_add_books: false,
      can_edit_books: false,
      can_delete_books: false,
      can_invite: false,
      can_track_progress: true,
    },
  },
  {
    name: "Viewer",
    description: "Read-only access to the shelf",
    is_owner: false,
    flags: {
      can_add_books: false,
      can_edit_books: false,
      can_delete_books: false,
      can_invite: false,
      can_track_progress: false,
    },
  },
] as const;

export interface FlagDescriptor {
  key: keyof Flags;
  label: string;
  description: string;
}

export const FLAG_DESCRIPTORS: readonly FlagDescriptor[] = [
  {
    key: "can_add_books",
    label: "Add books",
    description: "Can add new books and editions to the shelf",
  },
  {
    key: "can_edit_books",
    label: "Edit books",
    description: "Can edit book details, editions, and chapters",
  },
  {
    key: "can_delete_books",
    label: "Delete books",
    description: "Can move books to trash and restore them",
  },
  {
    key: "can_invite",
    label: "Invite members",
    description: "Can create and revoke invite links",
  },
  {
    key: "can_track_progress",
    label: "Track progress",
    description: "Can pick editions and check off chapters",
  },
] as const;

export function roleBadgeClass(role: SpaceRole | MemberPresetLabel): string {
  switch (role) {
    case "owner":
    case "Owner":
      return "border-accent/40 bg-accent/15 text-accent";
    case "co_owner":
    case "Co-Owner":
      return "border-gold-text/40 bg-gold-text/15 text-gold-text";
    case "editor":
    case "Editor":
    case "Admin":
      return "border-[var(--shelf-reader-self-ring)]/40 bg-[var(--shelf-reader-self-soft)] text-[var(--shelf-reader-self-text)]";
    case "member":
    case "Member":
    case "Reader":
      return "border-[var(--shelf-reader-1-ring)]/40 bg-[var(--shelf-reader-1-soft)] text-[var(--shelf-reader-1-text)]";
    case "guest":
    case "Guest":
    case "Viewer":
      return "border-line bg-canvas/70 text-muted";
    case "Custom":
      return "border-warning-border bg-warning-soft text-warning-text";
  }
}

function flagsEqual(a: Flags, b: Flags): boolean {
  return (
    a.can_add_books === b.can_add_books &&
    a.can_edit_books === b.can_edit_books &&
    a.can_delete_books === b.can_delete_books &&
    a.can_invite === b.can_invite &&
    a.can_track_progress === b.can_track_progress
  );
}

export function derivePreset(
  isOwner: boolean,
  flags: Flags,
  role?: SpaceRole | null,
): MemberPresetLabel {
  if (isOwner || role === "owner") return "Owner";
  if (role && role in ROLE_LABELS) return ROLE_LABELS[role] as MemberPresetLabel;
  for (const preset of MEMBER_PRESETS) {
    if (preset.is_owner === isOwner && flagsEqual(preset.flags, flags)) {
      return preset.name;
    }
  }
  return "Custom";
}
