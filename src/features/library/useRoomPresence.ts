import { useCallback, useEffect, useRef, useState } from "react";
import type { RoomPose } from "./navigation";
import { ApiError, api } from "@/api/client";
import type { components } from "@/api/generated/schema";

export type PresenceState = components["schemas"]["PresenceState"];
export type PresenceEntry = components["schemas"]["PresenceEntry"];
export type PresenceSnapshot = components["schemas"]["PresenceSnapshot"];

export type PresenceConnectionStatus = "connecting" | "live" | "unavailable";

export interface RoomPresenceValue {
  roster: PresenceEntry[];
  onlineCount: number;
  status: PresenceConnectionStatus;
  myState: PresenceState;
  manualReading: boolean;
  pdfReading: boolean;
  serverTime: string | null;
  startManualReading: () => void;
  stopManualReading: () => void;
  setPdfReadingActive: (active: boolean) => void;
  updatePose?: (pose: RoomPose) => void;
  sendMessage?: (text: string) => Promise<boolean>;
  retry: () => void;
}

const HEARTBEAT_MS = 15_000;
const ROSTER_POLL_BASE_MS = 1_650;
const ROSTER_POLL_JITTER_MS = 350;
const MAX_BACKOFF_MS = 30_000;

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
 * Survives book detail, PDF reader, Index, and modal transitions while inside a space.
 * Only activity, public room pose and explicitly sent bubbles enter a lease.
 */
export function useRoomPresence({
  spaceId,
  enabled,
  onUnauthorizedSpace,
}: {
  spaceId: string;
  enabled: boolean;
  onUnauthorizedSpace?: () => void;
}): RoomPresenceValue {
  const [roster, setRoster] = useState<PresenceEntry[]>([]);
  const [status, setStatus] = useState<PresenceConnectionStatus>("connecting");
  const [serverTime, setServerTime] = useState<string | null>(null);
  const [manualReading, setManualReading] = useState(false);
  const [pdfReading, setPdfReading] = useState(false);

  const myState: PresenceState = manualReading || pdfReading ? "reading" : "browsing";
  const myStateRef = useRef<PresenceState>(myState);
  myStateRef.current = myState;

  const pose = useRef<RoomPose | undefined>(undefined);
  const poseTimer = useRef<number | undefined>(undefined);
  const sessionIdRef = useRef("");
  const seqRef = useRef<number>(0);
  const generationRef = useRef<number>(0);
  const lastPutAtRef = useRef<number>(0);
  const putChainRef = useRef<Promise<void>>(Promise.resolve());
  const onUnauthorizedRef = useRef(onUnauthorizedSpace);
  onUnauthorizedRef.current = onUnauthorizedSpace;

  const [retryTick, setRetryTick] = useState(0);

  // Reset local state when switching spaces.
  useEffect(() => {
    setRoster([]);
    setStatus("connecting");
    setServerTime(null);
    setManualReading(false);
    setPdfReading(false);
    seqRef.current = 0;
    pose.current = undefined;
  }, [spaceId]);

  const sendPut = useCallback(
    (nextState: PresenceState, gen: number, controller: AbortController, message?: string): Promise<boolean> => {
      let delivered = false;
      const nextSeq = ++seqRef.current;
      const sessionId = sessionIdRef.current;
      const run = async () => {
        if (!sessionId || sessionId !== sessionIdRef.current || generationRef.current !== gen || controller.signal.aborted) return;
        try {
          const { data } = await api.PUT("/spaces/{spaceId}/presence/{sessionId}", {
            params: { path: { spaceId, sessionId } },
            body: { state: nextState, seq: nextSeq, pose: pose.current, message },
            signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]),
          });
          if (!sessionId || sessionId !== sessionIdRef.current || generationRef.current !== gen || controller.signal.aborted) return;
          if (data) {
            delivered = true;
            lastPutAtRef.current = Date.now();
            setRoster(data.members);
            setServerTime(data.server_time);
            setStatus("live");
          }
        } catch (cause) {
          if (!sessionId || sessionId !== sessionIdRef.current || generationRef.current !== gen || controller.signal.aborted) return;
          if (message && cause instanceof ApiError && cause.status === 429) return;
          if (cause instanceof ApiError && (cause.status === 403 || cause.status === 404)) {
            setRoster([]);
            setStatus("unavailable");
            onUnauthorizedRef.current?.();
            return;
          }
          if (cause instanceof ApiError && cause.status === 401) {
            setRoster([]);
            setStatus("unavailable");
            return;
          }
          setStatus("unavailable");
        }
      };
      putChainRef.current = putChainRef.current.then(run, run);
      return putChainRef.current.then(() => delivered);
    },
    [spaceId],
  );

  // Coalesce movement to a single trailing sample, including the final stop.
  const updatePose = useCallback((next: RoomPose) => {
    pose.current = next;
    if (poseTimer.current !== undefined || !sessionIdRef.current) return;
    const gen = generationRef.current;
    poseTimer.current = window.setTimeout(async () => {
      const sample = pose.current;
      await sendPut(myStateRef.current, gen, new AbortController());
      if (gen !== generationRef.current) return;
      poseTimer.current = undefined;
      if (pose.current && pose.current !== sample) updatePose(pose.current);
    }, 850);
  }, [sendPut]);

  const sendMessage = useCallback((text: string) => {
    if (!sessionIdRef.current || myStateRef.current === "reading") return Promise.resolve(false);
    return sendPut("browsing", generationRef.current, new AbortController(), text.trim());
  }, [sendPut]);

  const sendRelease = useCallback((targetSpaceId: string, sessionId: string) => {
    void api
      .DELETE("/spaces/{spaceId}/presence/{sessionId}", {
        params: { path: { spaceId: targetSpaceId, sessionId } },
      })
      .catch(() => {
        // Lease expiry cleans up automatically if unload/release fails.
      });
  }, []);

  // Main presence lifecycle (join, heartbeat, roster refresh, visibility pause/resume, release).
  useEffect(() => {
    if (!enabled) {
      setRoster([]);
      setStatus("unavailable");
      return;
    }

    const gen = ++generationRef.current;
    const controller = new AbortController();
    let heartbeatTimer: number | undefined;
    let pollTimer: number | undefined;
    let pollFailures = 0;
    let disposed = false;

    const clearTimers = () => {
      window.clearTimeout(heartbeatTimer);
      window.clearTimeout(pollTimer);
    };

    const scheduleHeartbeat = () => {
      window.clearTimeout(heartbeatTimer);
      if (disposed || !isDocumentVisible()) return;
      heartbeatTimer = window.setTimeout(() => {
        if (disposed || !isDocumentVisible()) return;
        void sendPut(myStateRef.current, gen, controller).finally(() => {
          if (!disposed && isDocumentVisible()) scheduleHeartbeat();
        });
      }, HEARTBEAT_MS);
    };

    const schedulePoll = () => {
      window.clearTimeout(pollTimer);
      if (disposed || !isDocumentVisible()) return;
      const baseDelay = Math.min(MAX_BACKOFF_MS, ROSTER_POLL_BASE_MS * 2 ** Math.min(pollFailures, 3));
      const jitter = Math.random() * ROSTER_POLL_JITTER_MS;
      pollTimer = window.setTimeout(async () => {
        if (disposed || !isDocumentVisible()) return;
        const polledSession = sessionIdRef.current;
        const pollSeq = seqRef.current;
        // Skip redundant GET when a heartbeat PUT just updated the roster.
        if (Date.now() - lastPutAtRef.current < 1_000) {
          schedulePoll();
          return;
        }
        try {
          const { data } = await api.GET("/spaces/{spaceId}/presence", {
            params: { path: { spaceId } },
            signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]),
          });
          if (disposed || polledSession !== sessionIdRef.current || pollSeq !== seqRef.current || controller.signal.aborted) return;
          if (data) {
            pollFailures = 0;
            setRoster(data.members);
            setServerTime(data.server_time);
            setStatus("live");
          }
        } catch (cause) {
          if (disposed || polledSession !== sessionIdRef.current || pollSeq !== seqRef.current || controller.signal.aborted) return;
          if (cause instanceof ApiError && (cause.status === 403 || cause.status === 404)) {
            setRoster([]);
            setStatus("unavailable");
            onUnauthorizedRef.current?.();
            return;
          }
          pollFailures += 1;
          if (pollFailures >= 2) {
            setStatus("unavailable");
          }
        } finally {
          if (!disposed && isDocumentVisible()) schedulePoll();
        }
      }, baseDelay + jitter);
    };

    const startVisibleLoop = () => {
      if (disposed || !isDocumentVisible()) return;
      sessionIdRef.current ||= createTabSessionId();
      pollFailures = 0;
      void sendPut(myStateRef.current, gen, controller).finally(() => {
        if (!disposed && isDocumentVisible()) {
          scheduleHeartbeat();
          schedulePoll();
        }
      });
    };

    const onPageHide = () => {
      clearTimers();
      window.clearTimeout(poseTimer.current);
      poseTimer.current = undefined;
      const released = sessionIdRef.current;
      sessionIdRef.current = "";
      if (released) sendRelease(spaceId, released);
    };

    const onVisibilityChange = () => {
      if (!isDocumentVisible()) onPageHide();
      else if (!sessionIdRef.current) startVisibleLoop();
    };

    const onOnline = () => {
      if (isDocumentVisible()) startVisibleLoop();
    };

    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("online", onOnline);
    window.addEventListener("pagehide", onPageHide);
    window.addEventListener("pageshow", onVisibilityChange);

    if (isDocumentVisible()) {
      startVisibleLoop();
    }

    return () => {
      disposed = true;
      generationRef.current += 1;
      clearTimers();
      controller.abort();
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("online", onOnline);
      window.removeEventListener("pagehide", onPageHide);
      window.removeEventListener("pageshow", onVisibilityChange);
      onPageHide();
    };
  }, [enabled, retryTick, sendPut, sendRelease, spaceId]);

  // Immediate transition when myState changes while visible.
  const prevStateRef = useRef<PresenceState>(myState);
  useEffect(() => {
    if (prevStateRef.current === myState) return;
    prevStateRef.current = myState;
    if (!enabled || !isDocumentVisible()) return;
    const controller = new AbortController();
    void sendPut(myState, generationRef.current, controller);
    return () => controller.abort();
  }, [enabled, myState, sendPut]);

  const startManualReading = useCallback(() => setManualReading(true), []);
  const stopManualReading = useCallback(() => setManualReading(false), []);
  const setPdfReadingActive = useCallback((active: boolean) => setPdfReading(active), []);
  const retry = useCallback(() => {
    setStatus("connecting");
    setRetryTick((t) => t + 1);
  }, []);

  return {
    roster,
    onlineCount: roster.length,
    status,
    myState,
    manualReading,
    pdfReading,
    serverTime,
    startManualReading,
    stopManualReading,
    setPdfReadingActive,
    updatePose,
    sendMessage,
    retry,
  };
}
