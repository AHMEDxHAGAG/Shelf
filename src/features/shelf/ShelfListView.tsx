import { useMemo, useRef, useState, type KeyboardEvent } from "react";
import { ArrowUpDown, BookOpen, Search, X } from "lucide-react";
import type { components } from "@/api/generated/schema";
import { Avatar, BookCover, Button, EmptyState, cx } from "@/ui";

type Card = components["schemas"]["Card"];
type Member = components["schemas"]["Member"];
type Reader = components["schemas"]["Reader"];

export type ShelfListFilter = "all" | "tracking";
export type ShelfListSort = "shelf" | "title" | "readers";

export interface ShelfListViewProps {
  books: Card[];
  membersById: Readonly<Record<string, Member>>;
  selectedBookId: string | null;
  onSelectBook: (bookId: string) => void;
  currentUserId?: string;
  className?: string;
}

const MAX_VISIBLE_READERS = 6;

function orderReaders(readers: Reader[], currentUserId?: string): Reader[] {
  if (!currentUserId) return readers;
  const mine = readers.filter((r) => r.user_id === currentUserId);
  if (mine.length === 0) return readers;
  const others = readers.filter((r) => r.user_id !== currentUserId);
  return [...mine, ...others];
}

function isTrackingBook(book: Card, currentUserId?: string): boolean {
  if (currentUserId) {
    return book.readers.some((reader) => reader.user_id === currentUserId);
  }
  return book.readers.length > 0;
}

export function ShelfListView({
  books,
  membersById,
  selectedBookId,
  onSelectBook,
  currentUserId,
  className,
}: ShelfListViewProps) {
  const [searchQuery, setSearchQuery] = useState("");
  const [filterMode, setFilterMode] = useState<ShelfListFilter>("all");
  const [sortBy, setSortBy] = useState<ShelfListSort>("shelf");
  const buttonRefs = useRef<Map<string, HTMLButtonElement>>(new Map());

  const hasActiveFilters = searchQuery.trim().length > 0 || filterMode !== "all" || sortBy !== "shelf";

  const filteredBooks = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();

    const matched = books
      .map((book, index) => ({ book, index }))
      .filter(({ book }) => {
        if (filterMode === "tracking" && !isTrackingBook(book, currentUserId)) {
          return false;
        }
        if (!query) return true;
        return (
          book.title.toLowerCase().includes(query) ||
          book.author.toLowerCase().includes(query)
        );
      });

    if (sortBy === "title") {
      matched.sort((a, b) => a.book.title.localeCompare(b.book.title) || a.index - b.index);
    } else if (sortBy === "readers") {
      matched.sort(
        (a, b) => b.book.readers.length - a.book.readers.length || a.index - b.index,
      );
    }

    return matched.map(({ book }) => book);
  }, [books, currentUserId, filterMode, searchQuery, sortBy]);

  const clearFilters = () => {
    setSearchQuery("");
    setFilterMode("all");
    setSortBy("shelf");
  };

  const handleListKeyDown = (event: KeyboardEvent<HTMLUListElement>) => {
    const { key } = event;
    if (key !== "ArrowDown" && key !== "ArrowUp" && key !== "Home" && key !== "End") {
      return;
    }
    if (filteredBooks.length === 0) return;

    const target = event.target as HTMLElement | null;
    const currentId = target?.dataset.bookId;
    if (!currentId) return;

    const currentIndex = filteredBooks.findIndex((book) => book.id === currentId);
    if (currentIndex === -1) return;

    let nextIndex = currentIndex;
    if (key === "ArrowDown") {
      nextIndex = Math.min(filteredBooks.length - 1, currentIndex + 1);
    } else if (key === "ArrowUp") {
      nextIndex = Math.max(0, currentIndex - 1);
    } else if (key === "Home") {
      nextIndex = 0;
    } else if (key === "End") {
      nextIndex = filteredBooks.length - 1;
    }

    if (nextIndex !== currentIndex) {
      event.preventDefault();
      const nextBook = filteredBooks[nextIndex];
      if (nextBook) {
        buttonRefs.current.get(nextBook.id)?.focus();
      }
    }
  };

  if (books.length === 0) {
    return (
      <EmptyState
        icon={<BookOpen className="h-8 w-8" />}
        title="No books on this shelf yet"
        description="Add a book to start building your shared reading list."
        className={className}
      />
    );
  }

  const countLabel =
    filteredBooks.length === books.length
      ? `${books.length} ${books.length === 1 ? "book" : "books"}`
      : `${filteredBooks.length} of ${books.length} ${books.length === 1 ? "book" : "books"}`;

  return (
    <div className={cx("space-y-3", className)}>
      <div
        role="region"
        aria-label="Filter and sort books"
        className="flex flex-col gap-2.5 rounded-xl border border-line bg-surface/80 p-3 sm:flex-row sm:flex-wrap sm:items-center"
      >
        <div className="relative min-w-0 flex-1 sm:min-w-52">
          <label htmlFor="shelf-list-filter" className="sr-only">
            Filter books by title or author
          </label>
          <Search
            className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-muted"
            aria-hidden="true"
          />
          <input
            id="shelf-list-filter"
            type="search"
            value={searchQuery}
            onChange={(event) => setSearchQuery(event.target.value)}
            placeholder="Filter by title or author"
            autoComplete="off"
            className="min-h-11 w-full rounded-lg border border-line bg-canvas/60 py-2 pr-3 pl-9 text-sm text-ink placeholder:text-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
          />
        </div>

        <div
          role="group"
          aria-label="Reading status filter"
          className="inline-flex rounded-lg border border-line bg-canvas/60 p-0.5"
        >
          <button
            type="button"
            aria-pressed={filterMode === "all"}
            onClick={() => setFilterMode("all")}
            className={cx(
              "min-h-11 flex-1 cursor-pointer rounded-md px-3 text-sm font-medium transition-colors reduce-motion focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent sm:min-h-10 sm:flex-none",
              filterMode === "all"
                ? "bg-surface text-ink shadow-xs ring-1 ring-line/80"
                : "text-muted hover:text-ink",
            )}
          >
            All books
          </button>
          <button
            type="button"
            aria-pressed={filterMode === "tracking"}
            onClick={() => setFilterMode("tracking")}
            className={cx(
              "min-h-11 flex-1 cursor-pointer rounded-md px-3 text-sm font-medium transition-colors reduce-motion focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent sm:min-h-10 sm:flex-none",
              filterMode === "tracking"
                ? "bg-surface text-ink shadow-xs ring-1 ring-line/80"
                : "text-muted hover:text-ink",
            )}
          >
            Currently tracking
          </button>
        </div>

        <div className="flex items-center gap-2">
          <label htmlFor="shelf-list-sort" className="sr-only">
            Sort books
          </label>
          <div className="relative flex flex-1 items-center sm:flex-none">
            <ArrowUpDown
              className="pointer-events-none absolute left-3 h-4 w-4 text-muted"
              aria-hidden="true"
            />
            <select
              id="shelf-list-sort"
              value={sortBy}
              onChange={(event) => setSortBy(event.target.value as ShelfListSort)}
              className="min-h-11 w-full cursor-pointer appearance-none rounded-lg border border-line bg-canvas/60 py-2 pr-8 pl-9 text-sm font-medium text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent sm:w-auto"
            >
              <option value="shelf">Shelf order</option>
              <option value="title">Title (A–Z)</option>
              <option value="readers">Most readers</option>
            </select>
          </div>

          {hasActiveFilters ? (
            <Button
              variant="ghost"
              size="sm"
              onClick={clearFilters}
              aria-label="Clear filters"
              className="min-h-11 shrink-0 px-2.5 sm:min-h-11"
            >
              <X className="h-4 w-4" aria-hidden="true" />
              <span className="hidden sm:inline">Clear</span>
            </Button>
          ) : null}
        </div>
      </div>

      <p aria-live="polite" className="px-1 text-xs text-muted tabular-nums">
        {countLabel}
      </p>

      {filteredBooks.length === 0 ? (
        <EmptyState
          icon={<Search className="h-7 w-7" />}
          title="No matching books"
          description="Try a different title, author, or reading filter."
          action={
            <Button variant="secondary" onClick={clearFilters}>
              Clear filters
            </Button>
          }
        />
      ) : (
        <ul
          aria-label="Books on shelf"
          onKeyDown={handleListKeyDown}
          className="divide-y divide-line/80 overflow-hidden rounded-xl border border-line bg-surface"
        >
          {filteredBooks.map((book) => {
            const isSelected = book.id === selectedBookId;
            const orderedReaders = orderReaders(book.readers, currentUserId);
            const visibleReaders = orderedReaders.slice(0, MAX_VISIBLE_READERS);
            const overflowReaders = orderedReaders.slice(MAX_VISIBLE_READERS);
            const overflowNames = overflowReaders
              .map((reader) => membersById[reader.user_id]?.profile.display_name ?? "Reader")
              .join(", ");

            return (
              <li
                key={book.id}
                style={{
                  contentVisibility: "auto",
                  containIntrinsicSize: "88px",
                }}
              >
                <button
                  ref={(node) => {
                    if (node) {
                      buttonRefs.current.set(book.id, node);
                    } else {
                      buttonRefs.current.delete(book.id);
                    }
                  }}
                  type="button"
                  data-book-id={book.id}
                  aria-pressed={isSelected}
                  aria-current={isSelected ? "true" : undefined}
                  aria-haspopup="dialog"
                  onClick={() => onSelectBook(book.id)}
                  className={cx(
                    "flex min-h-20 w-full cursor-pointer items-center gap-4 px-4 py-3 text-left transition-colors reduce-motion focus-visible:relative focus-visible:z-10 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent sm:px-5",
                    isSelected ? "bg-accent/10" : "hover:bg-canvas/70",
                  )}
                >
                  <BookCover id={book.id} title={book.title} cover={book.cover} size="sm" />

                  <div className="min-w-0 flex-1">
                    <p dir="auto" className="truncate font-serif text-lg font-medium text-ink">
                      {book.title}
                    </p>
                    <p dir="auto" className="truncate text-sm text-muted">
                      {book.author}
                    </p>

                    {orderedReaders.length > 0 ? (
                      <div className="mt-2 flex flex-wrap gap-1.5">
                        {visibleReaders.map((reader) => {
                          const member = membersById[reader.user_id];
                          const displayName = member?.profile.display_name ?? "Reader";
                          const avatarUrl = member?.profile.avatar_url ?? null;
                          const label =
                            reader.total === 0 || reader.percent === null
                              ? "No chapters yet"
                              : `${reader.percent}%`;

                          return (
                            <span
                              key={reader.user_id}
                              className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-line/80 bg-canvas/80 py-0.5 pr-2.5 pl-1 text-xs text-ink"
                            >
                              <Avatar name={displayName} avatarUrl={avatarUrl} size="xs" />
                              <span className="max-w-28 truncate font-medium">{displayName}</span>
                              <span className="shrink-0 text-muted tabular-nums">{label}</span>
                            </span>
                          );
                        })}

                        {overflowReaders.length > 0 ? (
                          <span
                            title={overflowNames}
                            className="inline-flex items-center rounded-full border border-line/80 bg-canvas/80 px-2.5 py-0.5 text-xs font-medium text-muted tabular-nums"
                          >
                            +{overflowReaders.length} more
                          </span>
                        ) : null}
                      </div>
                    ) : (
                      <p className="mt-1.5 text-xs text-muted">Not tracking</p>
                    )}
                  </div>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
