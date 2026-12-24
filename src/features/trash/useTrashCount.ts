import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "@/api/client";

/**
 * Entire-trash count for the Manage badge (#48).
 *
 * Scoped to the selected space: a response for a previous space never
 * surfaces, and the count is only fetched while the viewer may delete
 * books. Failures hide the badge instead of blocking the shelf.
 */
export function useTrashCount(spaceId: string, enabled: boolean) {
  const [state, setState] = useState<{ spaceId: string; count: number | null }>(() => ({
    spaceId,
    count: null,
  }));
  const requestRef = useRef<AbortController | null>(null);

  const refresh = useCallback(async () => {
    requestRef.current?.abort();
    if (!enabled) {
      setState((prev) =>
        prev.spaceId === spaceId && prev.count === null ? prev : { spaceId, count: null },
      );
      return;
    }
    const controller = new AbortController();
    requestRef.current = controller;
    try {
      const { data } = await api.GET("/spaces/{spaceId}/trash", {
        params: { path: { spaceId }, query: { limit: 1 } },
        signal: controller.signal,
      });
      if (controller.signal.aborted || !data) return;
      const count =
        typeof data.total_count === "number"
          ? data.total_count
          : !data.next_cursor
            ? data.items.length
            : null;
      setState((prev) =>
        prev.spaceId === spaceId && prev.count === count ? prev : { spaceId, count },
      );
    } catch {
      if (!controller.signal.aborted) {
        setState((prev) =>
          prev.spaceId === spaceId && prev.count === null ? prev : { spaceId, count: null },
        );
      }
    }
  }, [enabled, spaceId]);

  useEffect(() => {
    void refresh();
    const onVisible = () => {
      if (document.visibilityState === "visible") void refresh();
    };
    window.addEventListener("focus", onVisible);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      requestRef.current?.abort();
      window.removeEventListener("focus", onVisible);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [refresh]);

  const setCount = useCallback(
    (count: number | null) => {
      if (!enabled) return;
      setState((prev) => {
        if (prev.spaceId === spaceId && prev.count === count) return prev;
        return { spaceId, count };
      });
    },
    [enabled, spaceId],
  );

  return {
    count: enabled && state.spaceId === spaceId ? state.count : null,
    refresh,
    setCount,
  };
}
