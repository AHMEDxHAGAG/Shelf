import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, getShelfSnapshot } from "@/api/client";
import type { components } from "@/api/generated/schema";

type Snapshot = components["schemas"]["Snapshot"];
type Entry = { snapshot: Snapshot; etag: string | null };
export type ShelfCache = Map<string, Entry>;

const interval = 15_000;
const maxBackoff = 120_000;
const visible = () => document.visibilityState !== "hidden";

export function useShelfPolling(spaceId: string, cache: ShelfCache) {
  const [error, setError] = useState<{ spaceId: string; message: string; status?: number }>();
  const [resultState, setResultState] = useState(
    () => ({ spaceId, snapshot: cache.get(spaceId)?.snapshot }),
  );
  const refresh = useRef<() => void>(() => {});
  const invalidate = useCallback(() => refresh.current(), []);
  const removeBook = useCallback(
    (bookId: string) => {
      const cached = cache.get(spaceId);
      if (cached) {
        const nextSnapshot: Snapshot = {
          ...cached.snapshot,
          books: cached.snapshot.books.filter((book) => book.id !== bookId),
        };
        cache.set(spaceId, { snapshot: nextSnapshot, etag: null });
      }
      setResultState((current) => {
        if (current.spaceId !== spaceId || !current.snapshot) return current;
        const filtered = current.snapshot.books.filter((book) => book.id !== bookId);
        if (filtered.length === current.snapshot.books.length) return current;
        return { spaceId, snapshot: { ...current.snapshot, books: filtered } };
      });
    },
    [cache, spaceId],
  );

  useEffect(() => {
    let request: AbortController | undefined;
    let timer: number | undefined;
    let failures = 0;
    let disposed = false;

    async function load() {
      window.clearTimeout(timer);
      request?.abort();
      const controller = new AbortController();
      const { signal } = controller;
      request = controller;
      const entry = cache.get(spaceId);
      try {
        const result = await getShelfSnapshot(spaceId, {
          etag: entry?.etag ?? undefined,
          signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
        });
        if (signal.aborted) return;
        const snapshot = result.status === 200 ? result.snapshot : entry?.snapshot;
        if (!snapshot) throw new Error("The shelf returned no snapshot.");
        cache.set(spaceId, { snapshot, etag: result.etag });
        setResultState((current) => current.spaceId === spaceId && current.snapshot === snapshot
          ? current
          : { spaceId, snapshot });
        setError(undefined);
        failures = 0;
      } catch (cause) {
        if (signal.aborted) return;
        const status = cause instanceof ApiError ? cause.status : undefined;
        if (status === 401 || status === 403 || status === 404) {
          cache.delete(spaceId);
          setResultState({ spaceId, snapshot: undefined });
          disposed = true;
        }
        if (status === 401) {
          return;
        }
        failures += 1;
        setError({
          spaceId,
          status,
          message: cause instanceof ApiError ? cause.message : "Could not refresh the shelf.",
        });
      } finally {
        if (request === controller) {
          request = undefined;
          if (visible() && !disposed) {
            const delay = Math.min(maxBackoff, interval * 2 ** failures);
            timer = window.setTimeout(load, delay * (0.9 + Math.random() * 0.2));
          }
        }
      }
    }

    const resume = () => {
      if (visible() && !disposed && !request) void load();
    };
    const reconnect = () => {
      if (visible() && !disposed) void load();
    };
    const visibilityChanged = () => {
      if (visible()) {
        resume();
      } else {
        window.clearTimeout(timer);
      }
    };

    refresh.current = () => {
      if (!disposed) void load();
    };
    window.addEventListener("focus", resume);
    window.addEventListener("online", reconnect);
    document.addEventListener("visibilitychange", visibilityChanged);
    resume();

    return () => {
      disposed = true;
      refresh.current = () => {};
      window.clearTimeout(timer);
      request?.abort();
      window.removeEventListener("focus", resume);
      window.removeEventListener("online", reconnect);
      document.removeEventListener("visibilitychange", visibilityChanged);
    };
  }, [cache, spaceId]);

  return {
    snapshot: resultState.spaceId === spaceId ? resultState.snapshot : cache.get(spaceId)?.snapshot,
    error: error?.spaceId === spaceId ? error.message : null,
    unavailable: error?.spaceId === spaceId && (error.status === 403 || error.status === 404),
    invalidate,
    removeBook,
  };
}
