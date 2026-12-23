import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { getShelfSnapshot } from "../src/api/client";
import { useShelfPolling, type ShelfCache } from "../src/queries/useShelfPolling";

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
