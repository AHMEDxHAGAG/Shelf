import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { BookOpen, ChevronRight, Loader2, PenLine, Search } from "lucide-react";
import { ApiError, api } from "@/api/client";
import type { components } from "@/api/generated/schema";
import { BookCover, Button, EmptyState, ErrorBanner, LoadingState, cx } from "@/ui";
import { providerCoverPreviewUrl } from "./coverPreview";

type Hit = components["schemas"]["Hit"];
type Prefill = components["schemas"]["Prefill"];

export interface BookSearchPanelProps {
  spaceId: string;
  initialQuery?: string;
  onSelectPrefill: (prefill: Prefill) => void;
  onManualEntry: () => void;
  className?: string;
}

const MAX_QUERY_LENGTH = 200;
/** Live search waits for this many characters: Open Library rejects shorter
 * queries with HTTP 422, which used to surface as a generic "Search failed". */
const MIN_SEARCH_LENGTH = 4;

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
  initialQuery = "",
  onSelectPrefill,
  onManualEntry,
  className,
}: BookSearchPanelProps) {
  const [queryInput, setQueryInput] = useState(initialQuery);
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
  const lastSearchedQueryRef = useRef<string | null>(null);

  useEffect(() => {
    return () => {
      searchAbortRef.current?.abort();
      prefillAbortRef.current?.abort();
    };
  }, []);

  const runSearch = useCallback(
    async (rawQuery: string, cursor?: string) => {
      const q = rawQuery.trim();
      if (q.length < MIN_SEARCH_LENGTH) {
        setSearchError(
          `Type at least ${MIN_SEARCH_LENGTH} characters to search — try a longer title, author, or ISBN.`,
        );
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
        lastSearchedQueryRef.current = q;
        setActiveQuery(q);
        setIsSearching(true);
        setSearchError(null);
        setLoadMoreError(null);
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

  // Live search: debounce typing (~300ms, min 2 chars) instead of requiring
  // the Search button/Enter. Clearing the input clears stale results quietly.
  useEffect(() => {
    const q = queryInput.trim();
    if (q.length === 0) {
      searchAbortRef.current?.abort();
      lastSearchedQueryRef.current = null;
      setActiveQuery(null);
      setHits([]);
      setNextCursor(null);
      setSearchError(null);
      setIsSearching(false);
      return;
    }
    if (q.length < MIN_SEARCH_LENGTH || q.length > MAX_QUERY_LENGTH) {
      // Too short to search yet: drop stale results quietly; the hint under
      // the input explains, instead of firing a request the provider rejects.
      setHits([]);
      setNextCursor(null);
      setSearchError(null);
      return;
    }
    if (q === lastSearchedQueryRef.current) return;
    const timer = window.setTimeout(() => {
      void runSearch(q);
    }, 300);
    return () => window.clearTimeout(timer);
  }, [queryInput, runSearch]);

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

  const trimmedQueryLength = queryInput.trim().length;
  const showShortQueryHint = trimmedQueryLength > 0 && trimmedQueryLength < MIN_SEARCH_LENGTH;

  return (
    <section aria-label="Search for a book" className={cx("space-y-5", className)}>
      <form onSubmit={handleSubmit}>
        <div className="relative">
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
            aria-busy={isSearching}
            aria-describedby={showShortQueryHint ? "book-search-hint" : undefined}
            className="min-h-11 w-full rounded-lg border border-line bg-surface py-2 pr-10 pl-10 text-sm text-ink shadow-[0_1px_2px_rgba(36,40,30,0.04)] placeholder:text-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
          />
          {isSearching ? (
            <Loader2
              className="pointer-events-none absolute top-1/2 right-3.5 h-4 w-4 -translate-y-1/2 text-accent motion-safe:animate-spin"
              aria-hidden="true"
            />
          ) : null}
        </div>
      </form>

      {showShortQueryHint ? (
        <p id="book-search-hint" className="-mt-3 text-xs text-muted">
          Keep typing — search needs at least {MIN_SEARCH_LENGTH} characters.
        </p>
      ) : null}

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
            className="divide-y divide-line/80 overflow-hidden rounded-xl border border-line bg-surface shadow-[0_2px_10px_-6px_rgba(36,40,30,0.12)]"
          >
            {hits.map((hit) => {
              const key = hitKey(hit);
              const isLoading = loadingHitKey === key;
              const isDisabled = loadingHitKey !== null && !isLoading;
              const previewUrl = providerCoverPreviewUrl(hit.provider, hit.cover_ref);

              return (
                <li key={key}>
                  <button
                    type="button"
                    onClick={() => void handleSelectHit(hit)}
                    disabled={isLoading || isDisabled}
                    aria-busy={isLoading}
                    className="group flex min-h-20 w-full cursor-pointer items-center gap-3.5 px-4 py-3 text-left transition-colors reduce-motion hover:bg-canvas/80 focus-visible:relative focus-visible:z-10 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent disabled:cursor-wait disabled:opacity-70"
                  >
                    <BookCover
                      id={key}
                      title={hit.title}
                      cover={previewUrl ? { id: key, public_url: previewUrl } : null}
                      size="sm"
                      decorative
                      className="h-16 w-11 rounded-[3px] shadow-[1px_2px_6px_rgba(24,20,14,0.2)] transition-transform duration-200 reduce-motion group-hover:-translate-y-0.5"
                    />

                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span dir="auto" className="font-serif text-[1.0625rem] leading-snug font-medium text-ink">
                          {hit.title}
                        </span>{" "}
                        <span
                          className={cx(
                            "inline-flex shrink-0 items-center rounded-full border px-2 py-0.5 text-[11px] font-medium",
                            hit.provider === "ol"
                              ? "border-line bg-canvas text-muted"
                              : "border-accent/30 bg-accent/10 text-accent",
                          )}
                        >
                          {providerLabel(hit.provider)}
                        </span>
                      </div>

                      {hit.author ? (
                        <p dir="auto" className="mt-0.5 truncate text-sm text-muted">
                          {hit.author}
                        </p>
                      ) : null}

                      <div className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-muted/90 tabular-nums">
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
                    ) : (
                      <ChevronRight
                        className="h-4 w-4 shrink-0 text-muted/60 transition-transform duration-150 reduce-motion group-hover:translate-x-0.5 group-hover:text-ink"
                        aria-hidden="true"
                      />
                    )}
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

      <div className="flex justify-center pt-1">
        <Button variant="ghost" onClick={onManualEntry} className="text-muted hover:text-ink">
          <PenLine className="h-4 w-4" aria-hidden="true" />
          Enter book manually
        </Button>
      </div>
    </section>
  );
}
