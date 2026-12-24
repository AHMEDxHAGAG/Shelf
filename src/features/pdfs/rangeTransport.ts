import { fetchPrivatePdfRange, type PdfRangeChunk } from "@/api/client";

export type RangeChunkFetcher = (params: {
  start: number;
  end: number;
  signal: AbortSignal;
}) => Promise<PdfRangeChunk>;

export interface BoundedRangeTransportTarget {
  onDataRange: (begin: number, chunk: Uint8Array) => void;
}

export interface BoundedRangeScheduler {
  requestDataRange: (begin: number, end: number) => void;
  abort: () => void;
}

const DEFAULT_CHUNK_CAP = 512 * 1024;
const DEFAULT_MAX_CONCURRENCY = 2;

export function createBoundedRangeScheduler(options: {
  byteSize: number;
  maxChunkBytes: number;
  fetchChunk: RangeChunkFetcher;
  target: BoundedRangeTransportTarget;
  signal: AbortSignal;
  onFatalError: (error: Error) => void;
  maxConcurrency?: number;
}): BoundedRangeScheduler {
  const {
    byteSize,
    maxChunkBytes,
    fetchChunk,
    target,
    signal,
    onFatalError,
    maxConcurrency = DEFAULT_MAX_CONCURRENCY,
  } = options;

  const chunkLimit = Math.max(1, Math.min(DEFAULT_CHUNK_CAP, maxChunkBytes));
  const internalController = new AbortController();
  const combinedSignal = AbortSignal.any([signal, internalController.signal]);
  const queue: Array<{ start: number; end: number }> = [];
  let inFlight = 0;
  let failed = false;

  const fail = (cause: unknown) => {
    if (failed || combinedSignal.aborted) return;
    failed = true;
    queue.length = 0;
    internalController.abort();
    const error =
      cause instanceof Error
        ? cause
        : new Error("Private PDF stream was interrupted or access was revoked.");
    onFatalError(error);
  };

  const pump = () => {
    while (!failed && !combinedSignal.aborted && inFlight < maxConcurrency && queue.length > 0) {
      const next = queue.shift()!;
      inFlight += 1;
      void fetchChunk({ start: next.start, end: next.end, signal: combinedSignal })
        .then((chunk) => {
          inFlight -= 1;
          if (failed || combinedSignal.aborted) return;
          if (
            chunk.start !== next.start ||
            chunk.end < chunk.start ||
            chunk.end > next.end ||
            chunk.data.byteLength !== chunk.end - chunk.start + 1
          ) {
            fail(new Error("Truncated or invalid byte range returned for private PDF."));
            return;
          }
          target.onDataRange(chunk.start, chunk.data);
          // If the server clamped the chunk smaller than requested, enqueue the remaining tail.
          if (chunk.end < next.end) {
            queue.unshift({ start: chunk.end + 1, end: next.end });
          }
          pump();
        })
        .catch((cause: unknown) => {
          inFlight -= 1;
          fail(cause);
        });
    }
  };

  return {
    requestDataRange(begin: number, end: number) {
      if (failed || combinedSignal.aborted) return;
      const clampedStart = Math.max(0, Math.floor(begin));
      const clampedEndExclusive = Math.min(byteSize, Math.floor(end));
      if (clampedStart >= clampedEndExclusive) return;

      for (let cursor = clampedStart; cursor < clampedEndExclusive; cursor += chunkLimit) {
        const subEnd = Math.min(clampedEndExclusive - 1, cursor + chunkLimit - 1);
        queue.push({ start: cursor, end: subEnd });
      }
      pump();
    },
    abort() {
      failed = true;
      queue.length = 0;
      internalController.abort();
    },
  };
}

export function createEditionPdfFetcher(params: {
  spaceId: string;
  bookId: string;
  editionId: string;
  pdfId: string;
  byteSize: number;
}): RangeChunkFetcher {
  return ({ start, end, signal }) =>
    fetchPrivatePdfRange({
      spaceId: params.spaceId,
      bookId: params.bookId,
      editionId: params.editionId,
      pdfId: params.pdfId,
      start,
      end,
      expectedTotalSize: params.byteSize,
      signal,
    });
}
