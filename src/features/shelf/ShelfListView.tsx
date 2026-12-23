import { BookOpen } from "lucide-react";
import type { components } from "@/api/generated/schema";
import { Avatar, BookCover, EmptyState, cx } from "@/ui";

type Card = components["schemas"]["Card"];
type Member = components["schemas"]["Member"];

export interface ShelfListViewProps {
  books: Card[];
  membersById: Readonly<Record<string, Member>>;
  selectedBookId: string | null;
  onSelectBook: (bookId: string) => void;
  className?: string;
}

export function ShelfListView({
  books,
  membersById,
  selectedBookId,
  onSelectBook,
  className,
}: ShelfListViewProps) {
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

  return (
    <ul
      aria-label="Books on shelf"
      className={cx(
        "divide-y divide-line/80 overflow-hidden rounded-xl border border-line bg-surface",
        className,
      )}
    >
      {books.map((book) => {
        const isSelected = book.id === selectedBookId;

        return (
          <li key={book.id}>
            <button
              type="button"
              aria-pressed={isSelected}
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

                {book.readers.length > 0 ? (
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {book.readers.map((reader) => {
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
  );
}
