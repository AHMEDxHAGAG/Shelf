import { ApiError, fetchPrivatePdfRange, type PdfRangeChunk } from "@/api/client";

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

interface AggregateRequest {
  originalBegin: number;
  buffer: Uint8Array;
  receivedBytes: number;
  pendingSubranges: number;
  done: boolean;
}

interface SubrangeJob {
  req: AggregateRequest;
  start: number;
  end: number;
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

  const safeByteSize = Number.isFinite(byteSize) && byteSize > 0 ? Math.floor(byteSize) : 0;
  const chunkLimit = Math.max(1, Math.min(DEFAULT_CHUNK_CAP, Math.floor(maxChunkBytes)));
  const internalController = new AbortController();
  const combinedSignal = AbortSignal.any([signal, internalController.signal]);
  const queue: SubrangeJob[] = [];
  let inFlight = 0;
  let failed = false;
  let retryAt = 0;
  const waitUntilRetry = async () => {
    while (retryAt > Date.now()) {
      combinedSignal.throwIfAborted();
      await new Promise<void>((resolve, reject) => {
        const abort = () => { clearTimeout(timer); reject(combinedSignal.reason); };
        const timer = setTimeout(() => { combinedSignal.removeEventListener("abort", abort); resolve(); }, retryAt - Date.now());
        combinedSignal.addEventListener("abort", abort, { once: true });
        if (combinedSignal.aborted) abort();
      });
    }
    combinedSignal.throwIfAborted();
  };
  const fetchWithBackoff = async (job: SubrangeJob) => {
    for (let attempt = 0; ; attempt += 1) {
      await waitUntilRetry();
      combinedSignal.throwIfAborted();
      try {
        return await fetchChunk({ start: job.start, end: job.end, signal: combinedSignal });
      } catch (error) {
        if (!(error instanceof ApiError) || error.status !== 429 || attempt >= 3) throw error;
        const header = error.response.headers.get("Retry-After");
        const seconds = header !== null && /^\d+(\.\d+)?$/.test(header) ? Number(header) * 1000 : Date.parse(header ?? "") - Date.now();
        const delay = Number.isFinite(seconds) ? Math.max(250, seconds) : 500 * 2 ** attempt;
        // Do not retry earlier than the server permits or keep the reader waiting indefinitely.
        if (delay > 60_000) throw error;
        retryAt = Math.max(retryAt, Date.now() + delay);
      }
    }
  };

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
      const job = queue.shift()!;
      inFlight += 1;
      void fetchWithBackoff(job)
        .then((chunk) => {
          inFlight -= 1;
          if (failed || combinedSignal.aborted || job.req.done) return;
          if (
            chunk.start !== job.start ||
            chunk.end < chunk.start ||
            chunk.end > job.end ||
            chunk.data.byteLength !== chunk.end - chunk.start + 1
          ) {
            fail(new Error("Truncated or invalid byte range returned for private PDF."));
            return;
          }

          const offset = chunk.start - job.req.originalBegin;
          if (offset < 0 || offset + chunk.data.byteLength > job.req.buffer.byteLength) {
            fail(new Error("Byte range exceeded requested PDF interval."));
            return;
          }

          job.req.buffer.set(chunk.data, offset);
          job.req.receivedBytes += chunk.data.byteLength;
          job.req.pendingSubranges -= 1;

          // If the server clamped the response smaller than requested, enqueue the remaining tail.
          if (chunk.end < job.end) {
            job.req.pendingSubranges += 1;
            queue.unshift({ req: job.req, start: chunk.end + 1, end: job.end });
          }

          // PDF.js v6 PDFDataTransportStream expects exactly ONE onDataRange(originalBegin, bytes)
          // per original requestDataRange(begin, end) call.
          if (job.req.pendingSubranges === 0) {
            if (job.req.receivedBytes !== job.req.buffer.byteLength) {
              fail(new Error("Incomplete private PDF byte range assembled."));
              return;
            }
            job.req.done = true;
            target.onDataRange(job.req.originalBegin, job.req.buffer);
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
      if (failed || combinedSignal.aborted || safeByteSize <= 0) return;
      if (!Number.isFinite(begin) || !Number.isFinite(end)) return;
      const clampedStart = Math.max(0, Math.floor(begin));
      const clampedEndExclusive = Math.min(safeByteSize, Math.floor(end));
      const totalLen = clampedEndExclusive - clampedStart;
      if (totalLen <= 0 || totalLen > safeByteSize) return;

      const req: AggregateRequest = {
        originalBegin: clampedStart,
        buffer: new Uint8Array(totalLen),
        receivedBytes: 0,
        pendingSubranges: 0,
        done: false,
      };

      for (let cursor = clampedStart; cursor < clampedEndExclusive; cursor += chunkLimit) {
        const subEnd = Math.min(clampedEndExclusive - 1, cursor + chunkLimit - 1);
        req.pendingSubranges += 1;
        queue.push({ req, start: cursor, end: subEnd });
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
