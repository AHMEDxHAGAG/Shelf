import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { CSSProperties, KeyboardEvent } from "react";
import { getInitials } from "@/ui/Avatar";
import { bookColor } from "./bookColor";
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

const rowHeight = 216;
const minSpine = 60;
const maxSpine = 78;
const gap = 5;

// The flat button and keyboard browsing are adapted from BeUI Bookshelf (MIT).
// https://beui.dev/components/motion/bookshelf
export function Shelf3D({
  books, selectedBookId, onSelectBook, membersById, onBookSound,
}: Shelf3DProps) {
  const shelfId = useId();
  const shelf = useRef<HTMLElement>(null);
  const buttons = useRef(new Map<string, HTMLButtonElement>());
  const touch = useRef<{ x: number; y: number; moved: boolean }>(null);
  const [width, setWidth] = useState(0);
  const [nearRows, setNearRows] = useState<ReadonlySet<number>>(() => new Set([0]));
  const [activeBook, setActiveBook] = useState<string | null>(null);
  const [focusedBook, setFocusedBook] = useState<string | null>(null);
  const [restingBook, setRestingBook] = useState<string | null>(null);
  const [hoveredBook, setHoveredBook] = useState<string | null>(null);

  const columns = Math.max(1, Math.floor((width + gap) / (minSpine + gap)));
  const spine = width ? Math.min(maxSpine, Math.floor((width - (columns - 1) * gap) / columns)) : minSpine;
  const rowCount = Math.ceil(books.length / columns);
  const hasBooks = rowCount > 0;
  const tabBook = books.find((book) => book.id === activeBook)?.id ?? books[0]?.id;

  useLayoutEffect(() => {
    const element = shelf.current;
    if (!element) return;
    const measure = () => setWidth(element.clientWidth);
    measure();
    if (typeof ResizeObserver === "undefined") {
      window.addEventListener("resize", measure);
      return () => window.removeEventListener("resize", measure);
    }
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setWidth(Math.floor(entry.contentRect.width));
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [hasBooks]);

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
    }, { rootMargin: `${rowHeight}px 0px` });
    shelf.current.querySelectorAll("[data-shelf-row]").forEach((row) => observer.observe(row));
    return () => observer.disconnect();
  }, [rowCount, columns]);

  function handleKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    if (event.key === "Escape") {
      setRestingBook(books[index]?.id ?? null);
      return;
    }
    let next: number;
    switch (event.key) {
      case "ArrowRight": next = index + 1; break;
      case "ArrowLeft": next = index - 1; break;
      case "ArrowDown": next = index + columns; break;
      case "ArrowUp": next = index - columns; break;
      case "Home": next = 0; break;
      case "End": next = books.length - 1; break;
      default: return;
    }
    event.preventDefault();
    const nextBook = books[Math.max(0, Math.min(books.length - 1, next))];
    if (nextBook) buttons.current.get(nextBook.id)?.focus();
  }

  if (rowCount === 0) return null;

  return (
    <section ref={shelf} className="shelf3d" aria-label="Bookshelf"
      style={{ "--shelf-row": `${rowHeight}px`, "--shelf-spine": `${spine}px`, "--shelf-gap": `${gap}px` } as CSSProperties}>
      {Array.from({ length: rowCount }, (_, row) => {
        const first = row * columns;
        const rowBooks = books.slice(first, first + columns);
        const live = typeof IntersectionObserver === "undefined" || nearRows.has(row) ||
          rowBooks.some(({ id }) => id === focusedBook || id === selectedBookId);
        return (
          <ul className="shelf3d-row" key={row} data-shelf-row={row} data-live={live || undefined} role="list">
            {rowBooks.map((book, column) => {
              const descriptionId = `${shelfId}-${book.id}`;
              const selected = selectedBookId === book.id;
              return (
                <li className="shelf3d-slot" key={book.id}
                  data-selected={selected || undefined}
                  data-resting={restingBook === book.id || undefined}
                  data-hovered={hoveredBook === book.id || undefined}
                  style={{ "--shelf-cloth": bookColor(book.id) } as CSSProperties}>
                  <span className="shelf3d-volume" aria-hidden="true">
                    <span className="shelf3d-spine">
                      <bdi>{book.title}</bdi>
                      <small><bdi>{book.author}</bdi></small>
                    </span>
                    {live && <>
                      <BookCover key={book.cover?.public_url} book={book} />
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
                    aria-haspopup="dialog"
                    aria-describedby={book.readers.length > 0 ? descriptionId : undefined}
                    onFocus={() => {
                      setFocusedBook(book.id);
                      setActiveBook(book.id);
                      setRestingBook(null);
                    }}
                    onBlur={() => setFocusedBook(null)}
                    onPointerEnter={(event) => {
                      if (event.pointerType === "mouse" && window.matchMedia?.("(hover: hover) and (pointer: fine)").matches) {
                        setHoveredBook(book.id);
                      }
                    }}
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
                      setHoveredBook(null);
                      if (restingBook === book.id) setRestingBook(null);
                    }}
                    onKeyDown={(event) => handleKeyDown(event, first + column)}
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
