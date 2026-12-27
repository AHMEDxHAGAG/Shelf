import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Minus, Smile } from "lucide-react";
import type { components } from "@/api/generated/schema";
import type { RoomPose } from "./navigation";
import type { RoomPresenceValue } from "./useRoomPresence";
import {
  EMOTE_COOLDOWN_MS,
  EMOTE_LIST,
  findNearestBonkTarget,
  type EmoteInput,
} from "./emotes";
import "./emotes.css";

type Member = components["schemas"]["Member"];

export interface EmotePickerProps {
  presence: RoomPresenceValue;
  members: Readonly<Record<string, Member>>;
  currentUserId: string;
  localPose?: RoomPose;
  hidden: boolean;
  announcement?: string | null;
  onBonkError?: (message: string) => void;
}

export function EmotePicker({
  presence,
  members,
  currentUserId,
  localPose,
  hidden,
  announcement,
}: EmotePickerProps) {
  const [open, setOpen] = useState(false);
  const [sending, setSending] = useState(false);
  const [cooldownUntil, setCooldownUntil] = useState(0);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [error, setError] = useState<string | null>(null);
  const launcherRef = useRef<HTMLButtonElement>(null);
  const panelId = useId();
  const bonkHintId = useId();

  useEffect(() => {
    if (hidden) setOpen(false);
  }, [hidden]);

  useEffect(() => {
    if (cooldownUntil <= Date.now()) return;
    setNowMs(Date.now());
    const timer = window.setInterval(() => {
      const current = Date.now();
      setNowMs(current);
      if (current >= cooldownUntil) {
        window.clearInterval(timer);
      }
    }, 250);
    return () => window.clearInterval(timer);
  }, [cooldownUntil]);

  const cooldownLeftSec = Math.max(0, Math.ceil((cooldownUntil - nowMs) / 1000));
  const onCooldown = cooldownLeftSec > 0;
  const connected = presence.status === "live" && Boolean(presence.sendEmote);
  const browsing = presence.myState === "browsing";
  const canEmote = connected && browsing;

  const effectivePose = useMemo<RoomPose | undefined>(() => {
    if (localPose) return localPose;
    return presence.roster.find((entry) => entry.user_id === currentUserId)?.pose;
  }, [currentUserId, localPose, presence.roster]);

  const bonkTarget = useMemo(
    () => findNearestBonkTarget(currentUserId, effectivePose, presence.roster),
    [currentUserId, effectivePose, presence.roster],
  );

  const bonkTargetName = bonkTarget.userId
    ? members[bonkTarget.userId]?.profile.display_name ?? "friend"
    : null;
  const blockedName = bonkTarget.blockedUserId
    ? members[bonkTarget.blockedUserId]?.profile.display_name ?? "That friend"
    : null;

  const bonkHint =
    bonkTarget.reason === "ok"
      ? `Nearby: ${bonkTargetName}`
      : bonkTarget.reason === "opted_out"
        ? `${blockedName} turned off bonks`
        : bonkTarget.reason === "no_pose"
          ? "Walk in room first"
          : "No friend nearby";

  const noBonks = Boolean(presence.blockTargetedEmotes);

  const close = () => {
    setOpen(false);
    requestAnimationFrame(() => launcherRef.current?.focus());
  };

  async function trigger(input: EmoteInput) {
    if (!canEmote || sending || onCooldown) return;
    setError(null);
    setSending(true);
    try {
      const ok = await presence.sendEmote?.(input);
      if (ok) {
        const until = Date.now() + EMOTE_COOLDOWN_MS;
        setNowMs(Date.now());
        setCooldownUntil(until);
      } else {
        setError(
          input.kind === "bonk"
            ? "Could not bonk right now. Check cooldown or move closer."
            : "Could not send emote right now. Try again shortly.",
        );
      }
    } catch {
      setError("Could not send emote right now. Try again shortly.");
    } finally {
      setSending(false);
    }
  }

  if (hidden) return null;

  return (
    <div className="library-room-emotes">
      <button
        type="button"
        ref={launcherRef}
        className="library-plaque library-pill-btn focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        aria-label="Library emotes"
        onClick={() => setOpen((prev) => !prev)}
      >
        <Smile size={16} aria-hidden="true" />
        <span className="library-desktop-only">Emote</span>
      </button>

      <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">
        {announcement ?? ""}
      </div>

      {open && (
        <section
          id={panelId}
          role="dialog"
          aria-modal="false"
          aria-label="Library emotes"
          className="library-plaque library-emote-panel"
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.preventDefault();
              event.stopPropagation();
              close();
            }
          }}
        >
          <header className="library-emote-header">
            <div className="min-w-0">
              <h2 className="font-serif text-sm font-semibold text-ink">Emotes</h2>
              <p className="text-[11px] text-muted">
                {!connected
                  ? "Connecting…"
                  : !browsing
                    ? "Available while browsing"
                    : onCooldown
                      ? `Ready in ${cooldownLeftSec}s`
                      : "Playful gestures for the room"}
              </p>
            </div>
            <button
              type="button"
              className="library-icon"
              aria-label="Close emotes"
              onClick={close}
            >
              <Minus size={16} aria-hidden="true" />
            </button>
          </header>

          <div className="library-emote-grid" role="group" aria-label="Choose an emote">
            {EMOTE_LIST.map((item) => {
              const isBonk = item.kind === "bonk";
              const bonkDisabled = isBonk && !bonkTarget.userId;
              const disabled = !canEmote || sending || onCooldown || bonkDisabled;
              return (
                <button
                  key={item.kind}
                  type="button"
                  disabled={disabled}
                  aria-describedby={isBonk ? bonkHintId : undefined}
                  aria-label={
                    isBonk && bonkTargetName
                      ? `Book bonk ${bonkTargetName}`
                      : item.label
                  }
                  className="library-emote-btn"
                  onClick={() => {
                    void trigger(
                      isBonk && bonkTarget.userId
                        ? { kind: "bonk", target_user_id: bonkTarget.userId }
                        : { kind: item.kind },
                    );
                  }}
                >
                  <span className="library-emote-symbol" aria-hidden="true">
                    {item.symbol}
                  </span>
                  <span>{item.label}</span>
                  {isBonk && (
                    <span id={bonkHintId} className="library-emote-target">
                      {bonkHint}
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          {error && (
            <p className="text-xs text-danger-text" role="alert">
              {error}
            </p>
          )}

          <div className="library-emote-toggle">
            <span id={`${panelId}-bonk-pref`}>Allow playful bonks</span>
            <button
              type="button"
              role="switch"
              aria-checked={!noBonks}
              aria-labelledby={`${panelId}-bonk-pref`}
              className="library-emote-switch"
              onClick={() => presence.setBlockTargetedEmotes?.(!noBonks)}
            >
              <span className="library-emote-switch-thumb" aria-hidden="true" />
            </button>
          </div>
        </section>
      )}
    </div>
  );
}
