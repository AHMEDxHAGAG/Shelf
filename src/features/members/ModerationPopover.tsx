import { useEffect, useState } from "react";
import {
  Ban,
  MessageSquareOff,
  MicOff,
  PenTool,
  Radio,
  Shield,
  UserX,
  X,
} from "lucide-react";
import { ApiError, api } from "@/api/client";
import type { components } from "@/api/generated/schema";
import { Button, ErrorBanner, cx } from "@/ui";
import {
  ROLE_LABELS,
  canKickOrBan,
  canSoftModerate,
  formatRestrictionExpiry,
  getEffectiveRole,
  isChatMuted,
  isVoiceMuted,
  roleBadgeClass,
} from "./presets";

type Member = components["schemas"]["Member"];
type Restrictions = components["schemas"]["MemberRestrictions"];

export type DurationPreset = "10m" | "1h" | "24h" | "forever";

const DURATION_PRESETS: readonly { value: DurationPreset; label: string; ms: number | null }[] = [
  { value: "10m", label: "10m", ms: 10 * 60_000 },
  { value: "1h", label: "1h", ms: 60 * 60_000 },
  { value: "24h", label: "24h", ms: 24 * 60 * 60_000 },
  { value: "forever", label: "Until unmuted", ms: null },
];

function computeExpiryIso(preset: DurationPreset): string | null {
  const found = DURATION_PRESETS.find((item) => item.value === preset);
  if (!found || found.ms === null) return null;
  return new Date(Date.now() + found.ms).toISOString();
}

export interface ModerationPopoverProps {
  spaceId: string;
  actor: Member;
  target: Member;
  onClose: () => void;
  onModerated?: (action: "kick" | "ban" | "restrict", updated?: Member) => void;
  className?: string;
}

export function ModerationPopover({
  spaceId,
  actor,
  target,
  onClose,
  onModerated,
  className,
}: ModerationPopoverProps) {
  const [duration, setDuration] = useState<DurationPreset>("1h");
  const [reason, setReason] = useState(target.restrictions?.reason ?? "");
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const actorRole = getEffectiveRole(actor);
  const targetRole = getEffectiveRole(target);
  const allowSoftMod = canSoftModerate(actorRole, targetRole);
  const allowKickBan = canKickOrBan(actorRole, Boolean(actor.can_moderate), targetRole);
  const current: Restrictions | undefined = target.restrictions;
  const voiceMuted = isVoiceMuted(current);
  const chatMuted = isChatMuted(current);
  const wbLocked = Boolean(current?.whiteboard_locked);
  const radioLocked = Boolean(current?.radio_locked);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [onClose]);

  if (!allowSoftMod && !allowKickBan) return null;

  async function applyRestrictions(
    actionKey: string,
    patch: {
      voiceMuted?: boolean;
      chatMuted?: boolean;
      whiteboardLocked?: boolean;
      radioLocked?: boolean;
    },
  ) {
    if (busyAction) return;
    setError(null);
    setBusyAction(actionKey);
    try {
      const nextVoiceMuted = patch.voiceMuted ?? voiceMuted;
      const nextChatMuted = patch.chatMuted ?? chatMuted;
      const nextVoiceForever =
        patch.voiceMuted !== undefined
          ? patch.voiceMuted && duration === "forever"
          : Boolean(current?.voice_muted_forever);
      const nextVoiceUntil =
        patch.voiceMuted !== undefined
          ? patch.voiceMuted && duration !== "forever"
            ? computeExpiryIso(duration)
            : null
          : nextVoiceMuted && !nextVoiceForever
            ? (current?.voice_muted_until ?? null)
            : null;

      const nextChatForever =
        patch.chatMuted !== undefined
          ? patch.chatMuted && duration === "forever"
          : Boolean(current?.chat_muted_forever);
      const nextChatUntil =
        patch.chatMuted !== undefined
          ? patch.chatMuted && duration !== "forever"
            ? computeExpiryIso(duration)
            : null
          : nextChatMuted && !nextChatForever
            ? (current?.chat_muted_until ?? null)
            : null;

      const { data } = await api.PUT("/spaces/{spaceId}/members/{userId}/restrictions", {
        params: { path: { spaceId, userId: target.profile.id } },
        body: {
          voice_muted_until: nextVoiceUntil,
          voice_muted_forever: nextVoiceForever,
          chat_muted_until: nextChatUntil,
          chat_muted_forever: nextChatForever,
          whiteboard_locked: patch.whiteboardLocked ?? wbLocked,
          radio_locked: patch.radioLocked ?? radioLocked,
          reason: reason.trim(),
        },
      });
      if (!data) throw new Error("Could not update restrictions.");
      onModerated?.("restrict", data);
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.message : "Could not update restrictions.");
    } finally {
      setBusyAction(null);
    }
  }

  async function handleKick() {
    if (!allowKickBan || busyAction) return;
    setError(null);
    setBusyAction("kick");
    try {
      await api.POST("/spaces/{spaceId}/members/{userId}/kick", {
        params: { path: { spaceId, userId: target.profile.id } },
        body: { reason: reason.trim() },
      });
      onModerated?.("kick");
      onClose();
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.message : "Could not kick member.");
    } finally {
      setBusyAction(null);
    }
  }

  async function handleBan() {
    if (!allowKickBan || busyAction) return;
    setError(null);
    setBusyAction("ban");
    try {
      await api.POST("/spaces/{spaceId}/members/{userId}/ban", {
        params: { path: { spaceId, userId: target.profile.id } },
        body: {
          reason: reason.trim(),
          expires_at: duration === "forever" ? null : computeExpiryIso(duration),
        },
      });
      onModerated?.("ban");
      onClose();
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.message : "Could not ban member.");
    } finally {
      setBusyAction(null);
    }
  }

  return (
    <div
      role="dialog"
      aria-label={`Moderate ${target.profile.display_name}`}
      className={cx(
        "space-y-3 rounded-xl border border-line bg-surface p-3 text-sm text-ink shadow-lg",
        className,
      )}
    >
      <div className="flex items-center justify-between gap-2 border-b border-line/70 pb-2">
        <div className="flex min-w-0 items-center gap-2">
          <Shield className="h-4 w-4 shrink-0 text-accent" aria-hidden="true" />
          <span className="truncate font-semibold">{target.profile.display_name}</span>
          <span
            className={cx(
              "inline-flex shrink-0 items-center rounded-full border px-2 py-0.5 text-[10px] font-medium",
              roleBadgeClass(targetRole),
            )}
          >
            {ROLE_LABELS[targetRole]}
          </span>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close moderation menu"
          className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-muted hover:bg-canvas hover:text-ink"
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>

      {error ? <ErrorBanner message={error} onDismiss={() => setError(null)} /> : null}

      <div className="space-y-1.5">
        <p className="text-[11px] font-medium tracking-wide text-muted uppercase">Duration</p>
        <div role="group" aria-label="Moderation duration" className="grid grid-cols-2 gap-1 sm:grid-cols-4">
          {DURATION_PRESETS.map((preset) => {
            const active = duration === preset.value;
            return (
              <button
                key={preset.value}
                type="button"
                aria-pressed={active}
                disabled={busyAction !== null}
                onClick={() => setDuration(preset.value)}
                className={cx(
                  "rounded-lg border px-2 py-1.5 text-xs font-medium transition-colors",
                  active
                    ? "border-accent bg-accent/15 text-accent"
                    : "border-line bg-canvas/50 text-muted hover:text-ink",
                )}
              >
                {preset.label}
              </button>
            );
          })}
        </div>
      </div>

      <label className="block space-y-1">
        <span className="text-[11px] font-medium tracking-wide text-muted uppercase">
          Reason (optional)
        </span>
        <input
          type="text"
          maxLength={500}
          value={reason}
          disabled={busyAction !== null}
          onChange={(event) => setReason(event.target.value)}
          placeholder="Add a brief note..."
          className="w-full rounded-lg border border-line bg-canvas/60 px-2.5 py-1.5 text-xs text-ink placeholder:text-muted/80 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent"
        />
      </label>

      {allowSoftMod ? (
        <div className="grid grid-cols-2 gap-1.5">
          <Button
            size="sm"
            variant={voiceMuted ? "primary" : "secondary"}
            disabled={busyAction !== null}
            onClick={() => void applyRestrictions("voice", { voiceMuted: !voiceMuted })}
            aria-pressed={voiceMuted}
            className="justify-start text-xs"
          >
            <MicOff className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span className="truncate">{voiceMuted ? "Unmute voice" : "Mute voice"}</span>
          </Button>
          <Button
            size="sm"
            variant={chatMuted ? "primary" : "secondary"}
            disabled={busyAction !== null}
            onClick={() => void applyRestrictions("chat", { chatMuted: !chatMuted })}
            aria-pressed={chatMuted}
            className="justify-start text-xs"
          >
            <MessageSquareOff className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span className="truncate">{chatMuted ? "Unmute chat" : "Mute chat"}</span>
          </Button>
          <Button
            size="sm"
            variant={wbLocked ? "primary" : "secondary"}
            disabled={busyAction !== null}
            onClick={() => void applyRestrictions("wb", { whiteboardLocked: !wbLocked })}
            aria-pressed={wbLocked}
            className="justify-start text-xs"
          >
            <PenTool className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span className="truncate">{wbLocked ? "Unlock board" : "Lock board"}</span>
          </Button>
          <Button
            size="sm"
            variant={radioLocked ? "primary" : "secondary"}
            disabled={busyAction !== null}
            onClick={() => void applyRestrictions("radio", { radioLocked: !radioLocked })}
            aria-pressed={radioLocked}
            className="justify-start text-xs"
          >
            <Radio className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span className="truncate">{radioLocked ? "Unlock radio" : "Lock radio"}</span>
          </Button>
        </div>
      ) : null}

      {(voiceMuted || chatMuted) && (
        <p className="text-[11px] text-muted">
          {voiceMuted
            ? `Voice muted ${formatRestrictionExpiry(current?.voice_muted_until, Boolean(current?.voice_muted_forever))}. `
            : ""}
          {chatMuted
            ? `Chat muted ${formatRestrictionExpiry(current?.chat_muted_until, Boolean(current?.chat_muted_forever))}.`
            : ""}
        </p>
      )}

      {allowKickBan ? (
        <div className="flex flex-wrap items-center gap-1.5 border-t border-line/70 pt-2">
          <Button
            size="sm"
            variant="secondary"
            disabled={busyAction !== null}
            onClick={() => void handleKick()}
            className="flex-1 text-xs"
          >
            <UserX className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>{busyAction === "kick" ? "Kicking..." : "Kick"}</span>
          </Button>
          <Button
            size="sm"
            variant="danger"
            disabled={busyAction !== null}
            onClick={() => void handleBan()}
            className="flex-1 text-xs"
          >
            <Ban className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>
              {busyAction === "ban"
                ? "Banning..."
                : duration === "forever"
                  ? "Ban permanently"
                  : `Ban ${duration}`}
            </span>
          </Button>
        </div>
      ) : null}
    </div>
  );
}
