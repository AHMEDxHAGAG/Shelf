import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, api } from "@/api/client";
import type { components } from "@/api/generated/schema";

type Member = components["schemas"]["Member"];

export function useSpaceMembers(spaceId: string, initialMember: Member) {
  const [members, setMembers] = useState<Member[]>([initialMember]);
  const [error, setError] = useState<string>();
  const [unavailable, setUnavailable] = useState(false);
  const current = useRef<AbortController>(null);

  const refresh = useCallback(async () => {
    current.current?.abort();
    const controller = new AbortController();
    current.current = controller;
    try {
      const { data } = await api.GET("/spaces/{spaceId}/members", {
        params: { path: { spaceId } },
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]),
      });
      if (!data) throw new Error("Could not load space members.");
      if (!controller.signal.aborted) {
        setMembers(data);
        setError(undefined);
        setUnavailable(false);
      }
    } catch (cause) {
      if (controller.signal.aborted) return;
      if (cause instanceof ApiError && [401, 403, 404].includes(cause.status)) {
        setMembers([]);
        setUnavailable(true);
      }
      setError(cause instanceof ApiError ? cause.message : "Could not load space members.");
    }
  }, [spaceId]);

  useEffect(() => {
    void refresh();
    window.addEventListener("focus", refresh);
    window.addEventListener("online", refresh);
    return () => {
      current.current?.abort();
      window.removeEventListener("focus", refresh);
      window.removeEventListener("online", refresh);
    };
  }, [refresh]);

  function update(member: Member) {
    current.current?.abort();
    setMembers((items) => items.map((item) => item.profile.id === member.profile.id ? member : item));
    void refresh();
  }

  function remove(userId: string) {
    current.current?.abort();
    setMembers((items) => items.filter((item) => item.profile.id !== userId));
    void refresh();
  }

  return { members, error, unavailable, refresh, update, remove };
}
