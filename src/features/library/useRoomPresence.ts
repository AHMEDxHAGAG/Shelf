import { useCallback, useEffect, useRef, useState } from "react";
import type { RoomPose } from "./navigation";
import { loadEmoteOptOut, saveEmoteOptOut, type EmoteInput } from "./emotes";
import { ApiError, api } from "@/api/client";
import type { components } from "@/api/generated/schema";

export type PresenceState = components["schemas"]["PresenceState"];
export type PresenceEntry = components["schemas"]["PresenceEntry"];
export type PresenceSnapshot = components["schemas"]["PresenceSnapshot"];

export type VoiceLink = components["schemas"]["VoiceLink"];
export type BookHandoff = components["schemas"]["BookHandoff"];
export type BookHandoffRequest = components["schemas"]["BookHandoffRequest"];
export type RoomRadio = NonNullable<PresenceSnapshot["radio"]>;
export type RoomExtras = Pick<RoomPose, "study" | "book_id" | "voice" | "mic" | "camera">;
type Command = { station?: RoomRadio["station"]; links?: Record<string,VoiceLink>; handoff?: BookHandoffRequest };

export type PresenceConnectionStatus = "connecting" | "live" | "unavailable";

export type RoomPresenceValue = {
  roster: PresenceEntry[];
  handoffs?: BookHandoff[];
  myRestrictions?: components["schemas"]["MemberRestrictions"];
  onlineCount: number;
  status: PresenceConnectionStatus;
  voiceLeaseValid?: boolean;
  hasPose?: boolean;
  myState: PresenceState;
  manualReading: boolean;
  pdfReading: boolean;
  serverTime: string | null;
  startManualReading: () => void;
  stopManualReading: () => void;
  setPdfReadingActive: (active: boolean) => void;
  radio?: RoomRadio;
  command?: (value: Command) => Promise<boolean>;
  share?: (value: RoomExtras) => void;
  updatePose?: (pose: RoomPose) => void;
  sendMessage?: (text: string) => Promise<boolean>;
  setTyping?: (typing: boolean) => void;
  sendEmote?: (emote: EmoteInput) => Promise<boolean>;
  blockTargetedEmotes?: boolean;
  setBlockTargetedEmotes?: (blocked: boolean) => void;
  retry: () => void;
};

const MODERATION_ERROR_CODES = new Set(["chat_muted", "voice_muted", "radio_locked"]);

const HEARTBEAT_MS = 15_000;
const ROSTER_POLL_BASE_MS = 1_650;
const ROSTER_POLL_JITTER_MS = 350;
const MAX_BACKOFF_MS = 30_000;
const TYPING_REFRESH_MS = 2_000;

function retryDelay(error: ApiError): number {
  const value = error.response.headers.get("Retry-After")?.trim();
  if (!value) return HEARTBEAT_MS;
  const ms = /^\d+$/.test(value) ? Number(value) * 1000 : Date.parse(value) - Date.now();
  return Number.isFinite(ms) ? Math.max(1000, ms) : HEARTBEAT_MS;
}

function createTabSessionId(): string {
  try {
    if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
      const bytes = new Uint8Array(18);
      crypto.getRandomValues(bytes);
      return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
    }
  } catch {
    // Fallback below.
  }
  return `tab_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 14)}`;
}

function isDocumentVisible(): boolean {
  return typeof document === "undefined" || document.visibilityState !== "hidden";
}

/**
 * Workspace-level live room presence hook.
 * Survives book detail, PDF reader, and modal transitions while inside a space.
 * Public pose includes a study status or book ID. Voice descriptions are recipient-scoped.
 */
export function useRoomPresence({
  spaceId,
  enabled,
  userId,
  onUnauthorizedSpace,
}: {
  spaceId: string;
  enabled: boolean;
  userId?: string;
  onUnauthorizedSpace?: () => void;
}): RoomPresenceValue {
  const [blockTargetedEmotes, setBlockTargetedEmotesState] = useState(() =>
    userId ? loadEmoteOptOut(userId) : false,
  );
  const blockTargetedEmotesRef = useRef(blockTargetedEmotes);
  blockTargetedEmotesRef.current = blockTargetedEmotes;
  const [voiceLeaseValid, setVoiceLeaseValid] = useState(false);
  const [hasPose, setHasPose] = useState(false);
  const [roster, setRoster] = useState<PresenceEntry[]>([]);
  const [handoffs, setHandoffs] = useState<BookHandoff[]>([]);
  const [myRestrictions, setMyRestrictions] = useState<components["schemas"]["MemberRestrictions"] | undefined>();
  const [status, setStatus] = useState<PresenceConnectionStatus>("connecting");
  const [serverTime, setServerTime] = useState<string | null>(null);
  const [manualReading, setManualReading] = useState(false);
  const [pdfReading, setPdfReading] = useState(false);

  const myState: PresenceState = manualReading || pdfReading ? "reading" : "browsing";
  const myStateRef = useRef<PresenceState>(myState);
  myStateRef.current = myState;

  const [radio,setRadio] = useState<RoomRadio>();
  const extras = useRef<RoomExtras>({});
  const pose = useRef<RoomPose | undefined>(undefined);
  // Each visible session owns its timers, request queue and cancellation
  // signal. A late completion can never alter a replacement session.
  const active = useRef<{
    publish: (message?: string, command?: Command, emote?: EmoteInput, optOutOverride?: boolean, typing?: boolean) => Promise<boolean>;
    queuePose: () => void;
    stop: (release: boolean) => void;
  } | null>(null);
  const typingState = useRef<{ active: boolean; sent: boolean; lastSentAt: number; timer: number | undefined }>({
    active: false,
    sent: false,
    lastSentAt: 0,
    timer: undefined,
  });
  const onUnauthorizedRef = useRef(onUnauthorizedSpace);
  onUnauthorizedRef.current = onUnauthorizedSpace;

  const [retryTick, setRetryTick] = useState(0);

  const resetTypingLocal = useCallback(() => {
    window.clearTimeout(typingState.current.timer);
    typingState.current.timer = undefined;
    typingState.current.active = false;
    typingState.current.sent = false;
    typingState.current.lastSentAt = 0;
  }, []);

  // Reset local state when switching spaces.
  useEffect(() => {
    setRoster([]);
    setHandoffs([]);
    setMyRestrictions(undefined);
    setStatus("connecting");
    setServerTime(null);
    setManualReading(false);
    setPdfReading(false);
    setRadio(undefined);
    setHasPose(false);
    extras.current = {};
    pose.current = undefined;
    resetTypingLocal();
  }, [resetTypingLocal, spaceId]);

  const updatePose = useCallback((next: RoomPose) => {
    const hadPose = pose.current !== undefined;
    pose.current = next;
    if (!hadPose) {
      setHasPose(true);
      if (extras.current.voice) {
        void active.current?.publish();
        return;
      }
    }
    active.current?.queuePose();
  }, []);

  const command = useCallback((value: Command) => active.current?.publish(undefined, value) ?? Promise.resolve(false), []);
  const share = useCallback((value: RoomExtras) => {
    extras.current = value;
    if (pose.current) void active.current?.publish();
  }, []);

  useEffect(() => {
    if (!userId) return;
    const saved = loadEmoteOptOut(userId);
    setBlockTargetedEmotesState(saved);
    blockTargetedEmotesRef.current = saved;
  }, [userId]);

  const sendMessage = useCallback((text: string) => {
    if (myStateRef.current === "reading") return Promise.resolve(false);
    resetTypingLocal();
    return active.current?.publish(text.trim()) ?? Promise.resolve(false);
  }, [resetTypingLocal]);

  // Share only an ephemeral boolean flag while browsing; never send draft text.
  const setTyping = useCallback((typing: boolean) => {
    const state = typingState.current;
    if (!typing) {
      window.clearTimeout(state.timer);
      state.timer = undefined;
      const shouldClear = state.sent;
      state.active = false;
      state.sent = false;
      state.lastSentAt = 0;
      if (shouldClear) void active.current?.publish(undefined, undefined, undefined, undefined, false);
      return;
    }
    if (myStateRef.current === "reading" || !active.current) return;
    state.active = true;
    const elapsed = Date.now() - state.lastSentAt;
    if (elapsed >= TYPING_REFRESH_MS) {
      window.clearTimeout(state.timer);
      state.timer = undefined;
      state.lastSentAt = Date.now();
      state.sent = true;
      void active.current.publish(undefined, undefined, undefined, undefined, true);
      return;
    }
    if (state.timer === undefined) {
      state.timer = window.setTimeout(() => {
        state.timer = undefined;
        if (!state.active || myStateRef.current === "reading" || !active.current) return;
        state.lastSentAt = Date.now();
        state.sent = true;
        void active.current.publish(undefined, undefined, undefined, undefined, true);
      }, TYPING_REFRESH_MS - elapsed);
    }
  }, []);

  const sendEmote = useCallback((emote: EmoteInput) => {
    if (myStateRef.current === "reading") return Promise.resolve(false);
    return active.current?.publish(undefined, undefined, emote) ?? Promise.resolve(false);
  }, []);

  const setBlockTargetedEmotes = useCallback((blocked: boolean) => {
    setBlockTargetedEmotesState(blocked);
    blockTargetedEmotesRef.current = blocked;
    if (userId) saveEmoteOptOut(userId, blocked);
    void active.current?.publish(undefined, undefined, undefined, blocked);
  }, [userId]);

  useEffect(() => {
    if (!enabled) {
      setRoster([]);
      setHandoffs([]);
      setStatus("unavailable");
      return;
    }

    let disposed = false;
    let putAfter = 0;
    let pollAfter = 0;
    let staleRecoveries = 0;

    // Keep the membership lease alive across brief tab/program switches;
    // release only on pagehide/unmount or terminal access loss.
    const startVisibleLoop = () => {
      if (disposed || active.current) return;
      const sessionId = createTabSessionId();
      const controller = new AbortController();
      const current = () => !disposed && !controller.signal.aborted;
      const signal = () => AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]);
      let leaseTimer: number | undefined;
      let heartbeatTimer: number | undefined;
      let pollTimer: number | undefined;
      let poseTimer: number | undefined;
      let pollFailures = 0;
      let lastPutAt = 0;
      let leaseUntil = 0;
      let acceptedPutCount = 0;
      // A transient failed heartbeat need not tear down an established call.
      // Explicit access loss is handled immediately by terminal().
      const voiceLeaseActive = () => Boolean(extras.current.voice) && Date.now() < leaseUntil;
      let lastSnapshotAt = 0;
      let seq = 0;
      let chain = Promise.resolve(false);
      let channel: BroadcastChannel | null = null;
      try {
        if (typeof BroadcastChannel !== "undefined") {
          channel = new BroadcastChannel(`shelf-presence:${spaceId}`);
          channel.onmessage = (event: MessageEvent) => {
            if (!current() || extras.current.voice) return;
            const payload = event.data as
              | { type?: string; sender?: string; snapshot?: PresenceSnapshot; at?: number }
              | null;
            if (!payload || payload.type !== "snapshot" || payload.sender === sessionId || !payload.snapshot) {
              return;
            }
            lastSnapshotAt = typeof payload.at === "number" ? payload.at : Date.now();
            pollFailures = 0;
            accept(payload.snapshot);
          };
        }
      } catch {
        channel = null;
      }

      function stop(release: boolean) {
        if (controller.signal.aborted) return;
        active.current = null;
        resetTypingLocal();
        controller.abort();
        window.clearTimeout(leaseTimer);
        setVoiceLeaseValid(false);
        window.clearTimeout(heartbeatTimer);
        window.clearTimeout(pollTimer);
        window.clearTimeout(poseTimer);
        try {
          channel?.close();
        } catch {
          // Ignore channel close errors.
        }
        channel = null;
        if (release) {
          void api.DELETE("/spaces/{spaceId}/presence/{sessionId}", {
            params: { path: { spaceId, sessionId } },
            keepalive: true,
          }).catch(() => { /* The server expires unreported departures. */ });
        }
      }

      function terminal(cause: unknown) {
        if (!(cause instanceof ApiError) || ![401, 403, 404].includes(cause.status)) return false;
        if (cause.status === 403 && MODERATION_ERROR_CODES.has(cause.code)) return false;
        disposed = true;
        stop(false);
        setRoster([]);
        setHandoffs([]);
        setMyRestrictions(undefined);
        setServerTime(null);
        setStatus("unavailable");
        if (cause.status !== 401) onUnauthorizedRef.current?.();
        return true;
      }

      function accept(data: PresenceSnapshot, broadcast = false) {
        setRadio(data.radio);
        setRoster(data.members);
        if (broadcast) {
          setHandoffs(data.handoffs ?? []);
          setMyRestrictions(data.my_restrictions);
        }
        setServerTime(data.server_time);
        setStatus("live");
        if (broadcast) {
          lastSnapshotAt = Date.now();
          try {
            channel?.postMessage({
              type: "snapshot",
              sender: sessionId,
              snapshot: { ...data, handoffs: undefined, members: data.members.map(({link: _link,...member}) => member) },
              at: lastSnapshotAt,
            });
          } catch {
            // Ignore closed/unsupported BroadcastChannel.
          }
        }
      }

      function scheduleHeartbeat() {
        if (!current()) return;
        window.clearTimeout(heartbeatTimer);
        const delay = putAfter > Date.now() ? putAfter - Date.now() : HEARTBEAT_MS;
        heartbeatTimer = window.setTimeout(() => void publish(), delay);
      }

      function publish(message?: string, command?: Command, emote?: EmoteInput, optOutOverride?: boolean, typing?: boolean): Promise<boolean> {
        const run = async () => {
          if (!current()) return false;
          if (Date.now() < putAfter) {
            scheduleHeartbeat();
            return false;
          }
          const voiceId = extras.current.voice;
          let outgoingCommand = command;
          if (command?.links) {
            if (!pose.current || !voiceId) return false;
            const matched = Object.fromEntries(
              Object.entries(command.links).filter(([, link]) => link.from === voiceId),
            );
            if (!Object.keys(matched).length) return false;
            outgoingCommand = { ...command, links: matched };
          }
          try {
            const optOut = optOutOverride !== undefined
              ? optOutOverride
              : blockTargetedEmotesRef.current
                ? true
                : undefined;
            const offering = command?.handoff?.status === "offer" ? command.handoff : undefined;
            const requestPose = pose.current
              ? {
                  ...pose.current,
                  ...extras.current,
                  mic: voiceId ? extras.current.mic : undefined,
                  camera: voiceId ? extras.current.camera : undefined,
                  ...(offering ? { carrying: true, book_id: offering.book_id, study: undefined } : {}),
                  study:
                    offering || pose.current.seat == null || extras.current.book_id
                      ? undefined
                      : extras.current.study,
                }
              : undefined;
            const { data } = await api.PUT("/spaces/{spaceId}/presence/{sessionId}", {
              params: { path: { spaceId, sessionId } },
              body: {
                state: myStateRef.current, seq: ++seq, ...outgoingCommand,
                ...(message !== undefined ? { message } : {}),
                ...(typing !== undefined ? { typing } : {}),
                emote, block_targeted_emotes: optOut,
                pose: requestPose,
              },
              signal: signal(),
            });
            if (!current() || !data) return false;
            staleRecoveries = 0;
            acceptedPutCount += 1;
            lastPutAt = Date.now();
            leaseUntil = lastPutAt + data.lease_ttl_seconds * 1000;
            // Only this tab's own successful PUT renews its right to transmit.
            // GETs and snapshots broadcast by another tab do not renew this lease.
            window.clearTimeout(leaseTimer);
            setVoiceLeaseValid(true);
            leaseTimer = window.setTimeout(() => {
              if (current()) setVoiceLeaseValid(false);
            }, data.lease_ttl_seconds * 1000);
            accept(data, true);
            return true;
          } catch (cause) {
            if (!current() || terminal(cause)) return false;
            if (cause instanceof ApiError && cause.status === 403 && MODERATION_ERROR_CODES.has(cause.code)) {
              const details = cause.details as { until?: string | null; forever?: boolean } | undefined;
              if (cause.code === "chat_muted") {
                setMyRestrictions((prev) => ({
                  voice_muted_until: prev?.voice_muted_until ?? null,
                  voice_muted_forever: prev?.voice_muted_forever ?? false,
                  chat_muted_until: details?.until ?? null,
                  chat_muted_forever: Boolean(details?.forever),
                  whiteboard_locked: prev?.whiteboard_locked ?? false,
                  radio_locked: prev?.radio_locked ?? false,
                }));
              } else if (cause.code === "voice_muted") {
                setMyRestrictions((prev) => ({
                  voice_muted_until: details?.until ?? null,
                  voice_muted_forever: Boolean(details?.forever),
                  chat_muted_until: prev?.chat_muted_until ?? null,
                  chat_muted_forever: prev?.chat_muted_forever ?? false,
                  whiteboard_locked: prev?.whiteboard_locked ?? false,
                  radio_locked: prev?.radio_locked ?? false,
                }));
              } else if (cause.code === "radio_locked") {
                setMyRestrictions((prev) => ({
                  voice_muted_until: prev?.voice_muted_until ?? null,
                  voice_muted_forever: prev?.voice_muted_forever ?? false,
                  chat_muted_until: prev?.chat_muted_until ?? null,
                  chat_muted_forever: prev?.chat_muted_forever ?? false,
                  whiteboard_locked: prev?.whiteboard_locked ?? false,
                  radio_locked: true,
                }));
              }
              return false;
            }
            if (cause instanceof ApiError && cause.status === 429) {
              // Chat cooldown (when sending a message) only limits messages;
              // never stall heartbeats, pose updates, or voice signaling.
              if (message === undefined) {
                putAfter = Date.now() + retryDelay(cause);
              }
            } else if (cause instanceof ApiError && cause.status === 409) {
              // A fenced/released session marker or rejoined membership cannot
              // accept further writes; rotate once to a fresh session ID.
              if (staleRecoveries < 2) {
                staleRecoveries += 1;
                stop(false);
                startVisibleLoop();
              }
            } else if (!voiceLeaseActive()) {
              setStatus("unavailable");
            }
            return false;
          } finally {
            scheduleHeartbeat();
          }
        };
        chain = chain.then(run, run);
        return chain;
      }

      function queuePose() {
        if (!current() || poseTimer !== undefined || Date.now() < putAfter) return;
        poseTimer = window.setTimeout(async () => {
          const sample = pose.current;
          await publish();
          poseTimer = undefined;
          if (current() && sample !== pose.current) queuePose();
        }, 850);
      }

      function schedulePoll() {
        if (!current()) return;
        const base = Math.min(MAX_BACKOFF_MS, ROSTER_POLL_BASE_MS * 2 ** Math.min(pollFailures, 3));
        const delay = Math.max(pollAfter - Date.now(), base + Math.random() * ROSTER_POLL_JITTER_MS);
        pollTimer = window.setTimeout(async () => {
          if (!current()) return;
          // Pause rapid roster polling in hidden tabs unless voice signaling is active;
          // heartbeats still renew the lease so switching tabs/apps never disconnects you.
          if (!isDocumentVisible() && !extras.current.voice) {
            schedulePoll();
            return;
          }
          const pollPutCount = acceptedPutCount;
          try {
            const now = Date.now();
            if (now - lastPutAt < 1000 || (!extras.current.voice && now - lastSnapshotAt < ROSTER_POLL_BASE_MS)) return;
            const { data } = await api.GET("/spaces/{spaceId}/presence", {
              params: { path: { spaceId } }, signal: signal(),
            });
            if (!current() || pollPutCount !== acceptedPutCount || !data) return;
            pollFailures = 0;
            accept(data, true);
          } catch (cause) {
            if (!current() || terminal(cause)) return;
            if (cause instanceof ApiError && cause.status === 429) {
              pollAfter = Date.now() + retryDelay(cause);
            } else if (pollPutCount === acceptedPutCount && ++pollFailures >= 2 && !voiceLeaseActive()) {
              setStatus("unavailable");
            }
          } finally {
            schedulePoll();
          }
        }, delay);
      }

      active.current = { publish, queuePose, stop };
      void publish().finally(schedulePoll);
    };

    const onPageHide = () => active.current?.stop(true);
    const onVisibilityChange = () => {
      // Keep the presence lease alive across brief tab/program switches.
      // Refresh immediately when returning so throttled background timers catch up.
      if (!isDocumentVisible()) return;
      if (!active.current) startVisibleLoop();
      else void active.current.publish();
    };
    const onOnline = () => {
      if (!active.current) startVisibleLoop();
      else void active.current.publish();
    };

    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("online", onOnline);
    window.addEventListener("pagehide", onPageHide);
    window.addEventListener("pageshow", onVisibilityChange);
    startVisibleLoop();
    return () => {
      disposed = true;
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("online", onOnline);
      window.removeEventListener("pagehide", onPageHide);
      window.removeEventListener("pageshow", onVisibilityChange);
      onPageHide();
    };
  }, [enabled, retryTick, spaceId]);

  const prevStateRef = useRef(myState);
  useEffect(() => {
    if (prevStateRef.current === myState) return;
    prevStateRef.current = myState;
    if (myState === "reading") resetTypingLocal();
    void active.current?.publish();
  }, [myState, resetTypingLocal]);

  const startManualReading = useCallback(() => setManualReading(true), []);
  const stopManualReading = useCallback(() => setManualReading(false), []);
  const setPdfReadingActive = useCallback((active: boolean) => setPdfReading(active), []);
  const retry = useCallback(() => {
    setStatus("connecting");
    setRetryTick((t) => t + 1);
  }, []);

  return {
    roster,
    handoffs,
    myRestrictions,
    onlineCount: roster.length,
    status,
    voiceLeaseValid,
    hasPose,
    myState,
    manualReading,
    pdfReading,
    serverTime,
    startManualReading,
    stopManualReading,
    setPdfReadingActive,
    command, share, radio,
    updatePose,
    sendMessage,
    setTyping,
    sendEmote,
    blockTargetedEmotes,
    setBlockTargetedEmotes,
    retry,
  };
}
