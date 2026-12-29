import { useCallback, useEffect, useState } from "react";
import { api as privateApi, libraryStudyApi, ApiError } from "@/api/client";
import { computeLiveElapsedSeconds, type StudySession } from "./format";

export interface UseStudyTimerOptions {
  enabled?: boolean;
  includeHistory?: boolean;
  spaceId?: string;
}

export function useStudyTimer({ enabled = true, includeHistory = true, spaceId }: UseStudyTimerOptions = {}) {
  const api = spaceId === "midnight-shelf" ? libraryStudyApi : privateApi;
  const [session, setSession] = useState<StudySession | null>(null);
  const [shareStudyTime, setShareStudyTime] = useState(false);
  const [history, setHistory] = useState<StudySession[]>([]);
  const [loading, setLoading] = useState(enabled);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [sprintOffset, setSprintOffset] = useState(0);

  const refresh = useCallback(async () => {
    if (!enabled) return;
    setLoading(true);
    setError(undefined);
    try {
      const [activeRes, historyRes] = await Promise.all([
        api.GET("/study/active"),
        includeHistory ? api.GET("/study/sessions", { params: { query: { limit: 100 } } }) : null,
      ]);
      if (activeRes.data) {
        const active = activeRes.data.session;
        setSession(active);
        if (active?.sprint_id && active.last_resumed_at) {
          setSprintOffset(Date.parse(active.last_resumed_at) + active.elapsed_seconds * 1000 - Date.now());
        }
        setShareStudyTime(activeRes.data.share_study_time);
        setNowMs(Date.now());
      }
      if (historyRes?.data) {
        setHistory(historyRes.data.sessions);
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not load study timer.");
    } finally {
      setLoading(false);
    }
  }, [enabled, includeHistory, api]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    if (!session || session.status !== "running") return;
    setNowMs(Date.now());
    const id = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(id);
  }, [session]);

  // Use server elapsed time, including late joins. A clock set incorrectly on
  // the device must not keep a sprint alive through its break.
  useEffect(() => {
    if (!session?.sprint_ends_at || !session.last_resumed_at) return;
    const duration = Date.parse(session.sprint_ends_at) - Date.parse(session.last_resumed_at);
    const remaining = Math.max(0, duration - session.elapsed_seconds * 1000);
    const timeout = window.setTimeout(() => void refresh(), remaining + 50);
    const sync = () => { if (!document.hidden) void refresh(); };
    document.addEventListener("visibilitychange", sync);
    return () => {
      window.clearTimeout(timeout);
      document.removeEventListener("visibilitychange", sync);
    };
  }, [session, refresh]);

  const elapsedSeconds = computeLiveElapsedSeconds(session, nowMs + (session?.sprint_id ? sprintOffset : 0));

  const start = useCallback(
    async (label: string, bookId?: string | null) => {
      setBusy(true);
      setError(undefined);
      try {
        const res = await api.POST("/study/sessions", {
          body: {
            label: label.trim(),
            space_id: spaceId ?? null,
            book_id: bookId ?? null,
          },
        });
        if (res.data) {
          setSession(res.data);
          setNowMs(Date.now());
          return res.data;
        }
      } catch (err) {
        setError(err instanceof ApiError ? err.message : "Could not start study session.");
      } finally {
        setBusy(false);
      }
      return null;
    },
    [spaceId],
  );

  const pause = useCallback(async () => {
    if (!session) return null;
    setBusy(true);
    setError(undefined);
    try {
      const res = await api.POST("/study/sessions/{id}/pause", {
        params: { path: { id: session.id } },
      });
      if (res.data) {
        setSession(res.data);
        setNowMs(Date.now());
        return res.data;
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not pause study session.");
    } finally {
      setBusy(false);
    }
    return null;
  }, [session]);

  const resume = useCallback(async () => {
    if (!session) return null;
    setBusy(true);
    setError(undefined);
    try {
      const res = await api.POST("/study/sessions/{id}/resume", {
        params: { path: { id: session.id } },
      });
      if (res.data) {
        setSession(res.data);
        setNowMs(Date.now());
        return res.data;
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not resume study session.");
    } finally {
      setBusy(false);
    }
    return null;
  }, [session]);

  const finish = useCallback(async () => {
    if (!session) return null;
    setBusy(true);
    setError(undefined);
    try {
      const res = await api.POST("/study/sessions/{id}/finish", {
        params: { path: { id: session.id } },
      });
      if (res.data) {
        setSession(null);
        setHistory((prev) => [res.data, ...prev].slice(0, 100));
        return res.data;
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not finish study session.");
    } finally {
      setBusy(false);
    }
    return null;
  }, [session]);

  const remove = useCallback(
    async (sessionId: string) => {
      setBusy(true);
      setError(undefined);
      try {
        await api.DELETE("/study/sessions/{id}", {
          params: { path: { id: sessionId } },
        });
        if (session?.id === sessionId) {
          setSession(null);
        }
        setHistory((prev) => prev.filter((item) => item.id !== sessionId));
        return true;
      } catch (err) {
        setError(err instanceof ApiError ? err.message : "Could not delete study session.");
        return false;
      } finally {
        setBusy(false);
      }
    },
    [session?.id],
  );

  const setPrivacy = useCallback(async (nextShare: boolean) => {
    setBusy(true);
    setError(undefined);
    try {
      const res = await api.PATCH("/study/privacy", {
        body: { share_study_time: nextShare },
      });
      if (res.data) {
        setShareStudyTime(res.data.share_study_time);
        return res.data.share_study_time;
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not update privacy setting.");
    } finally {
      setBusy(false);
    }
    return null;
  }, []);

  return {
    session,
    elapsedSeconds,
    shareStudyTime,
    history,
    loading,
    busy,
    error,
    refresh,
    start,
    pause,
    resume,
    finish,
    remove,
    setPrivacy,
  };
}
