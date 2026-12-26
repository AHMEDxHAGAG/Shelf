import { useCallback, useEffect, useState } from "react";
import { api } from "@/api/client";
import type { components } from "@/api/generated/schema";

export type Collection = components["schemas"]["Collection"];

export function useCollections(spaceId: string | undefined, revision: string | undefined) {
  const [collections, setCollections] = useState<Collection[]>([]);
  const [loading, setLoading] = useState(false);

  const refresh = useCallback(
    async (signal?: AbortSignal) => {
      if (!spaceId) {
        setCollections([]);
        return;
      }
      setLoading(true);
      try {
        const { data, response } = await api.GET("/spaces/{spaceId}/collections", {
          params: { path: { spaceId } },
          cache: "no-store",
          signal,
        });
        if (signal?.aborted) return;
        if (response.status === 200 && Array.isArray(data)) {
          setCollections(data);
        }
      } catch {
        // Quiet fallback when offline or unmocked.
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [spaceId],
  );

  useEffect(() => {
    setCollections([]);
    setLoading(false);
  }, [spaceId]);

  useEffect(() => {
    const controller = new AbortController();
    void refresh(controller.signal);
    return () => controller.abort();
  }, [refresh, revision]);

  return { collections, setCollections, loading, refresh };
}
