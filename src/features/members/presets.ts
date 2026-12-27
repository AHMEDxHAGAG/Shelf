import type { components } from "@/api/generated/schema";

type Flags = components["schemas"]["Flags"];

export type MemberPresetName = "Admin" | "Editor" | "Reader" | "Viewer";
export type MemberPresetLabel = MemberPresetName | "Owner" | "Custom";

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

function flagsEqual(a: Flags, b: Flags): boolean {
  return (
    a.can_add_books === b.can_add_books &&
    a.can_edit_books === b.can_edit_books &&
    a.can_delete_books === b.can_delete_books &&
    a.can_invite === b.can_invite &&
    a.can_track_progress === b.can_track_progress
  );
}

export function derivePreset(isOwner: boolean, flags: Flags): MemberPresetLabel {
  if (isOwner) return "Owner";
  for (const preset of MEMBER_PRESETS) {
    if (preset.is_owner === isOwner && flagsEqual(preset.flags, flags)) {
      return preset.name;
    }
  }
  return "Custom";
}
