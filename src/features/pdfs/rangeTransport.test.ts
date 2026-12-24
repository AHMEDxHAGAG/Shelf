import { describe, expect, it, vi } from "vitest";
import { createBoundedRangeScheduler } from "./rangeTransport";

describe("createBoundedRangeScheduler", () => {
  it("splits a >2 MiB PDF.js range request into bounded chunks with capped concurrency and fulfills the full interval", async () => {
    const totalSize = 5 * 1024 * 1024;
    const requestedSize = 2.5 * 1024 * 1024; // > 2 MiB
    const received: Array<{ begin: number; length: number }> = [];
    let currentInFlight = 0;
    let peakInFlight = 0;

    const scheduler = createBoundedRangeScheduler({
      byteSize: totalSize,
      maxChunkBytes: 2 * 1024 * 1024,
      maxConcurrency: 2,
      signal: new AbortController().signal,
      target: {
        onDataRange(begin, chunk) {
          received.push({ begin, length: chunk.byteLength });
        },
      },
      fetchChunk: async ({ start, end }) => {
        currentInFlight += 1;
        peakInFlight = Math.max(peakInFlight, currentInFlight);
        await new Promise((r) => setTimeout(r, 5));
        currentInFlight -= 1;
        // Simulate server clamping even further to 256 KiB on the first chunk.
        const actualEnd = start === 0 ? Math.min(end, 256 * 1024 - 1) : end;
        return {
          start,
          end: actualEnd,
          data: new Uint8Array(actualEnd - start + 1),
        };
      },
      onFatalError: (err) => {
        throw err;
      },
    });

    scheduler.requestDataRange(0, requestedSize);

    await vi.waitFor(() => {
      const totalDelivered = received.reduce((sum, item) => sum + item.length, 0);
      expect(totalDelivered).toBe(requestedSize);
    });

    expect(peakInFlight).toBeLessThanOrEqual(2);
    expect(received.length).toBeGreaterThanOrEqual(6);
  });

  it("fails closed on truncated or mismatched range chunks and aborts remaining work", async () => {
    const onFatalError = vi.fn();
    const fetchChunk = vi.fn(async ({ start, end }: { start: number; end: number }) => ({
      start,
      end,
      // Truncated: fewer bytes than end - start + 1
      data: new Uint8Array(Math.max(1, end - start)),
    }));

    const scheduler = createBoundedRangeScheduler({
      byteSize: 1024 * 1024,
      maxChunkBytes: 512 * 1024,
      signal: new AbortController().signal,
      target: { onDataRange: vi.fn() },
      fetchChunk,
      onFatalError,
    });

    scheduler.requestDataRange(0, 1024 * 1024);

    await vi.waitFor(() => {
      expect(onFatalError).toHaveBeenCalledTimes(1);
    });
    expect(onFatalError.mock.calls[0]![0]).toBeInstanceOf(Error);
    expect((onFatalError.mock.calls[0]![0] as Error).message).toMatch(/truncated|invalid/i);
  });

  it("fails closed when a mid-read PDF replacement rejects a subsequent range request", async () => {
    const onFatalError = vi.fn();
    let calls = 0;

    const scheduler = createBoundedRangeScheduler({
      byteSize: 1024 * 1024,
      maxChunkBytes: 512 * 1024,
      maxConcurrency: 1,
      signal: new AbortController().signal,
      target: { onDataRange: vi.fn() },
      fetchChunk: async ({ start, end }) => {
        calls += 1;
        if (calls === 1) {
          return { start, end, data: new Uint8Array(end - start + 1) };
        }
        throw new Error("The private PDF was replaced. Reopen the reader to view the latest file.");
      },
      onFatalError,
    });

    scheduler.requestDataRange(0, 1024 * 1024);

    await vi.waitFor(() => {
      expect(onFatalError).toHaveBeenCalledTimes(1);
    });
    expect((onFatalError.mock.calls[0]![0] as Error).message).toMatch(/replaced/i);
  });
});
