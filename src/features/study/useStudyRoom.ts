import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError } from "@/api/client";
import { useToast } from "@/ui/Toast";
import { sprintClock, type StudyRoom } from "./group";

export function useStudyRoom(spaceId: string | undefined, catalog = false) {
  const [snapshot, setSnapshot] = useState<{ id: string; data: StudyRoom; offset: number }>();
  const [error, setError] = useState(false);
  const pending = useRef<AbortController | null>(null);
  const refresh = useCallback(async () => {
    if (!spaceId || spaceId === "midnight-shelf") return;
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    const started = performance.now();
    try {
      const { data } = await api.GET("/spaces/{spaceId}/study-room", {
        params: { path: { spaceId } },
        cache: "no-store",
        signal: controller.signal,
      });
      if (!data || !Array.isArray(data.sessions) || controller.signal.aborted) return;
      // Correct for clock skew and approximate symmetric network latency.
      const offset = Date.parse(data.server_time) - (started + performance.now()) / 2;
      setSnapshot({ id: spaceId, data, offset });
      setError(false);
    } catch (e) {
      if (controller.signal.aborted) return;
      if (e instanceof ApiError && [401, 403, 404].includes(e.status)) setSnapshot(undefined);
      setError(true);
    }
  }, [spaceId]);

  useEffect(() => {
    const sync = () => {
      if (!document.hidden) void refresh();
    };
    sync();
    const poll = window.setInterval(sync, catalog ? 60_000 : 15_000);
    document.addEventListener("visibilitychange", sync);
    return () => {
      pending.current?.abort();
      window.clearInterval(poll);
      document.removeEventListener("visibilitychange", sync);
    };
  }, [catalog, refresh]);

  const current = snapshot?.id === spaceId ? snapshot : undefined;
  const room = current?.data;
  const sprint = room?.sprint;
  const [, tickClock] = useState(0);
  const offset = current?.offset ?? 0;
  useEffect(() => {
    if (!sprint || catalog) return;
    let timeout = 0;
    const tick = () => {
      const time = performance.now() + offset;
      tickClock(time);
      const remaining = Date.parse(sprint.break_until) - time;
      if (remaining > 0) timeout = window.setTimeout(tick, (remaining % 1000) + 5);
    };
    tick();
    return () => window.clearTimeout(timeout);
  }, [sprint, offset, catalog]);

  const clock = sprintClock(sprint ?? null, performance.now() + offset);
  return { room, clock, error, refresh };
}

export function useSprintChime(group: ReturnType<typeof useStudyRoom>) {
  const { showToast } = useToast();
  const audio = useRef<AudioContext | null>(null);
  const [sound, setSound] = useState(true);
  const prepare = () => {
    try {
      if (typeof AudioContext === "undefined") return;
      audio.current ??= new AudioContext();
      void audio.current.resume().catch(() => undefined);
    } catch {
      /* Visual notifications still work without audio. */
    }
  };
  useEffect(
    () => () => {
      void audio.current?.close().catch(() => undefined);
      audio.current = null;
    },
    [],
  );

  const sprint = group.room?.sprint;
  const phase = group.clock?.phase;
  const previous = useRef<{ id: string; phase: string } | null>(null);
  useEffect(() => {
    const last = previous.current;
    previous.current = sprint?.joined && phase ? { id: sprint.id, phase } : null;
    if (!last || (sprint && (!sprint.joined || sprint.id !== last.id)) || last.phase === phase) return;
    showToast(phase === "Break" ? "Focus saved. Take a break." : "Room sprint complete.");
    const ctx = audio.current;
    if (!sound || !ctx || ctx.state !== "running") return;
    const oscillator = ctx.createOscillator();
    const gain = ctx.createGain();
    const at = ctx.currentTime;
    oscillator.frequency.value = phase === "Break" ? 660 : 520;
    gain.gain.setValueAtTime(0, at);
    gain.gain.linearRampToValueAtTime(0.04, at + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.7);
    oscillator.connect(gain).connect(ctx.destination);
    oscillator.start(at);
    oscillator.stop(at + 0.72);
    oscillator.onended = () => gain.disconnect();
  }, [sprint, phase, sound, showToast]);
  return { prepare, sound, setSound };
}
