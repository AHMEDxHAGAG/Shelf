import { useEffect, useId, useMemo, useState, type FormEvent } from "react";
import { ListOrdered, Pencil, Plus, Trash2 } from "lucide-react";
import { ApiError, api } from "@/api/client";
import type { components } from "@/api/generated/schema";
import {
  ChapterEditor,
  MAX_CHAPTER_TITLE_LENGTH,
  createChapterRow,
  rowsToChapterInputs,
  type ChapterEditorRow,
} from "@/features/chapters";
import { Avatar, BookCover, Button, Dialog, ErrorBanner, LoadingState, cx } from "@/ui";

type Book = components["schemas"]["Book"];
type Edition = components["schemas"]["Edition"];
type EditionDraft = components["schemas"]["EditionDraft"];
type Member = components["schemas"]["Member"];
type Progress = components["schemas"]["Progress"];

export interface BookDetailDialogProps {
  open: boolean;
  onClose: () => void;
  book: Book | null;
  progress: Progress | null;
  edition: Edition | null;
  membersById: Readonly<Record<string, Member>>;
  currentUserId: string | null;
  canTrackProgress: boolean;
  spaceId?: string;
  canAddBooks?: boolean;
  canEditBooks?: boolean;
  canDeleteBooks?: boolean;
  isLoading?: boolean;
  error?: string | null;
  onRetry?: () => void;
  onTrackProgress?: (editionId: string) => Promise<void> | void;
  onToggleChapter?: (chapterId: string, checked: boolean) => Promise<void> | void;
  onSelectEdition?: (editionId: string) => Promise<void> | void;
  onEditMetadata?: () => void;
  onEditChapters?: () => void;
  onEditionCreated?: (edition: Edition) => void;
  onDeleted?: (bookId: string) => void;
  pendingChapterIds?: ReadonlySet<string> | readonly string[];
  isTrackingPending?: boolean;
  progressBusy?: boolean;
  optimisticCheck?: { id: string; checked: boolean };
}

function formatPercent(done: number, total: number, percent: number | null): string {
  if (total === 0 || percent === null) return "No chapters yet";
  return `${done}/${total} · ${percent}%`;
}

function ProgressBar({ percent, label }: { percent: number; label: string }) {
  const clamped = Math.max(0, Math.min(100, percent));
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuenow={clamped}
      aria-valuemin={0}
      aria-valuemax={100}
      className="h-1.5 w-full overflow-hidden rounded-full bg-line/60"
    >
      <div
        className="h-full rounded-full bg-accent transition-[width] duration-200 reduce-motion"
        style={{ width: `${clamped}%` }}
      />
    </div>
  );
}

interface AddEditionModalProps {
  open: boolean;
  onClose: () => void;
  spaceId: string;
  bookId: string;
  onCreated: (edition: Edition) => void;
}

function AddEditionModal({ open, onClose, spaceId, bookId, onCreated }: AddEditionModalProps) {
  const [label, setLabel] = useState("");
  const [isbn13, setIsbn13] = useState("");
  const [olEditionId, setOlEditionId] = useState("");
  const [pages, setPages] = useState("");
  const [rows, setRows] = useState<ChapterEditorRow[]>(() => [createChapterRow()]);
  const [tocSource, setTocSource] = useState<EditionDraft["toc_source"]>("manual");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const labelId = useId();
  const isbnId = useId();
  const olEdId = useId();
  const pagesId = useId();

  useEffect(() => {
    if (!open) return;
    setLabel("");
    setIsbn13("");
    setOlEditionId("");
    setPages("");
    setRows([createChapterRow()]);
    setTocSource("manual");
    setSaving(false);
    setError(null);
  }, [open]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;

    const trimmedLabel = label.trim();
    if (!trimmedLabel) {
      setError("Edition label is required.");
      return;
    }

    let parsedPages: number | null = null;
    const trimmedPages = pages.trim();
    if (trimmedPages) {
      const numeric = Number(trimmedPages);
      if (!Number.isInteger(numeric) || numeric < 1 || numeric > 100_000) {
        setError("Pages must be a whole number between 1 and 100,000.");
        return;
      }
      parsedPages = numeric;
    }

    const chapters = rowsToChapterInputs(rows).map((ch) => ({ title: ch.title }));
    if (chapters.some((ch) => Array.from(ch.title).length > MAX_CHAPTER_TITLE_LENGTH)) {
      setError(`Each chapter title must be ${MAX_CHAPTER_TITLE_LENGTH} characters or fewer.`);
      return;
    }

    setSaving(true);
    setError(null);
    try {
      const { data } = await api.POST("/spaces/{spaceId}/books/{bookId}/editions", {
        params: { path: { spaceId, bookId } },
        body: {
          label: trimmedLabel,
          isbn13: isbn13.trim() || null,
          ol_edition_id: olEditionId.trim() || null,
          pages: parsedPages,
          toc_source: tocSource,
          chapters,
        },
      });
      if (!data) throw new Error("Could not create edition.");
      onCreated(data);
    } catch (cause) {
      if (cause instanceof ApiError && cause.code === "duplicate_book") {
        setError("Another book or edition on this shelf already uses that ISBN or edition ID.");
      } else if (cause instanceof ApiError && cause.code === "identity_conflict") {
        setError("Those edition identifiers conflict with another book.");
      } else {
        setError(cause instanceof ApiError ? cause.message : "Could not add edition.");
      }
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Add edition"
      description="Attach another edition with its own optional ISBN, page count, and chapters."
      size="lg"
      dismissible={!saving}
    >
      <form onSubmit={(event) => void handleSubmit(event)} noValidate className="space-y-4">
        {error ? <ErrorBanner message={error} onDismiss={() => setError(null)} /> : null}

        <div className="grid gap-4 sm:grid-cols-[1fr_9rem]">
          <div>
            <label htmlFor={labelId} className="block text-sm font-medium text-ink">
              Edition label <span className="text-accent">*</span>
            </label>
            <input
              id={labelId}
              type="text"
              required
              value={label}
              onChange={(event) => setLabel(event.target.value)}
              placeholder="e.g. Hardcover, Audiobook"
              className="mt-1.5 min-h-11 w-full rounded-lg border border-line bg-canvas/50 px-3.5 py-2 text-base text-ink placeholder:text-muted/70 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent"
            />
          </div>

          <div>
            <label htmlFor={pagesId} className="block text-sm font-medium text-ink">
              Pages <span className="font-normal text-muted">(optional)</span>
            </label>
            <input
              id={pagesId}
              type="number"
              inputMode="numeric"
              min={1}
              max={100_000}
              step={1}
              value={pages}
              onChange={(event) => setPages(event.target.value)}
              className="mt-1.5 min-h-11 w-full rounded-lg border border-line bg-canvas/50 px-3.5 py-2 text-base text-ink focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent"
            />
          </div>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label htmlFor={isbnId} className="block text-sm font-medium text-ink">
              ISBN-10 or ISBN-13 <span className="font-normal text-muted">(optional)</span>
            </label>
            <input
              id={isbnId}
              type="text"
              value={isbn13}
              onChange={(event) => setIsbn13(event.target.value)}
              className="mt-1.5 min-h-11 w-full rounded-lg border border-line bg-canvas/50 px-3.5 py-2 text-sm text-ink focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent"
            />
          </div>

          <div>
            <label htmlFor={olEdId} className="block text-sm font-medium text-ink">
              Open Library edition ID <span className="font-normal text-muted">(optional)</span>
            </label>
            <input
              id={olEdId}
              type="text"
              value={olEditionId}
              onChange={(event) => setOlEditionId(event.target.value)}
              className="mt-1.5 min-h-11 w-full rounded-lg border border-line bg-canvas/50 px-3.5 py-2 text-sm text-ink focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent"
            />
          </div>
        </div>

        <ChapterEditor
          rows={rows}
          tocSource={tocSource}
          disabled={saving}
          onChange={(nextRows, nextSource) => {
            setRows(nextRows);
            setTocSource(nextSource);
          }}
          className="border-t border-line/80 pt-4"
        />

        <div className="flex flex-col-reverse gap-2 border-t border-line/80 pt-4 sm:flex-row sm:justify-end">
          <Button variant="secondary" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" disabled={saving}>
            {saving ? "Adding edition..." : "Add edition"}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

export function BookDetailDialog({
  open,
  onClose,
  book,
  progress,
  edition,
  membersById,
  currentUserId,
  canTrackProgress,
  spaceId,
  canAddBooks = false,
  canEditBooks = false,
  canDeleteBooks = false,
  isLoading = false,
  error = null,
  onRetry,
  onTrackProgress,
  onToggleChapter,
  onSelectEdition,
  onEditMetadata,
  onEditChapters,
  onEditionCreated,
  onDeleted,
  pendingChapterIds,
  isTrackingPending = false,
  progressBusy = false,
  optimisticCheck,
}: BookDetailDialogProps) {
  const editionSelectId = useId();
  const friendsHeadingId = useId();
  const progressHeadingId = useId();
  const [addEditionOpen, setAddEditionOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [deleteConfirm, setDeleteConfirm] = useState<{
    affectedCount: number;
    digest: string;
  } | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);

  const firstEditionId = book?.editions[0]?.id ?? "";
  const mine = progress?.mine ?? null;

  useEffect(() => {
    if (!open) {
      setAddEditionOpen(false);
      setDeleteOpen(false);
      setDeleteConfirm(null);
      setDeleteError(null);
      setDeleting(false);
    }
  }, [open]);

  const editionLabelsById = useMemo(() => {
    const map = new Map<string, string>();
    for (const item of book?.editions ?? []) {
      map.set(item.id, item.label);
    }
    return map;
  }, [book?.editions]);

  const pendingSet = useMemo(() => {
    if (!pendingChapterIds) return new Set<string>();
    return pendingChapterIds instanceof Set
      ? pendingChapterIds
      : new Set(pendingChapterIds);
  }, [pendingChapterIds]);

  const checkedSet = useMemo(() => new Set(mine?.checked_chapter_ids ?? []), [mine?.checked_chapter_ids]);

  const sortedChapters = useMemo(() => {
    if (!edition) return [];
    return [...edition.chapters].sort((a, b) => a.position - b.position);
  }, [edition]);

  const readers = progress?.readers ?? book?.readers ?? [];
  const trackTargetEditionId = edition?.id ?? firstEditionId;
  const trackingViewedEdition = mine?.edition_id === trackTargetEditionId;
  const showManagementActions =
    Boolean(book) &&
    (Boolean(spaceId && (canAddBooks || canEditBooks)) ||
      (canEditBooks && (Boolean(onEditMetadata) || Boolean(onEditChapters))) ||
      (Boolean(spaceId) && canDeleteBooks));

  async function handleDelete(confirmationDigest?: string) {
    if (!book || !spaceId || deleting) return;
    setDeleting(true);
    setDeleteError(null);
    try {
      await api.POST("/spaces/{spaceId}/books/{bookId}/delete", {
        params: { path: { spaceId, bookId: book.id } },
        body: {
          version: book.version,
          ...(confirmationDigest ? { confirmation: confirmationDigest } : {}),
        },
      });
      setDeleteConfirm(null);
      setDeleteOpen(false);
      onDeleted?.(book.id);
    } catch (cause) {
      if (
        cause instanceof ApiError &&
        cause.payload.code === "confirmation_required"
      ) {
        setDeleteConfirm({
          affectedCount: cause.payload.details.affected_count,
          digest: cause.payload.details.digest,
        });
      } else if (cause instanceof ApiError && cause.code === "stale_version") {
        setDeleteError("This book changed elsewhere. Reload and try again.");
      } else {
        setDeleteError(cause instanceof ApiError ? cause.message : "Could not delete book.");
      }
    } finally {
      setDeleting(false);
    }
  }

  return (
    <>
      <Dialog
        open={open}
        onClose={onClose}
        title={book ? book.title : "Book details"}
        description={book ? book.author : undefined}
        size="lg"
      >
        {error ? (
          <ErrorBanner message={error} onRetry={progressBusy ? undefined : onRetry} className="mb-5" />
        ) : null}

        {deleteError ? (
          <ErrorBanner
            message={deleteError}
            onDismiss={() => setDeleteError(null)}
            className="mb-5"
          />
        ) : null}

        {isLoading && !book ? (
          <LoadingState label="Loading book details..." />
        ) : !book ? (
          <p className="py-6 text-center text-sm text-muted">Book details are unavailable.</p>
        ) : (
          <div className="space-y-6">
            <section className="grid gap-6 sm:grid-cols-[13.5rem_1fr] sm:items-start">
              <div className="flex items-center justify-center rounded-xl border border-line/80 bg-[#eeeae0]/70 px-6 py-7">
                <div className="book-stage-volume">
                  <span className="book-stage-face">
                    <BookCover
                      id={book.id}
                      title={book.title}
                      cover={book.cover}
                      size="lg"
                      className="h-56 w-40 rounded-none shadow-none ring-0"
                    />
                  </span>
                  <span className="book-stage-pages" aria-hidden="true" />
                </div>
              </div>
              <div className="min-w-0 flex-1 space-y-4">
                {book.editions.length > 1 && onSelectEdition ? (
                  <div className="flex flex-wrap items-center gap-2.5">
                    <label htmlFor={editionSelectId} className="text-xs font-semibold tracking-[0.08em] text-muted uppercase">Edition</label>
                    <select
                      id={editionSelectId}
                      value={trackTargetEditionId}
                      disabled={progressBusy}
                      onChange={(event) => void onSelectEdition(event.target.value)}
                      className="min-h-10 rounded-lg border border-line bg-surface px-3 py-1.5 text-sm font-medium text-ink shadow-[0_1px_2px_rgba(36,40,30,0.04)] focus:border-accent focus:outline-none"
                    >
                      {book.editions.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
                    </select>
                  </div>
                ) : book.editions.length > 0 && (
                  <p className="text-xs font-medium tracking-[0.06em] text-muted uppercase">
                    {edition?.label ?? book.editions[0]?.label}
                    {edition?.pages ? ` · ${edition.pages} pages` : ""}
                  </p>
                )}

                {book.description ? (
                  <p
                    dir="auto"
                    className="text-sm leading-relaxed whitespace-pre-line text-ink/90"
                  >
                    {book.description}
                  </p>
                ) : (
                  null
                )}

                {showManagementActions ? (
                  <details>
                    <summary className="cursor-pointer py-3 text-sm font-medium text-accent">Manage book</summary>
                  <div className="flex flex-wrap gap-2 pt-2">
                    {spaceId && (canAddBooks || canEditBooks) ? (
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => setAddEditionOpen(true)}
                      >
                        <Plus className="h-4 w-4" aria-hidden="true" />
                        <span>Add Edition</span>
                      </Button>
                    ) : null}
                    {canEditBooks && onEditMetadata ? (
                      <Button size="sm" variant="ghost" onClick={onEditMetadata}>
                        <Pencil className="h-4 w-4" aria-hidden="true" />
                        <span>Edit details</span>
                      </Button>
                    ) : null}
                    {canEditBooks && edition && onEditChapters ? (
                      <Button size="sm" variant="ghost" onClick={onEditChapters}>
                        <ListOrdered className="h-4 w-4" aria-hidden="true" />
                        <span>Edit Chapters</span>
                      </Button>
                    ) : null}
                    {spaceId && canDeleteBooks ? (
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={deleting}
                        onClick={() => { setDeleteConfirm(null); setDeleteOpen(true); }}
                        className="text-muted hover:text-accent"
                      >
                        <Trash2 className="h-4 w-4" aria-hidden="true" />
                        <span>{deleting ? "Deleting..." : "Delete Book"}</span>
                      </Button>
                    ) : null}
                  </div>
                  </details>
                ) : null}
              </div>
            </section>

            <section aria-labelledby={progressHeadingId} className="border-t border-line/80 pt-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 id={progressHeadingId} className="font-serif text-lg font-semibold text-ink">
                  My Progress
                </h3>
                {mine ? (
                  <span className="text-sm font-semibold text-accent tabular-nums">
                    {mine.total === 0 || mine.percent === null
                      ? "No chapters yet"
                      : `${mine.done}/${mine.total} (${mine.percent}%)`}
                  </span>
                ) : null}
              </div>

              {mine?.percent != null && <div className="mt-3">
                <ProgressBar percent={mine.percent} label="My reading progress" />
              </div>}
              {canTrackProgress && !trackingViewedEdition && trackTargetEditionId && (
                <div className="mt-3 space-y-2">
                  {mine && <p className="text-sm text-muted">Tracking {editionLabelsById.get(mine.edition_id) ?? "another edition"}.</p>}
                  <Button variant="primary" disabled={progressBusy || isTrackingPending || !onTrackProgress}
                    onClick={() => void onTrackProgress?.(trackTargetEditionId)}>
                    {isTrackingPending ? "Saving..." : mine ? "Track this edition" : "Track my progress"}
                  </Button>
                </div>
              )}
              {!canTrackProgress && <p className="mt-3 text-xs text-muted">{mine ? "Progress is read-only with your current permissions." : "You have view-only access for reading progress."}</p>}
              {edition && (
                sortedChapters.length === 0 ? (
                  <p className="mt-3 text-sm text-muted">No chapters yet</p>
                ) : (
                  <ul aria-label="Chapters" className="mt-3 divide-y divide-line/80 overflow-hidden rounded-xl border border-line bg-surface">
                    {sortedChapters.map((chapter) => {
                      const updating = optimisticCheck?.id === chapter.id;
                      const isChecked = trackingViewedEdition && (updating ? optimisticCheck.checked : checkedSet.has(chapter.id));
                      const isPending = updating || pendingSet.has(chapter.id);
                      const interactive = trackingViewedEdition && canTrackProgress;
                      return (
                        <li key={chapter.id}>
                          <label className={cx("flex min-h-11 items-center gap-3 px-4 py-2.5 transition-colors reduce-motion",
                            interactive && "cursor-pointer hover:bg-canvas/75", isPending && "opacity-65")}>
                            {trackingViewedEdition && (
                              <input type="checkbox" checked={isChecked} disabled={!interactive}
                                aria-disabled={!interactive || isPending || progressBusy || !onToggleChapter}
                                onChange={(event) => {
                                  if (interactive && !isPending && !progressBusy) void onToggleChapter?.(chapter.id, event.target.checked);
                                }}
                                className="h-5 w-5 shrink-0 rounded border-line accent-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                              />
                            )}
                            <span dir="auto" className={cx("min-w-0 flex-1 text-sm", isChecked ? "text-muted line-through" : "text-ink")}>
                              {chapter.title}
                            </span>
                          </label>
                        </li>
                      );
                    })}
                  </ul>
                )
              )}
            </section>

            <section aria-labelledby={friendsHeadingId} className="border-t border-line/80 pt-5">
              <h3
                id={friendsHeadingId}
                className="font-serif text-lg font-semibold text-ink"
              >
                Friends&apos; Progress
              </h3>

              {readers.length === 0 ? (
                <p className="mt-2 text-sm text-muted">No one is tracking this book yet.</p>
              ) : (
                <ul className="mt-3 space-y-2.5">
                  {readers.map((reader) => {
                    const member = membersById[reader.user_id];
                    const displayName = member?.profile.display_name ?? "Reader";
                    const avatarUrl = member?.profile.avatar_url ?? null;
                    const editionLabel = editionLabelsById.get(reader.edition_id) ?? "Edition";
                    const isYou = currentUserId !== null && reader.user_id === currentUserId;
                    const hasChapters = reader.total > 0 && reader.percent !== null;

                    return (
                      <li
                        key={reader.user_id}
                        className="py-2"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex min-w-0 items-center gap-2.5">
                            <Avatar name={displayName} avatarUrl={avatarUrl} size="sm" />
                            <div className="min-w-0">
                              <p className="truncate text-sm font-medium text-ink">
                                {displayName}
                                {isYou ? (
                                  <span className="ml-1.5 text-xs font-normal text-muted">
                                    (you)
                                  </span>
                                ) : null}
                              </p>
                              <p className="truncate text-xs text-muted">{editionLabel}</p>
                            </div>
                          </div>
                          <span className="text-sm font-medium text-ink tabular-nums">
                            {formatPercent(reader.done, reader.total, reader.percent)}
                          </span>
                        </div>
                        {hasChapters && reader.percent !== null ? (
                          <div className="mt-2.5">
                            <ProgressBar
                              percent={reader.percent}
                              label={`${displayName}'s progress`}
                            />
                          </div>
                        ) : null}
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>
          </div>
        )}
      </Dialog>

      {spaceId && book && (canAddBooks || canEditBooks) ? (
        <AddEditionModal
          open={addEditionOpen}
          onClose={() => setAddEditionOpen(false)}
          spaceId={spaceId}
          bookId={book.id}
          onCreated={(created) => {
            setAddEditionOpen(false);
            onEditionCreated?.(created);
          }}
        />
      ) : null}

      <Dialog
        open={Boolean(deleteOpen && book && canDeleteBooks)}
        onClose={() => setDeleteOpen(false)}
        title="Move book to trash?"
        description="Readers will no longer see it on the shelf, but history is preserved if restored."
        size="sm"
        dismissible={!deleting}
      >
        {book ? (
          <div className="space-y-4">
            {deleteError && <ErrorBanner message={deleteError} />}
            {deleteConfirm && <p className="text-sm text-ink">
              <strong>{deleteConfirm.affectedCount}</strong> {deleteConfirm.affectedCount === 1 ? "reader has" : "readers have"} tracking history for this book.
            </p>}
            <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <Button
                variant="secondary"
                disabled={deleting}
                onClick={() => setDeleteOpen(false)}
              >
                Cancel
              </Button>
              <Button
                variant="danger"
                disabled={deleting}
                onClick={() => void handleDelete(deleteConfirm?.digest)}
              >
                {deleting ? "Moving to trash..." : "Move to trash"}
              </Button>
            </div>
          </div>
        ) : null}
      </Dialog>
    </>
  );
}
