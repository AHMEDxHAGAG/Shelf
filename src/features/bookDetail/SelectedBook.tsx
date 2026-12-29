import { ReaderDeskContext } from "../library/deskTransition";
import { useContext, useCallback, useEffect, useRef, useState } from "react";
import { ApiError, api } from "@/api/client";
import type { components } from "@/api/generated/schema";
import { EditBookDialog } from "@/features/bookForm";
import { EditChaptersDialog } from "@/features/chapters";
import { CoverPicker } from "@/features/search";
import { clearLastRead, recordLastRead } from "@/features/shelf/continueReading";
import { resolveReadingStatus } from "@/features/shelf/readingStatus";
import type { OpenLibraryTocEntry } from "@/lib/toc";
import { useToast } from "@/ui";
import {
  BookDetailDialog,
  type PageSyncOptions,
  type PageSyncResult,
} from "./BookDetailDialog";
import type { Collection } from "@/features/collections";
import type { PurgeBookResult } from "@/features/trash/BookDeleteDialogs";
import type { BookDetailCache } from "./bookDetailCache";

type Book = components["schemas"]["Book"];
type Edition = components["schemas"]["Edition"];
type Member = components["schemas"]["Member"];
type Mine = components["schemas"]["Mine"];
type Progress = components["schemas"]["Progress"];
type Reader = components["schemas"]["Reader"];
type ReadingStatus = components["schemas"]["ReadingStatus"];
type Detail = { book: Book; progress: Progress; edition: Edition | null };
type QueuedChapterCheck = {
  chapterId: string;
  checked: boolean;
  editionId: string;
  editionVersion: string;
};

interface SelectedBookProps {
  inLibrary?: boolean;
  onOpenShelf?: () => void;
  bookId: string;
  spaceId: string;
  userId: string;
  membersById: Readonly<Record<string, Member>>;
  canTrackProgress: boolean;
  canAddBooks: boolean;
  canEditBooks: boolean;
  canDeleteBooks: boolean;
  shelfRevision?: string;
  bookDetailCache?: BookDetailCache;
  onBookTitleLoaded?: (bookId: string, title: string) => void;
  onClose: (deleted?: boolean) => void;
  onChanged: () => void;
  onTrashed?: (bookId: string) => void;
  onPurged?: (result: PurgeBookResult, bookId: string) => void;
  onOpenPortfolio?: (handle: string) => void;
  collections?: Collection[];
  onCollectionsChange?: (next: Collection[]) => void;
  initialChapterId?: string | null;
  openToChapters?: boolean;
  onPdfReadingChange?: (active: boolean) => void;
  manualReading?: boolean;
  onStartManualReading?: () => void;
  onStopManualReading?: () => void;
}

function fetchEdition(spaceId: string, bookId: string, editionId: string, signal: AbortSignal) {
  return api.GET("/spaces/{spaceId}/books/{bookId}/editions/{editionId}", {
    params: { path: { spaceId, bookId, editionId } },
    signal,
  }).then(({ data }) => {
    if (!data) throw new Error("Could not load the edition.");
    return data;
  });
}

function withMine(progress: Progress, mine: Mine): Progress {
  const {
    user_id,
    edition_id,
    status,
    done,
    total,
    percent,
    current_chapter_id,
    current_chapter_title,
    current_chapter_position,
    current_page,
  } = mine;
  const reader: Reader = {
    user_id,
    edition_id,
    ...(status !== undefined ? { status } : {}),
    done,
    total,
    percent,
    ...(current_chapter_id !== undefined ? { current_chapter_id } : {}),
    ...(current_chapter_title !== undefined ? { current_chapter_title } : {}),
    ...(current_chapter_position !== undefined ? { current_chapter_position } : {}),
    ...(current_page !== undefined ? { current_page } : {}),
  };
  const hasReader = progress.readers.some((item) => item.user_id === user_id);
  return {
    mine,
    readers: hasReader
      ? progress.readers.map((item) => item.user_id === user_id ? reader : item)
      : [...progress.readers, reader],
  };
}

function applyEdition(prev: Detail, nextEdition: Edition): Detail {
  const summary: Book["editions"][number] = {
    id: nextEdition.id,
    label: nextEdition.label,
    isbn13: nextEdition.isbn13,
    ol_edition_id: nextEdition.ol_edition_id,
    pages: nextEdition.pages,
    toc_source: nextEdition.toc_source,
    version: nextEdition.version,
    total: nextEdition.total,
  };
  const exists = prev.book.editions.some((item) => item.id === nextEdition.id);
  const editions = exists
    ? prev.book.editions.map((item) => (item.id === nextEdition.id ? summary : item))
    : [...prev.book.editions, summary];
  return {
    ...prev,
    book: { ...prev.book, editions },
    edition: nextEdition,
  };
}

export function SelectedBook({
  inLibrary,
  onOpenShelf,
  bookId,
  spaceId,
  userId,
  membersById,
  canTrackProgress,
  canAddBooks,
  canEditBooks,
  canDeleteBooks,
  shelfRevision,
  bookDetailCache,
  onBookTitleLoaded,
  onClose,
  onChanged,
  onTrashed,
  onPurged,
  onOpenPortfolio,
  collections,
  onCollectionsChange,
  initialChapterId = null,
  openToChapters = false,
  onPdfReadingChange,
  manualReading = false,
  onStartManualReading,
  onStopManualReading,
}: SelectedBookProps) {
  const onPdfReadingChangeRef = useRef(onPdfReadingChange);
  onPdfReadingChangeRef.current = onPdfReadingChange;
  const onStopManualReadingRef = useRef(onStopManualReading);
  onStopManualReadingRef.current = onStopManualReading;
  useEffect(() => () => {
    onPdfReadingChangeRef.current?.(false);
    onStopManualReadingRef.current?.();
  }, [spaceId, bookId]);
  const { showToast } = useToast();
  const initialCached = bookDetailCache?.get(spaceId, bookId);
  const [detail, setDetail] = useState<Detail | undefined>(() =>
    initialCached
      ? {
          book: initialCached.book,
          progress: initialCached.progress,
          edition: initialCached.edition,
        }
      : undefined,
  );
  const [loading, setLoading] = useState(!initialCached);
  const desk = useContext(ReaderDeskContext);
  useEffect(() => {
    if (desk?.opening && !loading && !detail?.edition) desk.finishSwitch();
  }, [desk, loading, detail?.edition]);
  const [error, setError] = useState<string>();
  const [writing, setWriting] = useState(false);
  const [editor, setEditor] = useState<"metadata" | "chapters">();
  const [olToc, setOlToc] = useState<OpenLibraryTocEntry[]>();
  useEffect(()=>{
    if(spaceId!=="midnight-shelf")return;
    const update=(event:Event)=>{
      if((event as CustomEvent).detail!==bookId)return;
      void Promise.all([import("../publicLibrary/libraryCatalog"),import("../publicLibrary/adapter")]).then(async ([library,adapter])=>{
        const book=await library.edition(bookId);
        setDetail(old=>old?.edition?.id===bookId?{...old,edition:{...old.edition,pages:book.pages??null,chapters:adapter.chapters(book)}}:old);
      });
    };
    window.addEventListener("library-pagination",update);
    return ()=>window.removeEventListener("library-pagination",update);
  },[spaceId,bookId]);
  const [optimisticChecks, setOptimisticChecks] = useState<Record<string, boolean>>({});
  const [queuedChapterIds, setQueuedChapterIds] = useState<string[]>([]);
  const viewedEdition = useRef<string>(null);
  const refreshedRevision = useRef(shelfRevision);
  const read = useRef<AbortController>(null);
  const writeInProgress = useRef(false);
  const processingQueueRef = useRef(false);
  const checkQueueRef = useRef<QueuedChapterCheck[]>([]);
  const detailRef = useRef<Detail | undefined>(detail);
  const latestMineRef = useRef<Mine | null>(detail?.progress.mine ?? null);
  const mounted = useRef(false);
  const onChangedRef = useRef(onChanged);
  const onBookTitleLoadedRef = useRef(onBookTitleLoaded);

  useEffect(() => {
    detailRef.current = detail;
    if (!processingQueueRef.current) {
      latestMineRef.current = detail?.progress.mine ?? null;
    }
  }, [detail]);

  useEffect(() => {
    onChangedRef.current = onChanged;
  }, [onChanged]);

  useEffect(() => {
    onBookTitleLoadedRef.current = onBookTitleLoaded;
  }, [onBookTitleLoaded]);

  useEffect(() => {
    if (detail?.book.title) {
      onBookTitleLoadedRef.current?.(bookId, detail.book.title);
    }
  }, [bookId, detail?.book.title]);

  const updateDetailAndCache = useCallback(
    (updater: (prev: Detail | undefined) => Detail | undefined) => {
      setDetail((prev) => {
        const next = updater(prev);
        detailRef.current = next;
        if (next && bookDetailCache) {
          bookDetailCache.set(spaceId, bookId, {
            book: next.book,
            progress: next.progress,
            edition: next.edition,
            shelfRevision,
          });
        }
        return next;
      });
    },
    [bookDetailCache, bookId, shelfRevision, spaceId],
  );

  const load = useCallback(async (background = false) => {
    read.current?.abort();
    const controller = new AbortController();
    read.current = controller;
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]);
    const params = { path: { spaceId, bookId } };
    if (!background) setLoading(true);
    try {
      const [{ data: book }, { data: progress }] = await Promise.all([
        api.GET("/spaces/{spaceId}/books/{bookId}", { params, signal }),
        api.GET("/spaces/{spaceId}/books/{bookId}/progress", { params, signal }),
      ]);
      if (!book || !progress) throw new Error("Could not load the book and its progress.");
      const preferredEdition = viewedEdition.current;
      const editionId = book.editions.find((item) => item.id === preferredEdition)?.id ??
        progress.mine?.edition_id ?? book.editions[0]?.id;
      const edition = editionId ? await fetchEdition(spaceId, bookId, editionId, signal) : null;
      if (!controller.signal.aborted) {
        const next: Detail = { book, progress, edition };
        detailRef.current = next;
        if (!processingQueueRef.current) {
          latestMineRef.current = progress.mine;
        }
        setDetail(next);
        bookDetailCache?.set(spaceId, bookId, {
          book,
          progress,
          edition,
          shelfRevision,
        });
        setError(undefined);
      }
    } catch (cause) {
      if (!controller.signal.aborted) {
        if (cause instanceof ApiError && [401, 403, 404].includes(cause.status)) {
          if (cause.status === 401) bookDetailCache?.clear();
          else bookDetailCache?.invalidateBook(spaceId, bookId);
          setDetail(undefined);
          detailRef.current = undefined;
          latestMineRef.current = null;
        }
        setError(cause instanceof ApiError ? cause.message : "Could not load the book details.");
      }
    } finally {
      if (read.current === controller) {
        controller.abort();
        read.current = null;
        setLoading(false);
      }
    }
  }, [spaceId, bookId, bookDetailCache, shelfRevision]);

  useEffect(() => {
    mounted.current = true;
    const cached = bookDetailCache?.get(spaceId, bookId);
    if (cached) {
      const next: Detail = {
        book: cached.book,
        progress: cached.progress,
        edition: cached.edition,
      };
      detailRef.current = next;
      latestMineRef.current = cached.progress.mine;
      setDetail(next);
      setLoading(false);
      void load(true);
    } else {
      void load(false);
    }
    return () => {
      mounted.current = false;
      checkQueueRef.current = [];
      processingQueueRef.current = false;
      read.current?.abort();
      read.current = null;
    };
  }, [bookDetailCache, bookId, load, spaceId]);

  useEffect(() => {
    if (
      writing ||
      processingQueueRef.current ||
      editor ||
      !shelfRevision ||
      shelfRevision === refreshedRevision.current
    ) {
      return;
    }
    refreshedRevision.current = shelfRevision;
    void load(true);
  }, [editor, load, shelfRevision, writing]);

  useEffect(() => {
    if (!canEditBooks) setEditor(undefined);
  }, [canEditBooks]);

  const olWorkId = detail?.book.ol_work_id;
  const olEditionId = detail?.edition?.ol_edition_id;
  useEffect(() => {
    setOlToc(undefined);
    if (editor !== "chapters" || !olWorkId) return;
    const controller = new AbortController();
    void api.GET("/spaces/{spaceId}/providers/{provider}/{providerId}", {
      params: {
        path: { spaceId, provider: "ol", providerId: olWorkId },
        query: olEditionId ? { edition_id: olEditionId } : undefined,
      },
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]),
    }).then(({ data }) => {
      if (controller.signal.aborted) return;
      const source = data?.editions.find((item) => item.ol_edition_id === olEditionId) ?? data?.editions[0];
      if (source?.toc_source === "ol") {
        setOlToc(source.chapters.map(({ title }) => ({ title, level: 0 })));
      }
    }).catch(() => {
      // Manual entry and paste remain available if the provider is unavailable.
    });
    return () => controller.abort();
  }, [editor, spaceId, olWorkId, olEditionId]);

  async function saveProgress(
    action: (signal: AbortSignal) => Promise<Mine | undefined>,
  ): Promise<boolean> {
    if (
      !canTrackProgress ||
      !detailRef.current ||
      writeInProgress.current ||
      processingQueueRef.current ||
      loading
    ) {
      return false;
    }
    read.current?.abort();
    read.current = null;
    writeInProgress.current = true;
    setWriting(true);
    setError(undefined);
    const currentEditionId = detailRef.current.edition?.id;
    const signal = AbortSignal.timeout(20_000);
    try {
      const mine = await action(signal);
      if (!mine) throw new Error("Could not save your progress.");
      latestMineRef.current = mine;
      const nextStatus = resolveReadingStatus(mine);
      if (nextStatus === "finished" || nextStatus === "dnf") {
        clearLastRead(userId, spaceId, bookId);
      } else if (nextStatus === "reading" || nextStatus === "paused") {
        recordLastRead(userId, spaceId, bookId);
      }
      bookDetailCache?.invalidateBook(spaceId, bookId);
      onChanged();
      if (!mounted.current) return true;
      updateDetailAndCache((prev) => (prev ? { ...prev, progress: withMine(prev.progress, mine) } : prev));
      if (currentEditionId !== mine.edition_id) {
        try {
          const loadedEdition = await fetchEdition(spaceId, bookId, mine.edition_id, signal);
          if (mounted.current) {
            updateDetailAndCache((prev) => (prev ? applyEdition(prev, loadedEdition) : prev));
          }
        } catch (editionErr) {
          if (mounted.current) {
            setError(
              editionErr instanceof ApiError
                ? editionErr.message
                : "Progress saved, but could not load the edition details.",
            );
          }
        }
      }
      return true;
    } catch (cause) {
      if (!mounted.current) return false;
      if (cause instanceof ApiError && cause.code === "stale_version") {
        setError("Progress changed elsewhere. Review the latest progress and try again.");
        bookDetailCache?.invalidateBook(spaceId, bookId);
        onChanged();
        await load();
      } else {
        setError(cause instanceof ApiError ? cause.message : "Could not update your reading progress.");
      }
      return false;
    } finally {
      writeInProgress.current = false;
      if (mounted.current) {
        setWriting(false);
      }
    }
  }

  const processChapterQueue = useCallback(async () => {
    if (processingQueueRef.current) return;
    processingQueueRef.current = true;
    let hadSuccess = false;

    try {
      while (checkQueueRef.current.length > 0 && mounted.current) {
        const nextItem = checkQueueRef.current.shift()!;
        const currentMine = latestMineRef.current;
        if (!currentMine || currentMine.edition_id !== nextItem.editionId) {
          continue;
        }
        const signal = AbortSignal.timeout(20_000);
        try {
          const { data: updatedMine } = await api.PUT(
            "/spaces/{spaceId}/books/{bookId}/editions/{editionId}/chapters/{chapterId}/check",
            {
              params: {
                path: {
                  spaceId,
                  bookId,
                  editionId: nextItem.editionId,
                  chapterId: nextItem.chapterId,
                },
              },
              body: {
                checked: nextItem.checked,
                version: currentMine.version,
                edition_version: nextItem.editionVersion,
              },
              signal,
            },
          );
          if (!updatedMine) throw new Error("Could not save your progress.");
          hadSuccess = true;
          latestMineRef.current = updatedMine;
          const nextStatus = resolveReadingStatus(updatedMine);
          if (nextStatus === "finished" || nextStatus === "dnf") {
            clearLastRead(userId, spaceId, bookId);
          } else if (nextStatus === "reading" || nextStatus === "paused") {
            recordLastRead(userId, spaceId, bookId);
          }
          if (!mounted.current) return;

          updateDetailAndCache((prev) =>
            prev ? { ...prev, progress: withMine(prev.progress, updatedMine) } : prev,
          );

          const stillQueued = checkQueueRef.current.some(
            (item) => item.chapterId === nextItem.chapterId,
          );
          if (!stillQueued) {
            setOptimisticChecks((prev) => {
              if (!Object.hasOwn(prev, nextItem.chapterId)) return prev;
              const copy = { ...prev };
              delete copy[nextItem.chapterId];
              return copy;
            });
            setQueuedChapterIds((prev) => prev.filter((id) => id !== nextItem.chapterId));
          }
        } catch (cause) {
          checkQueueRef.current = [];
          if (!mounted.current) return;
          setOptimisticChecks({});
          setQueuedChapterIds([]);
          if (cause instanceof ApiError && cause.code === "stale_version") {
            setError("Progress changed elsewhere. Review the latest progress and try again.");
            bookDetailCache?.invalidateBook(spaceId, bookId);
            onChangedRef.current();
            await load(false);
          } else {
            if (cause instanceof ApiError && cause.status === 401) {
              bookDetailCache?.clear();
            }
            setError(
              cause instanceof ApiError
                ? cause.message
                : "Could not update your reading progress.",
            );
          }
          return;
        }
      }
    } finally {
      processingQueueRef.current = false;
      if (hadSuccess) {
        onChangedRef.current();
      }
    }
  }, [bookDetailCache, bookId, load, spaceId, updateDetailAndCache, userId]);

  const enqueueChapterChecks = useCallback(
    (changes: readonly { chapterId: string; checked: boolean }[]) => {
      const currentDetail = detailRef.current;
      const edition = currentDetail?.edition;
      const activeMine = latestMineRef.current ?? currentDetail?.progress.mine;
      if (
        !canTrackProgress ||
        !activeMine ||
        !edition ||
        edition.id !== activeMine.edition_id ||
        writeInProgress.current ||
        loading ||
        changes.length === 0
      ) {
        return;
      }

      read.current?.abort();
      read.current = null;
      setError(undefined);

      const newItems: QueuedChapterCheck[] = changes.map(({ chapterId, checked }) => ({
        chapterId,
        checked,
        editionId: edition.id,
        editionVersion: edition.version,
      }));
      checkQueueRef.current.push(...newItems);

      setOptimisticChecks((prev) => {
        const next = { ...prev };
        for (const item of newItems) {
          next[item.chapterId] = item.checked;
        }
        return next;
      });
      setQueuedChapterIds((prev) => {
        const merged = new Set(prev);
        for (const item of newItems) merged.add(item.chapterId);
        return [...merged];
      });

      void processChapterQueue();
    },
    [canTrackProgress, loading, processChapterQueue],
  );

  const mine = detail?.progress.mine;
  function browseEdition(editionId: string) {
    viewedEdition.current = editionId;
    return load();
  }

  async function trackEdition(editionId: string) {
    viewedEdition.current = editionId;
    await saveProgress((signal) =>
      api.PUT("/spaces/{spaceId}/books/{bookId}/progress/me", {
        params: { path: { spaceId, bookId } },
        body: { edition_id: editionId, version: mine?.version ?? "0" },
        signal,
      }).then(({ data }) => data));
  }

  function setStatus(status: ReadingStatus): Promise<boolean> {
    if (!mine) return Promise.resolve(false);
    return saveProgress((signal) =>
      api.PUT("/spaces/{spaceId}/books/{bookId}/progress/me", {
        params: { path: { spaceId, bookId } },
        body: { edition_id: mine.edition_id, version: mine.version, status },
        signal,
      }).then(({ data }) => data));
  }

  async function stopTracking(): Promise<boolean> {
    if (
      !canTrackProgress ||
      !detailRef.current ||
      writeInProgress.current ||
      processingQueueRef.current ||
      loading
    ) {
      return false;
    }
    read.current?.abort();
    read.current = null;
    writeInProgress.current = true;
    setWriting(true);
    setError(undefined);
    const signal = AbortSignal.timeout(20_000);
    try {
      await api.DELETE("/spaces/{spaceId}/books/{bookId}/progress/me", {
        params: { path: { spaceId, bookId } },
        signal,
      });
      latestMineRef.current = null;
      clearLastRead(userId, spaceId, bookId);
      bookDetailCache?.invalidateBook(spaceId, bookId);
      onChanged();
      if (mounted.current) {
        updateDetailAndCache((prev) =>
          prev
            ? {
                ...prev,
                progress: {
                  mine: null,
                  readers: prev.progress.readers.filter((item) => item.user_id !== userId),
                },
              }
            : prev,
        );
        showToast("Stopped tracking book");
      }
      return true;
    } catch (cause) {
      if (mounted.current) {
        setError(cause instanceof ApiError ? cause.message : "Could not stop tracking this book.");
      }
      return false;
    } finally {
      writeInProgress.current = false;
      if (mounted.current) {
        setWriting(false);
      }
    }
  }

  function toggleChapter(chapterId: string, checked: boolean) {
    enqueueChapterChecks([{ chapterId, checked }]);
  }

  function toggleChaptersBatch(changes: readonly { chapterId: string; checked: boolean }[]) {
    enqueueChapterChecks(changes);
  }

  function setChapterPosition(
    mode: "current" | "finished" | "reset",
    chapterId?: string | null,
  ): Promise<boolean> {
    const edition = detail?.edition;
    if (!edition) return Promise.resolve(false);
    if (mode === "current" && !chapterId) return Promise.resolve(false);
    viewedEdition.current = edition.id;
    let pausedForConfirm = false;
    return saveProgress(async (signal) => {
      let version = mine?.version ?? "0";
      if (mine && mine.edition_id !== edition.id) {
        const { data: switched } = await api.PUT("/spaces/{spaceId}/books/{bookId}/progress/me", {
          params: { path: { spaceId, bookId } },
          body: { edition_id: edition.id, version: mine.version },
          signal,
        });
        if (!switched) throw new Error("Could not switch tracking edition.");
        onChanged();
        if (mounted.current) {
          updateDetailAndCache((prev) =>
            prev ? { ...prev, progress: withMine(prev.progress, switched) } : prev,
          );
        }
        const switchedChecked = new Set(switched.checked_chapter_ids);
        if (mode === "current" && chapterId) {
          const target = edition.chapters.find((ch) => ch.id === chapterId);
          const uncheckCount = target
            ? edition.chapters.filter((ch) => ch.position >= target.position && switchedChecked.has(ch.id)).length
            : 0;
          if (uncheckCount > 0) {
            pausedForConfirm = true;
            if (mounted.current) {
              setError("Switched to this edition. Confirm moving your bookmark back to uncheck completed chapters.");
            }
            return switched;
          }
        } else if (mode === "reset" && switchedChecked.size > 0) {
          pausedForConfirm = true;
          if (mounted.current) {
            setError("Switched to this edition. Open Bookmark actions and choose Reset progress to clear completed chapters.");
          }
          return switched;
        }
        version = switched.version;
      }
      const { data } = await api.PUT(
        "/spaces/{spaceId}/books/{bookId}/editions/{editionId}/progress/position",
        {
          params: { path: { spaceId, bookId, editionId: edition.id } },
          body: {
            mode,
            chapter_id: mode === "current" ? (chapterId ?? null) : null,
            version,
            edition_version: edition.version,
          },
          signal,
        },
      );
      return data;
    }).then((ok) => ok && !pausedForConfirm);
  }

  function setPageBookmark(chapterId: string | null, page: number | null): Promise<boolean> {
    const edition = detail?.edition;
    if (!mine || !edition || edition.id !== mine.edition_id) return Promise.resolve(false);
    if (chapterId === null && !(edition.chapters.length === 0 && (edition.pages ?? 0) > 0)) {
      return Promise.resolve(false);
    }
    return saveProgress((signal) =>
      api.PUT("/spaces/{spaceId}/books/{bookId}/editions/{editionId}/progress/position", {
        params: { path: { spaceId, bookId, editionId: edition.id } },
        body: {
          mode: "page",
          chapter_id: chapterId,
          page,
          version: mine.version,
          edition_version: edition.version,
        },
        signal,
      }).then(({ data }) => data));
  }

  async function syncReadingPage(
    page: number,
    options?: PageSyncOptions,
  ): Promise<PageSyncResult> {
    const edition = detail?.edition;
    if (!edition) return { status: "error", message: "Edition is not loaded." };

    const targetChapterId = options?.targetChapterId ?? null;
    const targetChapter = targetChapterId
      ? edition.chapters.find((ch) => ch.id === targetChapterId) ?? null
      : null;

    // If no chapter boundary target was provided, fall back to current tracked chapter
    // or edition-level page tracking on 0-chapter editions with a page count.
    if (!targetChapter) {
      const isZeroChapterPageEdition = edition.chapters.length === 0 && (edition.pages ?? 0) > 0;
      if (!mine && detail?.book.open_id && isZeroChapterPageEdition) {
        const ok = await saveProgress(async signal => {
          const params={path:{spaceId,bookId,editionId:edition.id}};
          const {data}=await api.PUT("/spaces/{spaceId}/books/{bookId}/progress/me",{
            params,body:{edition_id:edition.id,version:"0"},signal
          });
          if(!data)throw new Error("Could not start tracking.");
          return (await api.PUT("/spaces/{spaceId}/books/{bookId}/editions/{editionId}/progress/position",{
            params,body:{mode:"page",chapter_id:null,page,version:data.version,edition_version:edition.version},signal
          })).data;
        });
        return ok?{status:"saved"}:{status:"error",message:"Could not save your reading page."};
      }
      if (mine && mine.edition_id === edition.id && isZeroChapterPageEdition) {
        const ok = await setPageBookmark(null, page);
        return ok ? { status: "saved" } : { status: "error", message: "Could not save your reading page." };
      }
      if (!mine || mine.edition_id !== edition.id || !mine.current_chapter_id) {
        return {
          status: "error",
          message: "Start tracking a chapter to sync your reading page.",
        };
      }
      const ok = await setPageBookmark(mine.current_chapter_id, page);
      return ok ? { status: "saved" } : { status: "error", message: "Could not save your reading page." };
    }

    const trackingThisEdition = Boolean(mine && mine.edition_id === edition.id);
    if (trackingThisEdition && mine?.current_chapter_id === targetChapter.id) {
      const ok = await setPageBookmark(targetChapter.id, page);
      return ok ? { status: "saved" } : { status: "error", message: "Could not save your reading page." };
    }

    // Check if transitioning to targetChapter would uncheck already-completed chapters.
    if (trackingThisEdition && mine) {
      const checked = new Set(mine.checked_chapter_ids);
      const uncheckCount = edition.chapters.filter(
        (ch) => ch.position >= targetChapter.position && checked.has(ch.id),
      ).length;
      if (uncheckCount > 0 && !options?.allowBackward) {
        return {
          status: "confirm_backward",
          chapterId: targetChapter.id,
          chapterTitle: targetChapter.title,
          uncheckCount,
          page,
        };
      }
    }

    // Sequence edition switch (if needed) -> current chapter transition -> page bookmark.
    viewedEdition.current = edition.id;
    let backwardNeeded: PageSyncResult | null = null;
    const ok = await saveProgress(async (signal) => {
      let version = mine?.version ?? "0";
      if (mine && mine.edition_id !== edition.id) {
        const { data: switched } = await api.PUT("/spaces/{spaceId}/books/{bookId}/progress/me", {
          params: { path: { spaceId, bookId } },
          body: { edition_id: edition.id, version: mine.version },
          signal,
        });
        if (!switched) throw new Error("Could not switch tracking edition.");
        onChanged();
        if (mounted.current) {
          setDetail((prev) =>
            prev ? { ...prev, progress: withMine(prev.progress, switched) } : prev,
          );
        }
        const switchedChecked = new Set(switched.checked_chapter_ids);
        const uncheckCount = edition.chapters.filter(
          (ch) => ch.position >= targetChapter.position && switchedChecked.has(ch.id),
        ).length;
        if (uncheckCount > 0 && !options?.allowBackward) {
          backwardNeeded = {
            status: "confirm_backward",
            chapterId: targetChapter.id,
            chapterTitle: targetChapter.title,
            uncheckCount,
            page,
          };
          return switched;
        }
        version = switched.version;
      }

      const { data: moved } = await api.PUT(
        "/spaces/{spaceId}/books/{bookId}/editions/{editionId}/progress/position",
        {
          params: { path: { spaceId, bookId, editionId: edition.id } },
          body: {
            mode: "current",
            chapter_id: targetChapter.id,
            version,
            edition_version: edition.version,
          },
          signal,
        },
      );
      if (!moved) throw new Error("Could not update your current chapter.");

      const { data: bookmarked } = await api.PUT(
        "/spaces/{spaceId}/books/{bookId}/editions/{editionId}/progress/position",
        {
          params: { path: { spaceId, bookId, editionId: edition.id } },
          body: {
            mode: "page",
            chapter_id: targetChapter.id,
            page,
            version: moved.version,
            edition_version: edition.version,
          },
          signal,
        },
      );
      return bookmarked ?? moved;
    });

    if (backwardNeeded) return backwardNeeded;
    return ok ? { status: "saved" } : { status: "error", message: "Could not save your reading page." };
  }

  function moveToChapterAndPage(chapterId: string, page: number): Promise<boolean> {
    const edition = detail?.edition;
    if (!mine || !edition || edition.id !== mine.edition_id) return Promise.resolve(false);
    return saveProgress(async (signal) => {
      const { data: moved } = await api.PUT(
        "/spaces/{spaceId}/books/{bookId}/editions/{editionId}/progress/position",
        {
          params: { path: { spaceId, bookId, editionId: edition.id } },
          body: {
            mode: "current",
            chapter_id: chapterId,
            version: mine.version,
            edition_version: edition.version,
          },
          signal,
        },
      );
      if (!moved) throw new Error("Could not move to the selected chapter.");
      const { data: saved } = await api.PUT(
        "/spaces/{spaceId}/books/{bookId}/editions/{editionId}/progress/position",
        {
          params: { path: { spaceId, bookId, editionId: edition.id } },
          body: {
            mode: "page",
            chapter_id: chapterId,
            page,
            version: moved.version,
            edition_version: edition.version,
          },
          signal,
        },
      );
      return saved;
    });
  }

  function openEditor(kind: "metadata" | "chapters") {
    if (read.current) {
      read.current.abort();
      read.current = null;
      setLoading(false);
    }
    setEditor(kind);
  }

  function changed() {
    setEditor(undefined);
    bookDetailCache?.invalidateBook(spaceId, bookId);
    onChanged();
    void load(true);
  }

  return (
    <>
      <BookDetailDialog
        inLibrary={inLibrary}
        onOpenShelf={onOpenShelf}
        open
        onClose={() => onClose()}
        book={detail?.book ?? null}
        progress={detail?.progress ?? null}
        edition={detail?.edition ?? null}
        membersById={membersById}
        currentUserId={userId}
        spaceId={spaceId}
        onOpenPortfolio={onOpenPortfolio}
        collections={collections}
        onCollectionsChange={onCollectionsChange}
        onBookUpdated={(updatedBook) => {
          updateDetailAndCache((prev) => (prev ? { ...prev, book: updatedBook } : prev));
          showToast("Tags and series saved");
          changed();
        }}
        initialChapterId={initialChapterId}
        openToChapters={openToChapters}
        onPdfReadingChange={onPdfReadingChange}
        manualReading={manualReading}
        onStartManualReading={onStartManualReading}
        onStopManualReading={onStopManualReading}
        canTrackProgress={canTrackProgress}
        canAddBooks={canAddBooks}
        canEditBooks={canEditBooks}
        canDeleteBooks={canDeleteBooks}
        isLoading={loading}
        error={error}
        onRetry={() => void load()}
        onTrackProgress={trackEdition}
        onSetStatus={setStatus}
        onStopTracking={stopTracking}
        onSelectEdition={browseEdition}
        onToggleChapter={toggleChapter}
        onToggleChaptersBatch={toggleChaptersBatch}
        onSetPosition={setChapterPosition}
        onSetPageBookmark={setPageBookmark}
        onSyncReadingPage={syncReadingPage}
        onMoveToChapterAndPage={moveToChapterAndPage}
        onEditMetadata={() => openEditor("metadata")}
        onEditChapters={() => openEditor("chapters")}
        onEditionCreated={(createdEdition) => {
          viewedEdition.current = createdEdition.id;
          updateDetailAndCache((prev) => (prev ? applyEdition(prev, createdEdition) : prev));
          showToast("Edition added");
          changed();
        }}
        onEditionUpdated={(updatedEdition) => {
          updateDetailAndCache((prev) => (prev ? applyEdition(prev, updatedEdition) : prev));
          showToast("Edition updated");
          changed();
        }}
        onEditionDeleted={(deletedEditionId, migratedToEditionId) => {
          const fallbackId =
            migratedToEditionId ??
            detail?.book.editions.find((item) => item.id !== deletedEditionId)?.id ??
            null;
          viewedEdition.current = fallbackId;
          updateDetailAndCache((prev) => {
            if (!prev) return prev;
            const editions = prev.book.editions.filter((item) => item.id !== deletedEditionId);
            const targetSummary = editions.find((item) => item.id === migratedToEditionId);
            const nextReaders = migratedToEditionId
              ? prev.progress.readers.map((reader) =>
                  reader.edition_id === deletedEditionId
                    ? {
                        user_id: reader.user_id,
                        edition_id: migratedToEditionId,
                        done: 0,
                        total: targetSummary?.total ?? 0,
                        percent: targetSummary && targetSummary.total > 0 ? 0 : null,
                      }
                    : reader,
                )
              : prev.progress.readers;
            const nextMine =
              migratedToEditionId && prev.progress.mine?.edition_id === deletedEditionId
                ? {
                    user_id: prev.progress.mine.user_id,
                    edition_id: migratedToEditionId,
                    done: 0,
                    total: targetSummary?.total ?? 0,
                    percent: targetSummary && targetSummary.total > 0 ? 0 : null,
                    version: prev.progress.mine.version,
                    checked_chapter_ids: [],
                  }
                : prev.progress.mine;
            return {
              ...prev,
              book: { ...prev.book, editions, readers: nextReaders },
              progress: { readers: nextReaders, mine: nextMine },
              edition: prev.edition?.id === deletedEditionId ? null : prev.edition,
            };
          });
          showToast("Edition deleted");
          changed();
        }}
        onDeleted={(deletedId) => {
          bookDetailCache?.invalidateBook(spaceId, deletedId);
          showToast("Moved book to trash");
          onTrashed?.(deletedId);
          onChanged();
          onClose(true);
        }}
        onPurged={(result, purgedId) => {
          bookDetailCache?.invalidateBook(spaceId, purgedId);
          showToast(`Permanently deleted "${result.title}"`);
          onPurged?.(result, purgedId);
          onChanged();
          onClose(true);
        }}
        optimisticChecks={optimisticChecks}
        pendingChapterIds={queuedChapterIds}
        isTrackingPending={writing}
        progressBusy={writing || loading}
      />
      {canEditBooks && editor === "metadata" && detail && (
        <EditBookDialog
          open spaceId={spaceId} book={detail.book}
          onClose={() => setEditor(undefined)}
          onSaved={(book) => {
            updateDetailAndCache((prev) => (prev ? { ...prev, book } : prev));
            showToast("Book details saved");
            changed();
          }}
          renderCoverPicker={({ cover, title, onChange, onBusyChange, disabled }) => (
            <CoverPicker spaceId={spaceId} bookId={bookId} title={title}
              value={cover} onChange={onChange} onBusyChange={onBusyChange} disabled={disabled} />
          )}
        />
      )}
      {canEditBooks && editor === "chapters" && detail?.edition && (
        <EditChaptersDialog
          open
          spaceId={spaceId}
          bookId={bookId}
          edition={detail.edition}
          bookTitle={detail.book.title}
          bookAuthor={detail.book.author}
          olWorkId={detail.book.ol_work_id}
          olEntries={olToc}
          onClose={() => setEditor(undefined)}
          onSaved={(savedEdition) => {
            updateDetailAndCache((prev) => (prev ? applyEdition(prev, savedEdition) : prev));
            showToast("Chapters saved");
            changed();
          }}
        />
      )}
    </>
  );
}
