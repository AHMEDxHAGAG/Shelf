import { describe, expect, it, vi } from "vitest";
import { createBoundedRangeScheduler } from "./rangeTransport";

describe("createBoundedRangeScheduler", () => {
  it("aggregates a >2 MiB request with out-of-order and server-clamped chunks into a single onDataRange(originalBegin, bytes) call", async () => {
    const totalSize = 3 * 1024 * 1024;
    const requestedBegin = 1024;
    const requestedSize = 2.5 * 1024 * 1024; // > 2 MiB
    const requestedEnd = requestedBegin + requestedSize;

    // Deterministic synthetic PDF byte pattern so we can verify exact byte assembly.
    const backing = new Uint8Array(totalSize);
    for (let i = 0; i < totalSize; i += 1) {
      backing[i] = (i * 31 + 7) & 0xff;
    }

    // Enforce PDF.js v6 PDFDataTransportStream contract:
    // 1. onDataRange(begin) MUST match a pending originalBegin.
    // 2. Each originalBegin may be completed AT MOST ONCE.
    const pendingBegins = new Set<number>([requestedBegin]);
    const deliveries: Array<{ begin: number; chunk: Uint8Array }> = [];
    let currentInFlight = 0;
    let peakInFlight = 0;
    let fetchCount = 0;

    const scheduler = createBoundedRangeScheduler({
      byteSize: totalSize,
      maxChunkBytes: 2 * 1024 * 1024,
      maxConcurrency: 2,
      signal: new AbortController().signal,
      target: {
        onDataRange(begin, chunk) {
          if (!pendingBegins.has(begin)) {
            throw new Error(`PDF.js contract violation: unexpected onDataRange begin=${begin}`);
          }
          pendingBegins.delete(begin);
          deliveries.push({ begin, chunk });
        },
      },
      fetchChunk: async ({ start, end }) => {
        fetchCount += 1;
        currentInFlight += 1;
        peakInFlight = Math.max(peakInFlight, currentInFlight);
        // Delay earlier chunks slightly longer than later chunks so responses arrive out of order.
        const delayMs = start === requestedBegin ? 20 : 2;
        await new Promise((r) => setTimeout(r, delayMs));
        currentInFlight -= 1;
        // Simulate server clamping the first chunk to 256 KiB.
        const actualEnd = start === requestedBegin ? Math.min(end, start + 256 * 1024 - 1) : end;
        return {
          start,
          end: actualEnd,
          data: backing.slice(start, actualEnd + 1),
        };
      },
      onFatalError: (err) => {
        throw err;
      },
    });

    scheduler.requestDataRange(requestedBegin, requestedEnd);

    await vi.waitFor(() => {
      expect(deliveries).toHaveLength(1);
    });

    expect(peakInFlight).toBeLessThanOrEqual(2);
    expect(fetchCount).toBeGreaterThanOrEqual(6);
    expect(deliveries[0]!.begin).toBe(requestedBegin);
    expect(deliveries[0]!.chunk.byteLength).toBe(requestedSize);
    // Spot-check start, middle (across clamped boundary), and end bytes for exact reassembly.
    expect(deliveries[0]!.chunk[0]).toBe(backing[requestedBegin]);
    expect(deliveries[0]!.chunk[256 * 1024]).toBe(backing[requestedBegin + 256 * 1024]);
    expect(deliveries[0]!.chunk[requestedSize - 1]).toBe(backing[requestedEnd - 1]);
  });

  it("handles overlapping range requests independently with one delivery each", async () => {
    const totalSize = 2 * 1024 * 1024;
    const deliveries = new Map<number, number>();
    const scheduler = createBoundedRangeScheduler({
      byteSize: totalSize,
      maxChunkBytes: 512 * 1024,
      maxConcurrency: 2,
      signal: new AbortController().signal,
      target: {
        onDataRange(begin, chunk) {
          expect(deliveries.has(begin)).toBe(false);
          deliveries.set(begin, chunk.byteLength);
        },
      },
      fetchChunk: async ({ start, end }) => ({
        start,
        end,
        data: new Uint8Array(end - start + 1),
      }),
      onFatalError: (err) => {
        throw err;
      },
    });

    scheduler.requestDataRange(0, 1024 * 1024);
    scheduler.requestDataRange(512 * 1024, 1536 * 1024);

    await vi.waitFor(() => {
      expect(deliveries.size).toBe(2);
    });
    expect(deliveries.get(0)).toBe(1024 * 1024);
    expect(deliveries.get(512 * 1024)).toBe(1024 * 1024);
  });

  it("fails closed on truncated or mismatched range chunks and never emits partial data", async () => {
    const onFatalError = vi.fn();
    const onDataRange = vi.fn();
    const fetchChunk = vi.fn(async ({ start, end }: { start: number; end: number }) => ({
      start,
      end,
      data: new Uint8Array(Math.max(1, end - start)),
    }));

    const scheduler = createBoundedRangeScheduler({
      byteSize: 1024 * 1024,
      maxChunkBytes: 512 * 1024,
      signal: new AbortController().signal,
      target: { onDataRange },
      fetchChunk,
      onFatalError,
    });

    scheduler.requestDataRange(0, 1024 * 1024);

    await vi.waitFor(() => {
      expect(onFatalError).toHaveBeenCalledTimes(1);
    });
    expect(onDataRange).not.toHaveBeenCalled();
    expect((onFatalError.mock.calls[0]![0] as Error).message).toMatch(/truncated|invalid/i);
  });

  it("fails closed when a mid-read PDF replacement rejects a subsequent range sub-chunk", async () => {
    const onFatalError = vi.fn();
    const onDataRange = vi.fn();
    let calls = 0;

    const scheduler = createBoundedRangeScheduler({
      byteSize: 1024 * 1024,
      maxChunkBytes: 512 * 1024,
      maxConcurrency: 1,
      signal: new AbortController().signal,
      target: { onDataRange },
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
    expect(onDataRange).not.toHaveBeenCalled();
    expect((onFatalError.mock.calls[0]![0] as Error).message).toMatch(/replaced/i);
  });
});
