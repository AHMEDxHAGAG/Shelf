import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, api } from "@/api/client";
import type { components } from "@/api/generated/schema";

type Member = components["schemas"]["Member"];

export function useSpaceMembers(spaceId: string, initialMember: Member) {
  const [state, setState] = useState<{
    spaceId: string;
    members: Member[];
    error?: string;
    unavailable: boolean;
  }>(() => ({
    spaceId,
    members: [initialMember],
    error: undefined,
    unavailable: false,
  }));
  const current = useRef<AbortController>(null);
  const initialMemberRef = useRef(initialMember);
  const disposedRef = useRef(false);

  useEffect(() => {
    initialMemberRef.current = initialMember;
  }, [initialMember]);

  useEffect(() => {
    disposedRef.current = false;
    setState((prev) => prev.spaceId === spaceId ? prev : {
      spaceId,
      members: [initialMemberRef.current],
      error: undefined,
      unavailable: false,
    });
  }, [spaceId]);

  const refresh = useCallback(async () => {
    if (disposedRef.current) return;
    current.current?.abort();
    const controller = new AbortController();
    current.current = controller;
    try {
      const data: Member[] = [];
      const seen = new Set<string>();
      let cursor: string | undefined;
      do {
        const page = await api.GET("/spaces/{spaceId}/members", {
          params: { path: { spaceId }, ...(cursor ? { query: { cursor } } : {}) },
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]),
        });
        if (!page.data) throw new Error("Could not load space members.");
        data.push(...page.data);
        cursor = page.response?.headers?.get("X-Next-Cursor") || undefined;
        if (cursor && seen.has(cursor)) throw new Error("Repeated member page.");
        if (cursor) seen.add(cursor);
      } while (cursor);
      if (!controller.signal.aborted) {
        setState({ spaceId, members: data, error: undefined, unavailable: false });
      }
    } catch (cause) {
      if (controller.signal.aborted) return;
      if (cause instanceof ApiError && cause.status === 401) {
        disposedRef.current = true;
        return;
      }
      if (cause instanceof ApiError && (cause.status === 403 || cause.status === 404)) {
        disposedRef.current = true;
        setState({
          spaceId,
          members: [],
          error: cause.message,
          unavailable: true,
        });
        return;
      }
      setState((prev) => ({
        ...(prev.spaceId === spaceId ? prev : { spaceId, members: [initialMemberRef.current], unavailable: false }),
        error: cause instanceof ApiError ? cause.message : "Could not load space members.",
      }));
    }
  }, [spaceId]);

  useEffect(() => {
    disposedRef.current = false;
    void refresh();
    const onActiveRefresh = () => {
      if (disposedRef.current || document.visibilityState === "hidden") return;
      void refresh();
    };
    window.addEventListener("focus", onActiveRefresh);
    window.addEventListener("online", onActiveRefresh);
    return () => {
      current.current?.abort();
      window.removeEventListener("focus", onActiveRefresh);
      window.removeEventListener("online", onActiveRefresh);
    };
  }, [refresh]);

  function update(member: Member) {
    current.current?.abort();
    setState((prev) => prev.spaceId !== spaceId ? prev : {
      ...prev,
      members: prev.members.map((item) => item.profile.id === member.profile.id ? member : item),
    });
    void refresh();
  }

  function remove(userId: string) {
    current.current?.abort();
    setState((prev) => prev.spaceId !== spaceId ? prev : {
      ...prev,
      members: prev.members.filter((item) => item.profile.id !== userId),
    });
    void refresh();
  }

  const active = state.spaceId === spaceId
    ? state
    : { members: [initialMember], error: undefined, unavailable: false };

  return {
    members: active.members,
    error: active.error,
    unavailable: active.unavailable,
    refresh,
    update,
    remove,
  };
}
