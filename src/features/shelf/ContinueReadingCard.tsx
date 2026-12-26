import { ArrowRight } from "lucide-react";
import type { components } from "@/api/generated/schema";
import { BookCover, cx } from "@/ui";

type Card = components["schemas"]["Card"];

export interface ContinueReadingCardProps {
  book: Pick<Card, "id" | "title" | "cover">;
  meta?: string;
  onOpen: () => void;
  floating?: boolean;
  className?: string;
}

/**
 * Shared Continue Reading card used identically in the 3D Library HUD and
 * Index view so resuming a book never changes visual language between views.
 */
export function ContinueReadingCard({
  book,
  meta,
  onOpen,
  floating = false,
  className,
}: ContinueReadingCardProps) {
  return (
    <aside aria-label="Continue reading" className={className}>
      <button
        type="button"
        onClick={onOpen}
        data-continue-reading-card=""
        className={cx(
          "group flex w-full cursor-pointer items-center justify-between gap-3 rounded-xl border border-l-2 border-l-accent py-2 pl-3 pr-3.5 text-left transition-colors reduce-motion focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent sm:inline-flex sm:w-auto sm:min-w-[16rem] sm:max-w-[24rem]",
          floating
            ? "border-[var(--shelf-gold-border)]/70 bg-surface/92 shadow-[var(--shelf-shadow-popover)] backdrop-blur-md hover:border-accent/65"
            : "border-line bg-surface/90 shadow-[var(--shelf-shadow-sm)] hover:border-accent/50 hover:bg-surface",
        )}
      >
        <span className="flex min-w-0 items-center gap-3">
          <BookCover
            id={book.id}
            title={book.title}
            cover={book.cover}
            size="sm"
            decorative
            className="h-11 w-[30px] shrink-0 rounded-[2px] shadow-xs"
          />
          <span className="min-w-0 space-y-0.5">
            <span className="block text-[11px] font-semibold leading-tight text-accent">
              Resume reading
            </span>
            <span
              dir="auto"
              className="block truncate font-serif text-[15px] leading-tight font-medium text-ink"
            >
              {book.title}
            </span>
            {meta ? (
              <span dir="auto" className="block truncate text-xs leading-snug text-muted tabular-nums">
                {meta}
              </span>
            ) : null}
          </span>
        </span>
        <ArrowRight
          size={14}
          aria-hidden="true"
          className="shrink-0 text-muted transition-colors group-hover:text-accent motion-safe:transition-transform motion-safe:group-hover:translate-x-0.5"
        />
      </button>
    </aside>
  );
}
