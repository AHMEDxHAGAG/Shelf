import type { components } from "@/api/generated/schema";

type Flags = components["schemas"]["Flags"];

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let idx = 0;
  while (value >= 1024 && idx < units.length - 1) {
    value /= 1024;
    idx += 1;
  }
  return `${idx === 0 ? Math.round(value) : value.toFixed(value >= 100 ? 0 : 1)} ${units[idx]}`;
}

export function formatNumber(value: number): string {
  return new Intl.NumberFormat("en-US").format(Math.round(value));
}

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return "Never";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(date);
}

export function formatShortDate(iso: string | null | undefined): string {
  if (!iso) return "Never";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  }).format(date);
}

export function formatDayLabel(ymd: string): string {
  const [y, m, d] = ymd.split("-").map(Number);
  if (!y || !m || !d) return ymd;
  const date = new Date(Date.UTC(y, m - 1, d));
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  }).format(date);
}

export function formatRelative(iso: string | null | undefined): string {
  if (!iso) return "Never";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  const diffSec = Math.round((Date.now() - date.getTime()) / 1000);
  if (diffSec < 60) return "Just now";
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  if (diffSec < 86400 * 30) return `${Math.floor(diffSec / 86400)}d ago`;
  return formatShortDate(iso);
}

export function summarizeFlags(isOwner: boolean, flags: Flags): string {
  if (isOwner) return "Owner";
  const all =
    flags.can_add_books &&
    flags.can_edit_books &&
    flags.can_delete_books &&
    flags.can_invite &&
    flags.can_track_progress;
  if (all) return "Full collaborator";
  const parts: string[] = [];
  if (flags.can_add_books) parts.push("Add");
  if (flags.can_edit_books) parts.push("Edit");
  if (flags.can_delete_books) parts.push("Delete");
  if (flags.can_invite) parts.push("Invite");
  if (flags.can_track_progress) parts.push("Track");
  return parts.length ? parts.join(" · ") : "Viewer";
}

export const AUDIT_ACTION_LABELS: Record<string, string> = {
  "admin.bootstrap_granted": "Bootstrap super-admin granted",
  "admin.user_inspected": "Inspected user account",
  "admin.user_sessions_revoked": "Revoked user sessions",
  "admin.user_suspended": "Suspended user account",
  "admin.user_unsuspended": "Unsuspended user account",
  "admin.platform_admin_granted": "Granted super-admin",
  "admin.platform_admin_revoked": "Revoked super-admin",
  "admin.space_updated": "Updated space",
  "admin.space_deleted": "Deleted space",
  "admin.book_purged": "Force-purged book",
  "admin.storage_cleanup_run": "Ran storage cleanup",
  "admin.settings_updated": "Updated platform settings",
};

export function formatAuditAction(action: string): string {
  return AUDIT_ACTION_LABELS[action] ?? action;
}
