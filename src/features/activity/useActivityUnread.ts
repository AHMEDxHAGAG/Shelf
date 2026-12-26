import { useCallback, useEffect, useState } from "react";
import { api } from "@/api/client";

const SEEN_STORAGE_PREFIX = "shelf:activity:seen:";

function readSeenId(spaceId: string): string | null {
  try {
    return window.localStorage.getItem(`${SEEN_STORAGE_PREFIX}${spaceId}`);
  } catch {
    return null;
  }
}

export function writeSeenId(spaceId: string, id: string): void {
  try {
    const existing = readSeenId(spaceId);
    if (existing && BigInt(existing) >= BigInt(id)) return;
    window.localStorage.setItem(`${SEEN_STORAGE_PREFIX}${spaceId}`, id);
  } catch {
    // Ignore storage quota / privacy mode errors.
  }
}

function isNewerId(candidate: string, seen: string | null): boolean {
  if (!seen) return true;
  try {
    return BigInt(candidate) > BigInt(seen);
  } catch {
    return candidate !== seen;
  }
}

export function useActivityUnread(spaceId: string | undefined, revision: string | undefined) {
  const [hasUnread, setHasUnread] = useState(false);
  const [latestId, setLatestId] = useState<string | null>(null);

  useEffect(() => {
    if (!spaceId) {
      setHasUnread(false);
      setLatestId(null);
      return;
    }
    const controller = new AbortController();
    void (async () => {
      try {
        const { data, response } = await api.GET("/spaces/{spaceId}/activity", {
          params: { path: { spaceId }, query: { limit: 1 } },
          cache: "no-store",
          signal: controller.signal,
        });
        if (controller.signal.aborted || response.status !== 200 || !data) return;
        const newest = data.items[0]?.id ?? null;
        setLatestId(newest);
        if (!newest) {
          setHasUnread(false);
          return;
        }
        setHasUnread(isNewerId(newest, readSeenId(spaceId)));
      } catch {
        // Quiet background check: ignore abort/network/mock errors.
      }
    })();
    return () => controller.abort();
  }, [spaceId, revision]);

  const markSeen = useCallback(
    (id?: string | null) => {
      const target = id ?? latestId;
      if (spaceId && target) {
        writeSeenId(spaceId, target);
      }
      setHasUnread(false);
    },
    [spaceId, latestId],
  );

  return { hasUnread, markSeen };
}
