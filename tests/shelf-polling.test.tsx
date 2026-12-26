import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ApiError, api, getShelfSnapshot } from "../src/api/client";
import { useShelfPolling, type ShelfCache } from "../src/queries/useShelfPolling";
import { useSpaceMembers } from "../src/queries/useSpaceMembers";

vi.mock("../src/api/client", async (importOriginal) => ({
  ...await importOriginal<typeof import("../src/api/client")>(),
  getShelfSnapshot: vi.fn(),
}));

const getSnapshot = vi.mocked(getShelfSnapshot);

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
  getSnapshot.mockReset();
});

it("retains a 304 snapshot, backs off on failure, pauses in the background, and refreshes on reconnect", async () => {
  vi.useFakeTimers();
  vi.spyOn(Math, "random").mockReturnValue(0.5);
  let visibility = "visible";
  vi.spyOn(document, "visibilityState", "get").mockImplementation(() => visibility as DocumentVisibilityState);
  const snapshot = { revision: "1", books: [] };
  getSnapshot
    .mockResolvedValueOnce({ status: 200, etag: 'W/"1"', snapshot })
    .mockResolvedValueOnce({ status: 304, etag: 'W/"1"' })
    .mockRejectedValueOnce(new Error("Offline"))
    .mockResolvedValue({ status: 304, etag: 'W/"1"' });

  const cache: ShelfCache = new Map();
  const { result } = renderHook(() => useShelfPolling("space", cache));
  await act(async () => {});
  await act(async () => vi.advanceTimersByTimeAsync(15_000));
  expect(getSnapshot).toHaveBeenLastCalledWith("space", expect.objectContaining({ etag: 'W/"1"' }));
  expect(result.current.snapshot).toBe(snapshot);

  await act(async () => vi.advanceTimersByTimeAsync(15_000));
  expect(result.current.error).toBeTruthy();
  await act(async () => vi.advanceTimersByTimeAsync(29_999));
  expect(getSnapshot).toHaveBeenCalledTimes(3);
  await act(async () => vi.advanceTimersByTimeAsync(1));
  expect(getSnapshot).toHaveBeenCalledTimes(4);
  expect(result.current.error).toBeNull();

  visibility = "hidden";
  act(() => document.dispatchEvent(new Event("visibilitychange")));
  await act(async () => vi.advanceTimersByTimeAsync(60_000));
  expect(getSnapshot).toHaveBeenCalledTimes(4);
  visibility = "visible";
  await act(async () => window.dispatchEvent(new Event("online")));
  expect(getSnapshot).toHaveBeenCalledTimes(5);
});

it("aborts a stale shelf request when invalidated and discards its response", async () => {
  type Result = Awaited<ReturnType<typeof getShelfSnapshot>>;
  let resolveStale!: (result: Result) => void;
  getSnapshot
    .mockReturnValueOnce(new Promise<Result>((resolve) => { resolveStale = resolve; }))
    .mockResolvedValueOnce({ status: 200, etag: 'W/"2"', snapshot: { revision: "2", books: [] } });

  const cache: ShelfCache = new Map();
  const { result } = renderHook(() => useShelfPolling("space", cache));
  const staleSignal = getSnapshot.mock.calls[0]?.[1]?.signal;
  await act(async () => result.current.invalidate());
  expect(staleSignal?.aborted).toBe(true);

  await act(async () => resolveStale({ status: 200, etag: 'W/"1"', snapshot: { revision: "1", books: [] } }));
  expect(result.current.snapshot?.revision).toBe("2");
  expect(cache.get("space")?.etag).toBe('W/"2"');
});

it.each([403, 404])("stops polling after a %i response", async (status) => {
  vi.useFakeTimers();
  getSnapshot.mockRejectedValue(new ApiError(new Response(null, { status }), {
    code: status === 403 ? "forbidden" : "not_found",
    message: "Unavailable",
    request_id: "req-1",
  }));

  const cache: ShelfCache = new Map();
  cache.set("space", { snapshot: { revision: "1", books: [] }, etag: 'W/"1"' });
  const { result } = renderHook(() => useShelfPolling("space", cache));
  await act(async () => {});
  expect(getSnapshot).toHaveBeenCalledTimes(1);
  expect(result.current.unavailable).toBe(true);
  expect(cache.has("space")).toBe(false);

  await act(async () => vi.advanceTimersByTimeAsync(120_000));
  act(() => window.dispatchEvent(new Event("focus")));
  act(() => window.dispatchEvent(new Event("online")));
  await act(async () => result.current.invalidate());
  expect(getSnapshot).toHaveBeenCalledTimes(1);
});

it("resets useSpaceMembers state cleanly when spaceId changes without remounting", async () => {
  const memberA = {
    profile: { id: "a", display_name: "Alice", avatar_url: null },
    is_owner: true,
    version: "1",
    joined_at: "2026-12-01T00:00:00Z",
    flags: { can_add_books: true, can_edit_books: true, can_delete_books: true, can_invite: true, can_track_progress: true },
  };
  const memberB = {
    profile: { id: "b", display_name: "Bob", avatar_url: null },
    is_owner: false,
    version: "1",
    joined_at: "2026-12-01T00:00:00Z",
    flags: { can_add_books: false, can_edit_books: false, can_delete_books: false, can_invite: false, can_track_progress: true },
  };
  let resolveSecond!: (value: { data: typeof memberB[] }) => void;
  const getSpy = vi.spyOn(api, "GET").mockImplementation(async (_path, options) => {
    const spaceId = (options as { params: { path: { spaceId: string } } }).params.path.spaceId;
    if (spaceId === "s1") {
      return { data: [memberA], response: new Response() } as never;
    }
    return new Promise((resolve) => {
      resolveSecond = (val) => resolve({ ...val, response: new Response() } as never);
    }) as never;
  });

  const { result, rerender } = renderHook(
    ({ spaceId, initial }) => useSpaceMembers(spaceId, initial),
    { initialProps: { spaceId: "s1", initial: memberA } },
  );
  await act(async () => {});
  expect(result.current.members.map((m) => m.profile.id)).toEqual(["a"]);

  rerender({ spaceId: "s2", initial: memberB });
  expect(result.current.members.map((m) => m.profile.id)).toEqual(["b"]);
  expect(result.current.error).toBeUndefined();
  expect(result.current.unavailable).toBe(false);

  await act(async () => resolveSecond({ data: [memberB] }));
  expect(result.current.members.map((m) => m.profile.id)).toEqual(["b"]);
  getSpy.mockRestore();
});

it("preserves deep-link state on 401 and stops focus/online refreshes after permanent 403/404 or while hidden", async () => {
  const memberA = {
    profile: { id: "a", display_name: "Alice", avatar_url: null },
    is_owner: true,
    version: "1",
    joined_at: "2026-12-01T00:00:00Z",
    flags: { can_add_books: true, can_edit_books: true, can_delete_books: true, can_invite: true, can_track_progress: true },
  };
  let statusToThrow = 401;
  const getSpy = vi.spyOn(api, "GET").mockImplementation(async () => {
    throw new ApiError(new Response(null, { status: statusToThrow }), {
      code: statusToThrow === 401 ? "unauthenticated" : "forbidden",
      message: "Access denied",
      request_id: "req-1",
    });
  });

  const { result, rerender } = renderHook(
    ({ spaceId, initial }) => useSpaceMembers(spaceId, initial),
    { initialProps: { spaceId: "s-401", initial: memberA } },
  );
  await act(async () => {});
  expect(result.current.unavailable).toBe(false);
  expect(getSpy).toHaveBeenCalledTimes(1);

  act(() => window.dispatchEvent(new Event("focus")));
  act(() => window.dispatchEvent(new Event("online")));
  await act(async () => {});
  expect(getSpy).toHaveBeenCalledTimes(1);

  statusToThrow = 403;
  rerender({ spaceId: "s-403", initial: memberA });
  await act(async () => {});
  expect(result.current.unavailable).toBe(true);
  expect(getSpy).toHaveBeenCalledTimes(2);

  act(() => window.dispatchEvent(new Event("focus")));
  act(() => window.dispatchEvent(new Event("online")));
  await act(async () => {});
  expect(getSpy).toHaveBeenCalledTimes(2);
  getSpy.mockRestore();
});
