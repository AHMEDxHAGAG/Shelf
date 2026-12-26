import { useEffect, useId, useState, type FormEvent } from "react";
import { Check, Copy, Link2, Trash2 } from "lucide-react";
import { ApiError, api } from "@/api/client";
import type { components } from "@/api/generated/schema";
import { Button, ErrorBanner, cx, useToast } from "@/ui";
import { extractTokenFromHash } from "./inviteStorage";

type CreatedInvite = components["schemas"]["CreatedInvite"];
type Invite = components["schemas"]["Invite"];
type Member = components["schemas"]["Member"];

export interface InvitesPanelProps {
  spaceId: string;
  invites: readonly Invite[];
  membersById?: Readonly<Record<string, Member>>;
  memberCount?: number;
  maxMembers?: number;
  canInvite?: boolean;
  hideHeading?: boolean;
  onInviteCreated?: (created: CreatedInvite) => void;
  onInviteRevoked?: (inviteId: string) => void;
  className?: string;
}

const INVITE_PRESETS = [
  { label: "Single use · 3 days", maxUses: 1, hours: 72 },
  { label: "Group · 10 uses · 7 days", maxUses: 10, hours: 168 },
  { label: "Open · 25 uses · 30 days", maxUses: 25, hours: 720 },
] as const;

const COPY_FEEDBACK_MS = 2500;

type InviteStatus = "Active" | "Expired" | "Exhausted" | "Revoked";

function getInviteStatus(invite: Invite, now = Date.now()): InviteStatus {
  if (invite.revoked_at) return "Revoked";
  const expiresAtMs = Date.parse(invite.expires_at);
  if (Number.isFinite(expiresAtMs) && expiresAtMs <= now) return "Expired";
  if (invite.uses >= invite.max_uses) return "Exhausted";
  return "Active";
}

function statusBadgeClass(status: InviteStatus): string {
  switch (status) {
    case "Active":
      return "border-[var(--shelf-reader-self-ring)]/40 bg-[var(--shelf-reader-self-soft)] text-[var(--shelf-reader-self-text)]";
    case "Expired":
      return "border-line bg-canvas/70 text-muted";
    case "Exhausted":
      return "border-warning-border bg-warning-soft text-warning-text";
    case "Revoked":
      return "border-accent/40 bg-accent/15 text-accent";
  }
}

function formatExpiry(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function formatInviteTimestamp(invite: Invite, status: InviteStatus): string {
  if (status === "Revoked") {
    return invite.revoked_at ? `Revoked ${formatExpiry(invite.revoked_at)}` : "Revoked";
  }
  if (status === "Expired") {
    return `Expired ${formatExpiry(invite.expires_at)}`;
  }
  const expiresAtMs = Date.parse(invite.expires_at);
  if (Number.isFinite(expiresAtMs) && expiresAtMs <= Date.now()) {
    return `Expired ${formatExpiry(invite.expires_at)}`;
  }
  return `Expires ${formatExpiry(invite.expires_at)}`;
}

function resolveJoinUrl(joinUrl: string): string {
  const url = new URL(joinUrl, window.location.origin);
  if (url.origin !== window.location.origin || url.pathname !== "/join" ||
      url.search || url.username || url.password || !extractTokenFromHash(url.hash)) {
    throw new Error("Invalid invite link.");
  }
  return url.href;
}

const DEFAULT_MAX_USES = 1;
const MIN_MAX_USES = 1;
const MAX_MAX_USES = 100;
const DEFAULT_HOURS = 72;
const MIN_HOURS = 1;
const MAX_HOURS = 720;

function formatCreatorName(
  creatorId: string | undefined,
  membersById?: Readonly<Record<string, Member>>,
): string | null {
  if (!creatorId) return null;
  if (!membersById) return null;
  return membersById[creatorId]?.profile.display_name ?? "Former member";
}

export function InvitesPanel({
  spaceId,
  invites,
  membersById,
  memberCount,
  maxMembers = 20,
  canInvite = true,
  hideHeading = false,
  onInviteCreated,
  onInviteRevoked,
  className,
}: InvitesPanelProps) {
  const { showToast } = useToast();
  const maxUsesId = useId();
  const hoursId = useId();
  const activeOnlyId = useId();
  const [maxUses, setMaxUses] = useState(String(DEFAULT_MAX_USES));
  const [hours, setHours] = useState(String(DEFAULT_HOURS));
  const [creating, setCreating] = useState(false);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [confirmRevokeId, setConfirmRevokeId] = useState<string | null>(null);
  const [activeOnly, setActiveOnly] = useState(false);
  const [createdInvite, setCreatedInvite] = useState<{
    id: string;
    url: string;
  } | null>(null);
  const [copiedInviteId, setCopiedInviteId] = useState<string | null>(null);
  const [copyAnnouncement, setCopyAnnouncement] = useState("");
  const [error, setError] = useState<string | null>(null);

  const createdInviteEntry = createdInvite
    ? invites.find((invite) => invite.id === createdInvite.id)
    : undefined;
  const isCreatedInviteInactive = Boolean(
    createdInviteEntry && getInviteStatus(createdInviteEntry) !== "Active",
  );
  const activeCreatedInvite =
    createdInvite && !isCreatedInviteInactive ? createdInvite : null;
  const copied =
    activeCreatedInvite !== null && copiedInviteId === activeCreatedInvite.id;

  const activeCount = invites.filter((invite) => getInviteStatus(invite) === "Active").length;
  const visibleInvites = activeOnly
    ? invites.filter((invite) => getInviteStatus(invite) === "Active")
    : invites;

  useEffect(() => {
    if (!isCreatedInviteInactive) return;
    setCreatedInvite(null);
    setCopiedInviteId(null);
    setCopyAnnouncement("");
  }, [isCreatedInviteInactive]);

  useEffect(() => {
    if (!confirmRevokeId) return;
    const target = invites.find((invite) => invite.id === confirmRevokeId);
    if (!target || getInviteStatus(target) !== "Active") {
      setConfirmRevokeId(null);
    }
  }, [confirmRevokeId, invites]);

  useEffect(() => {
    if (!copiedInviteId) return;
    const timer = window.setTimeout(() => {
      setCopiedInviteId(null);
      setCopyAnnouncement("");
    }, COPY_FEEDBACK_MS);
    return () => window.clearTimeout(timer);
  }, [copiedInviteId]);

  async function handleCreate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canInvite || creating) return;

    const parsedUses = Number(maxUses.trim());
    const parsedHours = Number(hours.trim());

    if (!Number.isInteger(parsedUses) || parsedUses < MIN_MAX_USES || parsedUses > MAX_MAX_USES) {
      setError(`Max uses must be a whole number between ${MIN_MAX_USES} and ${MAX_MAX_USES}.`);
      return;
    }
    if (!Number.isInteger(parsedHours) || parsedHours < MIN_HOURS || parsedHours > MAX_HOURS) {
      setError(`Expiry hours must be a whole number between ${MIN_HOURS} and ${MAX_HOURS}.`);
      return;
    }

    setError(null);
    setCreating(true);
    setCopiedInviteId(null);
    try {
      const { data } = await api.POST("/spaces/{spaceId}/invites", {
        params: { path: { spaceId } },
        body: { max_uses: parsedUses, hours: parsedHours },
      });
      if (!data) throw new Error("Could not create invite link.");
      setCreatedInvite({
        id: data.invite.id,
        url: resolveJoinUrl(data.join_url),
      });
      onInviteCreated?.(data);
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.message : "Could not create invite link.");
    } finally {
      setCreating(false);
    }
  }

  async function handleCopy() {
    if (!activeCreatedInvite) return;
    try {
      if (!navigator.clipboard?.writeText) {
        throw new Error("Clipboard unavailable");
      }
      await navigator.clipboard.writeText(activeCreatedInvite.url);
      setCopiedInviteId(activeCreatedInvite.id);
      setCopyAnnouncement("Invite link copied to clipboard.");
      showToast("Invite link copied");
    } catch {
      setCopyAnnouncement("");
      setError("Could not copy automatically. Select and copy the link manually.");
    }
  }

  async function handleRevoke(inviteId: string) {
    if (revokingId) return;
    setError(null);
    setRevokingId(inviteId);
    try {
      await api.DELETE("/spaces/{spaceId}/invites/{inviteId}", {
        params: { path: { spaceId, inviteId } },
      });
      setConfirmRevokeId((current) => (current === inviteId ? null : current));
      setCreatedInvite((current) => (current?.id === inviteId ? null : current));
      setCopiedInviteId((current) => (current === inviteId ? null : current));
      setCopyAnnouncement("");
      onInviteRevoked?.(inviteId);
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.message : "Could not revoke invite.");
    } finally {
      setRevokingId(null);
    }
  }

  return (
    <section aria-label="Space invites" className={cx("space-y-6", className)}>
      <div>
        {!hideHeading ? <h2 className="font-serif text-xl font-semibold text-ink">Invites</h2> : null}
        <p className={cx("text-sm text-muted", !hideHeading && "mt-0.5")}>
          Invited friends always join as Readers. You can change their permissions afterwards.
        </p>
        {typeof memberCount === "number" && (
          <p className="mt-1 text-xs font-medium text-muted tabular-nums">
            {memberCount >= maxMembers
              ? `This space has all ${maxMembers} members. A spot opens when someone leaves. Existing invite links stay valid and will work once space opens.`
              : `${memberCount}/${maxMembers} members · ${Math.max(0, maxMembers - memberCount)} ${maxMembers - memberCount === 1 ? "spot" : "spots"} open`}
          </p>
        )}
      </div>

      {error ? (
        <ErrorBanner message={error} onDismiss={() => setError(null)} />
      ) : null}

      {canInvite && <form
        onSubmit={(event) => void handleCreate(event)}
        noValidate
        className="space-y-4 rounded-xl border border-line bg-surface p-4"
      >
        <div>
          <p className="mb-2 text-xs font-medium tracking-wide text-muted uppercase">
            Quick presets
          </p>
          <div role="group" aria-label="Invite presets" className="flex flex-wrap gap-1.5">
            {INVITE_PRESETS.map((preset) => {
              const active =
                maxUses.trim() === String(preset.maxUses) &&
                hours.trim() === String(preset.hours);
              return (
                <Button
                  key={preset.label}
                  type="button"
                  size="sm"
                  variant={active ? "primary" : "secondary"}
                  aria-pressed={active}
                  disabled={creating}
                  onClick={() => {
                    setMaxUses(String(preset.maxUses));
                    setHours(String(preset.hours));
                    if (error) setError(null);
                  }}
                >
                  {preset.label}
                </Button>
              );
            })}
          </div>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label htmlFor={maxUsesId} className="block text-sm font-medium text-ink">
              Max uses
            </label>
            <input
              id={maxUsesId}
              type="number"
              inputMode="numeric"
              min={MIN_MAX_USES}
              max={MAX_MAX_USES}
              step={1}
              value={maxUses}
              onChange={(event) => {
                setMaxUses(event.target.value);
                if (error) setError(null);
              }}
              className="mt-1.5 min-h-11 w-full rounded-lg border border-line bg-canvas/50 px-3.5 py-2 text-base text-ink focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent"
            />
            <p className="mt-1 text-xs text-muted">Between 1 and 100 uses</p>
          </div>

          <div>
            <label htmlFor={hoursId} className="block text-sm font-medium text-ink">
              Expires in (hours)
            </label>
            <input
              id={hoursId}
              type="number"
              inputMode="numeric"
              min={MIN_HOURS}
              max={MAX_HOURS}
              step={1}
              value={hours}
              onChange={(event) => {
                setHours(event.target.value);
                if (error) setError(null);
              }}
              className="mt-1.5 min-h-11 w-full rounded-lg border border-line bg-canvas/50 px-3.5 py-2 text-base text-ink focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent"
            />
            <p className="mt-1 text-xs text-muted">Between 1 and 720 hours (30 days)</p>
          </div>
        </div>

        <Button type="submit" variant="primary" disabled={creating}>
          <Link2 className="h-4 w-4" aria-hidden="true" />
          <span>{creating ? "Creating invite..." : "Create invite link"}</span>
        </Button>
      </form>}

      {activeCreatedInvite ? (
        <div
          role="region"
          aria-label="New invite link"
          className="space-y-2.5 rounded-xl border border-accent/40 bg-accent/10 p-4"
        >
          <p className="text-sm font-semibold text-ink">
            Copy this invite link now — it won&apos;t be shown again.
          </p>
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
            <input
              type="text"
              readOnly
              aria-label="Invite join URL"
              value={activeCreatedInvite.url}
              onFocus={(event) => event.currentTarget.select()}
              className="min-h-11 min-w-0 flex-1 rounded-lg border border-line bg-surface px-3 py-2 font-mono text-xs text-ink"
            />
            <Button variant="secondary" size="sm" onClick={() => void handleCopy()}>
              {copied ? (
                <>
                  <Check className="h-4 w-4" aria-hidden="true" />
                  <span>Copied</span>
                </>
              ) : (
                <>
                  <Copy className="h-4 w-4" aria-hidden="true" />
                  <span>Copy link</span>
                </>
              )}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                setCreatedInvite(null);
                setCopiedInviteId(null);
              }}
            >
              Dismiss
            </Button>
          </div>
        </div>
      ) : null}

      <span role="status" aria-live="polite" className="sr-only">
        {copyAnnouncement}
      </span>

      <div className="space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-ink">Existing invites</h3>
          {invites.length > 0 ? (
            <label
              htmlFor={activeOnlyId}
              className="inline-flex min-h-9 cursor-pointer items-center gap-2 rounded-lg border border-line bg-surface px-2.5 py-1 text-xs font-medium text-ink"
            >
              <input
                id={activeOnlyId}
                type="checkbox"
                checked={activeOnly}
                onChange={(event) => setActiveOnly(event.target.checked)}
                className="h-4 w-4 rounded accent-accent"
              />
              <span>Active only ({activeCount})</span>
            </label>
          ) : null}
        </div>
        {invites.length === 0 ? (
          <p className="rounded-lg border border-dashed border-line px-4 py-6 text-center text-sm text-muted">
            No invite links yet.
          </p>
        ) : visibleInvites.length === 0 ? (
          <div className="space-y-2 rounded-lg border border-dashed border-line px-4 py-6 text-center text-sm text-muted">
            <p>No active invite links.</p>
            <Button variant="ghost" size="sm" onClick={() => setActiveOnly(false)}>
              Show all invites
            </Button>
          </div>
        ) : (
          <ul className="space-y-2">
            {visibleInvites.map((invite) => {
              const status = getInviteStatus(invite);
              const isActive = status === "Active";
              const isRevoking = revokingId === invite.id;
              const isConfirming = confirmRevokeId === invite.id;
              const creatorName = formatCreatorName(invite.creator, membersById);

              return (
                <li
                  key={invite.id}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-line bg-surface px-4 py-3"
                >
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={cx(
                          "inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-medium",
                          statusBadgeClass(status),
                        )}
                      >
                        {status}
                      </span>
                      <span className="text-sm font-medium text-ink tabular-nums">
                        {invite.uses} / {invite.max_uses} uses
                      </span>
                      {creatorName ? (
                        <span className="text-xs text-muted">by {creatorName}</span>
                      ) : null}
                    </div>
                    <p className="text-xs text-muted">
                      <span>{formatInviteTimestamp(invite, status)}</span>
                      <span aria-hidden="true"> · </span>
                      <span>Created {formatExpiry(invite.created_at)}</span>
                    </p>
                  </div>

                  {isActive ? (
                    isConfirming ? (
                      <div
                        role="group"
                        aria-label={`Confirm revoke invite (${invite.uses}/${invite.max_uses} uses)`}
                        className="flex flex-wrap items-center gap-2"
                      >
                        <span className="text-xs font-medium text-muted">
                          Revoke this invite?
                        </span>
                        <Button
                          variant="danger"
                          size="sm"
                          disabled={revokingId !== null}
                          onClick={() => void handleRevoke(invite.id)}
                        >
                          {isRevoking ? "Revoking..." : "Confirm revoke"}
                        </Button>
                        <Button
                          variant="secondary"
                          size="sm"
                          disabled={revokingId !== null}
                          onClick={() => setConfirmRevokeId(null)}
                        >
                          Cancel
                        </Button>
                      </div>
                    ) : (
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={revokingId !== null}
                        onClick={() => {
                          setError(null);
                          setConfirmRevokeId(invite.id);
                        }}
                        aria-label={`Revoke invite (${invite.uses}/${invite.max_uses} uses)`}
                        className="text-muted hover:text-accent"
                      >
                        <Trash2 className="h-4 w-4" aria-hidden="true" />
                        <span>Revoke</span>
                      </Button>
                    )
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </section>
  );
}
