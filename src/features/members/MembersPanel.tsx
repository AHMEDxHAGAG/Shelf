import { OwnershipRequest } from "./OwnershipRequest";
import { ModerationPopover } from "./ModerationPopover";
import { useCallback, useEffect, useId, useState } from "react";
import {
  ArrowRightLeft,
  Ban,
  ExternalLink,
  LogOut,
  MessageSquareOff,
  MicOff,
  PenTool,
  Radio,
  Search,
  Shield,
  Trash2,
} from "lucide-react";
import { ApiError, api } from "@/api/client";
import type { components } from "@/api/generated/schema";
import { Avatar, Button, ErrorBanner, SelectMenu, cx } from "@/ui";
import {
  FLAG_DESCRIPTORS,
  ROLE_DEFAULT_FLAGS,
  ROLE_DESCRIPTIONS,
  ROLE_LABELS,
  assignableRolesFor,
  canKickOrBan,
  canManageBans,
  canManageRoleChange,
  canSoftModerate,
  canToggleModerate,
  formatRestrictionExpiry,
  getEffectiveRole,
  isChatMuted,
  isVoiceMuted,
  roleBadgeClass,
  type SpaceBan,
  type SpaceRole,
} from "./presets";

type Flags = components["schemas"]["Flags"];
type Member = components["schemas"]["Member"];
type PreviousOwnerAction = components["schemas"]["TransferOwnership"]["previous_owner_action"];
export type OwnershipTransferResult = components["schemas"]["TransferOwnershipResult"] & {
  previousOwnerAction: PreviousOwnerAction;
};

export interface MemberReadingStats {
  inProgress: number;
  finished: number;
}

export interface MembersPanelProps {
  spaceId: string;
  spaceRevision?: string;
  members: readonly Member[];
  maxMembers?: number;
  currentUserId: string;
  canManage: boolean;
  hideHeading?: boolean;
  readingStatsByUserId?: Readonly<Record<string, MemberReadingStats>>;
  onOpenPortfolio?: (handle: string) => void;
  onMemberUpdated?: (member: Member) => void;
  onMemberRemoved?: (userId: string) => void;
  onLeftSpace?: () => void;
  onOwnershipTransferred?: (result: OwnershipTransferResult) => void;
  onRefresh?: () => Promise<void> | void;
  className?: string;
}

const PREVIOUS_OWNER_ACTIONS: readonly {
  value: PreviousOwnerAction;
  label: string;
  description: string;
}[] = [
  {
    value: "reader",
    label: "Stay as a Reader",
    description: "You remain in the space with Reader access.",
  },
  {
    value: "leave",
    label: "Leave the space",
    description: "You leave the space and the new owner keeps it.",
  },
];

const LAST_OWNER_MESSAGE = "Transfer ownership before leaving this space.";
const STALE_VERSION_MESSAGE = "This member's permissions changed elsewhere. Please review the latest state and try again.";
const STALE_TRANSFER_MESSAGE = "This space or member changed elsewhere. Please review the latest state and try again.";

function formatJoinedDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

function formatBanExpiry(iso: string | null): string {
  if (!iso) return "Permanent";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return `Until ${date.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  })}`;
}

function getPublicPortfolioHandle(profile: Member["profile"]): string | null {
  if (!profile.portfolio_public || !profile.handle) return null;
  return profile.handle;
}

function formatReadingSummary(stats: MemberReadingStats | undefined): string {
  const inProgress = stats?.inProgress ?? 0;
  const finished = stats?.finished ?? 0;
  if (inProgress === 0 && finished === 0) return "No books in progress";
  const parts: string[] = [];
  if (inProgress > 0) parts.push(`${inProgress} reading`);
  if (finished > 0) parts.push(`${finished} finished`);
  return parts.join(" · ");
}

export function MembersPanel({
  spaceId,
  spaceRevision,
  members,
  maxMembers = 36,
  currentUserId,
  canManage,
  hideHeading = false,
  readingStatsByUserId,
  onOpenPortfolio,
  onMemberUpdated,
  onMemberRemoved,
  onLeftSpace,
  onOwnershipTransferred,
  onRefresh,
  className,
}: MembersPanelProps) {
  const targetSelectId = useId();
  const [activeTab, setActiveTab] = useState<"members" | "bans">("members");
  const [searchQuery, setSearchQuery] = useState("");
  const [busyUserId, setBusyUserId] = useState<string | null>(null);
  const [moderatingUserId, setModeratingUserId] = useState<string | null>(null);
  const [bans, setBans] = useState<SpaceBan[]>([]);
  const [bansLoading, setBansLoading] = useState(false);
  const [bansError, setBansError] = useState<string | null>(null);
  const [unbanningUserId, setUnbanningUserId] = useState<string | null>(null);
  const [leaving, setLeaving] = useState(false);
  const [confirmRemoveId, setConfirmRemoveId] = useState<string | null>(null);
  const [confirmLeave, setConfirmLeave] = useState(false);
  const [requestVersion, setRequestVersion] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [transferOpen, setTransferOpen] = useState(false);
  const [selectedTargetId, setSelectedTargetId] = useState<string | null>(null);
  const [previousOwnerAction, setPreviousOwnerAction] =
    useState<PreviousOwnerAction>("reader");
  const [transferring, setTransferring] = useState(false);
  const [refreshTransferRevision, setRefreshTransferRevision] = useState(false);
  const actionsDisabled = busyUserId !== null || leaving || transferring;

  const currentMember = members.find((member) => member.profile.id === currentUserId);
  const actorRole: SpaceRole = currentMember ? getEffectiveRole(currentMember) : "guest";
  const actorCanModerate = Boolean(currentMember?.can_moderate);
  const currentIsOwner = actorRole === "owner";
  const isSoloOwner = currentIsOwner;
  const allowBansTab = Boolean(currentMember && canManageBans(actorRole, actorCanModerate));
  const assignableRoles = currentMember && canManage ? assignableRolesFor(actorRole) : [];

  const eligibleMembers = members.filter((member) => member.profile.id !== currentUserId);
  const selectedTarget =
    eligibleMembers.find((member) => member.profile.id === selectedTargetId);
  const normalizedQuery = searchQuery.trim().toLocaleLowerCase();
  const filteredMembers = normalizedQuery
    ? members.filter((member) => {
        const roleLabel = ROLE_LABELS[getEffectiveRole(member)];
        const publicHandle = getPublicPortfolioHandle(member.profile) ?? "";
        const haystack = `${member.profile.display_name} ${publicHandle} ${roleLabel}`.toLocaleLowerCase();
        return haystack.includes(normalizedQuery);
      })
    : members;

  const loadBans = useCallback(async () => {
    if (!allowBansTab) return;
    setBansLoading(true);
    setBansError(null);
    try {
      const { data } = await api.GET("/spaces/{spaceId}/bans", {
        params: { path: { spaceId } },
      });
      setBans(data ?? []);
    } catch (cause) {
      setBansError(cause instanceof ApiError ? cause.message : "Could not load banned users.");
    } finally {
      setBansLoading(false);
    }
  }, [allowBansTab, spaceId]);

  useEffect(() => {
    if (!allowBansTab) {
      setActiveTab("members");
      return;
    }
    if (activeTab === "bans") {
      void loadBans();
    }
  }, [activeTab, allowBansTab, loadBans]);

  function openTransfer(action: PreviousOwnerAction) {
    setError(null);
    setConfirmLeave(false);
    setConfirmRemoveId(null);
    setPreviousOwnerAction(action);
    setSelectedTargetId(eligibleMembers[0]?.profile.id ?? null);
    setTransferOpen(true);
  }

  async function patchMember(
    member: Member,
    body: {
      role?: "co_owner" | "editor" | "member" | "guest";
      can_moderate?: boolean;
      flags?: Flags;
      is_owner?: false;
    },
  ) {
    if (!currentMember || member.is_owner || actionsDisabled) return;
    setError(null);
    setBusyUserId(member.profile.id);
    try {
      const { data } = await api.PATCH("/spaces/{spaceId}/members/{userId}", {
        params: { path: { spaceId, userId: member.profile.id } },
        body: {
          version: member.version,
          ...body,
        },
      });
      if (!data) throw new Error("Could not update member permissions.");
      onMemberUpdated?.(data);
    } catch (cause) {
      if (cause instanceof ApiError && cause.code === "last_owner") {
        setError(LAST_OWNER_MESSAGE);
      } else if (cause instanceof ApiError && cause.code === "stale_version") {
        setError(STALE_VERSION_MESSAGE);
        await onRefresh?.();
      } else {
        setError(cause instanceof ApiError ? cause.message : "Could not update member permissions.");
      }
    } finally {
      setBusyUserId(null);
    }
  }

  function handleRoleChange(member: Member, nextRole: SpaceRole) {
    if (nextRole === "owner") return;
    const targetRole = getEffectiveRole(member);
    if (targetRole === nextRole) return;
    if (!canManageRoleChange(actorRole, targetRole, nextRole)) return;
    void patchMember(member, {
      role: nextRole,
      flags: { ...ROLE_DEFAULT_FLAGS[nextRole] },
      can_moderate: nextRole === "co_owner" ? true : nextRole === "editor" ? Boolean(member.can_moderate) : false,
    });
  }

  function handleToggleModerate(member: Member) {
    const targetRole = getEffectiveRole(member);
    if (!canToggleModerate(actorRole, targetRole)) return;
    void patchMember(member, {
      can_moderate: !member.can_moderate,
    });
  }

  function handleToggleFlag(member: Member, key: keyof Flags) {
    const targetRole = getEffectiveRole(member);
    if (!canManageRoleChange(actorRole, targetRole, targetRole)) return;
    if (targetRole === "co_owner") return;
    void patchMember(member, {
      is_owner: false,
      flags: { ...member.flags, [key]: !member.flags[key] },
    });
  }

  async function handleRemove(member: Member) {
    const targetRole = getEffectiveRole(member);
    if (!currentMember || member.is_owner || actionsDisabled) return;
    if (!canManageRoleChange(actorRole, targetRole, "guest")) return;
    setError(null);
    setBusyUserId(member.profile.id);
    try {
      await api.DELETE("/spaces/{spaceId}/members/{userId}", {
        params: {
          path: { spaceId, userId: member.profile.id },
          query: { version: member.version },
        },
      });
      setConfirmRemoveId(null);
      onMemberRemoved?.(member.profile.id);
    } catch (cause) {
      if (cause instanceof ApiError && cause.code === "last_owner") {
        setError(LAST_OWNER_MESSAGE);
      } else if (cause instanceof ApiError && cause.code === "stale_version") {
        setError(STALE_VERSION_MESSAGE);
        await onRefresh?.();
      } else {
        setError(cause instanceof ApiError ? cause.message : "Could not remove member.");
      }
    } finally {
      setBusyUserId(null);
    }
  }

  async function handleUnban(userId: string) {
    if (!allowBansTab || unbanningUserId) return;
    setBansError(null);
    setUnbanningUserId(userId);
    try {
      await api.DELETE("/spaces/{spaceId}/bans/{userId}", {
        params: { path: { spaceId, userId } },
      });
      setBans((prev) => prev.filter((item) => item.user_id !== userId));
      await onRefresh?.();
    } catch (cause) {
      setBansError(cause instanceof ApiError ? cause.message : "Could not unban member.");
    } finally {
      setUnbanningUserId(null);
    }
  }

  function handleLeaveClick() {
    if (actionsDisabled) return;
    if (isSoloOwner) {
      openTransfer("leave");
      return;
    }
    setError(null);
    setConfirmLeave(true);
  }

  async function resolveSpaceRevision(): Promise<string> {
    if (spaceRevision && !refreshTransferRevision) return spaceRevision;
    const { data } = await api.GET("/spaces/{spaceId}", {
      params: { path: { spaceId } },
    });
    if (!data) throw new Error("Could not load the space revision.");
    return data.revision;
  }

  async function handleTransfer() {
    if (!currentIsOwner || transferring || busyUserId || leaving) return;
    const target = selectedTarget;
    if (!target) {
      setError("Choose a member to transfer ownership to.");
      return;
    }
    setError(null);
    setTransferring(true);
    try {
      const revision = await resolveSpaceRevision();
      const { data } = await api.POST("/spaces/{spaceId}/transfer-ownership", {
        params: { path: { spaceId } },
        body: {
          revision,
          target_user_id: target.profile.id,
          target_version: target.version,
          previous_owner_action: previousOwnerAction,
        },
      });
      if (data?.pending) {
        setRequestVersion((n) => n + 1);
        setTransferOpen(false);
        return;
      }
      if (!data?.successor) throw new Error("Could not transfer ownership.");
      const result: OwnershipTransferResult = {
        space: data.space ?? null,
        successor: data.successor,
        previousOwnerAction,
      };
      setTransferOpen(false);
      setConfirmLeave(false);
      if (result.previousOwnerAction === "leave" || result.space === null) {
        onOwnershipTransferred?.(result);
        onLeftSpace?.();
        return;
      }
      onMemberUpdated?.(result.successor);
      onOwnershipTransferred?.(result);
      await onRefresh?.();
    } catch (cause) {
      if (cause instanceof ApiError && cause.code === "stale_version") {
        setRefreshTransferRevision(true);
        setError(STALE_TRANSFER_MESSAGE);
        await onRefresh?.();
      } else if (cause instanceof ApiError && cause.code === "last_owner") {
        setError(LAST_OWNER_MESSAGE);
      } else {
        setError(
          cause instanceof ApiError ? cause.message : "Could not transfer ownership.",
        );
      }
    } finally {
      setTransferring(false);
    }
  }

  async function handleLeave() {
    if (busyUserId || leaving || transferring) return;
    setError(null);
    setLeaving(true);
    try {
      await api.POST("/spaces/{spaceId}/leave", {
        params: { path: { spaceId } },
      });
      setConfirmLeave(false);
      onLeftSpace?.();
    } catch (cause) {
      if (cause instanceof ApiError && cause.code === "last_owner") {
        setError(LAST_OWNER_MESSAGE);
        setConfirmLeave(false);
        setPreviousOwnerAction("leave");
        setSelectedTargetId(eligibleMembers[0]?.profile.id ?? null);
        setTransferOpen(true);
      } else if (cause instanceof ApiError && cause.code === "stale_version") {
        setError(STALE_VERSION_MESSAGE);
        await onRefresh?.();
      } else {
        setError(cause instanceof ApiError ? cause.message : "Could not leave space.");
      }
    } finally {
      setLeaving(false);
    }
  }

  return (
    <section aria-label="Space members" className={cx("space-y-5", className)}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          {!hideHeading ? <h2 className="font-serif text-xl font-semibold text-ink">Members</h2> : null}
          <p className={cx("text-sm text-muted tabular-nums", !hideHeading && "mt-0.5")}>
            {normalizedQuery && activeTab === "members"
              ? `Showing ${filteredMembers.length} of ${members.length} ${members.length === 1 ? "member" : "members"} (${members.length}/${maxMembers} capacity).`
              : `${members.length} of ${maxMembers} ${members.length === 1 ? "member" : "members"} in this space.`}
          </p>
          {members.length >= maxMembers ? (
            <p className="mt-1 text-xs font-medium text-warning-text" role="status">
              This space has all {maxMembers} members. A spot opens when someone leaves.
            </p>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {currentIsOwner && !transferOpen ? (
            <Button
              variant="secondary"
              size="sm"
              disabled={actionsDisabled}
              onClick={() => openTransfer("reader")}
            >
              <ArrowRightLeft className="h-4 w-4" aria-hidden="true" />
              <span>Transfer ownership</span>
            </Button>
          ) : null}
          {confirmLeave ? (
            <div className="flex items-center gap-2">
              <span className="text-xs font-medium text-muted">Leave this space?</span>
              <Button
                variant="danger"
                size="sm"
                disabled={actionsDisabled}
                onClick={() => void handleLeave()}
              >
                {leaving ? "Leaving..." : "Confirm leave"}
              </Button>
              <Button
                variant="secondary"
                size="sm"
                disabled={actionsDisabled}
                onClick={() => setConfirmLeave(false)}
              >
                Cancel
              </Button>
            </div>
          ) : (
            <Button
              variant="secondary"
              size="sm"
              disabled={actionsDisabled}
              onClick={handleLeaveClick}
            >
              <LogOut className="h-4 w-4" aria-hidden="true" />
              <span>Leave space</span>
            </Button>
          )}
        </div>
      </div>

      {allowBansTab ? (
        <div role="tablist" aria-label="Member sections" className="flex items-center gap-1 border-b border-line pb-2">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "members"}
            onClick={() => setActiveTab("members")}
            className={cx(
              "rounded-lg px-3 py-1.5 text-sm font-medium transition-colors",
              activeTab === "members"
                ? "bg-accent/15 text-accent"
                : "text-muted hover:bg-canvas hover:text-ink",
            )}
          >
            Members ({members.length})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "bans"}
            onClick={() => setActiveTab("bans")}
            className={cx(
              "inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm font-medium transition-colors",
              activeTab === "bans"
                ? "bg-accent/15 text-accent"
                : "text-muted hover:bg-canvas hover:text-ink",
            )}
          >
            <Ban className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Banned users</span>
            {bans.length > 0 ? <span className="tabular-nums">({bans.length})</span> : null}
          </button>
        </div>
      ) : null}

      {error ? (
        <ErrorBanner message={error} onDismiss={() => setError(null)} />
      ) : null}

      <OwnershipRequest key={spaceId} spaceId={spaceId} userId={currentUserId} version={requestVersion} />

      {transferOpen && currentIsOwner ? (
        <div
          role="region"
          aria-label="Transfer ownership"
          className="space-y-4 rounded-xl border border-accent/40 bg-accent/10 p-4"
        >
          <div className="space-y-1">
            <p className="text-sm font-semibold text-ink">Transfer ownership</p>
            <p className="text-sm text-ink/90">
              {isSoloOwner && previousOwnerAction === "leave"
                ? "You are the only owner, so you cannot leave until ownership is transferred. Choose a new owner to continue."
                : "Choose the member who will take over the space and its storage."}
            </p>
          </div>

          <p className="text-sm text-muted">
            With Drive connected, the recipient has 24 hours to accept in Members and copy every PDF, including archived books, to their Drive. You remain owner until verification finishes. Original files stay in your Drive. Without Drive, an empty library transfers immediately.
          </p>
          {eligibleMembers.length === 0 ? (
            <p className="text-sm text-ink/90">
              No other active members can take ownership yet. Invite someone to this
              space first, then transfer ownership.
            </p>
          ) : (
            <>
              <div>
                <label htmlFor={targetSelectId} className="block text-sm font-medium text-ink">
                  New owner
                </label>
                <SelectMenu
                  id={targetSelectId}
                  value={selectedTarget?.profile.id ?? ""}
                  disabled={actionsDisabled}
                  placeholder="Choose a member"
                  onChange={(value) => {
                    setSelectedTargetId(value);
                    if (error) setError(null);
                  }}
                  options={eligibleMembers.map((member) => ({
                    value: member.profile.id,
                    label: `${member.profile.display_name} (${ROLE_LABELS[getEffectiveRole(member)]})`,
                  }))}
                  className="mt-1.5 w-full"
                />
              </div>

              <fieldset>
                <legend className="text-sm font-medium text-ink">
                  What happens to you after the transfer?
                </legend>
                <div className="mt-2 space-y-2">
                  {PREVIOUS_OWNER_ACTIONS.map((option) => (
                    <label
                      key={option.value}
                      className={cx(
                        "flex min-h-11 cursor-pointer items-start gap-3 rounded-lg border px-3 py-2 text-sm transition-colors reduce-motion focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-accent",
                        previousOwnerAction === option.value
                          ? "border-accent/40 bg-accent/10 text-ink"
                          : "border-line bg-canvas/40 text-muted hover:text-ink",
                      )}
                    >
                      <input
                        type="radio"
                        name="previous-owner-action"
                        value={option.value}
                        aria-label={option.label}
                        checked={previousOwnerAction === option.value}
                        disabled={actionsDisabled}
                        onChange={() => {
                          setPreviousOwnerAction(option.value);
                          if (error) setError(null);
                        }}
                        className="mt-0.5 h-4 w-4 shrink-0 accent-accent"
                      />
                      <span>
                        <span className="font-medium">{option.label}</span>
                        <span className="block text-xs">{option.description}</span>
                      </span>
                    </label>
                  ))}
                </div>
              </fieldset>

              {selectedTarget ? (
                <p className="text-sm text-ink/90">
                  Transfer ownership to {selectedTarget.profile.display_name}?{" "}
                  {previousOwnerAction === "reader"
                    ? "You will stay in the space as a Reader."
                    : "You will leave the space."}
                </p>
              ) : null}
            </>
          )}

          <div className="flex flex-wrap gap-2">
            <Button
              variant={previousOwnerAction === "leave" ? "danger" : "primary"}
              size="sm"
              disabled={actionsDisabled || eligibleMembers.length === 0 || !selectedTarget}
              onClick={() => void handleTransfer()}
            >
              {transferring ? "Transferring..." : "Confirm transfer"}
            </Button>
            <Button
              variant="secondary"
              size="sm"
              disabled={actionsDisabled}
              onClick={() => setTransferOpen(false)}
            >
              Cancel
            </Button>
          </div>
        </div>
      ) : null}

      {activeTab === "bans" && allowBansTab ? (
        <div role="tabpanel" aria-label="Banned users" className="space-y-3">
          {bansError ? (
            <ErrorBanner message={bansError} onDismiss={() => setBansError(null)} />
          ) : null}
          {bansLoading ? (
            <p className="py-6 text-center text-sm text-muted">Loading banned users...</p>
          ) : bans.length === 0 ? (
            <div className="rounded-xl border border-dashed border-line px-4 py-8 text-center text-sm text-muted">
              No users are currently banned from this space.
            </div>
          ) : (
            <ul className="space-y-2">
              {bans.map((ban) => (
                <li
                  key={ban.user_id}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line bg-surface p-3.5"
                >
                  <div className="flex min-w-0 items-center gap-3">
                    <Avatar name={ban.display_name} avatarUrl={ban.avatar_url} size="sm" />
                    <div className="min-w-0">
                      <p className="truncate font-medium text-ink">{ban.display_name}</p>
                      <p className="text-xs text-muted">
                        {formatBanExpiry(ban.expires_at)}
                        {ban.banned_by_name ? ` · Banned by ${ban.banned_by_name}` : ""}
                      </p>
                      {ban.reason ? (
                        <p className="mt-1 text-xs text-ink/85">Reason: {ban.reason}</p>
                      ) : null}
                    </div>
                  </div>
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={unbanningUserId !== null}
                    onClick={() => void handleUnban(ban.user_id)}
                  >
                    {unbanningUserId === ban.user_id ? "Unbanning..." : "Unban"}
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : (
        <>
          {members.length > 0 ? (
            <label className="flex min-h-10 w-full items-center gap-2 rounded-lg border border-line bg-canvas/50 px-3 text-muted focus-within:border-accent sm:max-w-xs">
              <Search className="h-4 w-4 shrink-0" aria-hidden="true" />
              <input
                type="search"
                aria-label="Search members"
                placeholder="Search name, role, or handle..."
                value={searchQuery}
                onChange={(event) => setSearchQuery(event.target.value)}
                className="h-full min-w-0 flex-1 bg-transparent py-2 text-sm text-ink placeholder:text-muted/80 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
              />
            </label>
          ) : null}

          {filteredMembers.length === 0 && normalizedQuery ? (
            <div className="space-y-2 rounded-xl border border-dashed border-line px-4 py-8 text-center text-sm text-muted">
              <p>No members match &ldquo;{searchQuery.trim()}&rdquo;.</p>
              <Button variant="ghost" size="sm" onClick={() => setSearchQuery("")}>
                Clear search
              </Button>
            </div>
          ) : (
            <ul className="space-y-3">
              {filteredMembers.map((member) => {
                const userId = member.profile.id;
                const displayName = member.profile.display_name;
                const isYou = userId === currentUserId;
                const targetRole = getEffectiveRole(member);
                const roleLabel = ROLE_LABELS[targetRole];
                const isBusy = busyUserId === userId;
                const portfolioHandle = getPublicPortfolioHandle(member.profile);
                const portfolioHref = portfolioHandle
                  ? `/u/${encodeURIComponent(portfolioHandle.toLowerCase())}`
                  : null;
                const readingStats = readingStatsByUserId
                  ? readingStatsByUserId[userId]
                  : undefined;

                const canEditTargetRole =
                  Boolean(currentMember) &&
                  canManage &&
                  !isYou &&
                  !member.is_owner &&
                  canManageRoleChange(actorRole, targetRole, targetRole);
                const canRemoveTarget =
                  Boolean(currentMember) &&
                  canManage &&
                  !isYou &&
                  !member.is_owner &&
                  canManageRoleChange(actorRole, targetRole, "guest");
                const canModerateTarget =
                  Boolean(currentMember) &&
                  !isYou &&
                  !member.is_owner &&
                  (canSoftModerate(actorRole, targetRole) ||
                    canKickOrBan(actorRole, actorCanModerate, targetRole));
                const canToggleTargetMod =
                  Boolean(currentMember) &&
                  canManage &&
                  !isYou &&
                  canToggleModerate(actorRole, targetRole);

                const voiceMuted = isVoiceMuted(member.restrictions);
                const chatMuted = isChatMuted(member.restrictions);
                const wbLocked = Boolean(member.restrictions?.whiteboard_locked);
                const radioLocked = Boolean(member.restrictions?.radio_locked);

                return (
                  <li
                    key={userId}
                    className="rounded-xl border border-line bg-surface p-4 shadow-xs"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div className="flex min-w-0 items-center gap-3">
                        <Avatar
                          name={displayName}
                          avatarUrl={member.profile.avatar_url}
                          size="md"
                        />
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="truncate font-medium text-ink">
                              {displayName}
                            </span>
                            {isYou ? (
                              <span className="text-xs font-normal text-muted">(you)</span>
                            ) : null}
                            <span
                              className={cx(
                                "inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-medium",
                                roleBadgeClass(targetRole),
                              )}
                            >
                              {roleLabel}
                            </span>
                            {targetRole === "editor" && member.can_moderate ? (
                              <span className="inline-flex items-center gap-1 rounded-full border border-accent/30 bg-accent/10 px-2 py-0.5 text-[11px] font-medium text-accent">
                                <Shield className="h-3 w-3" aria-hidden="true" />
                                Mod
                              </span>
                            ) : null}
                            {voiceMuted ? (
                              <span
                                title={`Voice muted ${formatRestrictionExpiry(member.restrictions?.voice_muted_until, Boolean(member.restrictions?.voice_muted_forever))}`}
                                className="inline-flex items-center gap-1 rounded-full border border-warning-border bg-warning-soft px-2 py-0.5 text-[11px] font-medium text-warning-text"
                              >
                                <MicOff className="h-3 w-3" aria-hidden="true" />
                                Voice muted
                              </span>
                            ) : null}
                            {chatMuted ? (
                              <span
                                title={`Chat muted ${formatRestrictionExpiry(member.restrictions?.chat_muted_until, Boolean(member.restrictions?.chat_muted_forever))}`}
                                className="inline-flex items-center gap-1 rounded-full border border-warning-border bg-warning-soft px-2 py-0.5 text-[11px] font-medium text-warning-text"
                              >
                                <MessageSquareOff className="h-3 w-3" aria-hidden="true" />
                                Chat muted
                              </span>
                            ) : null}
                            {wbLocked ? (
                              <span className="inline-flex items-center gap-1 rounded-full border border-warning-border bg-warning-soft px-2 py-0.5 text-[11px] font-medium text-warning-text">
                                <PenTool className="h-3 w-3" aria-hidden="true" />
                                WB locked
                              </span>
                            ) : null}
                            {radioLocked ? (
                              <span className="inline-flex items-center gap-1 rounded-full border border-warning-border bg-warning-soft px-2 py-0.5 text-[11px] font-medium text-warning-text">
                                <Radio className="h-3 w-3" aria-hidden="true" />
                                Radio locked
                              </span>
                            ) : null}
                            {portfolioHref && portfolioHandle ? (
                              <a
                                href={portfolioHref}
                                aria-label={`View ${displayName}'s reading portfolio`}
                                onClick={(event) => {
                                  if (
                                    onOpenPortfolio &&
                                    !event.metaKey &&
                                    !event.ctrlKey &&
                                    !event.shiftKey &&
                                    !event.altKey &&
                                    event.button === 0
                                  ) {
                                    event.preventDefault();
                                    onOpenPortfolio(portfolioHandle);
                                  }
                                }}
                                className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-xs font-medium text-accent hover:bg-accent/10 hover:underline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent"
                              >
                                <span>@{portfolioHandle}</span>
                                <ExternalLink className="h-3 w-3 shrink-0" aria-hidden="true" />
                              </a>
                            ) : null}
                          </div>
                          <p className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted tabular-nums">
                            <span>Joined {formatJoinedDate(member.joined_at)}</span>
                            {readingStatsByUserId ? (
                              <>
                                <span aria-hidden="true">·</span>
                                <span>{formatReadingSummary(readingStats)}</span>
                              </>
                            ) : null}
                          </p>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5">
                        {canModerateTarget ? (
                          <Button
                            variant={moderatingUserId === userId ? "primary" : "secondary"}
                            size="sm"
                            disabled={actionsDisabled}
                            onClick={() =>
                              setModeratingUserId((cur) => (cur === userId ? null : userId))
                            }
                            aria-expanded={moderatingUserId === userId}
                            aria-label={`Moderate ${displayName}`}
                          >
                            <Shield className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>Moderate</span>
                          </Button>
                        ) : null}

                        {canRemoveTarget ? (
                          confirmRemoveId === userId ? (
                            <div className="flex items-center gap-2">
                              <Button
                                variant="danger"
                                size="sm"
                                disabled={actionsDisabled}
                                onClick={() => void handleRemove(member)}
                              >
                                {isBusy ? "Removing..." : "Confirm remove"}
                              </Button>
                              <Button
                                variant="secondary"
                                size="sm"
                                disabled={actionsDisabled}
                                onClick={() => setConfirmRemoveId(null)}
                              >
                                Cancel
                              </Button>
                            </div>
                          ) : (
                            <Button
                              variant="ghost"
                              size="sm"
                              disabled={actionsDisabled}
                              onClick={() => {
                                setError(null);
                                setConfirmRemoveId(userId);
                              }}
                              aria-label={`Remove ${displayName}`}
                              className="text-muted hover:text-accent"
                            >
                              <Trash2 className="h-4 w-4" aria-hidden="true" />
                              <span>Remove</span>
                            </Button>
                          )
                        ) : null}
                      </div>
                    </div>

                    {moderatingUserId === userId && currentMember && canModerateTarget ? (
                      <ModerationPopover
                        spaceId={spaceId}
                        actor={currentMember}
                        target={member}
                        className="mt-3"
                        onClose={() => setModeratingUserId(null)}
                        onModerated={(action, updated) => {
                          if (action === "restrict" && updated) {
                            onMemberUpdated?.(updated);
                          } else if (action === "kick" || action === "ban") {
                            onMemberRemoved?.(userId);
                            void onRefresh?.();
                            if (activeTab === "bans") void loadBans();
                          }
                        }}
                      />
                    ) : null}

                    {canEditTargetRole ? (
                      <div className="mt-4 space-y-4 border-t border-line/70 pt-4">
                        <div className="flex flex-wrap items-end justify-between gap-3">
                          <div className="min-w-0 flex-1">
                            <p className="mb-2 text-xs font-medium tracking-wide text-muted uppercase">
                              Role
                            </p>
                            <div
                              role="group"
                              aria-label={`Role for ${displayName}`}
                              className="flex flex-wrap gap-1.5"
                            >
                              {assignableRoles.map((option) => {
                                const active = targetRole === option;
                                return (
                                  <Button
                                    key={option}
                                    size="sm"
                                    variant={active ? "primary" : "secondary"}
                                    aria-pressed={active}
                                    disabled={actionsDisabled}
                                    onClick={() => handleRoleChange(member, option)}
                                    title={ROLE_DESCRIPTIONS[option]}
                                  >
                                    {ROLE_LABELS[option]}
                                  </Button>
                                );
                              })}
                            </div>
                          </div>

                          {canToggleTargetMod ? (
                            <button
                              type="button"
                              role="switch"
                              aria-checked={Boolean(member.can_moderate)}
                              aria-label={`Allow ${displayName} to kick and ban lower ranks`}
                              disabled={actionsDisabled}
                              onClick={() => handleToggleModerate(member)}
                              className={cx(
                                "flex min-h-10 cursor-pointer items-center gap-3 rounded-lg border px-3 py-2 text-left text-xs transition-colors reduce-motion focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:cursor-not-allowed disabled:opacity-55",
                                member.can_moderate
                                  ? "border-accent/40 bg-accent/10 text-ink"
                                  : "border-line bg-canvas/40 text-muted hover:text-ink",
                              )}
                            >
                              <span className="font-medium">Can kick &amp; ban</span>
                              <span
                                aria-hidden="true"
                                className={cx(
                                  "relative inline-flex h-5 w-9 shrink-0 rounded-full border border-transparent transition-colors reduce-motion",
                                  member.can_moderate ? "bg-accent" : "bg-line",
                                )}
                              >
                                <span
                                  className={cx(
                                    "pointer-events-none mt-[1px] inline-block h-4 w-4 rounded-full bg-surface shadow transition-transform reduce-motion",
                                    member.can_moderate ? "translate-x-4" : "translate-x-0.5",
                                  )}
                                />
                              </span>
                            </button>
                          ) : null}
                        </div>

                        {targetRole !== "co_owner" ? (
                          <div>
                            <p className="mb-2 text-xs font-medium tracking-wide text-muted uppercase">
                              Permissions
                            </p>
                            <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                              {FLAG_DESCRIPTORS.map((descriptor) => {
                                const checked = member.flags[descriptor.key];
                                return (
                                  <button
                                    key={descriptor.key}
                                    type="button"
                                    role="switch"
                                    aria-checked={checked}
                                    aria-label={`${descriptor.label} for ${displayName}`}
                                    disabled={actionsDisabled}
                                    onClick={() => handleToggleFlag(member, descriptor.key)}
                                    className={cx(
                                      "flex min-h-11 w-full cursor-pointer items-start justify-between gap-3 rounded-lg border px-3 py-2 text-left text-sm transition-colors reduce-motion focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:cursor-not-allowed disabled:opacity-55",
                                      checked
                                        ? "border-accent/40 bg-accent/10 text-ink"
                                        : "border-line bg-canvas/40 text-muted hover:text-ink",
                                    )}
                                  >
                                    <span className="min-w-0">
                                      <span className="block font-medium">{descriptor.label}</span>
                                      <span className="mt-0.5 block text-xs font-normal text-muted">
                                        {descriptor.description}
                                      </span>
                                    </span>
                                    <span
                                      aria-hidden="true"
                                      className={cx(
                                        "relative mt-0.5 inline-flex h-5 w-9 shrink-0 rounded-full border border-transparent transition-colors reduce-motion",
                                        checked ? "bg-accent" : "bg-line",
                                      )}
                                    >
                                      <span
                                        className={cx(
                                          "pointer-events-none inline-block h-4 w-4 rounded-full bg-surface shadow transition-transform reduce-motion",
                                          checked ? "translate-x-4" : "translate-x-0.5",
                                          "mt-[1px]",
                                        )}
                                      />
                                    </span>
                                  </button>
                                );
                              })}
                            </div>
                          </div>
                        ) : (
                          <p className="text-xs text-muted">
                            Co-Owners share space settings, invites, curation, and moderation. Only the primary Owner manages Google Drive, transfers ownership, or deletes the space.
                          </p>
                        )}
                      </div>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          )}
        </>
      )}
    </section>
  );
}
