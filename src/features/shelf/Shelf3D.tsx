import { useId, useRef, useState } from "react";
import type { CSSProperties, KeyboardEvent } from "react";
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
  const initials = name.trim().split(/\s+/u).slice(0, 2).map((word) => Array.from(word)[0] ?? "").join("");
  return (
    <span
      className="shelf3d-reader"
      style={{ "--shelf-reader-progress": `${reader.percent ?? 0}%` } as CSSProperties}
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
      ) : <span>{initials.toLocaleUpperCase()}</span>}
    </span>
  );
}

function ReaderBadges({ readers, membersById }: { readers: Reader[]; membersById?: Shelf3DProps["membersById"] }) {
  if (readers.length === 0) return null;
  const shown = readers.length > 2 ? 1 : readers.length;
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
      {readers.length > shown && <span className="shelf3d-overflow">+${readers.length - shown}</span>}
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

// The flat button and keyboard browsing are adapted from BeUI Bookshelf (MIT).
// https://beui.dev/components/motion/bookshelf
export function Shelf3D({ books, selectedBookId, onSelectBook, membersById }: Shelf3DProps) {
  const shelfId = useId();
  const buttons = useRef(new Map<string, HTMLButtonElement>());
  const [restingBook, setRestingBook] = useState<string | null>(null);
  const [hoveredBook, setHoveredBook] = useState<string | null>(null);

  function handleKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    if (event.key === "Escape") {
      setRestingBook(books[index]?.id ?? null);
      return;
    }
    let next = index;
    switch (event.key) {
      case "ArrowRight":
      case "ArrowDown":
        next += 1;
        break;
      case "ArrowLeft":
      case "ArrowUp":
        next -= 1;
        break;
      case "Home":
        next = 0;
        break;
      case "End":
        next = books.length - 1;
        break;
      default:
        return;
    }
    event.preventDefault();
    const book = books[Math.max(0, Math.min(books.length - 1, next))];
    if (book) buttons.current.get(book.id)?.focus();
  }

  if (books.length === 0) return null;

  return (
    <ul className="shelf3d" role="list" aria-label="Bookshelf">
      {books.map((book, index) => {
        const descriptionId = `${shelfId}-${book.id}`;
        const selected = selectedBookId === book.id;
        return (
          <li
            className="shelf3d-slot"
            key={book.id}
            data-selected={selected || undefined}
            data-resting={restingBook === book.id || undefined}
            data-hovered={hoveredBook === book.id || undefined}
            style={{ "--shelf-cloth": bookColor(book.id) } as CSSProperties}
          >
            <span className="shelf3d-volume" aria-hidden="true">
              <span className="shelf3d-spine">
                <bdi>{book.title}</bdi>
                <small><bdi>{book.author}</bdi></small>
              </span>
              <BookCover key={book.cover?.public_url} book={book} />
              <span className="shelf3d-back" />
              <span className="shelf3d-pages shelf3d-fore-edge" />
              <span className="shelf3d-pages shelf3d-head-edge" />
            </span>
            <ReaderBadges readers={book.readers} membersById={membersById} />
            <button
              ref={(button) => {
                if (button) buttons.current.set(book.id, button);
                else buttons.current.delete(book.id);
              }}
              className="shelf3d-hit"
              type="button"
              aria-label={`${book.title}, ${book.author}`}
              aria-pressed={selected}
              aria-haspopup="dialog"
              aria-describedby={book.readers.length > 0 ? descriptionId : undefined}
              onFocus={() => setRestingBook(null)}
              onPointerEnter={(event) => {
                if (event.pointerType === "mouse" || event.pointerType === "pen") setHoveredBook(book.id);
              }}
              onPointerDown={(event) => {
                if (event.pointerType === "touch") setHoveredBook(null);
              }}
              onPointerLeave={() => {
                setHoveredBook(null);
                if (restingBook === book.id) setRestingBook(null);
              }}
              onKeyDown={(event) => handleKeyDown(event, index)}
              onClick={() => {
                setRestingBook(null);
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
}
