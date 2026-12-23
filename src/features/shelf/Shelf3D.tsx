import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties, KeyboardEvent } from "react";
import { getInitials } from "@/ui/Avatar";
import { bookAppearance } from "./bookColor";
import type { Card, Member, Reader, Shelf3DProps } from "./types";
import "./shelf3d.css";

function BookCover({ book }: { book: Card }) {
  const [imageFailed, setImageFailed] = useState(false);

  return (
    <span className="shelf3d-cover">
      <span className="shelf3d-cover-type">
        <bdi>{book.title}</bdi>
        <small><bdi>{book.author}</bdi></small>
      </span>
      {book.cover && !imageFailed && (
        <img
          src={book.cover.public_url}
          alt=""
          loading="lazy"
          decoding="async"
          draggable={false}
          referrerPolicy="no-referrer"
          onError={() => setImageFailed(true)}
        />
      )}
    </span>
  );
}

function ReaderBadge({ name, avatar, reader }: { name: string; avatar?: string | null; reader: Reader }) {
  const [imageFailed, setImageFailed] = useState(false);
  return (
    <span
      className="shelf3d-reader"
      style={{ "--shelf-reader-progress": `${reader.percent ?? 0}%` } as CSSProperties}
      title={reader.percent === null ? `${name}: no chapters yet` : `${name}: ${reader.percent}% read`}
    >
      {avatar && !imageFailed ? (
        <img
          src={avatar}
          alt=""
          loading="lazy"
          decoding="async"
          draggable={false}
          referrerPolicy="no-referrer"
          onError={() => setImageFailed(true)}
        />
      ) : <span>{getInitials(name)}</span>}
    </span>
  );
}

function ReaderBadges({ readers, membersById }: { readers: Reader[]; membersById?: Shelf3DProps["membersById"] }) {
  if (readers.length === 0) return null;
  const shown = Math.min(2, readers.length);
  return (
    <span className="shelf3d-readers" aria-hidden="true">
      {readers.slice(0, shown).map((reader) => {
        const profile = membersById?.[reader.user_id]?.profile;
        return (
          <ReaderBadge
            key={`${reader.user_id}:${profile?.avatar_url ?? ""}`}
            name={profile?.display_name ?? "Reader"}
            avatar={profile?.avatar_url}
            reader={reader}
          />
        );
      })}
      {readers.length > shown && <span className="shelf3d-overflow">+{readers.length - shown}</span>}
    </span>
  );
}

function readerSummary(readers: Reader[], membersById?: Readonly<Record<string, Member>>) {
  const details = readers.slice(0, 3).map((reader) => {
    const name = membersById?.[reader.user_id]?.profile?.display_name ?? "Reader";
    return reader.percent === null ? `${name}: no chapters yet` : `${name}: ${reader.percent}% read`;
  });
  if (readers.length > 3) details.push(`and ${readers.length - 3} more readers`);
  return details.join(". ");
}

const bookGap = 2;
const compactWidth = 600;
const displayInterval = 13;

interface ShelfSlot {
  book: Card;
  facing: boolean;
  center: number;
  index: number;
  style: CSSProperties;
  binding: number;
  nearEdge: boolean;
}

function arrangeBooks(books: Card[], width: number) {
  const rows: ShelfSlot[][] = [];
  const compact = width < compactWidth;
  let left = 0;
  let row: ShelfSlot[] = [];
  let displayIndex = -1;

  books.forEach((book, index) => {
    if (index % displayInterval === 0) {
      const end = Math.min(index + displayInterval, books.length);
      const start = end - index > 4 ? index + 2 : index;
      const offset = books.slice(start, Math.min(index + 6, end)).findIndex((candidate) => candidate.cover?.public_url);
      displayIndex = offset >= 0 ? start + offset : Math.min(index + 3, end - 1);
    }
    const { cloth, ink, seed } = bookAppearance(book.id);
    const facing = index === displayIndex;
    const height = facing ? .94 + ((seed >>> 8) % 6) / 100 : .74 + ((seed >>> 8) % 27) / 100;
    const coverRatio = .54 + ((seed >>> 17) % 12) / 100;
    const spine = (compact ? 44 : 30) + ((seed >>> 24) % (compact ? 9 : 23));
    const cover = Math.round((compact ? 145 : 178) * height * coverRatio);
    const size = Math.min(width, facing ? cover : spine);

    if (row.length && left + size > width) {
      rows.push(row);
      row = [];
      left = 0;
    }
    row.push({
      book,
      facing,
      index,
      center: left + size / 2,
      nearEdge: width - left - size < cover,
      binding: (seed >>> 20) % 5,
      style: {
        "--shelf-cloth": cloth,
        "--shelf-ink": ink,
        "--shelf-book-size": `${size}px`,
        "--shelf-book-depth": `${cover}px`,
        "--shelf-book-scale": height,
        "--shelf-book-lean": `${((seed >>> 4) % 5 - 2) * .22}deg`,
      } as CSSProperties,
    });
    left += size + bookGap;
  });

  if (row.length) rows.push(row);
  return rows;
}

// The flat button and keyboard browsing are adapted from BeUI Bookshelf (MIT).
// https://beui.dev/components/motion/bookshelf
export function Shelf3D({
  books, selectedBookId, onSelectBook, membersById, onBookSound,
}: Shelf3DProps) {
  const shelfId = useId();
  const shelf = useRef<HTMLElement>(null);
  const buttons = useRef(new Map<string, HTMLButtonElement>());
  const restoreFocus = useRef<string | null>(null);
  const touch = useRef<{ x: number; y: number; moved: boolean }>(null);
  const [width, setWidth] = useState(0);
  const [nearRows, setNearRows] = useState<ReadonlySet<number>>(() => new Set([0]));
  const [activeBook, setActiveBook] = useState<string | null>(null);
  const [focusedBook, setFocusedBook] = useState<string | null>(null);
  const [restingBook, setRestingBook] = useState<string | null>(null);

  const rows = useMemo(() => arrangeBooks(books, width || 600), [books, width]);
  const hasBooks = rows.length > 0;
  const tabBook = books.find((book) => book.id === activeBook)?.id ?? books[0]?.id;

  useLayoutEffect(() => {
    const element = shelf.current;
    if (!element) return;
    let lastWidth = 0;
    const measure = () => {
      const { paddingLeft, paddingRight } = getComputedStyle(element);
      const padding = (parseFloat(paddingLeft) || 0) + (parseFloat(paddingRight) || 0);
      const nextWidth = Math.floor(element.clientWidth - padding);
      if (nextWidth <= 0 || nextWidth === lastWidth) return;
      lastWidth = nextWidth;
      if (element.contains(document.activeElement)) {
        restoreFocus.current = (document.activeElement as HTMLElement).dataset.bookTrigger ?? null;
      }
      setWidth(nextWidth);
    };
    measure();
    if (typeof ResizeObserver === "undefined") {
      window.addEventListener("resize", measure);
      return () => window.removeEventListener("resize", measure);
    }
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [hasBooks]);

  useLayoutEffect(() => {
    const bookId = restoreFocus.current;
    restoreFocus.current = null;
    if (bookId && document.activeElement === document.body) {
      buttons.current.get(bookId)?.focus({ preventScroll: true });
    }
  }, [width]);

  useEffect(() => {
    if (!shelf.current || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver((entries) => {
      setNearRows((current) => {
        const next = new Set(current);
        for (const entry of entries) {
          const row = Number((entry.target as HTMLElement).dataset.shelfRow);
          if (entry.isIntersecting) next.add(row);
          else next.delete(row);
        }
        return next;
      });
    }, { rootMargin: "210px 0px" });
    shelf.current.querySelectorAll("[data-shelf-row]").forEach((row) => observer.observe(row));
    return () => observer.disconnect();
  }, [rows.length]);

  function handleKeyDown(event: KeyboardEvent<HTMLButtonElement>, row: number, slot: ShelfSlot) {
    if (event.key === "Escape") {
      setRestingBook(slot.book.id);
      return;
    }
    let nextBook: Card | undefined;
    switch (event.key) {
      case "ArrowRight": nextBook = books[slot.index + 1]; break;
      case "ArrowLeft": nextBook = books[slot.index - 1]; break;
      case "ArrowDown":
      case "ArrowUp": {
        const adjacentRow = rows[row + (event.key === "ArrowDown" ? 1 : -1)];
        const nearest = adjacentRow?.reduce((best, candidate) =>
          Math.abs(candidate.center - slot.center) < Math.abs(best.center - slot.center) ? candidate : best);
        nextBook = nearest?.book;
        break;
      }
      case "Home": nextBook = books[0]; break;
      case "End": nextBook = books.at(-1); break;
      default: return;
    }
    event.preventDefault();
    if (nextBook) buttons.current.get(nextBook.id)?.focus();
  }

  if (!hasBooks) return null;

  return (
    <section ref={shelf} className="shelf3d" aria-label="Bookshelf" dir="ltr" data-compact={width < compactWidth || undefined}
      style={{ "--shelf-gap": `${bookGap}px` } as CSSProperties}>
      {rows.map((slots, row) => {
        const live = typeof IntersectionObserver === "undefined" || nearRows.has(row) ||
          slots.some(({ book }) => book.id === focusedBook || book.id === selectedBookId);
        return (
          <ul className="shelf3d-row" key={row} data-shelf-row={row} role="list">
            {slots.map((slot) => {
              const { book, facing, nearEdge, binding, style } = slot;
              const descriptionId = `${shelfId}-${book.id}`;
              const selected = selectedBookId === book.id;
              return (
                <li className="shelf3d-slot" key={book.id}
                  data-binding={binding}
                  data-facing={facing || undefined}
                  data-near-edge={nearEdge || undefined}
                  data-selected={selected || undefined}
                  data-resting={restingBook === book.id || undefined}
                  style={style}>
                  <span className="shelf3d-volume" aria-hidden="true">
                    {!facing && (
                      <span className="shelf3d-spine">
                        <bdi>{book.title}</bdi>
                        <small><bdi>{book.author}</bdi></small>
                      </span>
                    )}
                    {(facing || live) && <BookCover key={book.cover?.public_url} book={book} />}
                    {!facing && live && <>
                      <span className="shelf3d-back" />
                      <span className="shelf3d-pages shelf3d-fore-edge" />
                      <span className="shelf3d-pages shelf3d-head-edge" />
                    </>}
                  </span>
                  {live && <ReaderBadges readers={book.readers} membersById={membersById} />}
                  <button
                    ref={(button) => {
                      if (button) buttons.current.set(book.id, button);
                      else buttons.current.delete(book.id);
                    }}
                    className="shelf3d-hit"
                    type="button"
                    data-book-trigger={book.id}
                    tabIndex={book.id === tabBook ? 0 : -1}
                    aria-label={`${book.title}, ${book.author}`}
                    aria-pressed={selected}
                    aria-describedby={book.readers.length > 0 ? descriptionId : undefined}
                    onFocus={() => {
                      setFocusedBook(book.id);
                      setActiveBook(book.id);
                      setRestingBook(null);
                    }}
                    onBlur={() => setFocusedBook(null)}
                    onPointerDown={(event) => {
                      touch.current = event.pointerType === "touch" ? { x: event.clientX, y: event.clientY, moved: false } : null;
                    }}
                    onPointerMove={(event) => {
                      if (touch.current && Math.hypot(event.clientX - touch.current.x, event.clientY - touch.current.y) > 10) {
                        touch.current.moved = true;
                      }
                    }}
                    onPointerCancel={() => {
                      if (touch.current) touch.current.moved = true;
                    }}
                    onPointerLeave={() => {
                      if (restingBook === book.id) setRestingBook(null);
                    }}
                    onKeyDown={(event) => handleKeyDown(event, row, slot)}
                    onClick={(event) => {
                      const dragged = event.detail > 0 && touch.current?.moved;
                      touch.current = null;
                      if (dragged) return;
                      setRestingBook(null);
                      onBookSound?.();
                      onSelectBook(book.id);
                    }}
                  />
                  {book.readers.length > 0 && (
                    <span className="shelf3d-reader-summary" id={descriptionId}>
                      {readerSummary(book.readers, membersById)}
                    </span>
                  )}
                </li>
              );
            })}
          </ul>
        );
      })}
    </section>
  );
}
