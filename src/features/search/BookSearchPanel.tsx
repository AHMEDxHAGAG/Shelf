import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { BookOpen, Loader2, PenLine, Search } from "lucide-react";
import { ApiError, api } from "@/api/client";
import type { components } from "@/api/generated/schema";
import { Button, EmptyState, ErrorBanner, LoadingState, cx } from "@/ui";

type Hit = components["schemas"]["Hit"];
type Prefill = components["schemas"]["Prefill"];

export interface BookSearchPanelProps {
  spaceId: string;
  onSelectPrefill: (prefill: Prefill) => void;
  onManualEntry: () => void;
  className?: string;
}

const MAX_QUERY_LENGTH = 200;

function providerLabel(provider: Hit["provider"]): string {
  return provider === "ol" ? "Open Library" : "Google Books";
}

function hitKey(hit: Hit): string {
  return `${hit.provider}:${hit.provider_id}`;
}

function isAbortError(error: unknown): boolean {
  return (
    (error instanceof DOMException && error.name === "AbortError") ||
    (error instanceof Error && error.name === "AbortError")
  );
}

function formatError(error: unknown, fallback: string): string {
  if (error instanceof ApiError) return error.message;
  if (error instanceof Error && error.message) return error.message;
  return fallback;
}

function dedupeHits(existing: Hit[], incoming: Hit[]): Hit[] {
  const seen = new Set(existing.map(hitKey));
  const merged = [...existing];
  for (const hit of incoming) {
    const key = hitKey(hit);
    if (!seen.has(key)) {
      seen.add(key);
      merged.push(hit);
    }
  }
  return merged;
}

export function BookSearchPanel({
  spaceId,
  onSelectPrefill,
  onManualEntry,
  className,
}: BookSearchPanelProps) {
  const [queryInput, setQueryInput] = useState("");
  const [activeQuery, setActiveQuery] = useState<string | null>(null);
  const [hits, setHits] = useState<Hit[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [isSearching, setIsSearching] = useState(false);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [loadMoreError, setLoadMoreError] = useState<string | null>(null);
  const [loadingHitKey, setLoadingHitKey] = useState<string | null>(null);
  const [prefillError, setPrefillError] = useState<{ hit: Hit; message: string } | null>(null);

  const searchAbortRef = useRef<AbortController | null>(null);
  const prefillAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      searchAbortRef.current?.abort();
      prefillAbortRef.current?.abort();
    };
  }, []);

  const runSearch = useCallback(
    async (rawQuery: string, cursor?: string) => {
      const q = rawQuery.trim();
      if (!q) {
        setSearchError("Enter a title, author, or ISBN to search.");
        return;
      }
      if (q.length > MAX_QUERY_LENGTH) {
        setSearchError(`Search queries must be ${MAX_QUERY_LENGTH} characters or fewer.`);
        return;
      }

      searchAbortRef.current?.abort();
      if (!cursor) {
        prefillAbortRef.current?.abort();
        setLoadingHitKey(null);
        setPrefillError(null);
      }

      const controller = new AbortController();
      searchAbortRef.current = controller;

      if (cursor) {
        setIsLoadingMore(true);
        setLoadMoreError(null);
      } else {
        setActiveQuery(q);
        setIsSearching(true);
        setSearchError(null);
        setLoadMoreError(null);
        setHits([]);
        setNextCursor(null);
      }

      try {
        const { data } = await api.GET("/spaces/{spaceId}/search", {
          params: {
            path: { spaceId },
            query: cursor ? { q, cursor } : { q },
          },
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        const items = data?.items ?? [];
        setHits((prev) => (cursor ? dedupeHits(prev, items) : items));
        setNextCursor(data?.next_cursor ?? null);
      } catch (error) {
        if (controller.signal.aborted || isAbortError(error)) return;
        const message = formatError(error, "Could not search books right now. Please try again.");
        if (cursor) {
          setLoadMoreError(message);
        } else {
          setSearchError(message);
        }
      } finally {
        if (searchAbortRef.current === controller) {
          searchAbortRef.current = null;
          setIsSearching(false);
          setIsLoadingMore(false);
        }
      }
    },
    [spaceId],
  );

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void runSearch(queryInput);
  };

  const handleSelectHit = useCallback(
    async (hit: Hit) => {
      prefillAbortRef.current?.abort();
      const controller = new AbortController();
      prefillAbortRef.current = controller;

      const key = hitKey(hit);
      setLoadingHitKey(key);
      setPrefillError(null);

      try {
        const { data } = await api.GET("/spaces/{spaceId}/providers/{provider}/{providerId}", {
          params: {
            path: {
              spaceId,
              provider: hit.provider,
              providerId: hit.provider_id,
            },
          },
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        if (!data) {
          throw new Error("Missing book details from provider.");
        }
        onSelectPrefill(data);
      } catch (error) {
        if (controller.signal.aborted || isAbortError(error)) return;
        setPrefillError({
          hit,
          message: formatError(
            error,
            "Could not load details for that book. You can try again or enter it manually.",
          ),
        });
      } finally {
        if (prefillAbortRef.current === controller) {
          prefillAbortRef.current = null;
          setLoadingHitKey(null);
        }
      }
    },
    [onSelectPrefill, spaceId],
  );

  const showEmptyResults =
    activeQuery !== null && !isSearching && !searchError && hits.length === 0;

  return (
    <section aria-label="Search for a book" className={cx("space-y-4", className)}>
      <form onSubmit={handleSubmit} className="flex flex-col gap-2 sm:flex-row">
        <div className="relative flex-1">
          <label htmlFor="book-search-input" className="sr-only">
            Search by title, author, or ISBN
          </label>
          <Search
            className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-muted"
            aria-hidden="true"
          />
          <input
            id="book-search-input"
            type="search"
            value={queryInput}
            onChange={(event) => setQueryInput(event.target.value)}
            placeholder="Search by title, author, or ISBN"
            maxLength={MAX_QUERY_LENGTH}
            autoComplete="off"
            className="min-h-11 w-full rounded-lg border border-line bg-surface py-2 pr-3 pl-10 text-sm text-ink placeholder:text-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
          />
        </div>
        <Button type="submit" variant="primary" disabled={isSearching} className="shrink-0">
          {isSearching ? (
            <>
              <Loader2 className="h-4 w-4 motion-safe:animate-spin" aria-hidden="true" />
              Searching...
            </>
          ) : (
            "Search"
          )}
        </Button>
      </form>

      {prefillError ? (
        <ErrorBanner
          title={`Could not load “${prefillError.hit.title}”`}
          message={prefillError.message}
          onRetry={() => void handleSelectHit(prefillError.hit)}
          onDismiss={() => setPrefillError(null)}
        />
      ) : null}

      {searchError ? (
        <ErrorBanner
          title="Search failed"
          message={searchError}
          onRetry={activeQuery ? () => void runSearch(activeQuery) : undefined}
        />
      ) : null}

      {isSearching ? <LoadingState label="Searching book catalogs..." compact /> : null}

      {activeQuery === null && !isSearching && !searchError ? (
        <EmptyState
          icon={<BookOpen className="h-7 w-7" />}
          title="Find a book to add"
          description="Search by title, author, or ISBN to prefill details, editions, and chapters when available."
        />
      ) : null}

      {showEmptyResults ? (
        <EmptyState
          icon={<BookOpen className="h-7 w-7" />}
          title="No books found"
          description={`No catalog results matched “${activeQuery}”. Try another query or enter the book manually.`}
        />
      ) : null}

      {hits.length > 0 ? (
        <div className="space-y-3">
          <ul
            aria-label="Search results"
            className="divide-y divide-line/80 overflow-hidden rounded-xl border border-line bg-surface"
          >
            {hits.map((hit) => {
              const key = hitKey(hit);
              const isLoading = loadingHitKey === key;
              const isDisabled = loadingHitKey !== null && !isLoading;

              return (
                <li key={key}>
                  <button
                    type="button"
                    onClick={() => void handleSelectHit(hit)}
                    disabled={isLoading || isDisabled}
                    aria-busy={isLoading}
                    className="flex min-h-14 w-full cursor-pointer items-start justify-between gap-3 px-4 py-3 text-left transition-colors reduce-motion hover:bg-canvas/70 focus-visible:relative focus-visible:z-10 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent disabled:cursor-wait disabled:opacity-70"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span dir="auto" className="font-serif text-base font-medium text-ink">
                          {hit.title}
                        </span>{" "}
                        <span
                          className={cx(
                            "inline-flex shrink-0 items-center rounded-full border px-2 py-0.5 text-[11px] font-medium",
                            hit.provider === "ol"
                              ? "border-line bg-canvas text-ink"
                              : "border-accent/40 bg-accent/10 text-ink",
                          )}
                        >
                          {providerLabel(hit.provider)}
                        </span>
                      </div>

                      {hit.author ? (
                        <p dir="auto" className="mt-0.5 text-sm text-muted">
                          {hit.author}
                        </p>
                      ) : null}

                      <div className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-muted tabular-nums">
                        {hit.isbn13 ? <span>ISBN {hit.isbn13}</span> : null}
                        {hit.pages !== null ? <span>{hit.pages} pages</span> : null}
                      </div>
                    </div>

                    {isLoading ? (
                      <span className="inline-flex shrink-0 items-center gap-1.5 self-center text-xs font-medium text-accent">
                        <Loader2
                          className="h-4 w-4 motion-safe:animate-spin"
                          aria-hidden="true"
                        />
                        Loading...
                      </span>
                    ) : null}
                  </button>
                </li>
              );
            })}
          </ul>

          {loadMoreError ? (
            <ErrorBanner
              message={loadMoreError}
              onRetry={
                activeQuery && nextCursor
                  ? () => void runSearch(activeQuery, nextCursor)
                  : undefined
              }
            />
          ) : null}

          {nextCursor ? (
            <div className="flex justify-center">
              <Button
                variant="secondary"
                disabled={isLoadingMore}
                onClick={() => activeQuery && void runSearch(activeQuery, nextCursor)}
              >
                {isLoadingMore ? (
                  <>
                    <Loader2 className="h-4 w-4 motion-safe:animate-spin" aria-hidden="true" />
                    Loading more...
                  </>
                ) : (
                  "Load more"
                )}
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line/70 pt-3">
        <p className="text-xs text-muted">Can’t find the right edition?</p>
        <Button variant="ghost" onClick={onManualEntry}>
          <PenLine className="h-4 w-4" aria-hidden="true" />
          Enter book manually
        </Button>
      </div>
    </section>
  );
}
