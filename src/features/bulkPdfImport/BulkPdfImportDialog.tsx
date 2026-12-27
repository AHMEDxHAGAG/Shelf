import { useCallback, useEffect, useId, useMemo, useRef, useState, type ChangeEvent, type DragEvent, type RefObject } from "react";
import {
  AlertCircle,
  CheckCircle2,
  FileUp,
  Loader2,
  Lock,
  RefreshCw,
  Search,
  ShieldCheck,
  Upload,
} from "lucide-react";
import { ApiError } from "@/api/client";
import { Button, Dialog, ErrorBanner, useToast, cx } from "@/ui";
import { BulkPdfItemCard } from "./BulkPdfItemCard";
import {
  checkServerDuplicates,
  discardStagedCover,
  fetchProviderPrefill,
  findAttachableExistingEdition,
  isAbortError,
  runBulkQueue,
  searchProviderMetadata,
} from "./importRunner";
import { createPlaceholderBulkItem, inspectPdfLocally } from "./inspectPdf";
import {
  MAX_BULK_PDF_FILES,
  computeBatchLocalDuplicates,
  normalizeOutlineChapters,
  sliceCodePoints,
  validateBulkItem,
  MAX_CHAPTER_TITLE_LENGTH,
  MAX_CHAPTERS,
} from "./metadata";
import {
  revokeItemPreviewUrl,
  type BulkChapterDraft,
  type BulkPdfItem,
  type Hit,
  type IsbnCandidate,
} from "./types";

export interface BulkPdfImportDialogProps {
  open: boolean;
  spaceId: string;
  spaceName: string;
  currentUserId: string;
  canAddBooks?: boolean;
  canEditBooks?: boolean;
  canDeleteBooks?: boolean;
  canTrackProgress?: boolean;
  returnFocusRef?: RefObject<HTMLElement | null>;
  onClose: () => void;
  onImported: () => void;
  onOpenTrash?: () => void;
}

function mergeBatchAndServerDuplicates(
  items: readonly BulkPdfItem[],
  serverMatches: Map<string, NonNullable<BulkPdfItem["duplicate"]>>,
): BulkPdfItem[] {
  const localMatches = computeBatchLocalDuplicates(items);
  return items.map((item) => {
    if (item.status === "imported" || item.status === "skipped" || item.createdBookId) {
      return item;
    }
    const localDup = localMatches.get(item.id) ?? null;
    const serverDup = serverMatches.get(item.id) ?? null;
    // Prefer exact local SHA-256 match, otherwise authoritative server shelf match,
    // otherwise local batch duplicate.
    const nextDup =
      localDup?.matchedBy === "sha256"
        ? localDup
        : serverDup ?? localDup;
    return nextDup === item.duplicate ? item : { ...item, duplicate: nextDup };
  });
}

function buildPrefillPatch(
  prev: BulkPdfItem,
  hit: Hit,
  prefill: Awaited<ReturnType<typeof fetchProviderPrefill>>,
): Partial<BulkPdfItem> {
  const firstEdition = prefill.editions[0];
  const tocEdition = prefill.editions.find((ed) => ed.chapters.length > 0) ?? firstEdition;
  const resolvedIsbn =
    firstEdition?.isbn13 ??
    prefill.editions.find((ed) => ed.isbn13)?.isbn13 ??
    prefill.isbn13 ??
    prev.isbn13;

  const providerChapters: BulkChapterDraft[] = (tocEdition?.chapters ?? [])
    .slice(0, MAX_CHAPTERS)
    .map((ch, idx) => ({
      id: `provider-${hit.provider_id}-${idx}`,
      title: sliceCodePoints(ch.title.trim(), MAX_CHAPTER_TITLE_LENGTH).trim(),
      startPage: null,
      endPage: null,
      depth: 0,
      selected: true,
    }))
    .filter((ch) => ch.title.length > 0);

  const nextProviderCover = prefill.cover_ref
    ? { provider: prefill.provider, cover_ref: prefill.cover_ref }
    : prev.providerCover;

  const useProviderChapters = prev.chapters.length === 0 && providerChapters.length > 0;
  const nextChapters = useProviderChapters ? providerChapters : prev.chapters;
  const nextChapterSource = useProviderChapters ? "provider" : prev.chapterSource;
  const nextIncludeChapters = useProviderChapters ? true : prev.includeChapters;

  const nextCoverChoice =
    prev.coverChoice === "text" && nextProviderCover ? "provider" : prev.coverChoice;

  const patch: Partial<BulkPdfItem> = {
    title: prefill.title || prev.title,
    titleSource: "provider",
    author: prefill.author ?? prev.author,
    authorSource: prefill.author ? "provider" : prev.authorSource,
    description: prefill.description ?? prev.description,
    isbn13: resolvedIsbn,
    isbnSource: resolvedIsbn === prev.isbn13 ? prev.isbnSource : null,
    olWorkId: prefill.ol_work_id ?? prev.olWorkId,
    olEditionId: firstEdition?.ol_edition_id ?? prev.olEditionId,
    editionLabel: firstEdition?.label || prev.editionLabel,
    providerCover: nextProviderCover,
    coverChoice: nextCoverChoice,
    chapters: nextChapters,
    chapterSource: nextChapterSource,
    includeChapters: nextIncludeChapters,
    lookup: {
      ...prev.lookup,
      status: "idle",
      loadingHitKey: null,
      error: null,
      appliedProvider: {
        provider: prefill.provider,
        providerId: prefill.provider_id,
        title: prefill.title,
      },
      providerChapters,
      providerTocSource: tocEdition?.toc_source ?? null,
    },
    conflict: null,
  };
  patch.validationErrors = validateBulkItem({ ...prev, ...patch });
  return patch;
}

export function BulkPdfImportDialog({
  open,
  spaceId,
  spaceName,
  currentUserId,
  canAddBooks = true,
  canEditBooks = false,
  canDeleteBooks = false,
  returnFocusRef,
  onClose,
  onImported,
  onOpenTrash,
}: BulkPdfImportDialogProps) {
  const { showToast } = useToast();
  const attestationId = useId();
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [items, setItems] = useState<BulkPdfItem[]>([]);
  const itemsRef = useRef<BulkPdfItem[]>([]);
  const [dragging, setDragging] = useState(false);
  const [attested, setAttested] = useState(false);
  const [batchNotice, setBatchNotice] = useState<string | null>(null);
  const [batchError, setBatchError] = useState<string | null>(null);
  const [inspectProgress, setInspectProgress] = useState<{ done: number; total: number; current: string } | null>(null);
  const [checkingDuplicates, setCheckingDuplicates] = useState(false);
  const [bulkLookupProgress, setBulkLookupProgress] = useState<{ done: number; total: number } | null>(null);
  const [isImporting, setIsImporting] = useState(false);
  const [hasMutatedShelf, setHasMutatedShelf] = useState(false);
  const [runTotalCount, setRunTotalCount] = useState(0);

  const inspectAbortRef = useRef<AbortController | null>(null);
  const dupAbortRef = useRef<AbortController | null>(null);
  const lookupAbortRef = useRef<AbortController | null>(null);
  const itemLookupAbortsRef = useRef<Map<string, AbortController>>(new Map());
  const importAbortRef = useRef<AbortController | null>(null);
  const serverMatchesRef = useRef<Map<string, NonNullable<BulkPdfItem["duplicate"]>>>(new Map());

  const commitItems = useCallback((next: BulkPdfItem[]) => {
    itemsRef.current = next;
    setItems(next);
  }, []);

  const updateItem = useCallback(
    (id: string, updater: Partial<BulkPdfItem> | ((prev: BulkPdfItem) => BulkPdfItem)) => {
      const next = itemsRef.current.map((item) => {
        if (item.id !== id) return item;
        return typeof updater === "function" ? updater(item) : { ...item, ...updater };
      });
      commitItems(next);
    },
    [commitItems],
  );

  const cleanupResources = useCallback(
    (list: readonly BulkPdfItem[]) => {
      inspectAbortRef.current?.abort();
      dupAbortRef.current?.abort();
      lookupAbortRef.current?.abort();
      for (const ctrl of itemLookupAbortsRef.current.values()) ctrl.abort();
      itemLookupAbortsRef.current.clear();
      importAbortRef.current?.abort();

      for (const item of list) {
        revokeItemPreviewUrl(item);
        if (item.stagedCoverId && !item.createdBookId) {
          const coverToDrop = item.stagedCoverId;
          item.stagedCoverId = null;
          void discardStagedCover(spaceId, coverToDrop);
        }
      }
    },
    [spaceId],
  );

  // Clean up object URLs, aborts, and unattached staged covers on unmount.
  useEffect(() => {
    return () => {
      cleanupResources(itemsRef.current);
    };
  }, [cleanupResources]);

  const runServerDuplicateCheck = useCallback(
    async (candidateItems?: readonly BulkPdfItem[]) => {
      dupAbortRef.current?.abort();
      const controller = new AbortController();
      dupAbortRef.current = controller;
      setCheckingDuplicates(true);
      try {
        const current = candidateItems ?? itemsRef.current;
        const serverMatches = await checkServerDuplicates(spaceId, current, controller.signal);
        if (controller.signal.aborted) return;
        serverMatchesRef.current = serverMatches;
        const merged = mergeBatchAndServerDuplicates(itemsRef.current, serverMatches);
        // Auto-deselect newly discovered duplicates while in review (never override imported/skipped).
        const adjusted = merged.map((item) => {
          if (item.status === "ready" && item.duplicate && item.selected) {
            return { ...item, selected: false };
          }
          return item;
        });
        commitItems(adjusted);
      } catch (cause) {
        if (!controller.signal.aborted && !isAbortError(cause)) {
          setBatchError(
            cause instanceof ApiError
              ? `Could not check existing shelf duplicates: ${cause.message}`
              : "Could not check existing shelf duplicates. You can still review and import.",
          );
        }
      } finally {
        if (dupAbortRef.current === controller) {
          dupAbortRef.current = null;
          setCheckingDuplicates(false);
        }
      }
    },
    [commitItems, spaceId],
  );

  const handleFilesSelected = useCallback(
    async (fileList: FileList | File[]) => {
      const incoming = Array.from(fileList);
      if (incoming.length === 0) return;
      setBatchError(null);
      setBatchNotice(null);

      const currentCount = itemsRef.current.length;
      const capacity = Math.max(0, MAX_BULK_PDF_FILES - currentCount);
      if (capacity === 0) {
        setBatchNotice(`This batch already has ${MAX_BULK_PDF_FILES} PDFs. Remove a file or finish this batch first.`);
        return;
      }

      const accepted = incoming.slice(0, capacity);
      if (incoming.length > capacity) {
        setBatchNotice(
          `Added ${accepted.length} of ${incoming.length} files (maximum ${MAX_BULK_PDF_FILES} PDFs per batch).`,
        );
      }

      const placeholders = accepted.map((file) => createPlaceholderBulkItem(file));
      commitItems([...itemsRef.current, ...placeholders]);

      inspectAbortRef.current?.abort();
      const controller = new AbortController();
      inspectAbortRef.current = controller;

      for (let i = 0; i < placeholders.length; i += 1) {
        if (controller.signal.aborted) break;
        const placeholder = placeholders[i]!;
        setInspectProgress({ done: i, total: placeholders.length, current: placeholder.filename });
        const inspected = await inspectPdfLocally(placeholder, controller.signal);
        if (controller.signal.aborted) {
          revokeItemPreviewUrl(inspected);
          break;
        }
        updateItem(placeholder.id, inspected);
      }

      if (inspectAbortRef.current === controller) {
        inspectAbortRef.current = null;
        setInspectProgress(null);
      }
      if (controller.signal.aborted) return;

      // Apply local SHA-256 / ISBN / title+author dedupe immediately, then check server shelf.
      const withLocal = mergeBatchAndServerDuplicates(itemsRef.current, serverMatchesRef.current).map(
        (item) => (item.status === "ready" && item.duplicate && item.selected ? { ...item, selected: false } : item),
      );
      commitItems(withLocal);
      await runServerDuplicateCheck(withLocal);
    },
    [commitItems, runServerDuplicateCheck, updateItem],
  );

  const handleFileInputChange = (event: ChangeEvent<HTMLInputElement>) => {
    const files = event.target.files;
    if (files && files.length > 0) {
      void handleFilesSelected(files);
    }
    event.target.value = "";
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDragging(false);
    if (isImporting || inspectProgress) return;
    if (event.dataTransfer.files?.length) {
      void handleFilesSelected(event.dataTransfer.files);
    }
  };

  const handleUpdateField = useCallback(
    (
      id: string,
      patch: Partial<
        Pick<
          BulkPdfItem,
          | "title"
          | "titleSource"
          | "author"
          | "authorSource"
          | "description"
          | "isbn13"
          | "isbnSource"
          | "editionLabel"
          | "olWorkId"
          | "olEditionId"
          | "includeChapters"
          | "coverChoice"
        >
      >,
    ) => {
      updateItem(id, (prev) => {
        const next: BulkPdfItem = {
          ...prev,
          ...patch,
          ...(prev.status === "error" && !prev.createdBookId ? { status: "ready", error: null, failureStage: null } : {}),
        };
        next.validationErrors = validateBulkItem(next);
        return next;
      });
      // Re-evaluate batch local duplicates live when identity fields change.
      if ("title" in patch || "author" in patch || "isbn13" in patch || "olWorkId" in patch || "olEditionId" in patch) {
        commitItems(mergeBatchAndServerDuplicates(itemsRef.current, serverMatchesRef.current));
      }
    },
    [commitItems, updateItem],
  );

  const handleSelectIsbnCandidate = useCallback(
    (id: string, candidate: IsbnCandidate) => {
      updateItem(id, (prev) => {
        const next: BulkPdfItem = {
          ...prev,
          isbn13: candidate.isbn13,
          isbnSource: candidate.source,
          lookup: {
            ...prev.lookup,
            query: `isbn:${candidate.isbn13}`,
            mode: "isbn",
          },
        };
        next.validationErrors = validateBulkItem(next);
        return next;
      });
      commitItems(mergeBatchAndServerDuplicates(itemsRef.current, serverMatchesRef.current));
    },
    [commitItems, updateItem],
  );

  const handleToggleSubheadings = useCallback(
    (id: string, includeSubheadings: boolean) => {
      updateItem(id, (prev) => {
        const chapters = normalizeOutlineChapters(prev.rawOutline, prev.pageCount, includeSubheadings);
        const next: BulkPdfItem = {
          ...prev,
          includeSubheadings,
          chapterSource: "pdf_outline",
          chapters,
        };
        next.validationErrors = validateBulkItem(next);
        return next;
      });
    },
    [updateItem],
  );

  const handleToggleChapter = useCallback(
    (id: string, chapterId: string) => {
      updateItem(id, (prev) => ({
        ...prev,
        chapters: prev.chapters.map((ch) =>
          ch.id === chapterId ? { ...ch, selected: !ch.selected } : ch,
        ),
      }));
    },
    [updateItem],
  );

  const handleRenameChapter = useCallback(
    (id: string, chapterId: string, title: string) => {
      updateItem(id, (prev) => {
        const next: BulkPdfItem = {
          ...prev,
          chapters: prev.chapters.map((ch) =>
            ch.id === chapterId ? { ...ch, title } : ch,
          ),
        };
        next.validationErrors = validateBulkItem(next);
        return next;
      });
    },
    [updateItem],
  );

  const handleApplyProviderChapters = useCallback(
    (id: string, useProvider: boolean) => {
      updateItem(id, (prev) => {
        if (useProvider) {
          const next: BulkPdfItem = {
            ...prev,
            chapters: prev.lookup.providerChapters,
            chapterSource: "provider",
            includeChapters: prev.lookup.providerChapters.length > 0,
          };
          next.validationErrors = validateBulkItem(next);
          return next;
        }
        const restored = normalizeOutlineChapters(prev.rawOutline, prev.pageCount, prev.includeSubheadings);
        const next: BulkPdfItem = {
          ...prev,
          chapters: restored,
          chapterSource: restored.length > 0 ? "pdf_outline" : "none",
          includeChapters: restored.length > 0,
        };
        next.validationErrors = validateBulkItem(next);
        return next;
      });
    },
    [updateItem],
  );

  const handleSearchProvider = useCallback(
    async (id: string, preferredMode?: "isbn" | "title") => {
      const target = itemsRef.current.find((item) => item.id === id);
      if (!target) return;

      itemLookupAbortsRef.current.get(id)?.abort();
      const controller = new AbortController();
      itemLookupAbortsRef.current.set(id, controller);

      updateItem(id, (prev) => ({
        ...prev,
        lookup: { ...prev.lookup, status: "searching", error: null, hits: [], searched: false },
      }));

      try {
        const result = await searchProviderMetadata(
          spaceId,
          {
            title: target.title,
            author: target.author,
            isbn13: target.isbn13,
            rawQuery: preferredMode === "isbn" ? undefined : target.lookup.query,
            mode: preferredMode,
          },
          controller.signal,
        );
        if (controller.signal.aborted) return;
        updateItem(id, (prev) => ({
          ...prev,
          lookup: {
            ...prev.lookup,
            status: "idle",
            query: result.query,
            mode: result.mode,
            hits: result.items,
            searched: true,
            error: null,
          },
        }));
      } catch (cause) {
        if (controller.signal.aborted || isAbortError(cause)) return;
        updateItem(id, (prev) => ({
          ...prev,
          lookup: {
            ...prev.lookup,
            status: "error",
            searched: true,
            error:
              cause instanceof ApiError
                ? cause.message
                : cause instanceof Error
                  ? cause.message
                  : "Metadata lookup failed.",
          },
        }));
      } finally {
        if (itemLookupAbortsRef.current.get(id) === controller) {
          itemLookupAbortsRef.current.delete(id);
        }
      }
    },
    [spaceId, updateItem],
  );

  const handleSelectProviderHit = useCallback(
    async (id: string, hit: Hit) => {
      itemLookupAbortsRef.current.get(id)?.abort();
      const controller = new AbortController();
      itemLookupAbortsRef.current.set(id, controller);
      const hitKey = `${hit.provider}:${hit.provider_id}`;

      updateItem(id, (prev) => ({
        ...prev,
        lookup: { ...prev.lookup, status: "loading_prefill", loadingHitKey: hitKey, error: null },
      }));

      try {
        const prefill = await fetchProviderPrefill(spaceId, hit, controller.signal);
        if (controller.signal.aborted) return;
        updateItem(id, (prev) => ({
          ...prev,
          ...buildPrefillPatch(prev, hit, prefill),
        }));
        commitItems(mergeBatchAndServerDuplicates(itemsRef.current, serverMatchesRef.current));
        void runServerDuplicateCheck(itemsRef.current);
      } catch (cause) {
        if (controller.signal.aborted || isAbortError(cause)) return;
        updateItem(id, (prev) => ({
          ...prev,
          lookup: {
            ...prev.lookup,
            status: "error",
            loadingHitKey: null,
            error: cause instanceof ApiError ? cause.message : "Could not load metadata details.",
          },
        }));
      } finally {
        if (itemLookupAbortsRef.current.get(id) === controller) {
          itemLookupAbortsRef.current.delete(id);
        }
      }
    },
    [commitItems, runServerDuplicateCheck, spaceId, updateItem],
  );

  const handleLookupAllIsbns = useCallback(async () => {
    const candidates = itemsRef.current.filter(
      (item) =>
        item.status === "ready" &&
        !item.lookup.appliedProvider &&
        item.isbn13.trim().length > 0 &&
        !item.createdBookId,
    );
    if (candidates.length === 0) {
      setBatchNotice("No items with a validated local ISBN are waiting for lookup.");
      return;
    }

    lookupAbortRef.current?.abort();
    const controller = new AbortController();
    lookupAbortRef.current = controller;
    setBatchError(null);
    setBatchNotice(null);

    let applied = 0;
    for (let i = 0; i < candidates.length; i += 1) {
      if (controller.signal.aborted) break;
      const item = candidates[i]!;
      setBulkLookupProgress({ done: i, total: candidates.length });
      updateItem(item.id, (prev) => ({
        ...prev,
        lookup: { ...prev.lookup, status: "searching", error: null },
      }));
      try {
        const res = await searchProviderMetadata(
          spaceId,
          { title: item.title, isbn13: item.isbn13, mode: "isbn" },
          controller.signal,
        );
        if (controller.signal.aborted) break;
        const firstHit = res.items[0];
        if (res.items.length === 1 && firstHit) {
          const prefill = await fetchProviderPrefill(spaceId, firstHit, controller.signal);
          if (controller.signal.aborted) break;
          updateItem(item.id, (prev) => ({
            ...prev,
            ...buildPrefillPatch(prev, firstHit, prefill),
          }));
          applied += 1;
        } else {
          updateItem(item.id, (prev) => ({
            ...prev,
            expanded: res.items.length > 1 ? true : prev.expanded,
            lookup: {
              ...prev.lookup,
              status: "idle",
              query: res.query,
              mode: "isbn",
              hits: res.items,
              searched: true,
              error: null,
            },
          }));
        }
      } catch (cause) {
        if (controller.signal.aborted || isAbortError(cause)) break;
        updateItem(item.id, (prev) => ({
          ...prev,
          lookup: {
            ...prev.lookup,
            status: "error",
            searched: true,
            error: cause instanceof ApiError ? cause.message : "ISBN lookup failed.",
          },
        }));
      }
    }

    if (lookupAbortRef.current === controller) {
      lookupAbortRef.current = null;
      setBulkLookupProgress(null);
    }
    if (!controller.signal.aborted) {
      commitItems(mergeBatchAndServerDuplicates(itemsRef.current, serverMatchesRef.current));
      void runServerDuplicateCheck(itemsRef.current);
      setBatchNotice(
        applied > 0
          ? `Applied exact ISBN metadata to ${applied} ${applied === 1 ? "book" : "books"}. Ambiguous matches remain expanded for review.`
          : "ISBN lookup finished. Review matches on each item.",
      );
    }
  }, [commitItems, runServerDuplicateCheck, spaceId, updateItem]);

  const handleRemoveItem = useCallback(
    (id: string) => {
      itemLookupAbortsRef.current.get(id)?.abort();
      itemLookupAbortsRef.current.delete(id);
      const target = itemsRef.current.find((item) => item.id === id);
      if (target) {
        revokeItemPreviewUrl(target);
        if (target.stagedCoverId && !target.createdBookId) {
          void discardStagedCover(spaceId, target.stagedCoverId);
        }
      }
      const remaining = itemsRef.current.filter((item) => item.id !== id);
      commitItems(mergeBatchAndServerDuplicates(remaining, serverMatchesRef.current));
    },
    [commitItems, spaceId],
  );

  const handleSkipItem = useCallback(
    (id: string) => {
      const target = itemsRef.current.find((item) => item.id === id);
      if (target?.stagedCoverId && !target.createdBookId) {
        void discardStagedCover(spaceId, target.stagedCoverId);
      }
      updateItem(id, {
        status: "skipped",
        selected: false,
        conflict: null,
        stagedCoverId: null,
        error: null,
        failureStage: null,
      });
      commitItems(mergeBatchAndServerDuplicates(itemsRef.current, serverMatchesRef.current));
    },
    [commitItems, spaceId, updateItem],
  );

  const runQueueForIds = useCallback(
    async (ids: readonly string[]) => {
      if (ids.length === 0 || isImporting) return;
      if (!attested) {
        setBatchError("Confirm you have the legal right to upload these private PDFs before starting.");
        return;
      }

      importAbortRef.current?.abort();
      const controller = new AbortController();
      importAbortRef.current = controller;
      setBatchError(null);
      setIsImporting(true);
      setRunTotalCount(ids.length);

      for (const id of ids) {
        const current = itemsRef.current.find((item) => item.id === id);
        if (current && current.status !== "imported" && current.status !== "skipped") {
          updateItem(id, { status: "queued", error: null, failureStage: null, conflict: null });
        }
      }

      const result = await runBulkQueue({
        itemIds: ids,
        getItem: (id) => itemsRef.current.find((item) => item.id === id),
        context: {
          userId: currentUserId,
          spaceId,
          legalAttestation: attested,
          signal: controller.signal,
          updateItem,
        },
      });

      if (importAbortRef.current === controller) {
        importAbortRef.current = null;
        setIsImporting(false);
      }

      if (result.mutatedShelf) {
        setHasMutatedShelf(true);
        onImported();
        const importedCount = ids.filter(
          (id) => itemsRef.current.find((item) => item.id === id)?.status === "imported",
        ).length;
        if (importedCount > 0) {
          showToast(`Imported ${importedCount} private ${importedCount === 1 ? "PDF" : "PDFs"}`);
        }
      }
    },
    [attested, currentUserId, isImporting, onImported, showToast, spaceId, updateItem],
  );

  const handleStartSelectedImport = () => {
    const selectedIds = itemsRef.current
      .filter(
        (item) =>
          item.selected &&
          item.status !== "imported" &&
          item.status !== "skipped" &&
          item.status !== "invalid" &&
          item.status !== "inspecting",
      )
      .map((item) => item.id);
    if (selectedIds.length === 0) return;
    void runQueueForIds(selectedIds);
  };

  const handleRetryItem = useCallback(
    (id: string, options?: { withoutCover?: boolean }) => {
      if (options?.withoutCover) {
        updateItem(id, { skipCoverOnRetry: true, coverChoice: "text", stagedCoverId: null });
      }
      if (!attested) {
        setBatchError("Confirm you have the legal right to upload these private PDFs before retrying.");
        updateItem(id, { selected: true });
        return;
      }
      void runQueueForIds([id]);
    },
    [attested, runQueueForIds, updateItem],
  );

  const handleRetryAllFailed = () => {
    const failedIds = itemsRef.current
      .filter((item) => item.status === "error")
      .map((item) => item.id);
    if (failedIds.length === 0) return;
    void runQueueForIds(failedIds);
  };

  const handleAttachExisting = useCallback(
    async (id: string, bookId: string) => {
      const target = itemsRef.current.find((item) => item.id === id);
      if (!target || isImporting) return;
      setBatchError(null);
      updateItem(id, {
        status: "checking_existing",
        pdfUploadSubstage: "Checking existing editions…",
        error: null,
      });
      try {
        const result = await findAttachableExistingEdition(
          spaceId,
          bookId,
          target.isbn13.trim() || null,
          target.olEditionId.trim() || null,
        );
        if (!result) {
          updateItem(id, {
            status: "ready",
            pdfUploadSubstage: null,
            error: "Could not find an edition on that existing book.",
          });
          return;
        }
        if (result.hasPdf) {
          updateItem(id, {
            status: "error",
            failureStage: "attach_check",
            pdfUploadSubstage: null,
            error: `Edition “${result.label}” already has a private PDF attached. Shelf will not overwrite it automatically.`,
          });
          return;
        }
        updateItem(id, {
          status: "ready",
          selected: true,
          conflict: null,
          pdfUploadSubstage: null,
          pendingAction: {
            mode: "attach_existing",
            targetBookId: bookId,
            targetEditionId: result.editionId,
          },
          error: null,
        });
        if (attested) {
          void runQueueForIds([id]);
        } else {
          setBatchNotice("Matched an empty existing edition. Check the legal attestation box and click Import or Retry to attach the PDF.");
        }
      } catch (cause) {
        updateItem(id, {
          status: "error",
          failureStage: "attach_check",
          pdfUploadSubstage: null,
          error: cause instanceof ApiError ? cause.message : "Could not check existing edition.",
        });
      }
    },
    [attested, isImporting, runQueueForIds, spaceId, updateItem],
  );

  const handleResolveConflict = useCallback(
    (
      id: string,
      resolution:
        | { kind: "skip" }
        | { kind: "edit" }
        | { kind: "add_edition"; bookId: string }
        | { kind: "attach_existing"; bookId: string }
        | { kind: "confirm_distinct"; digest: string }
        | { kind: "create_new_after_delete"; digest: string }
        | { kind: "open_trash" },
    ) => {
      switch (resolution.kind) {
        case "skip":
          handleSkipItem(id);
          return;
        case "edit":
          updateItem(id, {
            status: "ready",
            conflict: null,
            expanded: true,
            pendingAction: { mode: "create_book" },
          });
          return;
        case "add_edition":
          updateItem(id, {
            conflict: null,
            pendingAction: { mode: "add_edition", targetBookId: resolution.bookId },
          });
          void runQueueForIds([id]);
          return;
        case "attach_existing":
          void handleAttachExisting(id, resolution.bookId);
          return;
        case "confirm_distinct":
          updateItem(id, {
            conflict: null,
            pendingAction: {
              mode: "create_book",
              decision: { confirm_distinct: true, digest: resolution.digest },
            },
          });
          void runQueueForIds([id]);
          return;
        case "create_new_after_delete":
          updateItem(id, {
            conflict: null,
            pendingAction: {
              mode: "create_book",
              decision: { create_new_after_delete: true, digest: resolution.digest },
            },
          });
          void runQueueForIds([id]);
          return;
        case "open_trash":
          onOpenTrash?.();
          return;
      }
    },
    [handleAttachExisting, handleSkipItem, onOpenTrash, runQueueForIds, updateItem],
  );

  const handleReset = () => {
    cleanupResources(itemsRef.current);
    serverMatchesRef.current = new Map();
    commitItems([]);
    setAttested(false);
    setBatchError(null);
    setBatchNotice(null);
    setInspectProgress(null);
    setBulkLookupProgress(null);
    setIsImporting(false);
    setRunTotalCount(0);
    if (fileInputRef.current) fileInputRef.current.value = "";
  };

  const handleClose = () => {
    if (isImporting) return;
    cleanupResources(itemsRef.current);
    onClose();
  };

  const counts = useMemo(() => {
    let selected = 0;
    let ready = 0;
    let invalid = 0;
    let duplicates = 0;
    let imported = 0;
    let skipped = 0;
    let failed = 0;
    let conflicts = 0;
    let withIsbn = 0;
    let active = 0;
    let blockedSelected = 0;

    for (const item of items) {
      if (item.status === "inspecting") active += 1;
      if (
        item.status === "uploading_cover" ||
        item.status === "creating_book" ||
        item.status === "adding_edition" ||
        item.status === "checking_existing" ||
        item.status === "uploading_pdf" ||
        item.status === "waiting_rate_limit"
      ) {
        active += 1;
      }
      if (item.status === "imported") imported += 1;
      else if (item.status === "skipped") skipped += 1;
      else if (item.status === "conflict") conflicts += 1;
      else if (item.status === "error") failed += 1;
      else if (item.status === "invalid") invalid += 1;
      else if (item.status === "ready") {
        if (item.duplicate) duplicates += 1;
        else if (item.validationErrors.length === 0) ready += 1;
        if (item.isbn13.trim() && !item.lookup.appliedProvider) withIsbn += 1;
      }

      if (
        item.selected &&
        item.status !== "imported" &&
        item.status !== "skipped" &&
        item.status !== "invalid" &&
        item.status !== "inspecting"
      ) {
        selected += 1;
        if (item.validationErrors.length > 0) blockedSelected += 1;
      }
    }

    return {
      selected,
      ready,
      invalid,
      duplicates,
      imported,
      skipped,
      failed,
      conflicts,
      withIsbn,
      active,
      blockedSelected,
    };
  }, [items]);

  const progressCompleted = counts.imported + counts.failed + counts.conflicts;
  const showProgressBar = isImporting || (runTotalCount > 0 && (counts.imported > 0 || counts.failed > 0 || counts.conflicts > 0));
  const progressMax = Math.max(runTotalCount, progressCompleted, 1);

  return (
    <Dialog
      open={open}
      onClose={handleClose}
      returnFocusRef={returnFocusRef}
      title="Bulk import private PDFs"
      description={`Add multiple PDFs to ${spaceName} with local cover, chapter, and ISBN detection.`}
      size="xl"
      dismissible={!isImporting}
    >
      <div className="space-y-5">
        {/* Privacy guarantee */}
        <div className="flex items-start gap-2.5 rounded-xl border border-line bg-canvas/55 px-3.5 py-2.5 text-xs text-muted">
          <Lock className="mt-0.5 h-4 w-4 shrink-0 text-accent" aria-hidden="true" />
          <p className="leading-relaxed">
            <strong className="font-medium text-ink">Private by default.</strong> PDFs are read
            locally in your browser and uploaded only to this space&apos;s private storage. Provider
            lookups send only the ISBN or title/author text you approve — never the PDF file, page
            text, or extracted cover.
          </p>
        </div>

        {batchError ? (
          <ErrorBanner message={batchError} onDismiss={() => setBatchError(null)} />
        ) : null}

        {batchNotice ? (
          <p
            role="status"
            aria-live="polite"
            className="rounded-lg border border-line bg-surface/80 px-3.5 py-2 text-xs text-ink"
          >
            {batchNotice}
          </p>
        ) : null}

        {/* Dropzone / Add files */}
        <div
          onDragOver={(event) => {
            event.preventDefault();
            if (!isImporting && !inspectProgress) setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={handleDrop}
          className={cx(
            "rounded-xl border border-dashed p-5 text-center transition-colors",
            dragging ? "border-accent bg-accent/10" : "border-line bg-surface/60",
          )}
        >
          <Upload className="mx-auto mb-2 h-6 w-6 text-muted" aria-hidden="true" />
          <p className="text-sm font-medium text-ink">
            {items.length === 0 ? "Drop private PDF files here" : "Add more PDF files to this batch"}
          </p>
          <p className="mt-1 text-xs text-muted">
            Up to {MAX_BULK_PDF_FILES} PDFs per batch, 50 MiB each. Covers, chapters, and ISBNs are
            extracted locally.
          </p>
          <input
            ref={fileInputRef}
            type="file"
            multiple
            accept=".pdf,application/pdf"
            aria-label="Choose PDF files"
            disabled={isImporting || Boolean(inspectProgress)}
            onChange={handleFileInputChange}
            className="sr-only"
          />
          <div className="mt-3 flex flex-wrap items-center justify-center gap-2">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={isImporting || Boolean(inspectProgress) || items.length >= MAX_BULK_PDF_FILES}
              onClick={() => fileInputRef.current?.click()}
            >
              <FileUp className="h-4 w-4" aria-hidden="true" />
              Choose PDF files
            </Button>
          </div>
        </div>

        {/* Local inspection progress */}
        {inspectProgress ? (
          <div
            role="status"
            aria-live="polite"
            className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line bg-surface/80 px-3.5 py-2.5 text-xs text-ink"
          >
            <span className="flex min-w-0 items-center gap-2">
              <Loader2 className="h-4 w-4 shrink-0 motion-safe:animate-spin text-accent" aria-hidden="true" />
              <span className="truncate">
                Inspecting {inspectProgress.done + 1} of {inspectProgress.total}: {inspectProgress.current}
              </span>
            </span>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => inspectAbortRef.current?.abort()}
            >
              Stop scanning
            </Button>
          </div>
        ) : null}

        {/* Batch progress bar during / after import */}
        {showProgressBar ? (
          <div className="space-y-2 rounded-xl border border-line bg-surface/80 px-4 py-3">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="font-medium text-ink" role="status" aria-live="polite">
                {isImporting
                  ? `Importing private PDFs (${progressCompleted} of ${runTotalCount} processed)…`
                  : counts.failed > 0 || counts.conflicts > 0
                    ? "Import finished with items needing attention"
                    : "Import complete"}
              </span>
              <span className="text-muted tabular-nums">
                {counts.imported} imported · {counts.conflicts} conflicts · {counts.failed} failed
                {counts.skipped > 0 ? ` · ${counts.skipped} skipped` : ""}
              </span>
            </div>
            <div
              role="progressbar"
              aria-label="Bulk PDF import progress"
              aria-valuemin={0}
              aria-valuemax={progressMax}
              aria-valuenow={Math.min(progressCompleted, progressMax)}
              className="h-2 w-full overflow-hidden rounded-full bg-canvas"
            >
              <div
                className="h-full bg-accent transition-[width] duration-200"
                style={{ width: `${Math.min(100, Math.round((progressCompleted / progressMax) * 100))}%` }}
              />
            </div>
            {isImporting ? (
              <div className="flex justify-end">
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => importAbortRef.current?.abort()}
                >
                  Cancel remaining
                </Button>
              </div>
            ) : null}
          </div>
        ) : null}

        {/* Review toolbar */}
        {items.length > 0 ? (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <p className="text-muted tabular-nums">
                {items.length} {items.length === 1 ? "file" : "files"} · {counts.ready} ready ·{" "}
                {counts.duplicates} duplicates · {counts.invalid} invalid
                {checkingDuplicates ? " · Checking shelf…" : ""}
              </p>
              <div className="flex flex-wrap gap-2">
                {bulkLookupProgress ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    onClick={() => lookupAbortRef.current?.abort()}
                  >
                    <Loader2 className="h-3.5 w-3.5 motion-safe:animate-spin" aria-hidden="true" />
                    Stop ISBN lookup ({bulkLookupProgress.done + 1}/{bulkLookupProgress.total})
                  </Button>
                ) : (
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    disabled={isImporting || Boolean(inspectProgress) || counts.withIsbn === 0}
                    onClick={() => void handleLookupAllIsbns()}
                  >
                    <Search className="h-3.5 w-3.5" aria-hidden="true" />
                    Look up ISBNs ({counts.withIsbn})
                  </Button>
                )}
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={isImporting || Boolean(inspectProgress) || checkingDuplicates}
                  onClick={() => void runServerDuplicateCheck()}
                >
                  <RefreshCw className={cx("h-3.5 w-3.5", checkingDuplicates && "motion-safe:animate-spin")} aria-hidden="true" />
                  Recheck duplicates
                </Button>
                {counts.failed > 0 && !isImporting ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    onClick={handleRetryAllFailed}
                  >
                    <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                    Retry failed ({counts.failed})
                  </Button>
                ) : null}
              </div>
            </div>

            {/* Item list */}
            <ul aria-label="Selected PDF files" className="max-h-[26rem] space-y-2.5 overflow-y-auto pr-1">
              {items.map((item) => (
                <BulkPdfItemCard
                  key={item.id}
                  item={item}
                  busy={isImporting || Boolean(inspectProgress)}
                  canAttachEdition={canAddBooks || canEditBooks}
                  canOpenTrash={canDeleteBooks && Boolean(onOpenTrash)}
                  onToggleSelect={(id) =>
                    updateItem(id, (prev) => ({
                      ...prev,
                      selected: !prev.selected,
                      ...(prev.status === "skipped" ? { status: "ready" } : {}),
                    }))
                  }
                  onToggleExpand={(id) =>
                    updateItem(id, (prev) => ({ ...prev, expanded: !prev.expanded }))
                  }
                  onUpdateField={handleUpdateField}
                  onSelectIsbnCandidate={handleSelectIsbnCandidate}
                  onToggleSubheadings={handleToggleSubheadings}
                  onToggleChapter={handleToggleChapter}
                  onRenameChapter={handleRenameChapter}
                  onApplyProviderChapters={handleApplyProviderChapters}
                  onLookupQueryChange={(id, query) =>
                    updateItem(id, (prev) => ({
                      ...prev,
                      lookup: { ...prev.lookup, query, mode: query.toLowerCase().startsWith("isbn:") ? "isbn" : "title" },
                    }))
                  }
                  onSearchProvider={(id, mode) => void handleSearchProvider(id, mode)}
                  onSelectProviderHit={(id, hit) => void handleSelectProviderHit(id, hit)}
                  onRemove={handleRemoveItem}
                  onSkip={handleSkipItem}
                  onRetry={handleRetryItem}
                  onAttachExisting={(id, bookId) => void handleAttachExisting(id, bookId)}
                  onResolveConflict={handleResolveConflict}
                />
              ))}
            </ul>

            {/* Global legal attestation */}
            <label
              htmlFor={attestationId}
              className="flex items-start gap-2.5 rounded-xl border border-line bg-canvas/45 p-3.5 text-xs text-ink"
            >
              <input
                id={attestationId}
                type="checkbox"
                checked={attested}
                disabled={isImporting}
                onChange={(event) => {
                  setAttested(event.target.checked);
                  if (batchError) setBatchError(null);
                }}
                className="mt-0.5 size-4 shrink-0 accent-accent"
              />
              <span className="leading-relaxed">
                <ShieldCheck className="mr-1 inline h-3.5 w-3.5 text-accent" aria-hidden="true" />
                I confirm I have the legal right to upload these PDFs for private reading with
                members of this space. Uploads run sequentially to respect server quotas.
              </span>
            </label>

            {counts.blockedSelected > 0 ? (
              <p className="flex items-center gap-1.5 text-xs text-warning-text">
                <AlertCircle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                {counts.blockedSelected} selected {counts.blockedSelected === 1 ? "file needs" : "files need"}{" "}
                review (for example, a missing author). Expand to edit or uncheck to skip.
              </p>
            ) : null}
          </div>
        ) : null}

        {/* Footer actions */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line/80 pt-4">
          <div>
            {items.length > 0 && !isImporting ? (
              <Button type="button" variant="ghost" size="sm" onClick={handleReset}>
                Clear batch
              </Button>
            ) : null}
          </div>
          <div className="flex flex-wrap justify-end gap-2">
            <Button type="button" variant="secondary" disabled={isImporting} onClick={handleClose}>
              {hasMutatedShelf ? "Done" : "Cancel"}
            </Button>
            {items.length > 0 ? (
              <Button
                type="button"
                variant="primary"
                disabled={
                  isImporting ||
                  Boolean(inspectProgress) ||
                  Boolean(bulkLookupProgress) ||
                  !attested ||
                  counts.selected === 0
                }
                onClick={handleStartSelectedImport}
              >
                {isImporting ? (
                  <>
                    <Loader2 className="h-4 w-4 motion-safe:animate-spin" aria-hidden="true" />
                    Importing…
                  </>
                ) : counts.selected === 0 && counts.imported > 0 ? (
                  <>
                    <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                    All selected imported
                  </>
                ) : (
                  `Import ${counts.selected} ${counts.selected === 1 ? "PDF" : "PDFs"}`
                )}
              </Button>
            ) : null}
          </div>
        </div>
      </div>
    </Dialog>
  );
}
