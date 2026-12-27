import { ApiError, api } from "@/api/client";
import { parseOptionalIsbn13 } from "@/features/bookForm/isbn";
import { getEditionPdf, type PdfUploadStage } from "@/features/pdfs/api";
import { parseRetryAfterSeconds, pdfUploadManager } from "@/features/pdfs/uploadManager";
import { MAX_IMPORT_BATCH_SIZE } from "@/features/catalogTransfer/parseImport";
import {
  buildProviderLookupQuery,
  canonicalEditionId,
  canonicalWorkId,
  sliceCodePoints,
  validateBulkItem,
  MAX_CHAPTER_TITLE_LENGTH,
  MAX_CHAPTERS,
} from "./metadata";
import type {
  BookDraft,
  BulkConflict,
  BulkDuplicateMatch,
  BulkPdfItem,
  Decision,
  EditionDraft,
  Hit,
  Prefill,
} from "./types";

const DEFAULT_RATE_LIMIT_WAIT_SECONDS = 15;
const MAX_AUTO_WAIT_SECONDS = 95;
const DEFAULT_MAX_RATE_LIMIT_WAITS = 2;

export function isAbortError(cause: unknown): boolean {
  return (
    (cause instanceof DOMException && cause.name === "AbortError") ||
    (cause instanceof Error && cause.name === "AbortError")
  );
}

export function formatPdfUploadStage(stage: PdfUploadStage): string {
  switch (stage) {
    case "validating":
      return "Validating PDF locally…";
    case "initializing":
      return "Preparing private upload…";
    case "uploading":
      return "Uploading PDF to private storage…";
    case "finalizing":
      return "Verifying & saving PDF…";
  }
}

export function buildEditionDraft(item: BulkPdfItem): EditionDraft {
  const isbnCheck = parseOptionalIsbn13(item.isbn13);
  const selectedChapters = item.includeChapters
    ? item.chapters
        .filter((ch) => ch.selected && ch.title.trim().length > 0)
        .slice(0, MAX_CHAPTERS)
        .map((ch) => {
          const title = sliceCodePoints(ch.title.trim(), MAX_CHAPTER_TITLE_LENGTH).trim();
          const maxPage = item.pageCount ?? 100_000;
          const validStart =
            ch.startPage !== null && ch.startPage >= 1 && ch.startPage <= maxPage
              ? Math.round(ch.startPage)
              : null;
          const validEnd =
            ch.endPage !== null &&
            ch.endPage >= 1 &&
            ch.endPage <= maxPage &&
            (validStart === null || ch.endPage >= validStart)
              ? Math.round(ch.endPage)
              : null;
          return {
            title,
            ...(validStart !== null ? { start_page: validStart } : {}),
            ...(validEnd !== null ? { end_page: validEnd } : {}),
          };
        })
    : [];

  const tocSource: EditionDraft["toc_source"] =
    item.chapterSource === "provider" && item.lookup.providerTocSource === "ol"
      ? "ol"
      : "manual";

  return {
    label: item.editionLabel.trim(),
    isbn13: isbnCheck.ok ? isbnCheck.value : null,
    ol_edition_id: canonicalEditionId(item.olEditionId),
    pages: item.pageCount,
    toc_source: tocSource,
    chapters: selectedChapters,
  };
}

export function buildBookDraft(
  item: BulkPdfItem,
  coverId: string | null,
  decision?: Decision,
): BookDraft {
  const description = item.description.trim();
  return {
    title: item.title.trim(),
    author: item.author.trim(),
    description: description || null,
    ol_work_id: canonicalWorkId(item.olWorkId),
    cover_id: coverId,
    ...(item.isLandscape ? { book_size: "landscape" as const } : {}),
    edition: buildEditionDraft(item),
    ...(decision ? { decision } : {}),
  };
}

function parseBookConflict(cause: ApiError): BulkConflict | null {
  if (cause.status !== 409) return null;
  const { payload } = cause;
  if (payload.code === "duplicate_book") {
    return {
      kind: "duplicate_book",
      matchedBy: payload.details.matched_by,
      candidates: payload.details.candidates,
      actions: payload.details.actions,
    };
  }
  if (payload.code === "possible_duplicate") {
    return {
      kind: "possible_duplicate",
      candidates: payload.details.candidates,
      actions: payload.details.actions,
      digest: payload.details.digest,
    };
  }
  if (payload.code === "deleted_match") {
    return {
      kind: "deleted_match",
      matchedBy: payload.details.matched_by,
      candidates: payload.details.candidates,
      actions: payload.details.actions,
      digest: payload.details.digest,
    };
  }
  if (payload.code === "identity_conflict") {
    return {
      kind: "identity_conflict",
      message: cause.message,
      candidates: payload.details.candidates,
    };
  }
  return null;
}

/**
 * Checks eligible items against active books in the space using Shelf's
 * existing dry-run bulk import endpoint (never uploads PDFs or creates books).
 */
export async function checkServerDuplicates(
  spaceId: string,
  items: readonly BulkPdfItem[],
  signal?: AbortSignal,
): Promise<Map<string, BulkDuplicateMatch>> {
  const matches = new Map<string, BulkDuplicateMatch>();
  const eligible = items.filter(
    (item) =>
      item.status !== "inspecting" &&
      item.status !== "invalid" &&
      item.status !== "imported" &&
      item.status !== "skipped" &&
      item.title.trim().length > 0 &&
      item.author.trim().length > 0,
  );

  for (let offset = 0; offset < eligible.length; offset += MAX_IMPORT_BATCH_SIZE) {
    if (signal?.aborted) break;
    const chunk = eligible.slice(offset, offset + MAX_IMPORT_BATCH_SIZE);
    const { data } = await api.POST("/spaces/{spaceId}/books/import", {
      params: { path: { spaceId } },
      body: {
        dry_run: true,
        books: chunk.map((item) => {
          const isbnCheck = parseOptionalIsbn13(item.isbn13);
          return {
            title: item.title.trim(),
            author: item.author.trim(),
            isbn13: isbnCheck.ok ? isbnCheck.value : null,
            pages: item.pageCount,
            label: item.editionLabel.trim() || null,
            description: null,
            ol_work_id: canonicalWorkId(item.olWorkId),
            ol_edition_id: canonicalEditionId(item.olEditionId),
            status: null,
          };
        }),
      },
      signal,
    });
    if (!data || signal?.aborted) break;
    for (const row of data.results) {
      if (row.outcome !== "skipped_duplicate") continue;
      const sourceItem = chunk[row.index];
      if (!sourceItem) continue;
      const matchedBy = row.matched_by ?? "title_author";
      if (typeof row.existing_row === "number") {
        const peer = chunk[row.existing_row];
        matches.set(sourceItem.id, {
          origin: "batch",
          matchedBy,
          existingItemId: peer?.id,
          existingFilename: peer?.filename,
          existingTitle: peer?.title || peer?.filename,
          message: row.message ?? "Duplicate of an earlier item in this batch.",
        });
      } else {
        matches.set(sourceItem.id, {
          origin: "shelf",
          matchedBy,
          existingBookId: row.existing_book_id,
          existingTitle: row.existing_title,
          existingAuthor: row.existing_author,
          message: row.message ?? "Matches an existing book on the shelf.",
        });
      }
    }
  }

  return matches;
}

/**
 * Searches existing Shelf catalog providers using ONLY validated ISBN or plain
 * title/author query text. Private PDF bytes, text, and covers are never sent.
 */
export async function searchProviderMetadata(
  spaceId: string,
  input: { title: string; author?: string; isbn13?: string; rawQuery?: string; mode?: "isbn" | "title" },
  signal?: AbortSignal,
): Promise<{ mode: "isbn" | "title"; query: string; items: Hit[] }> {
  const constructed = input.rawQuery?.trim()
    ? { mode: input.mode ?? "title", query: sliceCodePoints(input.rawQuery.trim(), 200) }
    : buildProviderLookupQuery(input, input.mode);

  const isIsbn = constructed.query.toLowerCase().startsWith("isbn:");
  if (!isIsbn && Array.from(constructed.query).length < 3) {
    throw new Error("Enter at least 3 characters (or a valid ISBN) to search book catalogs.");
  }

  const { data } = await api.GET("/spaces/{spaceId}/search", {
    params: {
      path: { spaceId },
      query: { q: constructed.query },
    },
    signal,
  });

  return {
    mode: isIsbn ? "isbn" : "title",
    query: constructed.query,
    items: data?.items ?? [],
  };
}

export async function fetchProviderPrefill(
  spaceId: string,
  hit: Hit,
  signal?: AbortSignal,
): Promise<Prefill> {
  const { data } = await api.GET("/spaces/{spaceId}/providers/{provider}/{providerId}", {
    params: {
      path: {
        spaceId,
        provider: hit.provider,
        providerId: hit.provider_id,
      },
    },
    signal,
  });
  if (!data) {
    throw new Error("Provider returned no metadata details.");
  }
  return data.isbn13 == null && hit.isbn13 != null ? { ...data, isbn13: hit.isbn13 } : data;
}

export async function discardStagedCover(spaceId: string, coverId: string): Promise<void> {
  try {
    await api.DELETE("/spaces/{spaceId}/covers/{coverId}", {
      params: { path: { spaceId, coverId } },
    });
  } catch {
    // Server maintenance reconciles orphaned staged covers if immediate cleanup fails.
  }
}

export interface AttachableEditionResult {
  editionId: string;
  label: string;
  hasPdf: boolean;
}

/**
 * Finds the best matching edition on an existing book and checks whether it
 * already has a private PDF attached so Shelf never silently overwrites one.
 */
export async function findAttachableExistingEdition(
  spaceId: string,
  bookId: string,
  isbn13: string | null,
  olEditionId: string | null,
  signal?: AbortSignal,
): Promise<AttachableEditionResult | null> {
  const { data: book } = await api.GET("/spaces/{spaceId}/books/{bookId}", {
    params: { path: { spaceId, bookId } },
    signal,
  });
  if (!book || book.editions.length === 0) return null;

  const preferred =
    (isbn13 ? book.editions.find((ed) => ed.isbn13 === isbn13) : undefined) ??
    (olEditionId ? book.editions.find((ed) => ed.ol_edition_id === olEditionId) : undefined) ??
    book.editions[0]!;

  const existingPdf = await getEditionPdf(spaceId, bookId, preferred.id, signal);
  return {
    editionId: preferred.id,
    label: preferred.label,
    hasPdf: Boolean(existingPdf),
  };
}

export type WaitFn = (
  seconds: number,
  signal: AbortSignal,
  onTick: (remainingSeconds: number) => void,
) => Promise<boolean>;

export const defaultWaitFn: WaitFn = (seconds, signal, onTick) => {
  const clamped = Math.max(1, Math.min(MAX_AUTO_WAIT_SECONDS, Math.ceil(seconds)));
  onTick(clamped);
  return new Promise<boolean>((resolve) => {
    if (signal.aborted) {
      resolve(false);
      return;
    }
    let remaining = clamped;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const cleanup = () => {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      signal.removeEventListener("abort", onAbort);
    };
    const onAbort = () => {
      cleanup();
      resolve(false);
    };
    const tick = () => {
      remaining -= 1;
      if (signal.aborted) {
        cleanup();
        resolve(false);
        return;
      }
      if (remaining <= 0) {
        cleanup();
        resolve(true);
        return;
      }
      onTick(remaining);
      timer = setTimeout(tick, 1000);
    };
    signal.addEventListener("abort", onAbort, { once: true });
    timer = setTimeout(tick, 1000);
  });
};

export interface RunBulkItemContext {
  userId: string;
  spaceId: string;
  legalAttestation: boolean;
  signal: AbortSignal;
  updateItem: (id: string, patch: Partial<BulkPdfItem> | ((prev: BulkPdfItem) => BulkPdfItem)) => void;
  waitFn?: WaitFn;
  maxRateLimitWaits?: number;
}

export interface RunBulkItemOutcome {
  status: "imported" | "conflict" | "error" | "aborted";
  mutatedShelf: boolean;
}

export async function runBulkItemImport(
  initialItem: BulkPdfItem,
  ctx: RunBulkItemContext,
): Promise<RunBulkItemOutcome> {
  const waitFn = ctx.waitFn ?? defaultWaitFn;
  const maxWaits = ctx.maxRateLimitWaits ?? DEFAULT_MAX_RATE_LIMIT_WAITS;
  let rateWaitsUsed = 0;
  let item = initialItem;
  let mutatedShelf = false;

  const setItem = (patch: Partial<BulkPdfItem>) => {
    item = { ...item, ...patch };
    ctx.updateItem(item.id, patch);
  };

  const validationErrors = validateBulkItem(item);
  if (validationErrors.length > 0 && !item.createdBookId) {
    setItem({
      status: "error",
      failureStage: item.pendingAction.mode === "add_edition" ? "edition" : "book",
      error: validationErrors[0] ?? "Fix validation errors before importing.",
      validationErrors,
    });
    return { status: "error", mutatedShelf: false };
  }
  if (!ctx.legalAttestation) {
    setItem({
      status: "error",
      failureStage: "pdf",
      error: "Confirm you have permission to upload these private PDFs.",
    });
    return { status: "error", mutatedShelf: false };
  }
  if (ctx.signal.aborted) {
    return { status: "aborted", mutatedShelf: false };
  }

  const handleRateLimitWait = async (
    retryAfterSeconds: number | null,
    reason: string,
  ): Promise<boolean> => {
    if (rateWaitsUsed >= maxWaits) return false;
    const waitSeconds = Math.max(
      1,
      Math.min(MAX_AUTO_WAIT_SECONDS, retryAfterSeconds ?? DEFAULT_RATE_LIMIT_WAIT_SECONDS),
    );
    rateWaitsUsed += 1;
    setItem({
      status: "waiting_rate_limit",
      retryWaitSeconds: waitSeconds,
      pdfUploadSubstage: reason,
      error: null,
    });
    const completed = await waitFn(waitSeconds, ctx.signal, (remaining) => {
      setItem({ retryWaitSeconds: remaining });
    });
    setItem({ retryWaitSeconds: null });
    return completed;
  };

  // Phase 1: Upload PDF cover or copy provider cover to Shelf space cover storage
  // immediately before creating the book (avoids hitting the 5-staged-cover cap).
  if (
    item.pendingAction.mode === "create_book" &&
    !item.createdBookId &&
    !item.stagedCoverId &&
    !item.skipCoverOnRetry &&
    item.coverChoice !== "text"
  ) {
    const wantsPdfCover = item.coverChoice === "pdf" && Boolean(item.pdfCover);
    const wantsProviderCover = item.coverChoice === "provider" && Boolean(item.providerCover);

    if (wantsPdfCover || wantsProviderCover) {
      for (;;) {
        if (ctx.signal.aborted) return { status: "aborted", mutatedShelf: false };
        setItem({
          status: "uploading_cover",
          failureStage: null,
          error: null,
          pdfUploadSubstage: wantsPdfCover ? "Uploading extracted cover…" : "Saving provider cover…",
        });
        try {
          if (wantsPdfCover && item.pdfCover) {
            const { data } = await api.POST("/spaces/{spaceId}/covers/upload", {
              params: { path: { spaceId: ctx.spaceId } },
              body: item.pdfCover.blob as unknown as string,
              bodySerializer: () => item.pdfCover!.blob,
              headers: { "Content-Type": item.pdfCover.mime },
              signal: ctx.signal,
            });
            if (!data) throw new Error("Missing cover response from server.");
            setItem({ stagedCoverId: data.id, pdfUploadSubstage: null });
          } else if (wantsProviderCover && item.providerCover) {
            const { data } = await api.POST("/spaces/{spaceId}/covers/copy", {
              params: { path: { spaceId: ctx.spaceId } },
              body: {
                provider: item.providerCover.provider,
                cover_ref: item.providerCover.cover_ref,
              },
              signal: ctx.signal,
            });
            if (!data) throw new Error("Missing cover response from server.");
            setItem({ stagedCoverId: data.id, pdfUploadSubstage: null });
          }
          break;
        } catch (cause) {
          if (ctx.signal.aborted || isAbortError(cause)) {
            return { status: "aborted", mutatedShelf: false };
          }
          if (cause instanceof ApiError && cause.status === 429) {
            const waited = await handleRateLimitWait(
              parseRetryAfterSeconds(cause.response),
              "Waiting for cover upload limit…",
            );
            if (waited) continue;
            if (ctx.signal.aborted) return { status: "aborted", mutatedShelf: false };
          }
          setItem({
            status: "error",
            failureStage: "cover",
            pdfUploadSubstage: null,
            error:
              cause instanceof ApiError
                ? cause.message
                : cause instanceof Error
                  ? cause.message
                  : "Could not upload cover image.",
          });
          return { status: "error", mutatedShelf: false };
        }
      }
    }
  }

  // Phase 2: Create book, add edition, or verify attachable existing edition.
  if (!item.createdBookId || !item.createdEditionId) {
    if (item.pendingAction.mode === "attach_existing") {
      if (item.stagedCoverId) {
        const coverToDrop = item.stagedCoverId;
        setItem({ stagedCoverId: null });
        void discardStagedCover(ctx.spaceId, coverToDrop);
      }
      setItem({
        status: "checking_existing",
        failureStage: null,
        error: null,
        pdfUploadSubstage: "Checking existing edition…",
      });
      try {
        const existingPdf = await getEditionPdf(
          ctx.spaceId,
          item.pendingAction.targetBookId,
          item.pendingAction.targetEditionId,
          ctx.signal,
        );
        if (ctx.signal.aborted) return { status: "aborted", mutatedShelf: false };
        if (existingPdf) {
          setItem({
            status: "error",
            failureStage: "attach_check",
            pdfUploadSubstage: null,
            error: "This edition already has a private PDF attached. Shelf will not overwrite it automatically.",
          });
          return { status: "error", mutatedShelf: false };
        }
        setItem({
          createdBookId: item.pendingAction.targetBookId,
          createdEditionId: item.pendingAction.targetEditionId,
          createdBookTitle: item.duplicate?.existingTitle ?? item.title,
          attachedExisting: true,
          pdfUploadSubstage: null,
        });
      } catch (cause) {
        if (ctx.signal.aborted || isAbortError(cause)) {
          return { status: "aborted", mutatedShelf: false };
        }
        setItem({
          status: "error",
          failureStage: "attach_check",
          pdfUploadSubstage: null,
          error: cause instanceof ApiError ? cause.message : "Could not check existing edition.",
        });
        return { status: "error", mutatedShelf: false };
      }
    } else if (item.pendingAction.mode === "add_edition") {
      if (item.stagedCoverId) {
        const coverToDrop = item.stagedCoverId;
        setItem({ stagedCoverId: null });
        void discardStagedCover(ctx.spaceId, coverToDrop);
      }
      for (;;) {
        if (ctx.signal.aborted) return { status: "aborted", mutatedShelf: false };
        setItem({
          status: "adding_edition",
          failureStage: null,
          error: null,
          pdfUploadSubstage: "Adding edition to existing book…",
        });
        try {
          const { data } = await api.POST("/spaces/{spaceId}/books/{bookId}/editions", {
            params: { path: { spaceId: ctx.spaceId, bookId: item.pendingAction.targetBookId } },
            body: buildEditionDraft(item),
            signal: ctx.signal,
          });
          if (!data) throw new Error("Could not add edition.");
          mutatedShelf = true;
          setItem({
            createdBookId: item.pendingAction.targetBookId,
            createdEditionId: data.id,
            createdBookTitle: item.conflict?.candidates[0]?.book.title ?? item.title,
            conflict: null,
            pdfUploadSubstage: null,
          });
          break;
        } catch (cause) {
          if (ctx.signal.aborted || isAbortError(cause)) {
            return { status: "aborted", mutatedShelf: false };
          }
          if (cause instanceof ApiError && cause.status === 409) {
            const parsedConflict = parseBookConflict(cause);
            if (parsedConflict) {
              setItem({
                status: "conflict",
                conflict: parsedConflict,
                failureStage: null,
                pdfUploadSubstage: null,
                error: cause.message,
              });
              return { status: "conflict", mutatedShelf: false };
            }
          }
          if (cause instanceof ApiError && cause.status === 429) {
            const waited = await handleRateLimitWait(
              parseRetryAfterSeconds(cause.response),
              "Waiting for request rate limit…",
            );
            if (waited) continue;
            if (ctx.signal.aborted) return { status: "aborted", mutatedShelf: false };
          }
          setItem({
            status: "error",
            failureStage: "edition",
            pdfUploadSubstage: null,
            error: cause instanceof ApiError ? cause.message : "Could not add edition.",
          });
          return { status: "error", mutatedShelf: false };
        }
      }
    } else {
      for (;;) {
        if (ctx.signal.aborted) return { status: "aborted", mutatedShelf: false };
        setItem({
          status: "creating_book",
          failureStage: null,
          error: null,
          pdfUploadSubstage: "Creating book on shelf…",
        });
        try {
          const draft = buildBookDraft(item, item.stagedCoverId, item.pendingAction.decision);
          const { data } = await api.POST("/spaces/{spaceId}/books", {
            params: { path: { spaceId: ctx.spaceId } },
            body: draft,
            signal: ctx.signal,
          });
          if (!data || !data.editions[0]) throw new Error("Could not create book.");
          mutatedShelf = true;
          setItem({
            createdBookId: data.id,
            createdEditionId: data.editions[0].id,
            createdBookTitle: data.title,
            stagedCoverId: null,
            conflict: null,
            duplicate: null,
            pdfUploadSubstage: null,
          });
          break;
        } catch (cause) {
          if (ctx.signal.aborted || isAbortError(cause)) {
            return { status: "aborted", mutatedShelf: false };
          }
          if (cause instanceof ApiError && cause.status === 409) {
            const parsedConflict = parseBookConflict(cause);
            if (parsedConflict) {
              setItem({
                status: "conflict",
                conflict: parsedConflict,
                failureStage: null,
                pdfUploadSubstage: null,
                error: null,
              });
              return { status: "conflict", mutatedShelf: false };
            }
          }
          if (cause instanceof ApiError && cause.status === 429) {
            const waited = await handleRateLimitWait(
              parseRetryAfterSeconds(cause.response),
              "Waiting for request rate limit…",
            );
            if (waited) continue;
            if (ctx.signal.aborted) return { status: "aborted", mutatedShelf: false };
          }
          setItem({
            status: "error",
            failureStage: "book",
            pdfUploadSubstage: null,
            error: cause instanceof ApiError ? cause.message : "Could not add book.",
          });
          return { status: "error", mutatedShelf: false };
        }
      }
    }
  }

  // Phase 3: Upload the private PDF strictly to Shelf's private object storage
  // (never to metadata providers), resuming here on retry without recreating the book.
  const targetBookId = item.createdBookId!;
  const targetEditionId = item.createdEditionId!;
  const targetTitle = item.createdBookTitle ?? item.title;

  for (;;) {
    if (ctx.signal.aborted) return { status: "aborted", mutatedShelf };
    setItem({
      status: "uploading_pdf",
      failureStage: null,
      error: null,
      pdfUploadSubstage: "Validating PDF locally…",
    });

    const uploadResult = await pdfUploadManager.startUploadDetailed({
      userId: ctx.userId,
      spaceId: ctx.spaceId,
      bookId: targetBookId,
      editionId: targetEditionId,
      bookTitle: targetTitle,
      file: item.file,
      legalAttestation: ctx.legalAttestation,
      pageCount: item.pageCount ?? 1,
      signal: ctx.signal,
      onStage: (stage) => {
        setItem({ pdfUploadSubstage: formatPdfUploadStage(stage) });
      },
    });

    if (uploadResult.aborted || ctx.signal.aborted) {
      setItem({
        status: "error",
        failureStage: "pdf",
        pdfUploadSubstage: null,
        error: "Upload paused before finishing. Retry to upload the private PDF.",
      });
      return { status: "aborted", mutatedShelf };
    }

    if (uploadResult.pdf) {
      mutatedShelf = true;
      setItem({
        status: "imported",
        failureStage: null,
        error: null,
        pdfUploadSubstage: null,
        retryWaitSeconds: null,
      });
      return { status: "imported", mutatedShelf: true };
    }

    if (uploadResult.errorStatus === 429 || uploadResult.errorCode === "rate_limited") {
      const waited = await handleRateLimitWait(
        uploadResult.retryAfterSeconds,
        "Waiting for private PDF upload limit…",
      );
      if (waited) continue;
      if (ctx.signal.aborted) {
        setItem({
          status: "error",
          failureStage: "pdf",
          pdfUploadSubstage: null,
          error: "Upload paused before finishing. Retry to upload the private PDF.",
        });
        return { status: "aborted", mutatedShelf };
      }
    }

    setItem({
      status: "error",
      failureStage: "pdf",
      pdfUploadSubstage: null,
      error: uploadResult.error ?? "Could not upload private PDF.",
    });
    return { status: "error", mutatedShelf };
  }
}

/**
 * Sequentially executes a list of bulk import items (concurrency = 1) so
 * cover staged quotas, PDF pending limits, and browser memory stay bounded.
 * Continues past per-file errors and conflicts so one bad file never blocks the batch.
 */
export async function runBulkQueue(params: {
  itemIds: readonly string[];
  getItem: (id: string) => BulkPdfItem | undefined;
  context: RunBulkItemContext;
}): Promise<{ mutatedShelf: boolean; aborted: boolean }> {
  let mutatedShelf = false;
  let aborted = false;

  for (const id of params.itemIds) {
    if (params.context.signal.aborted) {
      aborted = true;
      break;
    }
    const item = params.getItem(id);
    if (!item || item.status === "imported" || item.status === "skipped") continue;
    const outcome = await runBulkItemImport(item, params.context);
    if (outcome.mutatedShelf) mutatedShelf = true;
    if (outcome.status === "aborted") {
      aborted = true;
      break;
    }
  }

  return { mutatedShelf, aborted };
}
