import { useCallback, useEffect, useRef, useState } from "react";
import { RotateCcw, Search, Trash2 } from "lucide-react";
import { ApiError, api } from "@/api/client";
import type { components } from "@/api/generated/schema";
import { BookCover, Button, EmptyState, ErrorBanner, LoadingState, cx, useToast } from "@/ui";

type Book = components["schemas"]["Book"];
type Candidate = components["schemas"]["Candidate"];
type Member = components["schemas"]["Member"];
type Restorable = Pick<components["schemas"]["Card"], "id" | "title" | "version">;
type DeletedCard = components["schemas"]["DeletedCard"];

export interface TrashPanelProps {
  spaceId: string;
  canDeleteBooks: boolean;
  hideHeading?: boolean;
  candidate?: Restorable;
  /** Resolves deleted_by attribution; omit to show deletion time only. */
  membersById?: Readonly<Record<string, Member>>;
  onRestored?: (book: Book) => void;
  onSelectExisting?: (bookId: string) => void;
  onTrashCountChange?: (count: number | null) => void;
  className?: string;
}

interface TrashSnapshot {
  revision: string;
  totalCount: number;
}

interface PendingEmptyConfirmation extends TrashSnapshot {
  query: string;
}

interface PendingRestoreConfirmation {
  book: Restorable;
  candidates: Candidate[];
  digest: string;
}

interface RestoreConflictState {
  book: Restorable;
  matchedBy: "ol_work_id" | "isbn13" | "ol_edition_id";
  candidates: Candidate[];
}

function formatDeletedAt(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function describeConflictField(field: RestoreConflictState["matchedBy"]): string {
  switch (field) {
    case "ol_work_id":
      return "Open Library work ID";
    case "isbn13":
      return "ISBN-13";
    case "ol_edition_id":
      return "Open Library edition ID";
  }
}

function attributionLine(
  book: DeletedCard,
  membersById: TrashPanelProps["membersById"],
): string {
  const when = formatDeletedAt(book.deleted_at);
  if (!membersById) return `Deleted ${when}`;
  const member = membersById[book.deleted_by];
  const who = member ? member.profile.display_name : "a former member";
  return `Deleted by ${who} on ${when}`;
}

export function TrashPanel({
  spaceId,
  canDeleteBooks,
  hideHeading = false,
  candidate,
  membersById,
  onRestored,
  onSelectExisting,
  onTrashCountChange,
  className,
}: TrashPanelProps) {
  const { showToast } = useToast();
  const [items, setItems] = useState<DeletedCard[]>([]);
  const [loading, setLoading] = useState(true);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [restoringId, setRestoringId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [failedCursor, setFailedCursor] = useState<string | null | undefined>(undefined);
  const [pendingConfirm, setPendingConfirm] = useState<PendingRestoreConfirmation | null>(null);
  const [conflict, setConflict] = useState<RestoreConflictState | null>(null);
  const [searchInput, setSearchInput] = useState("");
  const [query, setQuery] = useState("");
  const [totalCount, setTotalCount] = useState<number | null>(null);
  const [snapshot, setSnapshot] = useState<TrashSnapshot | null>(null);
  const [refreshingSnapshot, setRefreshingSnapshot] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<Restorable | null>(null);
  const [pendingEmpty, setPendingEmpty] = useState<PendingEmptyConfirmation | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [emptying, setEmptying] = useState(false);
  const [staleNotice, setStaleNotice] = useState<string | null>(null);
  const [hiddenFeaturedId, setHiddenFeaturedId] = useState<string | null>(null);
  const loadControllerRef = useRef<AbortController | null>(null);
  const snapshotControllerRef = useRef<AbortController | null>(null);
  const countCallbackRef = useRef(onTrashCountChange);
  const pendingEmptyRef = useRef(pendingEmpty);
  const cancelConfirmRef = useRef<HTMLButtonElement | null>(null);
  const confirmTriggerRef = useRef<HTMLElement | null>(null);
  countCallbackRef.current = onTrashCountChange;
  pendingEmptyRef.current = pendingEmpty;

  useEffect(() => {
    if (totalCount !== null) countCallbackRef.current?.(totalCount);
  }, [totalCount]);

  // Debounce server-side trash search (#48): q is bound to the page cursor.
  useEffect(() => {
    const handle = window.setTimeout(() => setQuery(searchInput.trim()), 250);
    return () => window.clearTimeout(handle);
  }, [searchInput]);

  // Scope every piece of panel state to the selected space.
  useEffect(() => {
    loadControllerRef.current?.abort();
    snapshotControllerRef.current?.abort();
    setItems([]);
    setNextCursor(null);
    setTotalCount(null);
    setSnapshot(null);
    setRefreshingSnapshot(false);
    setRestoringId(null);
    setDeletingId(null);
    setEmptying(false);
    setPendingDelete(null);
    setPendingEmpty(null);
    setPendingConfirm(null);
    setConflict(null);
    setStaleNotice(null);
    setHiddenFeaturedId(null);
    setSearchInput("");
    setQuery("");
    setError(null);
    setFailedCursor(undefined);
  }, [spaceId]);

  const applySnapshot = useCallback((next: TrashSnapshot | null) => {
    const openConfirmation = pendingEmptyRef.current;
    if (
      openConfirmation &&
      next &&
      (next.revision !== openConfirmation.revision ||
        next.totalCount !== openConfirmation.totalCount)
    ) {
      setPendingEmpty(null);
      setStaleNotice(
        "Trash changed since you loaded it. Review the current list, then confirm emptying again if it is still correct.",
      );
    }
    setSnapshot(next);
  }, []);

  const refreshSnapshot = useCallback(async () => {
    if (!canDeleteBooks) return;
    snapshotControllerRef.current?.abort();
    const controller = new AbortController();
    snapshotControllerRef.current = controller;
    setRefreshingSnapshot(true);
    try {
      const { data } = await api.GET("/spaces/{spaceId}/trash", {
        params: { path: { spaceId }, query: { limit: 1 } },
        signal: controller.signal,
      });
      if (controller.signal.aborted || !data) return;
      if (typeof data.total_count === "number") {
        setTotalCount(data.total_count);
      }
      if (
        typeof data.revision === "string" &&
        data.revision.length > 0 &&
        typeof data.total_count === "number"
      ) {
        applySnapshot({ revision: data.revision, totalCount: data.total_count });
      }
    } catch {
      if (!controller.signal.aborted) {
        setSnapshot(null);
      }
    } finally {
      if (snapshotControllerRef.current === controller) {
        setRefreshingSnapshot(false);
      }
    }
  }, [applySnapshot, canDeleteBooks, spaceId]);

  const loadTrash = useCallback(
    async (cursor?: string | null) => {
      if (!canDeleteBooks) return;
      loadControllerRef.current?.abort();
      snapshotControllerRef.current?.abort();
      const controller = new AbortController();
      loadControllerRef.current = controller;

      setRefreshingSnapshot(false);
      if (cursor) {
        setLoadingMore(true);
      } else {
        setLoading(true);
        setPendingDelete(null);
      }
      setError(null);
      setFailedCursor(undefined);
      try {
        const { data } = await api.GET("/spaces/{spaceId}/trash", {
          params: {
            path: { spaceId },
            query: {
              ...(cursor ? { cursor } : {}),
              ...(query ? { q: query } : {}),
            },
          },
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        if (!data) throw new Error("Could not load trash.");
        setItems((current) => (cursor ? [...current, ...data.items] : data.items));
        setNextCursor(data.next_cursor);
        if (typeof data.total_count === "number") {
          setTotalCount(data.total_count);
        } else if (!cursor && !data.next_cursor) {
          setTotalCount(data.items.length);
        } else if (!cursor) {
          setTotalCount(null);
        }
        if (
          typeof data.revision === "string" &&
          data.revision.length > 0 &&
          typeof data.total_count === "number"
        ) {
          applySnapshot({ revision: data.revision, totalCount: data.total_count });
        } else if (!cursor) {
          setSnapshot(null);
        }
      } catch (cause) {
        if (controller.signal.aborted) return;
        if (cause instanceof DOMException && cause.name === "AbortError") return;
        setFailedCursor(cursor ?? null);
        setError(cause instanceof ApiError ? cause.message : "Could not load trash.");
      } finally {
        if (loadControllerRef.current === controller) {
          setLoading(false);
          setLoadingMore(false);
        }
      }
    },
    [applySnapshot, spaceId, canDeleteBooks, query],
  );

  useEffect(() => {
    void loadTrash();
    return () => {
      loadControllerRef.current?.abort();
      snapshotControllerRef.current?.abort();
    };
  }, [loadTrash]);

  const confirmOpen = pendingEmpty !== null || pendingDelete !== null;
  useEffect(() => {
    if (!confirmOpen) return;
    cancelConfirmRef.current?.focus({ preventScroll: true });
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      setPendingEmpty(null);
      setPendingDelete(null);
      const trigger = confirmTriggerRef.current;
      requestAnimationFrame(() => {
        if (trigger?.isConnected) trigger.focus({ preventScroll: true });
      });
    }
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, [confirmOpen]);

  function closeConfirmation() {
    setPendingEmpty(null);
    setPendingDelete(null);
    const trigger = confirmTriggerRef.current;
    requestAnimationFrame(() => {
      if (trigger?.isConnected) trigger.focus({ preventScroll: true });
    });
  }

  async function handleRestore(book: Restorable, confirmDistinctDigest?: string) {
    if (restoringId || deletingId || emptying) return;
    setRestoringId(book.id);
    setError(null);
    setConflict(null);
    try {
      const { data } = await api.POST("/spaces/{spaceId}/books/{bookId}/restore", {
        params: { path: { spaceId, bookId: book.id } },
        body: {
          version: book.version,
          ...(confirmDistinctDigest
            ? { decision: { confirm_distinct: true, digest: confirmDistinctDigest } }
            : {}),
        },
      });
      if (!data) throw new Error("Could not restore book.");
      setPendingConfirm(null);
      setPendingDelete(null);
      setPendingEmpty(null);
      setSnapshot(null);
      setItems((current) => current.filter((item) => item.id !== book.id));
      setTotalCount((current) => (current === null ? current : Math.max(0, current - 1)));
      if (candidate?.id === book.id) setHiddenFeaturedId(book.id);
      onRestored?.(data);
      void refreshSnapshot();
    } catch (cause) {
      if (cause instanceof ApiError && cause.payload.code === "restore_conflict") {
        const details = cause.payload.details;
        setPendingConfirm(null);
        setConflict({
          book,
          matchedBy: details.matched_by,
          candidates: details.candidates,
        });
      } else if (cause instanceof ApiError && cause.payload.code === "possible_duplicate") {
        const details = cause.payload.details;
        setConflict(null);
        setPendingConfirm({
          book,
          candidates: details.candidates,
          digest: details.digest,
        });
      } else if (cause instanceof ApiError && cause.code === "stale_version") {
        setPendingEmpty(null);
        setPendingDelete(null);
        setStaleNotice(
          `“${book.title}” changed in trash since you loaded it. Review the updated list before trying again.`,
        );
        await loadTrash();
      } else {
        setError(cause instanceof ApiError ? cause.message : "Could not restore book.");
      }
    } finally {
      setRestoringId(null);
    }
  }

  async function handlePermanentDelete(book: Restorable) {
    if (deletingId || restoringId || emptying) return;
    setDeletingId(book.id);
    setError(null);
    setStaleNotice(null);
    try {
      await api.DELETE("/spaces/{spaceId}/trash/{bookId}", {
        params: { path: { spaceId, bookId: book.id }, query: { version: book.version } },
      });
      setPendingDelete(null);
      setPendingEmpty(null);
      setSnapshot(null);
      setItems((current) => current.filter((item) => item.id !== book.id));
      setTotalCount((current) => (current === null ? current : Math.max(0, current - 1)));
      if (candidate?.id === book.id) setHiddenFeaturedId(book.id);
      showToast(`Deleted "${book.title}" permanently`);
      void refreshSnapshot();
    } catch (cause) {
      setPendingDelete(null);
      if (cause instanceof ApiError && cause.code === "stale_version") {
        setPendingEmpty(null);
        setStaleNotice(
          `“${book.title}” changed in trash since you loaded it. Review the updated list before deleting anything permanently.`,
        );
        await loadTrash();
      } else {
        // The book stays in trash; the banner dismisses and the action can be retried.
        setError(cause instanceof ApiError ? cause.message : "Could not delete this book permanently.");
      }
    } finally {
      setDeletingId(null);
    }
  }

  async function handleEmptyTrash(confirmed: PendingEmptyConfirmation) {
    if (emptying || deletingId || restoringId) return;
    setEmptying(true);
    setError(null);
    setStaleNotice(null);
    try {
      await api.DELETE("/spaces/{spaceId}/trash", {
        params: { path: { spaceId }, query: { revision: confirmed.revision } },
      });
      setPendingEmpty(null);
      setPendingDelete(null);
      setPendingConfirm(null);
      setConflict(null);
      setSnapshot(null);
      setItems([]);
      setNextCursor(null);
      setTotalCount(0);
      if (candidate) setHiddenFeaturedId(candidate.id);
      showToast("Trash emptied");
    } catch (cause) {
      setPendingEmpty(null);
      if (cause instanceof ApiError && cause.code === "stale_version") {
        setStaleNotice(
          "Trash changed since you loaded it. Review the current list, then confirm emptying again if it is still correct.",
        );
        await loadTrash();
      } else {
        setError(cause instanceof ApiError ? cause.message : "Could not empty trash.");
      }
    } finally {
      setEmptying(false);
    }
  }

  const featuredSource =
    candidate && candidate.id !== hiddenFeaturedId
      ? (items.find((book) => book.id === candidate.id) ?? candidate)
      : undefined;
  const featured = featuredSource;
  const remaining = featured ? items.filter((book) => book.id !== featured.id) : items;
  const busy = restoringId !== null || deletingId !== null || emptying;
  const hasTrashItems = totalCount !== null ? totalCount > 0 : items.length > 0;
  const canEmpty = !busy && !loading && hasTrashItems && snapshot !== null;
  const emptySnapshotMissing =
    !busy && !loading && !refreshingSnapshot && hasTrashItems && snapshot === null;
  const emptyTotalLabel = pendingEmpty
    ? `${pendingEmpty.totalCount} ${pendingEmpty.totalCount === 1 ? "book" : "books"}`
    : "every deleted book";

  if (!canDeleteBooks) {
    return (
      <section aria-label="Trash" className={cx("space-y-4", className)}>
        {!hideHeading ? <h2 className="font-serif text-xl font-semibold text-ink">Trash</h2> : null}
        <p className="rounded-lg border border-dashed border-line px-4 py-6 text-sm text-muted">
          Only editors, owners, or members with delete permission can view and restore deleted books.
        </p>
      </section>
    );
  }

  return (
    <section aria-label="Trash" className={cx("space-y-5", className)}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          {!hideHeading ? <h2 className="font-serif text-xl font-semibold text-ink">Trash</h2> : null}
          <p className={cx("text-sm text-muted", !hideHeading && "mt-0.5")}>
            Deleted books stay here with their editions and reading history. Restoring never merges books automatically.
            {totalCount !== null
              ? ` ${totalCount} ${totalCount === 1 ? "book" : "books"} in trash.`
              : ""}
          </p>
        </div>
        {canEmpty || pendingEmpty || (refreshingSnapshot && hasTrashItems) ? (
          <Button
            variant="danger"
            size="sm"
            disabled={busy || snapshot === null}
            onClick={(event) => {
              if (!snapshot) return;
              confirmTriggerRef.current = event.currentTarget;
              setPendingDelete(null);
              setStaleNotice(null);
              setPendingEmpty({
                revision: snapshot.revision,
                totalCount: snapshot.totalCount,
                query: searchInput.trim() || query,
              });
            }}
          >
            Empty trash
          </Button>
        ) : emptySnapshotMissing ? (
          <Button
            variant="secondary"
            size="sm"
            onClick={() => void loadTrash()}
          >
            Reload to empty trash
          </Button>
        ) : null}
      </div>

      <label className="flex h-10 w-full items-center gap-2 rounded-lg border border-line bg-canvas px-3 text-muted sm:max-w-sm">
        <Search size={15} className="shrink-0" aria-hidden="true" />
        <span className="sr-only">Search trash</span>
        <input
          type="search"
          aria-label="Search trash"
          placeholder="Search deleted books..."
          className="h-full min-w-0 flex-1 bg-transparent text-sm text-ink placeholder:text-muted/80 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-transparent forced-colors:focus-visible:outline-[Highlight]"
          value={searchInput}
          onChange={(event) => {
            setSearchInput(event.target.value);
            setPendingEmpty(null);
            setPendingDelete(null);
          }}
        />
      </label>

      {error ? (
        <ErrorBanner
          message={error}
          onRetry={failedCursor !== undefined ? () => void loadTrash(failedCursor) : undefined}
          onDismiss={() => {
            setError(null);
            setFailedCursor(undefined);
          }}
        />
      ) : null}

      {staleNotice ? (
        <div role="alert" className="space-y-2 rounded-xl border border-warning-border bg-warning-soft p-4">
          <p className="text-sm font-semibold text-ink">Trash changed — review needed</p>
          <p className="text-sm text-ink/90">{staleNotice}</p>
          <Button size="sm" variant="ghost" onClick={() => setStaleNotice(null)}>
            Dismiss
          </Button>
        </div>
      ) : null}

      {pendingEmpty ? (
        <div
          role="alertdialog"
          aria-label="Empty trash permanently?"
          className="space-y-3 rounded-xl border border-accent/40 bg-accent/10 p-4"
        >
          <p className="text-sm font-semibold text-ink">Empty trash permanently?</p>
          <p className="text-sm text-ink/90">
            This permanently deletes all {emptyTotalLabel} in this space&apos;s trash
            {pendingEmpty.query ? ` — including books that do not match “${pendingEmpty.query}”` : ""}, hidden by the current
            search or not yet loaded. This cannot be undone and emptied books cannot be restored.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="danger"
              disabled={busy}
              onClick={() => void handleEmptyTrash(pendingEmpty)}
            >
              {emptying ? "Emptying trash..." : "Empty trash permanently"}
            </Button>
            <Button
              ref={cancelConfirmRef}
              size="sm"
              variant="secondary"
              disabled={busy}
              onClick={closeConfirmation}
            >
              Cancel
            </Button>
          </div>
        </div>
      ) : null}

      {pendingDelete ? (
        <div
          role="alertdialog"
          aria-label={`Delete ${pendingDelete.title} permanently?`}
          className="space-y-3 rounded-xl border border-accent/40 bg-accent/10 p-4"
        >
          <p className="text-sm font-semibold text-ink">
            Delete &ldquo;<bdi>{pendingDelete.title}</bdi>&rdquo; permanently?
          </p>
          <p className="text-sm text-ink/90">
            This permanently deletes only this book, with its editions and reading history. It
            cannot be restored or undone.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="danger"
              disabled={busy}
              onClick={() => void handlePermanentDelete(pendingDelete)}
            >
              {deletingId === pendingDelete.id ? "Deleting permanently..." : "Delete permanently"}
            </Button>
            <Button
              ref={cancelConfirmRef}
              size="sm"
              variant="secondary"
              disabled={busy}
              onClick={closeConfirmation}
            >
              Cancel
            </Button>
          </div>
        </div>
      ) : null}

      {featured ? (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line p-4">
          <div className="min-w-0">
            <bdi className="block truncate">{featured.title}</bdi>
            {"deleted_at" in featured ? (
              <p className="mt-0.5 text-xs text-muted">
                {attributionLine(featured as DeletedCard, membersById)}
              </p>
            ) : null}
          </div>
          <div className="flex flex-wrap gap-2">
            <Button disabled={busy} onClick={() => void handleRestore(featured)}>
              {restoringId === featured.id ? "Restoring..." : "Restore deleted book"}
            </Button>
            <Button
              variant="ghost"
              disabled={busy}
              className="text-danger-text hover:bg-danger-soft"
              aria-label={`Delete ${featured.title} permanently`}
              onClick={(event) => {
                confirmTriggerRef.current = event.currentTarget;
                setPendingEmpty(null);
                setPendingDelete(featured);
              }}
            >
              Delete permanently
            </Button>
          </div>
        </div>
      ) : null}

      {conflict ? (
        <div
          role="alert"
          className="space-y-3 rounded-xl border border-accent/40 bg-accent/10 p-4"
        >
          <p className="text-sm font-semibold text-ink">
            Cannot restore &ldquo;{conflict.book.title}&rdquo; — conflicts with an active book
          </p>
          <p className="text-sm text-ink/90">
            Another book on the shelf already uses the same {describeConflictField(conflict.matchedBy)}.
            This book remains safely in trash.
          </p>
          {conflict.candidates.length > 0 ? (
            <ul className="space-y-1.5 text-sm">
              {conflict.candidates.map((candidate) => (
                <li
                  key={candidate.book.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line bg-surface px-3 py-2"
                >
                  <span className="min-w-0 truncate">
                    <strong>{candidate.book.title}</strong> by {candidate.book.author}
                  </span>
                  {onSelectExisting ? (
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => onSelectExisting(candidate.book.id)}
                    >
                      Open active book
                    </Button>
                  ) : null}
                </li>
              ))}
            </ul>
          ) : null}
          <Button size="sm" variant="ghost" onClick={() => setConflict(null)}>
            Dismiss
          </Button>
        </div>
      ) : null}

      {pendingConfirm ? (
        <div
          role="region"
          aria-label="Confirm restore as distinct book"
          className="space-y-3 rounded-xl border border-warning-border bg-warning-soft p-4"
        >
          <p className="text-sm font-semibold text-ink">
            Possible duplicate on the shelf
          </p>
          <p className="text-sm text-ink/90">
            An active book with the same title and author as &ldquo;{pendingConfirm.book.title}&rdquo;
            already exists. Restore anyway as a distinct book?
          </p>
          {pendingConfirm.candidates.length > 0 ? (
            <ul className="space-y-1.5 text-sm">
              {pendingConfirm.candidates.map((candidate) => (
                <li
                  key={candidate.book.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line bg-surface px-3 py-2"
                >
                  <span className="min-w-0 truncate">
                    <strong>{candidate.book.title}</strong> by {candidate.book.author}
                  </span>
                  {onSelectExisting ? (
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => onSelectExisting(candidate.book.id)}
                    >
                      View existing
                    </Button>
                  ) : null}
                </li>
              ))}
            </ul>
          ) : null}
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="primary"
              disabled={restoringId === pendingConfirm.book.id}
              onClick={() => void handleRestore(pendingConfirm.book, pendingConfirm.digest)}
            >
              {restoringId === pendingConfirm.book.id ? "Restoring..." : "Restore as distinct book"}
            </Button>
            <Button
              size="sm"
              variant="secondary"
              disabled={restoringId === pendingConfirm.book.id}
              onClick={() => setPendingConfirm(null)}
            >
              Cancel
            </Button>
          </div>
        </div>
      ) : null}

      {loading ? (
        <LoadingState label="Loading trash..." />
      ) : remaining.length === 0 && !featured && !nextCursor ? (
        query && (totalCount === null || totalCount > 0) ? (
          <EmptyState
            icon={<Trash2 className="h-7 w-7" />}
            title="No deleted books match your search"
            description={`No deleted books match “${query}”.${totalCount !== null && totalCount > 0 ? ` ${totalCount} ${totalCount === 1 ? "book is" : "books are"} still in trash.` : ""}`}
            action={
              <Button
                size="sm"
                variant="secondary"
                onClick={() => {
                  setSearchInput("");
                  setQuery("");
                }}
              >
                Clear search
              </Button>
            }
          />
        ) : (
          <EmptyState
            icon={<Trash2 className="h-7 w-7" />}
            title="Trash is empty"
            description="Books moved to trash will appear here."
          />
        )
      ) : (
        <div className="space-y-4">
          <ul className="space-y-3">
            {remaining.map((book) => {
              const isRestoring = restoringId === book.id;
              const isDeleting = deletingId === book.id;
              return (
                <li
                  key={book.id}
                  className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-line bg-surface p-4"
                >
                  <div className="flex min-w-0 items-center gap-3">
                    <BookCover id={book.id} title={book.title} cover={book.cover} size="sm" />
                    <div className="min-w-0">
                      <p dir="auto" className="truncate font-serif text-base font-semibold text-ink">
                        {book.title}
                      </p>
                      <p dir="auto" className="truncate text-sm text-muted">
                        {book.author}
                      </p>
                      <p className="mt-0.5 text-xs text-muted">
                        {attributionLine(book, membersById)}
                      </p>
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={busy}
                      onClick={() => void handleRestore(book)}
                      aria-label={`Restore ${book.title}`}
                    >
                      <RotateCcw className="h-4 w-4" aria-hidden="true" />
                      <span>{isRestoring ? "Restoring..." : "Restore"}</span>
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={busy}
                      className="text-danger-text hover:bg-danger-soft"
                      aria-label={`Delete ${book.title} permanently`}
                      onClick={(event) => {
                        confirmTriggerRef.current = event.currentTarget;
                        setPendingEmpty(null);
                        setPendingDelete(book);
                      }}
                    >
                      <Trash2 className="h-4 w-4" aria-hidden="true" />
                      <span>{isDeleting ? "Deleting..." : "Delete permanently"}</span>
                    </Button>
                  </div>
                </li>
              );
            })}
          </ul>

          {nextCursor ? (
            <div className="flex justify-center">
              <Button
                variant="secondary"
                size="sm"
                disabled={loadingMore}
                onClick={() => void loadTrash(nextCursor)}
              >
                {loadingMore ? "Loading more..." : "Load more deleted books"}
              </Button>
            </div>
          ) : null}
        </div>
      )}
    </section>
  );
}
