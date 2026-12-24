import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, api } from "@/api/client";
import type { components } from "@/api/generated/schema";
import { EditBookDialog } from "@/features/bookForm";
import { EditChaptersDialog } from "@/features/chapters";
import { CoverPicker } from "@/features/search";
import type { OpenLibraryTocEntry } from "@/lib/toc";
import { BookDetailDialog } from "./BookDetailDialog";

type Book = components["schemas"]["Book"];
type Edition = components["schemas"]["Edition"];
type Member = components["schemas"]["Member"];
type Mine = components["schemas"]["Mine"];
type Progress = components["schemas"]["Progress"];
type Reader = components["schemas"]["Reader"];
type Detail = { book: Book; progress: Progress; edition: Edition | null };
type ChapterChange = { id: string; checked: boolean };

interface SelectedBookProps {
  bookId: string;
  spaceId: string;
  userId: string;
  membersById: Readonly<Record<string, Member>>;
  canTrackProgress: boolean;
  canAddBooks: boolean;
  canEditBooks: boolean;
  canDeleteBooks: boolean;
  shelfRevision?: string;
  onClose: (deleted?: boolean) => void;
  onChanged: () => void;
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

export function SelectedBook({
  bookId, spaceId, userId, membersById, canTrackProgress,
  canAddBooks, canEditBooks, canDeleteBooks, shelfRevision, onClose, onChanged,
}: SelectedBookProps) {
  const [detail, setDetail] = useState<Detail>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string>();
  const [writing, setWriting] = useState(false);
  const [editor, setEditor] = useState<"metadata" | "chapters">();
  const [olToc, setOlToc] = useState<OpenLibraryTocEntry[]>();
  const viewedEdition = useRef<string>(null);
  const refreshedRevision = useRef(shelfRevision);
  const [pendingCheck, setPendingCheck] = useState<ChapterChange>();
  const read = useRef<AbortController>(null);
  const writeInProgress = useRef(false);
  const mounted = useRef(false);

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
        setDetail({ book, progress, edition });
        setError(undefined);
      }
    } catch (cause) {
      if (!controller.signal.aborted) {
        if (cause instanceof ApiError && [401, 403, 404].includes(cause.status)) setDetail(undefined);
        setError(cause instanceof ApiError ? cause.message : "Could not load the book details.");
      }
    } finally {
      if (read.current === controller) {
        controller.abort();
        read.current = null;
        setLoading(false);
      }
    }
  }, [spaceId, bookId]);

  useEffect(() => {
    mounted.current = true;
    void load();
    return () => {
      mounted.current = false;
      read.current?.abort();
      read.current = null;
    };
  }, [load]);

  useEffect(() => {
    if (writing || editor || !shelfRevision || shelfRevision === refreshedRevision.current) return;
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
    chapterChange?: ChapterChange,
  ): Promise<boolean> {
    if (!canTrackProgress || !detail || writeInProgress.current || loading) return false;
    read.current?.abort();
    writeInProgress.current = true;
    setWriting(true);
    setPendingCheck(chapterChange);
    setError(undefined);
    const signal = AbortSignal.timeout(20_000);
    try {
      const mine = await action(signal);
      if (!mine) throw new Error("Could not save your progress.");
      onChanged();
      if (!mounted.current) return true;
      const progress = withMine(detail.progress, mine);
      const edition = detail.edition?.id === mine.edition_id ? detail.edition : null;
      setDetail({ ...detail, progress, edition });
      if (!edition) {
        const loadedEdition = await fetchEdition(spaceId, bookId, mine.edition_id, signal);
        if (mounted.current) setDetail({ ...detail, progress, edition: loadedEdition });
      }
      return true;
    } catch (cause) {
      if (!mounted.current) return false;
      if (cause instanceof ApiError && cause.code === "stale_version") {
        setError("Progress changed elsewhere. Review the latest progress and try again.");
        onChanged();
        await load();
      } else {
        setError(cause instanceof ApiError ? cause.message : "Could not update your reading progress.");
      }
      return false;
    } finally {
      writeInProgress.current = false;
      if (mounted.current) {
        setPendingCheck(undefined);
        setWriting(false);
      }
    }
  }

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

  async function toggleChapter(chapterId: string, checked: boolean) {
    const edition = detail?.edition;
    if (!mine || !edition || edition.id !== mine.edition_id) return;
    await saveProgress((signal) =>
      api.PUT("/spaces/{spaceId}/books/{bookId}/editions/{editionId}/chapters/{chapterId}/check", {
        params: { path: { spaceId, bookId, editionId: edition.id, chapterId } },
        body: { checked, version: mine.version, edition_version: edition.version },
        signal,
      }).then(({ data }) => data), { id: chapterId, checked });
  }

  function setChapterPosition(
    mode: "current" | "finished" | "reset",
    chapterId?: string | null,
  ): Promise<boolean> {
    const edition = detail?.edition;
    if (!edition) return Promise.resolve(false);
    if (mode === "current" && !chapterId) return Promise.resolve(false);
    viewedEdition.current = edition.id;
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
          setDetail((prev) =>
            prev ? { ...prev, progress: withMine(prev.progress, switched) } : prev,
          );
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
    });
  }

  function setPageBookmark(chapterId: string, page: number | null): Promise<boolean> {
    const edition = detail?.edition;
    if (!mine || !edition || edition.id !== mine.edition_id) return Promise.resolve(false);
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

  function changed() {
    setEditor(undefined);
    onChanged();
    void load(true);
  }

  return (
    <>
      <BookDetailDialog
        open
        onClose={() => onClose()}
        book={detail?.book ?? null}
        progress={detail?.progress ?? null}
        edition={detail?.edition ?? null}
        membersById={membersById}
        currentUserId={userId}
        spaceId={spaceId}
        canTrackProgress={canTrackProgress}
        canAddBooks={canAddBooks}
        canEditBooks={canEditBooks}
        canDeleteBooks={canDeleteBooks}
        isLoading={loading}
        error={error}
        onRetry={() => void load()}
        onTrackProgress={trackEdition}
        onSelectEdition={browseEdition}
        onToggleChapter={toggleChapter}
        onSetPosition={setChapterPosition}
        onSetPageBookmark={setPageBookmark}
        onEditMetadata={() => setEditor("metadata")}
        onEditChapters={() => setEditor("chapters")}
        onEditionCreated={(edition) => {
          viewedEdition.current = edition.id;
          changed();
        }}
        onDeleted={() => {
          onChanged();
          onClose(true);
        }}
        optimisticCheck={pendingCheck}
        isTrackingPending={writing && !pendingCheck}
        progressBusy={writing || loading}
      />
      {canEditBooks && editor === "metadata" && detail && (
        <EditBookDialog
          open spaceId={spaceId} book={detail.book}
          onClose={() => setEditor(undefined)}
          onSaved={(book) => {
            setDetail({ ...detail, book });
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
          onSaved={changed}
        />
      )}
    </>
  );
}
