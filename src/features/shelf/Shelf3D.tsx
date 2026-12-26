import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties, KeyboardEvent, SyntheticEvent } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { getInitials } from "@/ui/Avatar";
import {
  bookAppearance,
  extractSpinePaletteFromImage,
  getCachedSpinePalette,
  type SpinePalette,
} from "./bookColor";
import { formatReaderStatusLabel } from "./readingStatus";
import type { Card, Member, Reader, Shelf3DProps } from "./types";
import "./shelf3d.css";

type CoverCorsMode = "anonymous" | "none";

function clampCoverRatio(naturalWidth: number, naturalHeight: number) {
  const clamped = Math.max(0.64, Math.min(0.78, naturalWidth / naturalHeight));
  return Math.round(clamped * 100) / 100;
}

function BookCover({
  book,
  onRatio,
  onPalette,
  onCoverLoaded,
}: {
  book: Card;
  onRatio?: (bookId: string, ratio: number) => void;
  onPalette?: (publicUrl: string, palette: SpinePalette) => void;
  onCoverLoaded?: (publicUrl: string, corsMode: CoverCorsMode) => void;
}) {
  const [corsMode, setCorsMode] = useState<CoverCorsMode>("anonymous");
  const [imageFailed, setImageFailed] = useState(false);
  const [imageLoaded, setImageLoaded] = useState(false);
  const imgRef = useRef<HTMLImageElement>(null);
  const coverUrl = book.cover?.public_url;

  const handleImageReady = useCallback(
    (img: HTMLImageElement) => {
      setImageLoaded(true);
      if (coverUrl) {
        onCoverLoaded?.(coverUrl, corsMode);
      }
      if (onRatio && img.naturalWidth > 0 && img.naturalHeight > 0) {
        onRatio(book.id, clampCoverRatio(img.naturalWidth, img.naturalHeight));
      }
      if (onPalette && coverUrl) {
        const cached = getCachedSpinePalette(coverUrl);
        if (cached) {
          onPalette(coverUrl, cached);
        } else if (corsMode === "anonymous") {
          const extracted = extractSpinePaletteFromImage(img, coverUrl);
          if (extracted) {
            onPalette(coverUrl, extracted);
          }
        }
      }
    },
    [book.id, corsMode, coverUrl, onCoverLoaded, onPalette, onRatio],
  );

  useEffect(() => {
    const img = imgRef.current;
    if (img && img.complete && img.naturalWidth > 0) {
      handleImageReady(img);
    }
  }, [handleImageReady, corsMode]);

  const handleLoad = (event: SyntheticEvent<HTMLImageElement>) => {
    handleImageReady(event.currentTarget);
  };

  const handleError = () => {
    if (corsMode === "anonymous") {
      setCorsMode("none");
      return;
    }
    setImageFailed(true);
  };

  return (
    <span className="shelf3d-cover" data-loaded={imageLoaded || undefined}>
      <span className="shelf3d-cover-type">
        <bdi>{book.title}</bdi>
        <small>
          <bdi>{book.author}</bdi>
        </small>
      </span>
      {coverUrl && !imageFailed && (
        <img
          key={corsMode}
          ref={imgRef}
          src={coverUrl}
          alt=""
          decoding="async"
          draggable={false}
          referrerPolicy="no-referrer"
          crossOrigin={corsMode === "anonymous" ? "anonymous" : undefined}
          onLoad={handleLoad}
          onError={handleError}
        />
      )}
    </span>
  );
}

function ReaderBadge({
  name,
  avatar,
  reader,
}: {
  name: string;
  avatar?: string | null;
  reader: Reader;
}) {
  const [imageFailed, setImageFailed] = useState(false);
  return (
    <span
      className="shelf3d-reader"
      style={{ "--shelf-reader-progress": `${reader.percent ?? 0}%` } as CSSProperties}
      title={`${name}: ${formatReaderStatusLabel(reader)}`}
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
      ) : (
        <span>{getInitials(name)}</span>
      )}
    </span>
  );
}

function ReaderBadges({
  readers,
  membersById,
}: {
  readers: Reader[];
  membersById?: Shelf3DProps["membersById"];
}) {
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
      {readers.length > shown && (
        <span className="shelf3d-overflow">+{readers.length - shown}</span>
      )}
    </span>
  );
}

function readerSummary(readers: Reader[], membersById?: Readonly<Record<string, Member>>) {
  const details = readers.slice(0, 3).map((reader) => {
    const name = membersById?.[reader.user_id]?.profile?.display_name ?? "Reader";
    return `${name}: ${formatReaderStatusLabel(reader)}`;
  });
  if (readers.length > 3) details.push(`and ${readers.length - 3} more readers`);
  return details.join(". ");
}

const bookGap = 4;
const compactWidth = 600;
const desktopSpineWidth = 52;
const compactSpineWidth = 44;
const uniformBookScale = 0.96;
const defaultCoverRatio = 0.71;
const defaultDesktopWidth = 720;
const defaultViewportHeight = 768;
const desktopRowHeight = 248;
const compactRowHeight = 204;
const footerReserveHeight = 64;
const crownHeight = 14;

function computeRowsPerPage(
  viewportHeight: number,
  isCompact: boolean,
): number {
  const rowHeight = isCompact ? compactRowHeight : desktopRowHeight;
  const effectiveTop = isCompact ? 132 : 148;
  const available = viewportHeight - effectiveTop - footerReserveHeight - crownHeight;
  if (isCompact) {
    return Math.max(1, Math.min(3, Math.floor(available / rowHeight)));
  }
  if (viewportHeight < 760) return 1;
  const maxRows = viewportHeight >= 1200 ? 3 : 2;
  return Math.max(1, Math.min(maxRows, Math.floor(available / rowHeight)));
}

function buildPageItems(currentPage: number, pageCount: number): Array<number | "ellipsis"> {
  if (pageCount <= 7) {
    return Array.from({ length: pageCount }, (_, index) => index);
  }
  const visible = new Set<number>([0, pageCount - 1]);
  for (let p = currentPage - 1; p <= currentPage + 1; p += 1) {
    if (p >= 0 && p < pageCount) visible.add(p);
  }
  const sorted = [...visible].sort((a, b) => a - b);
  const items: Array<number | "ellipsis"> = [];
  for (let i = 0; i < sorted.length; i += 1) {
    const page = sorted[i]!;
    const prev = sorted[i - 1];
    if (prev !== undefined && page - prev > 1) {
      items.push("ellipsis");
    }
    items.push(page);
  }
  return items;
}

interface ShelfSlot {
  book: Card;
  cloth: string;
  ink: string;
  foil?: string;
  center: number;
  index: number;
  style: CSSProperties;
  binding: number;
  nearEdge: boolean;
  nearLeft: boolean;
}

function arrangeBooks(
  books: Card[],
  width: number,
  compact: boolean,
  coverRatios: Readonly<Record<string, number>>,
  palettes: Readonly<Record<string, SpinePalette>>,
) {
  const rows: ShelfSlot[][] = [];
  const inset = compact ? 14 : 24;
  const usableWidth = Math.max(160, width - inset * 2);
  const bookHeight = compact ? 162 : 200;
  const spine = Math.min(usableWidth, compact ? compactSpineWidth : desktopSpineWidth);
  const basePull = compact ? -8 : -12;
  const maxRight = usableWidth + (compact ? 6 : 12);

  let left = 0;
  let row: ShelfSlot[] = [];

  books.forEach((book, index) => {
    const fallback = bookAppearance(book.id);
    const derived =
      palettes[book.id] ??
      (book.cover?.public_url ? getCachedSpinePalette(book.cover.public_url) : undefined);
    const cloth = derived?.cloth ?? fallback.cloth;
    const ink = derived?.ink ?? fallback.ink;
    const foil = derived?.foil;
    const coverRatio = coverRatios[book.id] ?? defaultCoverRatio;
    const cover = Math.round(bookHeight * coverRatio);

    if (row.length && left + spine > usableWidth) {
      rows.push(row);
      row = [];
      left = 0;
    }

    const projectedRight = left + spine / 2 + (basePull + spine * 0.19 + cover * 0.93) * 1.03;
    const overflow = Math.max(0, projectedRight - maxRight);
    const pullX = Math.max(-left, Math.round(basePull - overflow));

    const slotStyle: Record<string, string | number> = {
      "--shelf-cloth": cloth,
      "--shelf-ink": ink,
      "--shelf-book-size": `${spine}px`,
      "--shelf-book-depth": `${cover}px`,
      "--shelf-book-scale": uniformBookScale,
      "--arrival-delay": `${Math.min(row.length, 12) * 32}ms`,
      "--shelf-book-lean": "0deg",
      "--shelf-pull-x": `${pullX}px`,
    };
    if (foil) {
      slotStyle["--shelf-foil"] = foil;
    }

    row.push({
      book,
      cloth,
      ink,
      foil,
      index,
      center: left + spine / 2,
      nearEdge: overflow > 4 || usableWidth - left - spine < Math.max(cover, 142),
      nearLeft: left < 56,
      binding: (fallback.seed >>> 20) % 5,
      style: slotStyle as CSSProperties,
    });
    left += spine + bookGap;
  });

  if (row.length) rows.push(row);
  return rows;
}

// The flat button and keyboard browsing are adapted from BeUI Bookshelf (MIT).
// https://beui.dev/components/motion/bookshelf
export function Shelf3D({
  books,
  selectedBookId,
  onSelectBook,
  membersById,
  onBookSound,
  resetKey,
}: Shelf3DProps) {
  const shelfId = useId();
  const shelf = useRef<HTMLElement>(null);
  const buttons = useRef(new Map<string, HTMLButtonElement>());
  const restoreFocus = useRef<string | null>(null);
  const anchorBookIdRef = useRef<string | null>(null);
  const prevResetKeyRef = useRef(resetKey);
  const touch = useRef<{ x: number; y: number; moved: boolean }>(null);
  const [size, setSize] = useState({
    outerWidth: 0,
    innerWidth: 0,
    viewportHeight: defaultViewportHeight,
  });
  const [page, setPage] = useState(0);
  const [coverRatios, setCoverRatios] = useState<Record<string, number>>({});
  const [palettesByUrl, setPalettesByUrl] = useState<Record<string, SpinePalette>>({});
  const [loadedCovers, setLoadedCovers] = useState<Record<string, CoverCorsMode>>({});
  const [nearRows, setNearRows] = useState<ReadonlySet<number>>(() => new Set([0]));
  const [activeBook, setActiveBook] = useState<string | null>(null);
  const [focusedBook, setFocusedBook] = useState<string | null>(null);
  const [hoveredBook, setHoveredBook] = useState<string | null>(null);
  const [restingBook, setRestingBook] = useState<string | null>(null);

  const handleCoverRatio = useCallback((bookId: string, ratio: number) => {
    setCoverRatios((current) => {
      if (current[bookId] === ratio) return current;
      return { ...current, [bookId]: ratio };
    });
  }, []);

  const handleCoverPalette = useCallback((publicUrl: string, palette: SpinePalette) => {
    setPalettesByUrl((current) => {
      const existing = current[publicUrl];
      if (
        existing &&
        existing.cloth === palette.cloth &&
        existing.ink === palette.ink &&
        existing.foil === palette.foil
      ) {
        return current;
      }
      return { ...current, [publicUrl]: palette };
    });
  }, []);

  const handleCoverLoaded = useCallback((publicUrl: string, corsMode: CoverCorsMode) => {
    setLoadedCovers((current) => {
      if (current[publicUrl] === corsMode) return current;
      return { ...current, [publicUrl]: corsMode };
    });
  }, []);

  const palettes = useMemo(() => {
    const map: Record<string, SpinePalette> = {};
    for (const book of books) {
      const url = book.cover?.public_url;
      if (!url) continue;
      const palette = palettesByUrl[url] ?? getCachedSpinePalette(url);
      if (palette) {
        map[book.id] = palette;
      }
    }
    return map;
  }, [books, palettesByUrl]);

  const isCompact = size.outerWidth > 0 && size.outerWidth < compactWidth;
  const effectiveWidth = size.innerWidth || defaultDesktopWidth;
  const allRows = useMemo(
    () => arrangeBooks(books, effectiveWidth, isCompact, coverRatios, palettes),
    [books, effectiveWidth, isCompact, coverRatios, palettes],
  );
  const rowsPerPage = computeRowsPerPage(size.viewportHeight, isCompact);
  const pageCount = Math.max(1, Math.ceil(allRows.length / rowsPerPage));
  const clampedPage = Math.max(0, Math.min(page, pageCount - 1));
  const startRow = clampedPage * rowsPerPage;
  const rows = useMemo(
    () => allRows.slice(startRow, startRow + rowsPerPage),
    [allRows, startRow, rowsPerPage],
  );
  const paginated = pageCount > 1;
  const startBookIndex = rows[0]?.[0]?.index ?? 0;
  const lastRow = rows.at(-1);
  const endBookIndex = (lastRow?.at(-1)?.index ?? -1) + 1;
  const visibleBooks = useMemo(
    () => rows.flatMap((slots) => slots.map((slot) => slot.book)),
    [rows],
  );
  const pageItems = useMemo(
    () => (paginated ? buildPageItems(clampedPage, pageCount) : []),
    [paginated, clampedPage, pageCount],
  );
  const hasBooks = allRows.length > 0;
  const tabBook = visibleBooks.find((book) => book.id === activeBook)?.id ?? visibleBooks[0]?.id;

  const goToPage = useCallback(
    (nextPage: number) => {
      const target = Math.max(0, Math.min(nextPage, pageCount - 1));
      anchorBookIdRef.current = allRows[target * rowsPerPage]?.[0]?.book.id ?? null;
      setPage(target);
      setHoveredBook(null);
      setRestingBook(null);
    },
    [allRows, pageCount, rowsPerPage],
  );

  useLayoutEffect(() => {
    if (prevResetKeyRef.current !== resetKey) {
      prevResetKeyRef.current = resetKey;
      anchorBookIdRef.current = books[0]?.id ?? null;
      setPage(0);
      return;
    }
    if (books.length === 0) {
      anchorBookIdRef.current = null;
      if (page !== 0) setPage(0);
      return;
    }
    const anchor = anchorBookIdRef.current;
    if (anchor) {
      const anchorRowIndex = allRows.findIndex((row) =>
        row.some((slot) => slot.book.id === anchor),
      );
      if (anchorRowIndex >= 0) {
        const targetPage = Math.floor(anchorRowIndex / rowsPerPage);
        if (targetPage !== page) setPage(targetPage);
        return;
      }
    }
    const nextClamped = Math.max(0, Math.min(page, pageCount - 1));
    anchorBookIdRef.current =
      allRows[nextClamped * rowsPerPage]?.[0]?.book.id ?? books[0]?.id ?? null;
    if (nextClamped !== page) setPage(nextClamped);
  }, [allRows, books, page, pageCount, resetKey, rowsPerPage]);

  useLayoutEffect(() => {
    const element = shelf.current;
    let lastOuterWidth = 0;
    let lastInnerWidth = 0;
    let lastViewportHeight = 0;

    const measureLayout = () => {
      const viewportHeight = window.innerHeight || defaultViewportHeight;
      if (!element) {
        if (viewportHeight !== lastViewportHeight) {
          lastViewportHeight = viewportHeight;
          setSize((current) => ({ ...current, viewportHeight }));
        }
        return;
      }
      const outerWidth = Math.floor(element.clientWidth);
      const { paddingLeft, paddingRight } = getComputedStyle(element);
      const padding = (parseFloat(paddingLeft) || 0) + (parseFloat(paddingRight) || 0);
      const innerWidth = Math.floor(element.clientWidth - padding);
      if (outerWidth <= 0 || innerWidth <= 0) {
        if (viewportHeight !== lastViewportHeight) {
          lastViewportHeight = viewportHeight;
          setSize((current) => ({ ...current, viewportHeight }));
        }
        return;
      }
      if (
        outerWidth === lastOuterWidth &&
        innerWidth === lastInnerWidth &&
        viewportHeight === lastViewportHeight
      ) {
        return;
      }
      lastOuterWidth = outerWidth;
      lastInnerWidth = innerWidth;
      lastViewportHeight = viewportHeight;
      if (element.contains(document.activeElement)) {
        restoreFocus.current =
          (document.activeElement as HTMLElement).dataset.bookTrigger ?? null;
      }
      setSize({ outerWidth, innerWidth, viewportHeight });
    };

    measureLayout();
    window.addEventListener("resize", measureLayout);

    if (!element || typeof ResizeObserver === "undefined") {
      return () => window.removeEventListener("resize", measureLayout);
    }

    const observer = new ResizeObserver(measureLayout);
    observer.observe(element);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measureLayout);
    };
  }, [hasBooks]);

  useLayoutEffect(() => {
    const bookId = restoreFocus.current;
    restoreFocus.current = null;
    if (bookId && document.activeElement === document.body) {
      buttons.current.get(bookId)?.focus({ preventScroll: true });
    }
  }, [size]);

  useEffect(() => {
    setHoveredBook(null);
  }, [selectedBookId]);

  useEffect(() => {
    if (!shelf.current || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      (entries) => {
        setNearRows((current) => {
          let next: Set<number> | null = null;
          for (const entry of entries) {
            const row = Number((entry.target as HTMLElement).dataset.shelfRow);
            if (entry.isIntersecting) {
              if (!current.has(row)) {
                next ??= new Set(current);
                next.add(row);
              }
            } else if (current.has(row)) {
              next ??= new Set(current);
              next.delete(row);
            }
          }
          return next ?? current;
        });
      },
      { rootMargin: "210px 0px" },
    );
    shelf.current.querySelectorAll("[data-shelf-row]").forEach((row) => observer.observe(row));
    return () => observer.disconnect();
  }, [rows.length, clampedPage]);

  function handleKeyDown(
    event: KeyboardEvent<HTMLButtonElement>,
    row: number,
    slot: ShelfSlot,
  ) {
    if (event.altKey || event.ctrlKey || event.metaKey) {
      return;
    }

    if (event.key === "Escape") {
      setRestingBook(slot.book.id);
      return;
    }

    const localIndex = slot.index - startBookIndex;
    let nextBook: Card | undefined;
    switch (event.key) {
      case "ArrowRight":
        nextBook = visibleBooks[localIndex + 1];
        break;
      case "ArrowLeft":
        nextBook = visibleBooks[localIndex - 1];
        break;
      case "ArrowDown":
      case "ArrowUp": {
        const adjacentRow = rows[row + (event.key === "ArrowDown" ? 1 : -1)];
        const nearest = adjacentRow?.reduce((best, candidate) =>
          Math.abs(candidate.center - slot.center) < Math.abs(best.center - slot.center)
            ? candidate
            : best,
        );
        nextBook = nearest?.book;
        break;
      }
      case "Home":
        nextBook = visibleBooks[0];
        break;
      case "End":
        nextBook = visibleBooks.at(-1);
        break;
      default:
        return;
    }
    event.preventDefault();
    if (nextBook) buttons.current.get(nextBook.id)?.focus();
  }

  if (!hasBooks) return null;

  return (
    <section
      ref={shelf}
      className="shelf3d"
      aria-label="Bookshelf"
      dir="ltr"
      data-compact={isCompact ? true : undefined}
      data-paginated={paginated ? true : undefined}
      style={{ "--shelf-gap": `${bookGap}px` } as CSSProperties}
    >
      {rows.map((slots, row) => {
        const isFirstRow = row === 0;
        const live =
          typeof IntersectionObserver === "undefined" ||
          nearRows.has(row) ||
          slots.some(
            ({ book }) =>
              book.id === focusedBook ||
              book.id === hoveredBook ||
              book.id === selectedBookId,
          );
        const shelfNumber = String(startRow + row + 1).padStart(2, "0");
        const countLabel = slots.length === 1 ? "1 book" : `${slots.length} books`;

        return (
          <div
            className="shelf3d-bay"
            key={startRow + row}
            data-shelf-row={row}
            data-first-row={isFirstRow || undefined}
          >
            <ul className="shelf3d-row" role="list">
              {slots.map((slot) => {
                const { book, nearEdge, nearLeft, binding, style } = slot;
                const descriptionId = `${shelfId}-${book.id}`;
                const selected = selectedBookId === book.id;
                const coverUrl = book.cover?.public_url;
                const loadedCoverCors = coverUrl ? loadedCovers[coverUrl] : undefined;
                const hasEmblem = Boolean(coverUrl && loadedCoverCors);

                return (
                  <li
                    className="shelf3d-slot"
                    key={book.id}
                    data-binding={binding}
                    data-first-row={isFirstRow || undefined}
                    data-has-emblem={hasEmblem || undefined}
                    data-near-edge={nearEdge || undefined}
                    data-near-left={nearLeft || undefined}
                    data-hovered={hoveredBook === book.id || undefined}
                    data-selected={selected || undefined}
                    data-resting={restingBook === book.id || undefined}
                    style={style}
                  >
                    <span className="shelf3d-volume" aria-hidden="true">
                      <span className="shelf3d-spine">
                        <bdi>{book.title}</bdi>
                        <small>
                          <bdi>{book.author}</bdi>
                        </small>
                        {hasEmblem && coverUrl && (
                          <span className="shelf3d-spine-emblem">
                            <img
                              src={coverUrl}
                              alt=""
                              decoding="async"
                              draggable={false}
                              referrerPolicy="no-referrer"
                              crossOrigin={
                                loadedCoverCors === "anonymous" ? "anonymous" : undefined
                              }
                            />
                          </span>
                        )}
                      </span>
                      {live && (
                        <>
                          <BookCover
                            key={coverUrl}
                            book={book}
                            onRatio={handleCoverRatio}
                            onPalette={handleCoverPalette}
                            onCoverLoaded={handleCoverLoaded}
                          />
                          <span className="shelf3d-back" />
                          <span className="shelf3d-pages shelf3d-fore-edge" />
                          <span className="shelf3d-pages shelf3d-head-edge" />
                        </>
                      )}
                    </span>

                    <span className="shelf3d-tooltip" aria-hidden="true">
                      <strong dir="auto">{book.title}</strong>
                      <span dir="auto">{book.author}</span>
                      {live && book.readers.length > 0 && (
                        <span className="shelf3d-tooltip-readers">
                          <span className="shelf3d-tooltip-avatars">
                            {book.readers.slice(0, 3).map((reader) => {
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
                          </span>
                          <span className="shelf3d-tooltip-reader-names">
                            {book.readers
                              .slice(0, 2)
                              .map((r) => membersById?.[r.user_id]?.profile?.display_name?.split(" ")[0] ?? "Reader")
                              .join(", ")}
                            {book.readers.length > 2 ? ` +${book.readers.length - 2}` : ""}
                          </span>
                        </span>
                      )}
                    </span>

                    {live && (
                      <ReaderBadges readers={book.readers} membersById={membersById} />
                    )}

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
                      onBlur={() =>
                        setFocusedBook((current) => (current === book.id ? null : current))
                      }
                      onPointerDown={(event) => {
                        touch.current =
                          event.pointerType === "touch"
                            ? { x: event.clientX, y: event.clientY, moved: false }
                            : null;
                      }}
                      onPointerMove={(event) => {
                        if (
                          touch.current &&
                          Math.hypot(
                            event.clientX - touch.current.x,
                            event.clientY - touch.current.y,
                          ) > 10
                        ) {
                          touch.current.moved = true;
                        }
                      }}
                      onPointerCancel={() => {
                        if (touch.current) touch.current.moved = true;
                      }}
                      onPointerEnter={(event) => {
                        if (event.pointerType !== "touch") {
                          setHoveredBook(book.id);
                          if (restingBook === book.id) setRestingBook(null);
                        }
                      }}
                      onPointerLeave={() => {
                        setHoveredBook((current) => (current === book.id ? null : current));
                        if (restingBook === book.id) setRestingBook(null);
                      }}
                      onKeyDown={(event) => handleKeyDown(event, row, slot)}
                      onClick={(event) => {
                        const dragged = event.detail > 0 && touch.current?.moved;
                        touch.current = null;
                        if (dragged) return;
                        setHoveredBook(null);
                        setRestingBook(null);
                        onBookSound?.();
                        const anchor =
                          event.currentTarget.closest(".shelf3d-slot") ?? event.currentTarget;
                        const box = anchor.getBoundingClientRect();
                        onSelectBook(book.id, {
                          book,
                          rect: {
                            left: box.left,
                            top: box.top,
                            width: box.width,
                            height: box.height,
                          },
                          cloth: slot.cloth,
                          ink: slot.ink,
                          foil: slot.foil,
                        });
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
            <div className="shelf3d-plank" aria-hidden="true">
              <span className="shelf3d-plaque">
                Shelf {shelfNumber} · {countLabel}
              </span>
            </div>
          </div>
        );
      })}
      {paginated && (
        <div className="shelf3d-footer">
          <p
            className="shelf3d-footer-summary"
            role="status"
            aria-live="polite"
            aria-atomic="true"
          >
            Books {startBookIndex + 1}–{endBookIndex} of {books.length}
          </p>
          <nav className="shelf3d-pager" aria-label="Shelf pages">
            <button
              type="button"
              className="shelf3d-page-btn"
              aria-label="Previous page"
              disabled={clampedPage === 0}
              onClick={() => goToPage(clampedPage - 1)}
            >
              <ChevronLeft className="inline" size={14} aria-hidden="true" /> Prev
            </button>
            <span className="shelf3d-pager-sep" aria-hidden="true">
              |
            </span>
            {pageItems.map((item, idx) =>
              item === "ellipsis" ? (
                <span key={`e-${idx}`} className="shelf3d-page-ellipsis" aria-hidden="true">
                  …
                </span>
              ) : (
                <button
                  key={item}
                  type="button"
                  className="shelf3d-page-btn"
                  aria-label={`Page ${item + 1}`}
                  aria-current={item === clampedPage ? "page" : undefined}
                  onClick={() => goToPage(item)}
                >
                  {item + 1}
                </button>
              ),
            )}
            <span className="shelf3d-pager-sep" aria-hidden="true">
              |
            </span>
            <button
              type="button"
              className="shelf3d-page-btn"
              aria-label="Next page"
              disabled={clampedPage >= pageCount - 1}
              onClick={() => goToPage(clampedPage + 1)}
            >
              Next <ChevronRight className="inline" size={14} aria-hidden="true" />
            </button>
          </nav>
        </div>
      )}
    </section>
  );
}
