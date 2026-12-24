import { useCallback, useEffect, useRef, useState } from "react";
import { RotateCcw, Trash2 } from "lucide-react";
import { ApiError, api } from "@/api/client";
import type { components } from "@/api/generated/schema";
import { BookCover, Button, EmptyState, ErrorBanner, LoadingState, cx } from "@/ui";

type Book = components["schemas"]["Book"];
type Candidate = components["schemas"]["Candidate"];
type Restorable = Pick<components["schemas"]["Card"], "id" | "title" | "version">;
type DeletedCard = components["schemas"]["DeletedCard"];

export interface TrashPanelProps {
  spaceId: string;
  canDeleteBooks: boolean;
  hideHeading?: boolean;
  candidate?: Restorable;
  onRestored?: (book: Book) => void;
  onSelectExisting?: (bookId: string) => void;
  className?: string;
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

export function TrashPanel({
  spaceId,
  canDeleteBooks,
  hideHeading = false,
  candidate,
  onRestored,
  onSelectExisting,
  className,
}: TrashPanelProps) {
  const [items, setItems] = useState<DeletedCard[]>([]);
  const [loading, setLoading] = useState(true);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [restoringId, setRestoringId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [failedCursor, setFailedCursor] = useState<string | null | undefined>(undefined);
  const [pendingConfirm, setPendingConfirm] = useState<PendingRestoreConfirmation | null>(null);
  const [conflict, setConflict] = useState<RestoreConflictState | null>(null);
  const loadControllerRef = useRef<AbortController | null>(null);

  const loadTrash = useCallback(async (cursor?: string | null) => {
    if (!canDeleteBooks) return;
    loadControllerRef.current?.abort();
    const controller = new AbortController();
    loadControllerRef.current = controller;

    if (cursor) setLoadingMore(true);
    else setLoading(true);
    setError(null);
    setFailedCursor(undefined);
    try {
      const { data } = await api.GET("/spaces/{spaceId}/trash", {
        params: {
          path: { spaceId },
          query: cursor ? { cursor } : undefined,
        },
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      if (!data) throw new Error("Could not load trash.");
      setItems((current) => (cursor ? [...current, ...data.items] : data.items));
      setNextCursor(data.next_cursor);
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
  }, [spaceId, canDeleteBooks]);

  useEffect(() => {
    void loadTrash();
    return () => {
      loadControllerRef.current?.abort();
    };
  }, [loadTrash]);

  async function handleRestore(book: Restorable, confirmDistinctDigest?: string) {
    if (restoringId) return;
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
      setItems((current) => current.filter((item) => item.id !== book.id));
      onRestored?.(data);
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
        setError("This deleted book changed elsewhere. Reloading trash.");
        await loadTrash();
      } else {
        setError(cause instanceof ApiError ? cause.message : "Could not restore book.");
      }
    } finally {
      setRestoringId(null);
    }
  }

  const featured = candidate && (items.find((book) => book.id === candidate.id) ?? candidate);
  const remaining = featured ? items.filter((book) => book.id !== featured.id) : items;

  if (!canDeleteBooks) {
    return (
      <section aria-label="Trash" className={cx("space-y-4", className)}>
        {!hideHeading ? <h2 className="font-serif text-xl font-semibold text-ink">Trash</h2> : null}
        <p className="rounded-lg border border-dashed border-line px-4 py-6 text-sm text-muted">
          Only members with delete permission can view and restore deleted books.
        </p>
      </section>
    );
  }

  return (
    <section aria-label="Trash" className={cx("space-y-5", className)}>
      <div>
        {!hideHeading ? <h2 className="font-serif text-xl font-semibold text-ink">Trash</h2> : null}
        <p className={cx("text-sm text-muted", !hideHeading && "mt-0.5")}>
          Deleted books stay here with their editions and reading history. Restoring never merges books automatically.
        </p>
      </div>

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

      {featured && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line p-4">
          <bdi>{featured.title}</bdi>
          <Button disabled={restoringId !== null} onClick={() => void handleRestore(featured)}>
            {restoringId === featured.id ? "Restoring..." : "Restore deleted book"}
          </Button>
        </div>
      )}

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
          className="space-y-3 rounded-xl border border-[#7c5c2f]/40 bg-[#7c5c2f]/10 p-4"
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
        <EmptyState
          icon={<Trash2 className="h-7 w-7" />}
          title="Trash is empty"
          description="Books moved to trash will appear here."
        />
      ) : (
        <div className="space-y-4">
          <ul className="space-y-3">
            {remaining.map((book) => {
              const isRestoring = restoringId === book.id;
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
                        Deleted {formatDeletedAt(book.deleted_at)}
                      </p>
                    </div>
                  </div>
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={restoringId !== null}
                    onClick={() => void handleRestore(book)}
                    aria-label={`Restore ${book.title}`}
                  >
                    <RotateCcw className="h-4 w-4" aria-hidden="true" />
                    <span>{isRestoring ? "Restoring..." : "Restore"}</span>
                  </Button>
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
