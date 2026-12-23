import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, api } from "@/api/client";
import type { components } from "@/api/generated/schema";
import { BookDetailDialog } from "./BookDetailDialog";

type Book = components["schemas"]["Book"];
type Edition = components["schemas"]["Edition"];
type Member = components["schemas"]["Member"];
type Mine = components["schemas"]["Mine"];
type Progress = components["schemas"]["Progress"];
type Detail = { book: Book; progress: Progress; edition: Edition | null };
type ChapterChange = { id: string; checked: boolean };

interface SelectedBookProps {
  bookId: string;
  spaceId: string;
  userId: string;
  membersById: Readonly<Record<string, Member>>;
  canTrackProgress: boolean;
  onClose: () => void;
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
  const { user_id, edition_id, done, total, percent } = mine;
  const reader = { user_id, edition_id, done, total, percent };
  const hasReader = progress.readers.some((item) => item.user_id === user_id);
  return {
    mine,
    readers: hasReader
      ? progress.readers.map((item) => item.user_id === user_id ? reader : item)
      : [...progress.readers, reader],
  };
}

export function SelectedBook({
  bookId, spaceId, userId, membersById, canTrackProgress, onClose, onChanged,
}: SelectedBookProps) {
  const [detail, setDetail] = useState<Detail>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string>();
  const [writing, setWriting] = useState(false);
  const [pendingCheck, setPendingCheck] = useState<ChapterChange>();
  const read = useRef<AbortController>(null);
  const writeInProgress = useRef(false);
  const mounted = useRef(false);

  const load = useCallback(async () => {
    read.current?.abort();
    const controller = new AbortController();
    read.current = controller;
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]);
    const params = { path: { spaceId, bookId } };
    setLoading(true);
    try {
      const [{ data: book }, { data: progress }] = await Promise.all([
        api.GET("/spaces/{spaceId}/books/{bookId}", { params, signal }),
        api.GET("/spaces/{spaceId}/books/{bookId}/progress", { params, signal }),
      ]);
      if (!book || !progress) throw new Error("Could not load the book and its progress.");
      const editionId = progress.mine?.edition_id ?? book.editions[0]?.id;
      const edition = editionId ? await fetchEdition(spaceId, bookId, editionId, signal) : null;
      if (!controller.signal.aborted) setDetail({ book, progress, edition });
    } catch (cause) {
      if (!controller.signal.aborted) {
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

  async function saveProgress(
    action: (signal: AbortSignal) => Promise<Mine | undefined>,
    chapterChange?: ChapterChange,
  ) {
    if (!canTrackProgress || !detail || writeInProgress.current || loading) return;
    writeInProgress.current = true;
    setWriting(true);
    setPendingCheck(chapterChange);
    setError(undefined);
    const signal = AbortSignal.timeout(20_000);
    try {
      const mine = await action(signal);
      if (!mine) throw new Error("Could not save your progress.");
      onChanged();
      if (!mounted.current) return;
      const progress = withMine(detail.progress, mine);
      const edition = detail.edition?.id === mine.edition_id ? detail.edition : null;
      setDetail({ ...detail, progress, edition });
      if (!edition) {
        const loadedEdition = await fetchEdition(spaceId, bookId, mine.edition_id, signal);
        if (mounted.current) setDetail({ ...detail, progress, edition: loadedEdition });
      }
    } catch (cause) {
      if (!mounted.current) return;
      if (cause instanceof ApiError && cause.code === "stale_version") {
        setError("Progress changed elsewhere. Review the latest progress and try again.");
        onChanged();
        await load();
      } else {
        setError(cause instanceof ApiError ? cause.message : "Could not update your reading progress.");
      }
    } finally {
      writeInProgress.current = false;
      if (mounted.current) {
        setPendingCheck(undefined);
        setWriting(false);
      }
    }
  }

  const mine = detail?.progress.mine;
  function selectEdition(editionId: string) {
    return saveProgress((signal) =>
      api.PUT("/spaces/{spaceId}/books/{bookId}/progress/me", {
        params: { path: { spaceId, bookId } },
        body: { edition_id: editionId, version: mine?.version ?? "0" },
        signal,
      }).then(({ data }) => data));
  }

  function toggleChapter(chapterId: string, checked: boolean) {
    const edition = detail?.edition;
    if (!mine || !edition || edition.id !== mine.edition_id) return;
    return saveProgress((signal) =>
      api.PUT("/spaces/{spaceId}/books/{bookId}/editions/{editionId}/chapters/{chapterId}/check", {
        params: { path: { spaceId, bookId, editionId: edition.id, chapterId } },
        body: { checked, version: mine.version, edition_version: edition.version },
        signal,
      }).then(({ data }) => data), { id: chapterId, checked });
  }

  return (
    <BookDetailDialog
      open
      onClose={onClose}
      book={detail?.book ?? null}
      progress={detail?.progress ?? null}
      edition={detail?.edition ?? null}
      membersById={membersById}
      currentUserId={userId}
      canTrackProgress={canTrackProgress}
      isLoading={loading}
      error={error}
      onRetry={() => {
        setError(undefined);
        void load();
      }}
      onTrackProgress={selectEdition}
      onSelectEdition={selectEdition}
      onToggleChapter={toggleChapter}
      optimisticCheck={pendingCheck}
      isTrackingPending={writing && !pendingCheck}
      progressBusy={writing || loading}
    />
  );
}
