import { api } from "@/api/client";
import type { components } from "@/api/generated/schema";

export type WhiteboardElementRecord = components["schemas"]["WhiteboardElementRecord"];
export type WhiteboardElementInput = components["schemas"]["WhiteboardElementInput"];
export type PatchWhiteboardRequest = components["schemas"]["PatchWhiteboardRequest"];
export type WhiteboardSnapshot = components["schemas"]["WhiteboardSnapshot"];

export async function fetchSpaceWhiteboard(
  spaceId: string,
  sinceRevision?: string,
  signal?: AbortSignal,
): Promise<WhiteboardSnapshot | null> {
  const { data } = await api.GET("/spaces/{spaceId}/whiteboard", {
    params: {
      path: { spaceId },
      ...(sinceRevision !== undefined ? { query: { since_revision: sinceRevision } } : {}),
    },
    signal,
  });
  return data ?? null;
}

export async function patchSpaceWhiteboard(
  spaceId: string,
  body: PatchWhiteboardRequest,
  signal?: AbortSignal,
): Promise<WhiteboardSnapshot | null> {
  const { data } = await api.PATCH("/spaces/{spaceId}/whiteboard", {
    params: { path: { spaceId } },
    body,
    signal,
  });
  return data ?? null;
}

export async function clearSpaceWhiteboard(
  spaceId: string,
  signal?: AbortSignal,
): Promise<WhiteboardSnapshot | null> {
  const { data } = await api.DELETE("/spaces/{spaceId}/whiteboard", {
    params: { path: { spaceId } },
    signal,
  });
  return data ?? null;
}
