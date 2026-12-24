import { useState } from "react";
import { LogOut, Trash2 } from "lucide-react";
import { ApiError, api } from "@/api/client";
import type { components } from "@/api/generated/schema";
import { Avatar, Button, ErrorBanner, cx } from "@/ui";
import {
  FLAG_DESCRIPTORS,
  MEMBER_PRESETS,
  derivePreset,
  type MemberPreset,
  type MemberPresetLabel,
} from "./presets";

type Flags = components["schemas"]["Flags"];
type Member = components["schemas"]["Member"];

export interface MembersPanelProps {
  spaceId: string;
  members: readonly Member[];
  currentUserId: string;
  canManage: boolean;
  hideHeading?: boolean;
  onMemberUpdated?: (member: Member) => void;
  onMemberRemoved?: (userId: string) => void;
  onLeftSpace?: () => void;
  onRefresh?: () => Promise<void> | void;
  className?: string;
}

interface PendingDemotion {
  member: Member;
  nextFlags: Flags;
  label: string;
}

const LAST_OWNER_MESSAGE = "Promote another owner before leaving or demoting yourself.";
const STALE_VERSION_MESSAGE = "This member's permissions changed elsewhere. Please review the latest state and try again.";

function badgeClass(preset: MemberPresetLabel): string {
  switch (preset) {
    case "Owner":
      return "border-accent/40 bg-accent/15 text-accent";
    case "Editor":
      return "border-[#3d5a4c]/40 bg-[#3d5a4c]/15 text-[#294035]";
    case "Reader":
      return "border-[#47597a]/40 bg-[#47597a]/15 text-[#2d3b55]";
    case "Viewer":
      return "border-line bg-canvas/70 text-muted";
    case "Custom":
      return "border-[#7c5c2f]/40 bg-[#7c5c2f]/15 text-[#573f1c]";
  }
}

export function MembersPanel({
  spaceId,
  members,
  currentUserId,
  canManage,
  hideHeading = false,
  onMemberUpdated,
  onMemberRemoved,
  onLeftSpace,
  onRefresh,
  className,
}: MembersPanelProps) {
  const [busyUserId, setBusyUserId] = useState<string | null>(null);
  const [leaving, setLeaving] = useState(false);
  const [confirmRemoveId, setConfirmRemoveId] = useState<string | null>(null);
  const [confirmLeave, setConfirmLeave] = useState(false);
  const [pendingDemotion, setPendingDemotion] = useState<PendingDemotion | null>(null);
  const [error, setError] = useState<string | null>(null);
  const actionsDisabled = busyUserId !== null || leaving;

  async function updateMember(member: Member, nextIsOwner: boolean, nextFlags: Flags) {
    if (!canManage || busyUserId || leaving) return;
    setError(null);
    setBusyUserId(member.profile.id);
    try {
      const { data } = await api.PATCH("/spaces/{spaceId}/members/{userId}", {
        params: { path: { spaceId, userId: member.profile.id } },
        body: {
          version: member.version,
          is_owner: nextIsOwner,
          flags: nextFlags,
        },
      });
      if (!data) throw new Error("Could not update member permissions.");
      setPendingDemotion(null);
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

  function handlePreset(member: Member, preset: MemberPreset) {
    if (actionsDisabled) return;
    const currentPreset = derivePreset(member.is_owner, member.flags);
    if (currentPreset === preset.name) return;
    if (member.is_owner && !preset.is_owner) {
      setError(null);
      setPendingDemotion({
        member,
        nextFlags: { ...preset.flags },
        label: `change role to ${preset.name}`,
      });
      return;
    }
    void updateMember(member, preset.is_owner, { ...preset.flags });
  }

  function handleToggleFlag(member: Member, key: keyof Flags) {
    if (actionsDisabled) return;
    const nextFlags: Flags = {
      ...member.flags,
      [key]: !member.flags[key],
    };
    // Toggling off any flag on an owner demotes them with explicit replacement flags.
    const nextIsOwner = member.is_owner && Object.values(nextFlags).every(Boolean);
    if (member.is_owner && !nextIsOwner) {
      const descriptor = FLAG_DESCRIPTORS.find((item) => item.key === key);
      setError(null);
      setPendingDemotion({
        member,
        nextFlags,
        label: descriptor ? `remove "${descriptor.label}"` : "demote from Owner",
      });
      return;
    }
    void updateMember(member, nextIsOwner, nextFlags);
  }

  async function handleRemove(member: Member) {
    if (!canManage || busyUserId || leaving) return;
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

  async function handleLeave() {
    if (busyUserId || leaving) return;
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
          <p className={cx("text-sm text-muted", !hideHeading && "mt-0.5")}>
            {members.length} {members.length === 1 ? "member" : "members"} in this space.
          </p>
        </div>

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
            onClick={() => {
              setError(null);
              setConfirmLeave(true);
            }}
          >
            <LogOut className="h-4 w-4" aria-hidden="true" />
            <span>Leave space</span>
          </Button>
        )}
      </div>

      {error ? (
        <ErrorBanner message={error} onDismiss={() => setError(null)} />
      ) : null}

      {pendingDemotion ? (
        <div
          role="region"
          aria-label="Confirm owner demotion"
          className="space-y-3 rounded-xl border border-[#7c5c2f]/40 bg-[#7c5c2f]/10 p-4"
        >
          <p className="text-sm font-semibold text-ink">
            Demote {pendingDemotion.member.profile.display_name} from Owner?
          </p>
          <p className="text-sm text-ink/90">
            {pendingDemotion.member.profile.id === currentUserId
              ? "You are about to remove your own owner role"
              : `This will remove ${pendingDemotion.member.profile.display_name}'s owner role`}{" "}
            ({pendingDemotion.label}). Make sure another owner remains if needed.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button
              variant="danger"
              size="sm"
              disabled={actionsDisabled}
              onClick={() =>
                void updateMember(pendingDemotion.member, false, pendingDemotion.nextFlags)
              }
            >
              {busyUserId === pendingDemotion.member.profile.id ? "Demoting..." : "Confirm demote"}
            </Button>
            <Button
              variant="secondary"
              size="sm"
              disabled={actionsDisabled}
              onClick={() => setPendingDemotion(null)}
            >
              Cancel
            </Button>
          </div>
        </div>
      ) : null}

      <ul className="space-y-3">
        {members.map((member) => {
          const userId = member.profile.id;
          const displayName = member.profile.display_name;
          const isYou = userId === currentUserId;
          const preset = derivePreset(member.is_owner, member.flags);
          const isBusy = busyUserId === userId;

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
                          badgeClass(preset),
                        )}
                      >
                        {preset}
                      </span>
                    </div>
                  </div>
                </div>

                {canManage && !isYou ? (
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

              {canManage ? (
                <div className="mt-4 space-y-4 border-t border-line/70 pt-4">
                  <div>
                    <p className="mb-2 text-xs font-medium tracking-wide text-muted uppercase">
                      Role preset
                    </p>
                    <div
                      role="group"
                      aria-label={`Role presets for ${displayName}`}
                      className="flex flex-wrap gap-1.5"
                    >
                      {MEMBER_PRESETS.map((option) => {
                        const active = preset === option.name;
                        return (
                          <Button
                            key={option.name}
                            size="sm"
                            variant={active ? "primary" : "secondary"}
                            aria-pressed={active}
                            disabled={actionsDisabled}
                            onClick={() => handlePreset(member, option)}
                            title={option.description}
                          >
                            {option.name}
                          </Button>
                        );
                      })}
                    </div>
                  </div>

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
                              "flex min-h-11 w-full cursor-pointer items-center justify-between gap-3 rounded-lg border px-3 py-2 text-left text-sm transition-colors reduce-motion focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:cursor-not-allowed disabled:opacity-55",
                              checked
                                ? "border-accent/40 bg-accent/10 text-ink"
                                : "border-line bg-canvas/40 text-muted hover:text-ink",
                            )}
                          >
                            <span className="font-medium">{descriptor.label}</span>
                            <span
                              aria-hidden="true"
                              className={cx(
                                "relative inline-flex h-5 w-9 shrink-0 rounded-full border border-transparent transition-colors reduce-motion",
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
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
