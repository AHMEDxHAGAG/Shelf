import { Textarea } from "@/ui/Fields";
import { ConfirmDelete } from "@/ui/ConfirmDelete";
import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from "react";
import { AlertTriangle, Eye, EyeOff, Star, Trash2 } from "lucide-react";
import { ApiError, api } from "@/api/client";
import type { components } from "@/api/generated/schema";
import { Avatar, Button, ErrorBanner, cx } from "@/ui";

export type BookReview = components["schemas"]["BookReview"];
export type BookReviews = components["schemas"]["BookReviews"];

const MAX_BODY_LENGTH = 4000;
const HALF_STAR_VALUES = [0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4, 4.5, 5] as const;

export function formatRatingValue(rating: number): string {
  return Number.isInteger(rating) ? `${rating}.0` : String(Number(rating.toFixed(2)));
}

function formatReviewDate(iso: string): string | null {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  return new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  }).format(date);
}

export interface StarRatingDisplayProps {
  rating: number;
  size?: "sm" | "md";
  showValue?: boolean;
  className?: string;
}

export function StarRatingDisplay({
  rating,
  size = "sm",
  showValue = true,
  className,
}: StarRatingDisplayProps) {
  const iconClass = size === "md" ? "h-4 w-4" : "h-3.5 w-3.5";
  const label = `${formatRatingValue(rating)} out of 5 stars`;

  return (
    <span
      className={cx("inline-flex items-center gap-1", className)}
      role="img"
      aria-label={label}
    >
      <span className="inline-flex items-center gap-0.5" aria-hidden="true">
        {[1, 2, 3, 4, 5].map((index) => {
          const fill = Math.max(0, Math.min(1, rating - (index - 1)));
          return (
            <span key={index} className={cx("relative inline-flex shrink-0", iconClass)}>
              <Star
                className={cx(iconClass, "text-line")}
                strokeWidth={1.75}
                fill="none"
              />
              {fill > 0 ? (
                <span
                  className="absolute inset-0 overflow-hidden"
                  style={{ width: `${fill * 100}%` }}
                >
                  <Star
                    className={cx(iconClass, "text-gold")}
                    strokeWidth={1.75}
                    fill="currentColor"
                  />
                </span>
              ) : null}
            </span>
          );
        })}
      </span>
      {showValue ? (
        <span
          aria-hidden="true"
          className={cx(
            "font-medium text-gold-text tabular-nums",
            size === "md" ? "text-xs" : "text-[11px]",
          )}
        >
          {formatRatingValue(rating)}
        </span>
      ) : null}
    </span>
  );
}

interface StarRatingInputProps {
  value: number | null;
  onChange: (next: number) => void;
  disabled?: boolean;
  labelId: string;
}

function StarRatingInput({ value, onChange, disabled = false, labelId }: StarRatingInputProps) {
  const [hoverValue, setHoverValue] = useState<number | null>(null);
  const displayValue = hoverValue ?? value ?? 0;

  return (
    <div
      role="radiogroup"
      aria-labelledby={labelId}
      className="inline-flex items-center gap-1"
      onMouseLeave={() => setHoverValue(null)}
    >
      <div className="inline-flex items-center gap-0.5">
        {[1, 2, 3, 4, 5].map((star) => {
          const leftValue = star - 0.5;
          const rightValue = star;
          const fill = Math.max(0, Math.min(1, displayValue - (star - 1)));

          return (
            <div key={star} className="relative inline-flex h-7 w-7 items-center justify-center">
              <span className="pointer-events-none relative inline-flex h-6 w-6" aria-hidden="true">
                <Star className="h-6 w-6 text-line" strokeWidth={1.6} fill="none" />
                {fill > 0 ? (
                  <span
                    className="absolute inset-0 overflow-hidden"
                    style={{ width: `${fill * 100}%` }}
                  >
                    <Star
                      className="h-6 w-6 text-gold"
                      strokeWidth={1.6}
                      fill="currentColor"
                    />
                  </span>
                ) : null}
              </span>

              <button
                type="button"
                role="radio"
                aria-checked={value === leftValue}
                aria-label={`Rate ${leftValue} ${leftValue === 1 ? "star" : "stars"}`}
                disabled={disabled}
                onMouseEnter={() => setHoverValue(leftValue)}
                onFocus={() => setHoverValue(leftValue)}
                onBlur={() => setHoverValue(null)}
                onClick={() => onChange(leftValue)}
                className="absolute inset-y-0 left-0 w-1/2 cursor-pointer rounded-l focus-visible:z-10 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent disabled:cursor-not-allowed"
              />
              <button
                type="button"
                role="radio"
                aria-checked={value === rightValue}
                aria-label={`Rate ${rightValue} ${rightValue === 1 ? "star" : "stars"}`}
                disabled={disabled}
                onMouseEnter={() => setHoverValue(rightValue)}
                onFocus={() => setHoverValue(rightValue)}
                onBlur={() => setHoverValue(null)}
                onClick={() => onChange(rightValue)}
                className="absolute inset-y-0 right-0 w-1/2 cursor-pointer rounded-r focus-visible:z-10 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent disabled:cursor-not-allowed"
              />
            </div>
          );
        })}
      </div>

      <span className="ml-1.5 min-w-[2.75rem] text-xs font-medium text-muted tabular-nums">
        {hoverValue !== null
          ? `${formatRatingValue(hoverValue)} / 5`
          : value !== null
            ? `${formatRatingValue(value)} / 5`
            : "Unrated"}
      </span>
    </div>
  );
}

export interface BookReviewsSectionProps {
  spaceId: string;
  bookId: string;
  currentUserId: string | null;
  onOpenPortfolio?: (handle: string) => void;
  className?: string;
}

export function BookReviewsSection({
  spaceId,
  bookId,
  currentUserId,
  onOpenPortfolio,
  className,
}: BookReviewsSectionProps) {
  const headingId = useId();
  const ratingLabelId = useId();
  const bodyId = useId();
  const spoilersId = useId();

  const [data, setData] = useState<BookReviews | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [rating, setRating] = useState<number | null>(null);
  const [body, setBody] = useState("");
  const [hasSpoilers, setHasSpoilers] = useState(false);
  const [editorOpen, setEditorOpen] = useState(false);

  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [revealedSpoilers, setRevealedSpoilers] = useState<ReadonlySet<string>>(() => new Set());

  const scopeRef = useRef(0);

  const syncDraftFromMine = useCallback((mine: BookReview | null) => {
    setRating(mine?.rating ?? null);
    setBody(mine?.body ?? "");
    setHasSpoilers(mine?.has_spoilers ?? false);
  }, []);

  const loadReviews = useCallback(
    async (signal?: AbortSignal) => {
      const gen = ++scopeRef.current;
      setLoading(true);
      setLoadError(null);

      try {
        const { data: payload, response } = await api.GET(
          "/spaces/{spaceId}/books/{bookId}/reviews",
          {
            params: { path: { spaceId, bookId } },
            cache: "no-store",
            signal,
          },
        );
        if (signal?.aborted || scopeRef.current !== gen) return;
        if (response.status !== 200 || !payload) {
          throw new ApiError(response, {
            code: "unexpected_response",
            message: "Unable to load reviews.",
          });
        }
        setData(payload);
        syncDraftFromMine(payload.mine);
        setLoading(false);
      } catch (cause: unknown) {
        if (signal?.aborted || scopeRef.current !== gen) return;
        if (cause instanceof DOMException && cause.name === "AbortError") {
          setLoading(false);
          return;
        }
        setLoading(false);
        setLoadError(
          cause instanceof ApiError ? cause.message : "Unable to load ratings and reviews.",
        );
      }
    },
    [spaceId, bookId, syncDraftFromMine],
  );

  useEffect(() => {
    const controller = new AbortController();
    setData(null);
    setActionError(null);
    setStatusMessage(null);
    setEditorOpen(false);
    setRevealedSpoilers(new Set());
    void loadReviews(controller.signal);
    return () => {
      controller.abort();
    };
  }, [loadReviews]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving || deleting) return;
    if (rating === null || !HALF_STAR_VALUES.includes(rating as (typeof HALF_STAR_VALUES)[number])) {
      setActionError("Select a star rating from 0.5 to 5 before saving.");
      return;
    }

    setSaving(true);
    setActionError(null);
    setStatusMessage(null);

    try {
      const { data: saved, response } = await api.PUT(
        "/spaces/{spaceId}/books/{bookId}/reviews/me",
        {
          params: { path: { spaceId, bookId } },
          body: {
            rating,
            body: body.trim(),
            has_spoilers: hasSpoilers,
            version: data?.mine?.version ?? "0",
          },
          cache: "no-store",
        },
      );
      if (response.status !== 200 || !saved) {
        throw new ApiError(response, {
          code: "unexpected_response",
          message: "Unable to save your review.",
        });
      }
      setEditorOpen(false);
      setStatusMessage("Review saved.");
      await loadReviews();
    } catch (cause: unknown) {
      if (cause instanceof ApiError && cause.code === "stale_version") {
        setActionError("Your review changed in another tab. Reloaded latest version.");
        await loadReviews();
      } else if (cause instanceof DOMException && cause.name === "AbortError") {
        return;
      } else {
        setActionError(
          cause instanceof ApiError ? cause.message : "Unable to save your review.",
        );
      }
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete() {
    if (saving || deleting || !data?.mine) return;
    setDeleting(true);
    setActionError(null);
    setStatusMessage(null);

    try {
      const { response } = await api.DELETE(
        "/spaces/{spaceId}/books/{bookId}/reviews/me",
        {
          params: { path: { spaceId, bookId } },
          cache: "no-store",
        },
      );
      if (response.status !== 204 && response.status !== 200) {
        throw new ApiError(response, {
          code: "unexpected_response",
          message: "Unable to remove your review.",
        });
      }
      setEditorOpen(false);
      setStatusMessage("Rating removed.");
      await loadReviews();
    } catch (cause: unknown) {
      if (cause instanceof DOMException && cause.name === "AbortError") {
        return;
      }
      setActionError(
        cause instanceof ApiError ? cause.message : "Unable to remove your review.",
      );
    } finally {
      setDeleting(false);
    }
  }

  function toggleSpoiler(userId: string) {
    setRevealedSpoilers((prev) => {
      const next = new Set(prev);
      if (next.has(userId)) next.delete(userId);
      else next.add(userId);
      return next;
    });
  }

  const mine = data?.mine ?? null;
  const reviews = data?.reviews ?? [];
  const ratingCount = data?.rating_count ?? 0;
  const averageRating = data?.average_rating ?? null;
  const remaining = MAX_BODY_LENGTH - body.length;

  return (
    <section
      aria-labelledby={headingId}
      className={cx("mt-6 border-t border-line/80 pt-5", className)}
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div className="min-w-0">
          <h4
            id={headingId}
            className="font-serif text-lg font-medium tracking-[-0.018em] text-ink"
          >
            Ratings &amp; Reviews
          </h4>
        </div>

        <div className="flex items-center gap-2 text-xs text-muted tabular-nums">
          {averageRating !== null && ratingCount > 0 ? (
            <>
              <StarRatingDisplay rating={averageRating} size="sm" />
              <span aria-hidden="true" className="text-line">
                ·
              </span>
              <span>
                {ratingCount} {ratingCount === 1 ? "review" : "reviews"}
              </span>
            </>
          ) : !loading && !loadError ? (
            <span>No ratings yet</span>
          ) : null}
        </div>
      </div>

      {loadError ? (
        <ErrorBanner
          message={loadError}
          onRetry={() => void loadReviews()}
          className="mt-3"
        />
      ) : null}

      {actionError ? (
        <ErrorBanner
          message={actionError}
          onDismiss={() => setActionError(null)}
          className="mt-3"
        />
      ) : null}

      {statusMessage ? (
        <p role="status" className="mt-2.5 text-xs font-medium text-accent">
          {statusMessage}
        </p>
      ) : null}

      {loading && !data ? (
        <p className="mt-3 text-xs text-muted">Loading reviews...</p>
      ) : data ? (
        <>
          {/* Personal Rating & Review Composer */}
          <div className="mt-3.5 rounded-xl border border-line/85 bg-surface/70 p-3.5">
            {!editorOpen ? (
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-[10px] font-semibold tracking-[0.14em] text-muted uppercase">
                    Your rating
                  </p>
                  {mine ? (
                    <div className="mt-1 flex items-center gap-2">
                      <StarRatingDisplay rating={mine.rating} size="md" />
                      {mine.body ? (
                        <span className="text-[11px] text-muted">
                          {mine.has_spoilers ? "Review · spoilers" : "Review added"}
                        </span>
                      ) : null}
                    </div>
                  ) : (
                    <p className="mt-0.5 text-xs text-muted">
                      Share a half-star rating or short note.
                    </p>
                  )}
                </div>

                <div className="flex shrink-0 items-center gap-1.5">
                  <Button
                    type="button"
                    size="sm"
                    variant={mine ? "secondary" : "primary"}
                    disabled={deleting}
                    onClick={() => {
                      syncDraftFromMine(mine);
                      setActionError(null);
                      setStatusMessage(null);
                      setEditorOpen(true);
                    }}
                    className="min-h-8 px-2.5 text-xs"
                  >
                    {mine ? "Edit review" : "Rate book"}
                  </Button>
                  {mine ? (
                    <ConfirmDelete
                      type="button"
                      disabled={deleting}
                      aria-label="Remove my rating and review"
                      question="Remove your rating and review?"
                      onConfirm={() => void handleDelete()}
                      className="min-h-8 px-2 text-xs text-muted hover:bg-danger-soft hover:text-danger-text"
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>{deleting ? "Removing..." : "Remove"}</span>
                    </ConfirmDelete>
                  ) : null}
                </div>
              </div>
            ) : (
              <form onSubmit={(event) => void handleSubmit(event)} className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span
                    id={ratingLabelId}
                    className="text-[10px] font-semibold tracking-[0.14em] text-muted uppercase"
                  >
                    Your rating
                  </span>
                  {mine ? (
                    <ConfirmDelete
                      type="button"
                      disabled={saving || deleting}
                      question="Remove your rating and review?"
                      onConfirm={() => void handleDelete()}
                      className="inline-flex items-center gap-1 text-[11px] font-medium text-muted transition-colors hover:text-danger-text disabled:opacity-50"
                    >
                      <Trash2 className="h-3 w-3" aria-hidden="true" />
                      <span>Remove</span>
                    </ConfirmDelete>
                  ) : null}
                </div>

                <StarRatingInput
                  value={rating}
                  onChange={setRating}
                  disabled={saving || deleting}
                  labelId={ratingLabelId}
                />

                <div className="space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <label
                      htmlFor={bodyId}
                      className="text-[11px] font-medium text-muted"
                    >
                      Written review <span className="font-normal">(optional)</span>
                    </label>
                    <span
                      className={cx(
                        "text-[10px] tabular-nums",
                        remaining < 100 ? "text-warning-text" : "text-muted/80",
                      )}
                    >
                      {body.length}/{MAX_BODY_LENGTH}
                    </span>
                  </div>
                  <Textarea
                    id={bodyId}
                    value={body}
                    maxLength={MAX_BODY_LENGTH}
                    rows={3}
                    dir="auto"
                    disabled={saving || deleting}
                    placeholder="Thoughts, favorite passages, or notes for your reading circle..."
                    onChange={(event) => setBody(event.target.value)}
                    className="w-full resize-y rounded-lg border border-line bg-canvas px-3 py-2 text-xs leading-relaxed text-ink placeholder:text-muted/70 focus:border-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:opacity-60"
                  />
                </div>

                <label
                  htmlFor={spoilersId}
                  className="inline-flex cursor-pointer items-center gap-2 text-xs text-muted select-none hover:text-ink"
                >
                  <input
                    id={spoilersId}
                    type="checkbox"
                    checked={hasSpoilers}
                    disabled={saving || deleting}
                    onChange={(event) => setHasSpoilers(event.target.checked)}
                    className="h-3.5 w-3.5 rounded border-line accent-accent"
                  />
                  <span>Contains spoilers</span>
                </label>

                <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    disabled={saving || deleting}
                    onClick={() => {
                      syncDraftFromMine(mine);
                      setActionError(null);
                      setEditorOpen(false);
                    }}
                    className="min-h-8 px-2.5 text-xs"
                  >
                    Cancel
                  </Button>
                  <Button
                    type="submit"
                    size="sm"
                    variant="primary"
                    disabled={saving || deleting || rating === null}
                    className="min-h-8 px-3 text-xs"
                  >
                    {saving ? "Saving..." : mine ? "Save changes" : "Post review"}
                  </Button>
                </div>
              </form>
            )}
          </div>

          {/* Member Reviews List */}
          {reviews.length > 0 ? (
            <ul aria-label="Member reviews" className="mt-3 divide-y divide-line/65">
              {reviews.map((review) => {
                const isYou = Boolean(currentUserId && review.user_id === currentUserId);
                const isSpoilerHidden =
                  Boolean(review.has_spoilers && review.body) &&
                  !revealedSpoilers.has(review.user_id);
                const formattedDate = formatReviewDate(review.updated_at);

                return (
                  <li key={review.user_id} className="py-3">
                    <div className="flex items-start justify-between gap-2.5">
                      <div className="flex min-w-0 items-center gap-2">
                        <Avatar
                          name={review.display_name}
                          avatarUrl={review.avatar_url}
                          size="sm"
                          className="shrink-0"
                        />
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-baseline gap-1.5">
                            <span className="truncate text-xs font-medium text-ink">
                              {review.display_name}
                            </span>
                            {isYou ? (
                              <span className="text-[11px] font-normal text-muted">you</span>
                            ) : null}
                            {review.handle ? (
                              <a
                                href={`/u/${encodeURIComponent(review.handle.toLowerCase())}`}
                                onClick={(event) => {
                                  if (
                                    onOpenPortfolio &&
                                    !event.metaKey &&
                                    !event.ctrlKey &&
                                    !event.shiftKey &&
                                    !event.altKey &&
                                    event.button === 0
                                  ) {
                                    event.preventDefault();
                                    onOpenPortfolio(review.handle!);
                                  }
                                }}
                                className="text-[11px] font-medium text-accent hover:underline"
                              >
                                @{review.handle}
                              </a>
                            ) : null}
                          </div>
                          {formattedDate ? (
                            <p className="text-[11px] text-muted tabular-nums">
                              {formattedDate}
                            </p>
                          ) : null}
                        </div>
                      </div>

                      <StarRatingDisplay
                        rating={review.rating}
                        size="sm"
                        className="shrink-0 pt-0.5"
                      />
                    </div>

                    {review.body ? (
                      review.has_spoilers ? (
                        <div className="mt-2 pl-9">
                          <div className="rounded-lg border border-[var(--shelf-warning-border)] bg-[var(--shelf-warning-soft)] px-3 py-2">
                            <div className="flex items-center justify-between gap-2">
                              <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-warning-text">
                                <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                                <span>Contains spoilers</span>
                              </span>
                              <button
                                type="button"
                                aria-expanded={!isSpoilerHidden}
                                onClick={() => toggleSpoiler(review.user_id)}
                                className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-semibold text-warning-text hover:bg-ink/[0.06] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent"
                              >
                                {isSpoilerHidden ? (
                                  <>
                                    <Eye className="h-3 w-3" aria-hidden="true" />
                                    <span>Show spoiler</span>
                                  </>
                                ) : (
                                  <>
                                    <EyeOff className="h-3 w-3" aria-hidden="true" />
                                    <span>Hide spoiler</span>
                                  </>
                                )}
                              </button>
                            </div>
                            {!isSpoilerHidden ? (
                              <p
                                dir="auto"
                                className="mt-2 text-xs leading-relaxed whitespace-pre-line text-ink/85 wrap-anywhere"
                              >
                                {review.body}
                              </p>
                            ) : null}
                          </div>
                        </div>
                      ) : (
                        <p
                          dir="auto"
                          className="mt-2 pl-9 text-xs leading-relaxed whitespace-pre-line text-ink/85 wrap-anywhere"
                        >
                          {review.body}
                        </p>
                      )
                    ) : null}
                  </li>
                );
              })}
            </ul>
          ) : null}
        </>
      ) : null}
    </section>
  );
}
