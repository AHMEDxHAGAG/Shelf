import { useCallback, useEffect, useState } from "react";
import { ApiError, api } from "@/api/client";
import type { components } from "@/api/generated/schema";
import { Avatar, Button, EmptyState, ErrorBanner, LoadingState } from "@/ui";
import { Bell, BookOpen, CheckCircle2, RotateCcw, Sparkles, UserPlus } from "lucide-react";

export type ActivityEvent = components["schemas"]["ActivityEvent"];

const SEEN_STORAGE_PREFIX = "shelf:activity:seen:";

function readSeenId(spaceId: string): string | null {
  try {
    return window.localStorage.getItem(`${SEEN_STORAGE_PREFIX}${spaceId}`);
  } catch {
    return null;
  }
}

export function writeSeenId(spaceId: string, id: string): void {
  try {
    const existing = readSeenId(spaceId);
    if (existing && BigInt(existing) >= BigInt(id)) return;
    window.localStorage.setItem(`${SEEN_STORAGE_PREFIX}${spaceId}`, id);
  } catch {
    // Ignore storage quota / privacy mode errors.
  }
}

function isNewerId(candidate: string, seen: string | null): boolean {
  if (!seen) return true;
  try {
    return BigInt(candidate) > BigInt(seen);
  } catch {
    return candidate !== seen;
  }
}

export function useActivityUnread(spaceId: string | undefined, revision: string | undefined) {
  const [hasUnread, setHasUnread] = useState(false);
  const [latestId, setLatestId] = useState<string | null>(null);

  useEffect(() => {
    if (!spaceId) {
      setHasUnread(false);
      setLatestId(null);
      return;
    }
    const controller = new AbortController();
    void (async () => {
      try {
        const { data, response } = await api.GET("/spaces/{spaceId}/activity", {
          params: { path: { spaceId }, query: { limit: 1 } },
          cache: "no-store",
          signal: controller.signal,
        });
        if (controller.signal.aborted || response.status !== 200 || !data) return;
        const newest = data.items[0]?.id ?? null;
        setLatestId(newest);
        if (!newest) {
          setHasUnread(false);
          return;
        }
        setHasUnread(isNewerId(newest, readSeenId(spaceId)));
      } catch {
        // Quiet background check: ignore abort/network/mock errors.
      }
    })();
    return () => controller.abort();
  }, [spaceId, revision]);

  const markSeen = useCallback(
    (id?: string | null) => {
      const target = id ?? latestId;
      if (spaceId && target) {
        writeSeenId(spaceId, target);
      }
      setHasUnread(false);
    },
    [spaceId, latestId],
  );

  return { hasUnread, markSeen };
}

function formatRelativeTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const diffSec = Math.max(0, Math.floor((Date.now() - date.getTime()) / 1000));
  if (diffSec < 60) return "just now";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 14) return `${diffDay}d ago`;
  return new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" }).format(date);
}

function readNumber(payload: Record<string, unknown>, key: string): number | null {
  const val = payload[key];
  return typeof val === "number" && Number.isFinite(val) ? val : null;
}

function eventIcon(kind: ActivityEvent["kind"]) {
  switch (kind) {
    case "book_added":
      return <BookOpen className="h-3.5 w-3.5 text-accent" aria-hidden="true" />;
    case "book_restored":
      return <RotateCcw className="h-3.5 w-3.5 text-accent" aria-hidden="true" />;
    case "member_joined":
      return <UserPlus className="h-3.5 w-3.5 text-accent" aria-hidden="true" />;
    case "book_started":
      return <Sparkles className="h-3.5 w-3.5 text-gold-text" aria-hidden="true" />;
    case "book_finished":
      return <CheckCircle2 className="h-3.5 w-3.5 text-accent" aria-hidden="true" />;
    case "chapter_milestone":
      return <Bell className="h-3.5 w-3.5 text-gold-text" aria-hidden="true" />;
  }
}

function eventSummary(item: ActivityEvent, onSelectBook?: (bookId: string) => void) {
  const actor = item.actor_name ?? "A reader";
  const bookTitle = item.book_title ?? "a book";
  const bookNode =
    item.book_id && onSelectBook ? (
      <button
        type="button"
        onClick={() => onSelectBook(item.book_id!)}
        className="font-medium text-ink underline-offset-2 hover:text-accent hover:underline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent"
      >
        {bookTitle}
      </button>
    ) : (
      <span className="font-medium text-ink">{bookTitle}</span>
    );

  const payload = item.payload ?? {};
  const milestone = readNumber(payload, "milestone");
  const done = readNumber(payload, "done");
  const total = readNumber(payload, "total");

  switch (item.kind) {
    case "book_added":
      return (
        <>
          <span className="font-medium text-ink">{actor}</span> added {bookNode}
        </>
      );
    case "book_restored":
      return (
        <>
          <span className="font-medium text-ink">{actor}</span> restored {bookNode}
        </>
      );
    case "member_joined":
      return (
        <>
          <span className="font-medium text-ink">{actor}</span> joined the reading circle
        </>
      );
    case "book_started":
      return (
        <>
          <span className="font-medium text-ink">{actor}</span> started reading {bookNode}
        </>
      );
    case "book_finished":
      return (
        <>
          <span className="font-medium text-ink">{actor}</span> finished {bookNode}
        </>
      );
    case "chapter_milestone":
      return (
        <>
          <span className="font-medium text-ink">{actor}</span> reached{" "}
          <span className="font-medium text-gold-text tabular-nums">
            {milestone !== null ? `${milestone}%` : "a milestone"}
          </span>{" "}
          in {bookNode}
          {done !== null && total !== null ? (
            <span className="text-muted tabular-nums"> ({done}/{total} ch)</span>
          ) : null}
        </>
      );
  }
}

export interface ActivityPanelProps {
  spaceId: string;
  onSelectBook?: (bookId: string) => void;
  onSeen?: (latestId: string) => void;
}

export function ActivityPanel({ spaceId, onSelectBook, onSeen }: ActivityPanelProps) {
  const [items, setItems] = useState<ActivityEvent[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadPage = useCallback(
    async (cursor?: string, signal?: AbortSignal) => {
      const appending = Boolean(cursor);
      if (appending) setLoadingMore(true);
      else setLoading(true);
      setError(null);
      try {
        const { data, response } = await api.GET("/spaces/{spaceId}/activity", {
          params: {
            path: { spaceId },
            query: cursor ? { limit: 25, cursor } : { limit: 25 },
          },
          cache: "no-store",
          signal,
        });
        if (signal?.aborted) return;
        if (response.status !== 200 || !data) {
          throw new ApiError(response, {
            code: "unexpected_response",
            message: "Unable to load activity.",
          });
        }
        setItems((prev) => (appending ? [...prev, ...data.items] : data.items));
        setNextCursor(data.next_cursor);
        if (!appending && data.items[0]?.id) {
          writeSeenId(spaceId, data.items[0].id);
          onSeen?.(data.items[0].id);
        }
      } catch (cause: unknown) {
        if (signal?.aborted) return;
        if (cause instanceof DOMException && cause.name === "AbortError") return;
        setError(cause instanceof ApiError ? cause.message : "Unable to load space activity.");
      } finally {
        if (!signal?.aborted) {
          setLoading(false);
          setLoadingMore(false);
        }
      }
    },
    [spaceId, onSeen],
  );

  useEffect(() => {
    const controller = new AbortController();
    setItems([]);
    setNextCursor(null);
    void loadPage(undefined, controller.signal);
    return () => controller.abort();
  }, [loadPage]);

  if (loading && items.length === 0) {
    return <LoadingState label="Loading recent activity..." />;
  }

  if (error && items.length === 0) {
    return <ErrorBanner message={error} onRetry={() => void loadPage()} />;
  }

  if (items.length === 0) {
    return (
      <EmptyState
        title="All quiet for now"
        description="New books, joins, and reading milestones in this space will show up here."
      />
    );
  }

  return (
    <div className="space-y-4">
      {error ? (
        <ErrorBanner message={error} onDismiss={() => setError(null)} />
      ) : null}

      <ul aria-label="Space activity" className="divide-y divide-line/70">
        {items.map((item) => {
          const relTime = formatRelativeTime(item.created_at);
          return (
            <li key={item.id} className="flex items-start gap-3 py-3 first:pt-0 last:pb-0">
              <div className="relative shrink-0 pt-0.5">
                <Avatar
                  name={item.actor_name ?? "Reader"}
                  avatarUrl={item.actor_avatar_url}
                  size="sm"
                />
                <span className="absolute -right-1 -bottom-0.5 flex h-4 w-4 items-center justify-center rounded-full bg-surface ring-1 ring-line">
                  {eventIcon(item.kind)}
                </span>
              </div>

              <div className="min-w-0 flex-1">
                <p className="text-sm leading-snug text-ink/85 wrap-anywhere">
                  {eventSummary(item, onSelectBook)}
                </p>
                {item.book_author ? (
                  <p className="mt-0.5 truncate text-xs text-muted">{item.book_author}</p>
                ) : null}
              </div>

              {relTime ? (
                <time
                  dateTime={item.created_at}
                  className="shrink-0 pt-0.5 text-[11px] text-muted tabular-nums"
                >
                  {relTime}
                </time>
              ) : null}
            </li>
          );
        })}
      </ul>

      {nextCursor ? (
        <div className="flex justify-center pt-1">
          <Button
            type="button"
            size="sm"
            variant="secondary"
            disabled={loadingMore}
            onClick={() => void loadPage(nextCursor)}
          >
            {loadingMore ? "Loading..." : "Load more"}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
