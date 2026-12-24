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

  useEffect(() => {
    initialMemberRef.current = initialMember;
  }, [initialMember]);

  useEffect(() => {
    setState((prev) => prev.spaceId === spaceId ? prev : {
      spaceId,
      members: [initialMemberRef.current],
      error: undefined,
      unavailable: false,
    });
  }, [spaceId]);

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
        setState({ spaceId, members: data, error: undefined, unavailable: false });
      }
    } catch (cause) {
      if (controller.signal.aborted) return;
      if (cause instanceof ApiError && [401, 403, 404].includes(cause.status)) {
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
