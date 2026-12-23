import { useEffect, useId, useMemo, useState } from "react";
import type { components } from "@/api/generated/schema";
import { Avatar, BookCover, Button, Dialog, ErrorBanner, LoadingState, cx } from "@/ui";

type Book = components["schemas"]["Book"];
type Edition = components["schemas"]["Edition"];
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
  isLoading?: boolean;
  error?: string | null;
  onRetry?: () => void;
  onTrackProgress?: (editionId: string) => Promise<void> | void;
  onToggleChapter?: (chapterId: string, checked: boolean) => Promise<void> | void;
  onSelectEdition?: (editionId: string) => Promise<void> | void;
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

export function BookDetailDialog({
  open,
  onClose,
  book,
  progress,
  edition,
  membersById,
  currentUserId,
  canTrackProgress,
  isLoading = false,
  error = null,
  onRetry,
  onTrackProgress,
  onToggleChapter,
  onSelectEdition,
  pendingChapterIds,
  isTrackingPending = false,
  progressBusy = false,
  optimisticCheck,
}: BookDetailDialogProps) {
  const editionSelectId = useId();
  const friendsHeadingId = useId();
  const progressHeadingId = useId();
  const [selectedEditionId, setSelectedEditionId] = useState<string>("");

  const firstEditionId = book?.editions[0]?.id ?? "";
  const mine = progress?.mine ?? null;

  useEffect(() => {
    if (mine?.edition_id) {
      setSelectedEditionId(mine.edition_id);
    } else if (firstEditionId) {
      setSelectedEditionId(firstEditionId);
    } else {
      setSelectedEditionId("");
    }
  }, [mine?.edition_id, firstEditionId, book?.id]);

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
  const trackTargetEditionId = selectedEditionId || firstEditionId;

  return (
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

      {isLoading && !book ? (
        <LoadingState label="Loading book details..." />
      ) : !book ? (
        <p className="py-6 text-center text-sm text-muted">Book details are unavailable.</p>
      ) : (
        <div className="space-y-6">
          <section className="flex flex-col gap-5 sm:flex-row">
            <BookCover
              id={book.id}
              title={book.title}
              cover={book.cover}
              size="lg"
              className="mx-auto sm:mx-0"
            />
            <div className="min-w-0 flex-1 space-y-3">
              {book.editions.length > 0 ? (
                <div className="flex flex-wrap gap-2">
                  {book.editions.map((item) => (
                    <span
                      key={item.id}
                      className="inline-flex items-center rounded-full border border-line bg-canvas/70 px-3 py-1 text-xs font-medium text-muted"
                    >
                      {item.label}
                      {item.pages ? ` · ${item.pages} pp.` : ""}
                    </span>
                  ))}
                </div>
              ) : null}

              {book.description ? (
                <p
                  dir="auto"
                  className="text-sm leading-relaxed whitespace-pre-line text-ink/90"
                >
                  {book.description}
                </p>
              ) : (
                <p className="text-sm italic text-muted">No description yet.</p>
              )}
            </div>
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
                      className="rounded-lg border border-line/80 bg-canvas/45 px-3.5 py-3"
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

            {!canTrackProgress ? (
              <div className="mt-3 space-y-2">
                {mine ? (
                  <>
                    {mine.total > 0 && mine.percent !== null ? (
                      <ProgressBar percent={mine.percent} label="My progress" />
                    ) : null}
                    <p className="text-xs text-muted">
                      Tracking is read-only with your current shelf permissions.
                    </p>
                  </>
                ) : (
                  <p className="rounded-lg border border-dashed border-line px-4 py-3 text-sm text-muted">
                    You have view-only access to this shelf.
                  </p>
                )}
              </div>
            ) : !mine ? (
              <div className="mt-3 flex flex-col gap-3 rounded-lg border border-dashed border-line bg-canvas/40 p-4 sm:flex-row sm:items-center sm:justify-between">
                <div className="space-y-2">
                  <p className="text-sm text-muted">Not tracking this book yet.</p>
                  {book.editions.length > 1 ? (
                    <div className="flex items-center gap-2">
                      <label htmlFor={editionSelectId} className="text-xs font-medium text-ink">
                        Edition
                      </label>
                      <select
                        id={editionSelectId}
                        value={trackTargetEditionId}
                        disabled={isTrackingPending || progressBusy}
                        onChange={(event) => setSelectedEditionId(event.target.value)}
                        className="min-h-11 rounded-md border border-line bg-surface px-2.5 py-1 text-sm text-ink sm:min-h-9"
                      >
                        {book.editions.map((item) => (
                          <option key={item.id} value={item.id}>
                            {item.label}
                          </option>
                        ))}
                      </select>
                    </div>
                  ) : null}
                </div>
                <Button
                  variant="primary"
                  disabled={!trackTargetEditionId || isTrackingPending || progressBusy || !onTrackProgress}
                  onClick={() => {
                    if (trackTargetEditionId) {
                      void onTrackProgress?.(trackTargetEditionId);
                    }
                  }}
                >
                  {isTrackingPending ? "Starting..." : "Track my progress"}
                </Button>
              </div>
            ) : (
              <div className="mt-3 space-y-4">
                {mine.total > 0 && mine.percent !== null ? (
                  <ProgressBar percent={mine.percent} label="My reading progress" />
                ) : null}

                {book.editions.length > 1 && onSelectEdition ? (
                  <div className="flex flex-wrap items-center gap-2">
                    <label htmlFor={editionSelectId} className="text-xs font-medium text-muted">
                      Tracking edition
                    </label>
                    <select
                      id={editionSelectId}
                      value={mine.edition_id}
                      disabled={isTrackingPending || progressBusy}
                      onChange={(event) => void onSelectEdition(event.target.value)}
                      className="min-h-11 rounded-md border border-line bg-surface px-2.5 py-1 text-sm text-ink sm:min-h-9"
                    >
                      {book.editions.map((item) => (
                        <option key={item.id} value={item.id}>
                          {item.label}
                        </option>
                      ))}
                    </select>
                  </div>
                ) : null}

                {!edition || edition.id !== mine.edition_id ? (
                  !error && <LoadingState label="Loading chapters..." compact />
                ) : sortedChapters.length === 0 ? (
                  <p className="rounded-lg border border-dashed border-line px-4 py-3 text-sm text-muted">
                    No chapters yet
                  </p>
                ) : (
                  <ul aria-label="Chapters" className="divide-y divide-line/70 rounded-lg border border-line bg-canvas/40">
                    {sortedChapters.map((chapter) => {
                      const updating = optimisticCheck?.id === chapter.id;
                      const isChecked = updating ? optimisticCheck.checked : checkedSet.has(chapter.id);
                      const isPending = updating || pendingSet.has(chapter.id);

                      return (
                        <li key={chapter.id}>
                          <label
                            className={cx(
                              "flex min-h-11 cursor-pointer items-center gap-3 px-4 py-2.5 transition-colors hover:bg-canvas/80 reduce-motion",
                              isPending && "opacity-65",
                            )}
                          >
                            <input
                              type="checkbox"
                              checked={isChecked}
                              aria-disabled={isPending || progressBusy || !onToggleChapter}
                              onChange={(event) => {
                                if (!isPending && !progressBusy) {
                                  void onToggleChapter?.(chapter.id, event.target.checked);
                                }
                              }}
                              className="h-5 w-5 shrink-0 cursor-pointer rounded border-line accent-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:cursor-not-allowed"
                            />
                            <span
                              dir="auto"
                              className={cx(
                                "min-w-0 flex-1 text-sm",
                                isChecked ? "text-muted line-through" : "text-ink",
                              )}
                            >
                              {chapter.title}
                            </span>
                          </label>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            )}
          </section>
        </div>
      )}
    </Dialog>
  );
}
