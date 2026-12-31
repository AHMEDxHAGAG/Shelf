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
}

interface SubrangeJob {
  requests: AggregateRequest[];
  key: string;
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
  // Share identical queued or running reads only within this document session.
  // Completed reads are never cached here. A later request must recheck access.
  const pending = new Map<string, SubrangeJob>();
  const enqueue = (req: AggregateRequest, start: number, end: number, priority = false) => {
    req.pendingSubranges += 1;
    const key = `${start}:${end}`;
    const existing = pending.get(key);
    if (existing) {
      existing.requests.push(req);
      return;
    }
    const job = { key, start, end, requests: [req] };
    pending.set(key, job);
    if (priority) queue.unshift(job);
    else queue.push(job);
  };
  combinedSignal.addEventListener("abort", () => {
    pending.clear();
    queue.length = 0;
  }, { once: true });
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
          pending.delete(job.key);
          if (failed || combinedSignal.aborted) return;
          if (
            chunk.start !== job.start ||
            chunk.end < chunk.start ||
            chunk.end > job.end ||
            chunk.data.byteLength !== chunk.end - chunk.start + 1
          ) {
            fail(new Error("Truncated or invalid byte range returned for private PDF."));
            return;
          }

          for (const req of job.requests) {
            if (failed || combinedSignal.aborted) return;
            const offset = chunk.start - req.originalBegin;
            if (offset < 0 || offset + chunk.data.byteLength > req.buffer.byteLength) {
              fail(new Error("Byte range exceeded requested PDF interval."));
              return;
            }
            req.buffer.set(chunk.data, offset);
            req.receivedBytes += chunk.data.byteLength;
            req.pendingSubranges -= 1;
            if (chunk.end < job.end) enqueue(req, chunk.end + 1, job.end, true);

            // PDF.js transfers ownership of each original request's buffer.
            if (req.pendingSubranges === 0) {
              if (req.receivedBytes !== req.buffer.byteLength) {
                fail(new Error("Incomplete private PDF byte range assembled."));
                return;
              }
              target.onDataRange(req.originalBegin, req.buffer);
            }
          }
        })
        .catch(fail)
        .finally(() => {
          inFlight -= 1;
          pump();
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
      };

      for (let cursor = clampedStart; cursor < clampedEndExclusive; cursor += chunkLimit) {
        const subEnd = Math.min(clampedEndExclusive - 1, cursor + chunkLimit - 1);
        enqueue(req, cursor, subEnd);
      }
      pump();
    },
    abort() {
      failed = true;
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
