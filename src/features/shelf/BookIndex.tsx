import { ArrowUpRight } from "lucide-react";
import { BookCover, cx } from "@/ui";
import { READING_STATUS_META } from "./readingStatus";
import type { Card } from "./types";

interface BookIndexProps {
  books: Card[];
  userId: string;
  onSelect: (id: string) => void;
}

export function BookIndex({ books, userId, onSelect }: BookIndexProps) {
  return (
    <ul aria-label="Book index" className="divide-y divide-line border-y border-line">
      {books.map((book, index) => {
        const mine = book.readers.find((reader) => reader.user_id === userId);
        const percent = mine?.percent;
        const statusMeta = mine?.status ? READING_STATUS_META[mine.status] : null;
        return (
          <li key={book.id} className="index-entry" style={{ animationDelay: `${Math.min(index, 10) * 25}ms` }}>
            <button
              className="group flex w-full items-center gap-3 py-3 text-left transition-colors hover:bg-surface sm:gap-5 sm:px-3"
              onClick={() => onSelect(book.id)}
            >
              <BookCover id={book.id} title={book.title} cover={book.cover} size="sm" decorative />
              <span className="min-w-0 flex-1 wrap-anywhere" dir="auto">
                <span className="block font-serif text-xl leading-tight text-accent sm:text-2xl">{book.title}</span>
                <span className="text-xs text-muted sm:text-sm">{book.author}</span>
              </span>
              {statusMeta && (
                <span
                  className={cx(
                    "shrink-0 rounded-full border px-2 py-0.5 text-[11px] font-medium whitespace-nowrap",
                    statusMeta.badgeClass,
                  )}
                >
                  {statusMeta.shortLabel}
                </span>
              )}
              {percent != null && (
                <span className="w-16 text-right text-xs font-medium text-accent tabular-nums sm:w-32">
                  <span className="sr-only">Your progress </span>{percent}%
                  <span className="mt-1 block h-1 overflow-hidden rounded-full bg-line">
                    <span className="index-progress block h-full bg-accent" style={{ width: `${percent}%` }} />
                  </span>
                </span>
              )}
              <ArrowUpRight aria-hidden="true" size={17} className="text-muted motion-safe:transition-transform motion-safe:group-hover:translate-x-1" />
            </button>
          </li>
        );
      })}
    </ul>
  );
}
