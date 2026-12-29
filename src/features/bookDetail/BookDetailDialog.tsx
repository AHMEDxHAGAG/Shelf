import {lazy,Suspense} from "react";
const OpenBookPanel=lazy(()=>import("../publicLibrary/OpenBookPanel"));
import { PrivateNotesBoard } from "@/features/notes/PrivateNotesBoard";
import { StudyControls } from "@/features/study/StudyControls";
import { ShelfPicker } from "@/features/library/ReaderTools";
import { DeskControls } from "@/features/library/deskTransition";
import { useEffect, useId, useMemo, useRef, useState, type FormEvent, type KeyboardEvent as ReactKeyboardEvent } from "react";
import {
  ArrowLeft,
  Bookmark,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Circle,
  Eye,
  Library,
  ListOrdered,
  MessageSquare,
  MoreHorizontal,
  NotebookPen,
  Pencil,
  Pin,
  Plus,
  RotateCcw,
  Search,
  SquarePen,
  Trash2,
  X,
} from "lucide-react";
import { ApiError, api } from "@/api/client";
import type { components } from "@/api/generated/schema";
import {
  ChapterEditor,
  MAX_CHAPTERS,
  MAX_CHAPTER_TITLE_LENGTH,
  MissingTocActions,
  createChapterRow,
  rowsToChapterInputs,
  validateChapterPageRanges,
  type ChapterEditorRow,
} from "@/features/chapters";
import { parseOptionalIsbn13 } from "@/features/bookForm/isbn";
import {
  CHAPTERS_PANEL_MIN_WIDTH,
  useResizableChaptersPanel,
} from "./useResizableChaptersPanel";
import {
  Avatar,
  BookCover,
  Button,
  Dialog,
  ErrorBanner,
  LoadingState,
  SelectMenu,
  cx,
  getInitials,
} from "@/ui";
import { handleTabKeys } from "@/ui/tabKeys";

import { DeleteEditionDialog, EditEditionModal } from "./EditionDialogs";
import { PageBookmark } from "./PageBookmark";
import { PrivatePdfPanel, type PageSyncOptions, type PageSyncResult } from "@/features/pdfs";
import { BookReviewsSection } from "@/features/reviews";
import { BookDiscussionsSection } from "@/features/discussions";
import { BookOrganizationSection, type Collection } from "@/features/collections";
import {
  READING_STATUS_META,
  READING_STATUS_OPTIONS,
  type ReadingStatus,
} from "@/features/shelf/readingStatus";

export type { PageSyncOptions, PageSyncResult };

type Book = components["schemas"]["Book"];
type Chapter = components["schemas"]["Chapter"];
type Edition = components["schemas"]["Edition"];
type EditionDraft = components["schemas"]["EditionDraft"];
type Member = components["schemas"]["Member"];
type Mine = components["schemas"]["Mine"];
type Progress = components["schemas"]["Progress"];
type Reader = components["schemas"]["Reader"];

export type ChapterPositionMode = "current" | "finished" | "reset";

export interface BookDetailDialogProps {
  inLibrary?: boolean;
  onOpenShelf?: () => void;
  open: boolean;
  onClose: () => void;
  book: Book | null;
  progress: Progress | null;
  edition: Edition | null;
  membersById: Readonly<Record<string, Member>>;
  currentUserId: string | null;
  canTrackProgress: boolean;
  spaceId?: string;
  onOpenPortfolio?: (handle: string) => void;
  collections?: Collection[];
  onCollectionsChange?: (next: Collection[]) => void;
  onBookUpdated?: (updated: Book) => void;
  initialChapterId?: string | null;
  openToChapters?: boolean;
  canAddBooks?: boolean;
  canEditBooks?: boolean;
  canDeleteBooks?: boolean;
  isLoading?: boolean;
  error?: string | null;
  onRetry?: () => void;
  onTrackProgress?: (editionId: string) => Promise<void> | void;
  onToggleChapter?: (chapterId: string, checked: boolean) => Promise<void> | void;
  onToggleChaptersBatch?: (
    changes: readonly { chapterId: string; checked: boolean }[],
  ) => Promise<void> | void;
  onSetPosition?: (
    mode: ChapterPositionMode,
    chapterId?: string | null,
  ) => Promise<boolean | void> | boolean | void;
  onSetStatus?: (status: ReadingStatus) => Promise<boolean | void> | boolean | void;
  onStopTracking?: () => Promise<boolean | void> | boolean | void;
  onSetPageBookmark?: (chapterId: string | null, page: number | null) => Promise<boolean>;
  onSyncReadingPage?: (page: number, options?: PageSyncOptions) => Promise<PageSyncResult>;
  onMoveToChapterAndPage?: (chapterId: string, page: number) => Promise<boolean>;
  onSelectEdition?: (editionId: string) => Promise<void> | void;
  onEditMetadata?: () => void;
  onEditChapters?: () => void;
  onEditionCreated?: (edition: Edition) => void;
  onEditionUpdated?: (edition: Edition) => void;
  onEditionDeleted?: (editionId: string, migratedToEditionId: string | null) => void;
  onDeleted?: (bookId: string) => void;
  pendingChapterIds?: ReadonlySet<string> | readonly string[];
  isTrackingPending?: boolean;
  progressBusy?: boolean;
  optimisticCheck?: { id: string; checked: boolean };
  optimisticChecks?: Readonly<Record<string, boolean>>;
  onPdfReadingChange?: (active: boolean) => void;
  manualReading?: boolean;
  onStartManualReading?: () => void;
  onStopManualReading?: () => void;
}

type ReaderTone = {
  ring: string;
  soft: string;
  text: string;
};

const CHAPTER_RANGE_SIZE = 20;
const COLLAPSED_READER_LIMIT = 6;
const MAX_EDITION_LABEL_LENGTH = 200;

function handleMenuKeyDown(
  event: ReactKeyboardEvent<HTMLElement>,
  itemSelector: string,
  onCloseMenu: () => void,
) {
  if (event.key === "Tab") {
    onCloseMenu();
    return;
  }
  if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
  const items = Array.from(
    event.currentTarget.querySelectorAll<HTMLButtonElement>(itemSelector),
  );
  if (items.length === 0) return;
  event.preventDefault();
  const currentIndex = items.indexOf(document.activeElement as HTMLButtonElement);
  let nextIndex = 0;
  if (event.key === "Home") nextIndex = 0;
  else if (event.key === "End") nextIndex = items.length - 1;
  else if (event.key === "ArrowDown") {
    nextIndex = currentIndex < 0 ? 0 : (currentIndex + 1) % items.length;
  } else {
    nextIndex =
      currentIndex < 0 ? items.length - 1 : (currentIndex - 1 + items.length) % items.length;
  }
  items[nextIndex]?.focus();
}

const mobileTabByBookId = new Map<string, "circle" | "chapters">();

const selfTone: ReaderTone = {
  ring: "var(--shelf-reader-self-ring)",
  soft: "var(--shelf-reader-self-soft)",
  text: "var(--shelf-reader-self-text)",
};

const friendTones: readonly ReaderTone[] = [
  { ring: "var(--shelf-reader-0-ring)", soft: "var(--shelf-reader-0-soft)", text: "var(--shelf-reader-0-text)" },
  { ring: "var(--shelf-reader-1-ring)", soft: "var(--shelf-reader-1-soft)", text: "var(--shelf-reader-1-text)" },
  { ring: "var(--shelf-reader-2-ring)", soft: "var(--shelf-reader-2-soft)", text: "var(--shelf-reader-2-text)" },
  { ring: "var(--shelf-reader-3-ring)", soft: "var(--shelf-reader-3-soft)", text: "var(--shelf-reader-3-text)" },
  { ring: "var(--shelf-reader-4-ring)", soft: "var(--shelf-reader-4-soft)", text: "var(--shelf-reader-4-text)" },
];

type ResolvedChapterStatus =
  | { kind: "no_chapters" }
  | { kind: "page"; page: number; percent: number | null }
  | { kind: "finished" }
  | { kind: "chapter"; id: string | null; title: string; number: number }
  | { kind: "not_started" };

interface ResolvedReader {
  reader: Reader;
  displayName: string;
  shortName: string;
  avatarUrl: string | null;
  portfolioHandle: string | null;
  editionLabel: string;
  isYou: boolean;
  hasChapters: boolean;
  tone: ReaderTone;
  chapterStatus: ResolvedChapterStatus;
}

interface ReaderDelta {
  text: string;
  tone: "ahead" | "same" | "behind" | "finished" | "muted" | "self";
}

interface BackwardJumpConfirmation {
  chapter: Chapter;
  chapterNumber: number;
  uncheckCount: number;
}

function hashSeed(value: string): number {
  let hash = 0;
  for (let i = 0; i < value.length; i += 1) {
    hash = (hash * 31 + value.charCodeAt(i)) | 0;
  }
  return Math.abs(hash);
}

function getReaderTone(userId: string, isYou: boolean): ReaderTone {
  if (isYou) return selfTone;
  return friendTones[hashSeed(userId) % friendTones.length] ?? friendTones[0]!;
}

function firstName(displayName: string): string {
  const trimmed = displayName.trim();
  if (!trimmed) return "Reader";
  return trimmed.split(/\s+/)[0] ?? trimmed;
}

function cleanEditionLabel(label: string, bookTitle?: string): string {
  let cleaned = label.replace(/\s*·\s*OL[0-9A-Z]+M$/i, "").trim();
  if (bookTitle) {
    const prefix = bookTitle.trim().toLowerCase();
    const lower = cleaned.toLowerCase();
    if (lower.startsWith(prefix + " · ")) {
      const rest = cleaned.slice(prefix.length + 3).trim();
      if (rest) cleaned = rest;
    } else if (lower.startsWith(prefix + ": ")) {
      // Drop duplicated "Title: Truncated Subtitle," prefixes before the first metadata dot.
      const dotIdx = cleaned.indexOf(" · ");
      if (dotIdx > 0) {
        const afterDot = cleaned.slice(dotIdx + 3).trim();
        if (afterDot) cleaned = afterDot;
      }
    }
  }
  cleaned = cleaned.replace(/[,;]\s*·/g, " ·").replace(/\s+·\s+·\s+/g, " · ").replace(/[,;]\s*$/, "").trim();
  return cleaned || label;
}

function formatChapterPageRange(startPage?: number | null, endPage?: number | null): string | null {
  if (startPage != null && endPage != null) {
    return startPage === endPage ? `p. ${startPage}` : `pp. ${startPage}–${endPage}`;
  }
  if (startPage != null) return `p. ${startPage}`;
  if (endPage != null) return `to p. ${endPage}`;
  return null;
}

function findChapterForPage(chapters: readonly Chapter[], page: number): Chapter | null {
  const exact = chapters.find(
    (ch) => ch.start_page != null && ch.end_page != null && page >= ch.start_page && page <= ch.end_page,
  );
  if (exact) return exact;
  let candidate: Chapter | null = null;
  for (const ch of chapters) {
    if (ch.start_page == null) continue;
    if (ch.start_page <= page) {
      if (ch.end_page == null || page <= ch.end_page) {
        candidate = ch;
      }
    } else {
      break;
    }
  }
  return candidate;
}

function resolveReaderChapter(
  reader: Reader,
  isYou: boolean,
  mine: Mine | null,
  edition: Edition | null,
  sortedChapters: readonly Chapter[],
  effectiveCheckedSet: ReadonlySet<string>,
  optimisticCheck?: { id: string; checked: boolean },
): ResolvedChapterStatus {
  if (reader.status === "finished" && !optimisticCheck) {
    return { kind: "finished" };
  }
  if (reader.total === 0) {
    if (reader.current_page !== undefined) {
      return { kind: "page", page: reader.current_page, percent: reader.percent };
    }
    return { kind: "no_chapters" };
  }
  if (reader.percent === null) {
    return { kind: "no_chapters" };
  }
  if (isYou && edition && mine && mine.edition_id === edition.id && sortedChapters.length > 0) {
    if (sortedChapters.every((ch) => effectiveCheckedSet.has(ch.id))) {
      return { kind: "finished" };
    }
    if (!optimisticCheck && mine.current_chapter_id) {
      const explicit = sortedChapters.find((ch) => ch.id === mine.current_chapter_id);
      if (explicit) {
        return {
          kind: "chapter",
          id: explicit.id,
          title: explicit.title,
          number: explicit.position + 1,
        };
      }
    }
    if (effectiveCheckedSet.size > 0) {
      const next = sortedChapters.find((ch) => !effectiveCheckedSet.has(ch.id));
      if (!next) return { kind: "finished" };
      return {
        kind: "chapter",
        id: next.id,
        title: next.title,
        number: next.position + 1,
      };
    }
    return { kind: "not_started" };
  }
  if (reader.done >= reader.total) {
    return { kind: "finished" };
  }
  if (reader.current_chapter_title) {
    return {
      kind: "chapter",
      id: reader.current_chapter_id ?? null,
      title: reader.current_chapter_title,
      number: (reader.current_chapter_position ?? reader.done) + 1,
    };
  }
  if (edition && reader.edition_id === edition.id && sortedChapters.length > 0) {
    if (reader.done > 0 && reader.done < sortedChapters.length) {
      const fallback = sortedChapters[reader.done];
      if (fallback) {
        return {
          kind: "chapter",
          id: fallback.id,
          title: fallback.title,
          number: reader.done + 1,
        };
      }
    }
  }
  return { kind: "not_started" };
}

function getReaderChapterIndex(
  item: ResolvedReader,
  edition: Edition | null,
  sortedChapters: readonly Chapter[],
): number {
  if (!edition || sortedChapters.length === 0) return -1;
  if (item.reader.edition_id !== edition.id) return -1;
  const status = item.chapterStatus;
  if (status.kind !== "chapter") return -1;
  if (status.id) {
    const byId = sortedChapters.findIndex((ch) => ch.id === status.id);
    if (byId >= 0) return byId;
  }
  const byPos = sortedChapters.findIndex((ch) => ch.position === status.number - 1);
  if (byPos >= 0) return byPos;
  if (status.number >= 1 && status.number <= sortedChapters.length) {
    return status.number - 1;
  }
  return -1;
}

function computeReaderDelta(
  item: ResolvedReader,
  edition: Edition | null,
  trackingViewedEdition: boolean,
  myCurrentChapterNumber: number | null,
  myFinished: boolean,
  effectiveDoneCount: number,
  totalChapters: number,
): ReaderDelta | null {
  const { reader, chapterStatus } = item;

  if (item.isYou) {
    if (chapterStatus.kind === "page") {
      return {
        text: reader.percent !== null ? `${reader.percent}%` : `p. ${chapterStatus.page}`,
        tone: "self",
      };
    }
    if (!item.hasChapters) return null;
    if (chapterStatus.kind === "finished") {
      return { text: `${reader.total}/${reader.total}`, tone: "finished" };
    }
    const done = trackingViewedEdition ? effectiveDoneCount : reader.done;
    const total = trackingViewedEdition && totalChapters > 0 ? totalChapters : reader.total;
    return { text: `${done}/${total}`, tone: "self" };
  }

  if (edition && reader.edition_id !== edition.id) {
    return { text: "Other edition", tone: "muted" };
  }
  if (chapterStatus.kind === "page") {
    return {
      text: reader.percent !== null ? `${reader.percent}%` : `p. ${chapterStatus.page}`,
      tone: "muted",
    };
  }
  if (!item.hasChapters || chapterStatus.kind === "no_chapters") {
    return null;
  }
  if (chapterStatus.kind === "finished") {
    return { text: "Finished", tone: "finished" };
  }
  if (chapterStatus.kind === "not_started") {
    return { text: "Not started", tone: "muted" };
  }

  // Friend is actively reading a chapter on the same viewed edition.
  if (trackingViewedEdition) {
    if (myFinished) {
      const behindCount = Math.max(1, reader.total - reader.done);
      return { text: `${behindCount} behind`, tone: "behind" };
    }
    if (myCurrentChapterNumber !== null) {
      const diff = chapterStatus.number - myCurrentChapterNumber;
      if (diff > 0) return { text: `+${diff} ahead`, tone: "ahead" };
      if (diff === 0) return { text: "Same chapter", tone: "same" };
      return { text: `${Math.abs(diff)} behind`, tone: "behind" };
    }
  }

  return { text: `${reader.done}/${reader.total}`, tone: "muted" };
}

function MiniReaderDot({
  name,
  avatarUrl,
  tone,
  size = "sm",
  active = false,
  className,
}: {
  name: string;
  avatarUrl: string | null;
  tone: ReaderTone;
  size?: "xs" | "sm";
  active?: boolean;
  className?: string;
}) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);

  useEffect(() => {
    setFailedUrl(null);
  }, [avatarUrl]);

  const showImage = Boolean(avatarUrl) && failedUrl !== avatarUrl;
  const dim = size === "xs" ? "h-4.5 w-4.5 text-[9px]" : "h-5.5 w-5.5 text-[9px]";
  const ringShadow = active
    ? `0 0 0 2px var(--shelf-surface), 0 0 0 4px ${tone.ring}`
    : `0 0 0 1.5px ${tone.ring}, var(--shelf-shadow-sm)`;

  if (showImage && avatarUrl) {
    return (
      <img
        src={avatarUrl}
        alt=""
        aria-hidden="true"
        referrerPolicy="no-referrer"
        loading="lazy"
        decoding="async"
        onError={() => setFailedUrl(avatarUrl)}
        style={{ boxShadow: ringShadow }}
        className={cx("shrink-0 rounded-full object-cover", dim, className)}
      />
    );
  }

  return (
    <span
      aria-hidden="true"
      style={{
        backgroundColor: tone.soft,
        color: tone.text,
        boxShadow: ringShadow,
      }}
      className={cx(
        "inline-flex shrink-0 items-center justify-center rounded-full bg-surface font-semibold select-none",
        dim,
        className,
      )}
    >
      {getInitials(name)}
    </span>
  );
}

interface AddEditionModalProps {
  open: boolean;
  onClose: () => void;
  spaceId: string;
  bookId: string;
  bookTitle?: string;
  bookAuthor?: string;
  olWorkId?: string | null;
  onCreated: (edition: Edition) => void;
}

function AddEditionModal({
  open,
  onClose,
  spaceId,
  bookId,
  bookTitle,
  bookAuthor,
  olWorkId,
  onCreated,
}: AddEditionModalProps) {
  const [label, setLabel] = useState("");
  const [isbn13, setIsbn13] = useState("");
  const [olEditionId, setOlEditionId] = useState("");
  const [pages, setPages] = useState("");
  const [rows, setRows] = useState<ChapterEditorRow[]>(() => [createChapterRow()]);
  const [tocSource, setTocSource] = useState<EditionDraft["toc_source"]>("manual");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const labelId = useId();
  const isbnId = useId();
  const olEdId = useId();
  const pagesId = useId();

  useEffect(() => {
    if (!open) return;
    setLabel("");
    setIsbn13("");
    setOlEditionId("");
    setPages("");
    setRows([createChapterRow()]);
    setTocSource("manual");
    setSaving(false);
    setError(null);
  }, [open]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;

    const trimmedLabel = label.trim();
    if (!trimmedLabel) {
      setError("Edition label is required.");
      return;
    }
    if (Array.from(trimmedLabel).length > MAX_EDITION_LABEL_LENGTH) {
      setError(`Edition label must be ${MAX_EDITION_LABEL_LENGTH} characters or fewer.`);
      return;
    }

    let parsedPages: number | null = null;
    const trimmedPages = pages.trim();
    if (trimmedPages) {
      const numeric = Number(trimmedPages);
      if (!Number.isInteger(numeric) || numeric < 1 || numeric > 100_000) {
        setError("Pages must be a whole number between 1 and 100,000.");
        return;
      }
      parsedPages = numeric;
    }

    const chapterPageError = validateChapterPageRanges(rows, parsedPages);
    if (chapterPageError) {
      setError(chapterPageError);
      return;
    }
    const chapters = rowsToChapterInputs(rows).map((ch) => ({
      title: ch.title,
      ...(ch.start_page != null ? { start_page: ch.start_page } : {}),
      ...(ch.end_page != null ? { end_page: ch.end_page } : {}),
    }));
    if (chapters.length > MAX_CHAPTERS) {
      setError(`An edition can have at most ${MAX_CHAPTERS} chapters.`);
      return;
    }
    if (chapters.some((ch) => Array.from(ch.title).length > MAX_CHAPTER_TITLE_LENGTH)) {
      setError(`Each chapter title must be ${MAX_CHAPTER_TITLE_LENGTH} characters or fewer.`);
      return;
    }

    setSaving(true);
    setError(null);
    try {
      const { data } = await api.POST("/spaces/{spaceId}/books/{bookId}/editions", {
        params: { path: { spaceId, bookId } },
        body: {
          label: trimmedLabel,
          isbn13: isbn13.trim() || null,
          ol_edition_id: olEditionId.trim() || null,
          pages: parsedPages,
          toc_source: tocSource,
          chapters,
        },
      });
      if (!data) throw new Error("Could not create edition.");
      onCreated(data);
    } catch (cause) {
      if (cause instanceof ApiError && cause.code === "duplicate_book") {
        setError("Another book or edition on this shelf already uses that ISBN or edition ID.");
      } else if (cause instanceof ApiError && cause.code === "identity_conflict") {
        setError("Those edition identifiers conflict with another book.");
      } else {
        setError(cause instanceof ApiError ? cause.message : "Could not add edition.");
      }
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Add edition"
      description="Attach another edition with its own optional ISBN, page count, and chapters."
      size="lg"
      dismissible={!saving}
    >
      <form onSubmit={(event) => void handleSubmit(event)} noValidate className="space-y-4">
        {error ? <ErrorBanner message={error} onDismiss={() => setError(null)} /> : null}

        <div className="grid gap-4 sm:grid-cols-[1fr_9rem]">
          <div>
            <label htmlFor={labelId} className="block text-sm font-medium text-ink">
              Edition label <span className="text-accent">*</span>
            </label>
            <input
              id={labelId}
              type="text"
              required
              value={label}
              onChange={(event) => setLabel(event.target.value)}
              placeholder="e.g. Hardcover, Audiobook"
              className="mt-1.5 min-h-11 w-full rounded-lg border border-line bg-canvas/50 px-3.5 py-2 text-base text-ink placeholder:text-muted/70 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent"
            />
          </div>

          <div>
            <label htmlFor={pagesId} className="block text-sm font-medium text-ink">
              Pages <span className="font-normal text-muted">(optional)</span>
            </label>
            <input
              id={pagesId}
              type="number"
              inputMode="numeric"
              min={1}
              max={100_000}
              step={1}
              value={pages}
              onChange={(event) => setPages(event.target.value)}
              className="mt-1.5 min-h-11 w-full rounded-lg border border-line bg-canvas/50 px-3.5 py-2 text-base text-ink focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent"
            />
          </div>
        </div>

        <div>
          <label htmlFor={isbnId} className="block text-sm font-medium text-ink">
            ISBN-10 or ISBN-13 <span className="font-normal text-muted">(optional)</span>
          </label>
          <input
            id={isbnId}
            type="text"
            value={isbn13}
            onChange={(event) => setIsbn13(event.target.value)}
            className="mt-1.5 min-h-11 w-full rounded-lg border border-line bg-canvas/50 px-3.5 py-2 text-sm text-ink focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent sm:max-w-xs"
          />
        </div>

        <details open={Boolean(olEditionId.trim())} className="rounded-lg border border-line/70 bg-canvas/35 px-3.5 py-2.5">
          <summary className="cursor-pointer text-xs font-medium text-muted hover:text-ink">
            Advanced catalog IDs
          </summary>
          <div className="mt-3">
            <label htmlFor={olEdId} className="block text-sm font-medium text-ink">
              Open Library edition ID <span className="font-normal text-muted">(optional)</span>
            </label>
            <input
              id={olEdId}
              type="text"
              value={olEditionId}
              onChange={(event) => setOlEditionId(event.target.value)}
              placeholder="e.g. OL7353617M"
              className="mt-1.5 min-h-11 w-full rounded-lg border border-line bg-canvas/50 px-3.5 py-2 text-sm text-ink placeholder:text-muted/70 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent"
            />
          </div>
        </details>

        <ChapterEditor
          rows={rows}
          tocSource={tocSource}
          maxPage={pages.trim() && Number.isInteger(Number(pages.trim())) ? Number(pages.trim()) : null}
          lookupKey={JSON.stringify([spaceId, bookId, bookTitle, bookAuthor, olWorkId, isbn13, olEditionId])}
          onFetchChapters={
            bookTitle?.trim()
              ? async (signal) => {
                  const parsedIsbn = parseOptionalIsbn13(isbn13);
                  const validIsbn = parsedIsbn.ok ? parsedIsbn.value : null;
                  const { data } = await api.GET("/spaces/{spaceId}/chapters/suggest", {
                    signal,
                    params: {
                      path: { spaceId },
                      query: {
                        title: bookTitle.trim(),
                        ...(bookAuthor?.trim() ? { author: bookAuthor.trim() } : {}),
                        ...(olWorkId?.trim() ? { ol_work_id: olWorkId.trim() } : {}),
                        ...(olEditionId.trim() ? { ol_edition_id: olEditionId.trim() } : {}),
                        ...(validIsbn ? { isbn13: validIsbn } : {}),
                      },
                    },
                  });
                  return {
                    chapters: data?.chapters ?? [],
                    source: data?.source ?? null,
                    match_level: data?.match_level ?? null,
                    source_label: data?.source_label ?? null,
                  };
                }
              : undefined
          }
          canFetchChapters={Boolean(bookTitle?.trim())}
          disabled={saving}
          onChange={(nextRows, nextSource) => {
            setRows(nextRows);
            setTocSource(nextSource);
          }}
          className="border-t border-line/80 pt-4"
        />

        <div className="flex flex-col-reverse gap-2 border-t border-line/80 pt-4 sm:flex-row sm:justify-end">
          <Button variant="secondary" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" disabled={saving}>
            {saving ? "Adding edition..." : "Add edition"}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

export function BookDetailDialog({
  inLibrary,
  onOpenShelf,
  open,
  onClose,
  book,
  progress,
  edition,
  membersById,
  currentUserId,
  canTrackProgress,
  spaceId,
  onOpenPortfolio,
  collections = [],
  onCollectionsChange,
  onBookUpdated,
  initialChapterId = null,
  openToChapters = false,
  canAddBooks = false,
  canEditBooks = false,
  canDeleteBooks = false,
  isLoading = false,
  error = null,
  onRetry,
  onTrackProgress,
  onToggleChapter,
  onToggleChaptersBatch,
  onSetPosition,
  onSetStatus,
  onStopTracking,
  onSetPageBookmark,
  onSyncReadingPage,
  onMoveToChapterAndPage,
  onSelectEdition,
  onEditMetadata,
  onEditChapters,
  onEditionCreated,
  onEditionUpdated,
  onEditionDeleted,
  onDeleted,
  pendingChapterIds,
  isTrackingPending = false,
  progressBusy = false,
  optimisticCheck,
  optimisticChecks,
  onPdfReadingChange,
  manualReading = false,
  onStartManualReading,
  onStopManualReading,
}: BookDetailDialogProps) {
  const [notesOpen, setNotesOpen] = useState(false);
  useEffect(() => setNotesOpen(false), [book?.id, open]);
  const sectionRef = useRef<HTMLElement>(null);
  const manageDetailsRef = useRef<HTMLDetailsElement>(null);
  const manageSummaryRef = useRef<HTMLElement>(null);
  const manageMenuPopupRef = useRef<HTMLDivElement>(null);
  const bookmarkMenuRef = useRef<HTMLDivElement>(null);
  const bookmarkMenuButtonRef = useRef<HTMLButtonElement>(null);
  const bookmarkMenuPopupRef = useRef<HTMLDivElement>(null);
  const chapterRowRefs = useRef<Map<string, HTMLLIElement>>(new Map());
  const chapterScrollRef = useRef<HTMLDivElement>(null);
  const pendingScrollChapterRef = useRef<string | null>(null);
  const autoAnchorKeyRef = useRef<string | null>(null);
  const feedbackTimerRef = useRef<number | null>(null);
  const lastToggledChapterIdRef = useRef<string | null>(null);

  useEffect(() => {
    lastToggledChapterIdRef.current = null;
  }, [book?.id, edition?.id]);

  const titleId = useId();
  const authorId = useId();
  const editionSelectId = useId();
  const friendsHeadingId = useId();
  const chaptersHeadingId = useId();
  const circleTabId = useId();
  const chaptersTabId = useId();
  const circlePanelId = useId();
  const chaptersPanelId = useId();

  const [addEditionOpen, setAddEditionOpen] = useState(false);
  const [editEditionOpen, setEditEditionOpen] = useState(false);
  const [deleteEditionOpen, setDeleteEditionOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [deleteConfirm, setDeleteConfirm] = useState<{
    affectedCount: number;
    digest: string;
  } | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [stopTrackingOpen, setStopTrackingOpen] = useState(false);
  const [stoppingTracking, setStoppingTracking] = useState(false);
  const [descriptionExpanded, setDescriptionExpanded] = useState(false);
  const [manageMenuOpen, setManageMenuOpen] = useState(false);
  const [bookmarkMenuOpen, setBookmarkMenuOpen] = useState(false);
  const [previewedReaderId, setPreviewedReaderId] = useState<string | null>(null);
  const [showAllReaders, setShowAllReaders] = useState(false);
  const [commentCounts, setCommentCounts] = useState<Readonly<Record<string, number>>>({});
  const [readerFilter, setReaderFilter] = useState("");
  const [chapterFilter, setChapterFilter] = useState("");
  const [chapterPill, setChapterPill] = useState<"all" | "bookmarked">("all");
  const [pendingBackwardJump, setPendingBackwardJump] =
    useState<BackwardJumpConfirmation | null>(null);
  const [bookmarkFeedback, setBookmarkFeedback] = useState<string | null>(null);
  const [pageBookmarkState, setPageBookmarkState] = useState<{
    key: string;
    editing: boolean;
    draft: string;
    error: string;
    announcement: string;
  }>({ key: "", editing: false, draft: "", error: "", announcement: "" });
  const [isDesktopLayout, setIsDesktopLayout] = useState(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
      return true;
    }
    return window.matchMedia("(min-width: 1024px)").matches;
  });
  const [mobileTabOverride, setMobileTabOverride] = useState<{
    bookId: string;
    tab: "circle" | "chapters";
  } | null>(null);

  const firstEditionId = book?.editions[0]?.id ?? "";
  const mine = progress?.mine ?? null;

  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement;
    const scrollTop = window.scrollY;
    sectionRef.current?.focus({ preventScroll: true });
    return () => {
      requestAnimationFrame(() => {
        if (
          previous instanceof HTMLElement &&
          previous.isConnected &&
          document.activeElement === document.body
        ) {
          previous.focus({ preventScroll: true });
          if (window.scrollY !== scrollTop) window.scrollTo(0, scrollTop);
        }
      });
    };
  }, [open]);

  useEffect(() => {
    if (!open) {
      setAddEditionOpen(false);
      setEditEditionOpen(false);
      setDeleteEditionOpen(false);
      setDeleteOpen(false);
      setDeleteConfirm(null);
      setDeleteError(null);
      setDeleting(false);
      setStopTrackingOpen(false);
      setStoppingTracking(false);
      setManageMenuOpen(false);
      setBookmarkMenuOpen(false);
      setPendingBackwardJump(null);
      setBookmarkFeedback(null);
    }
  }, [open]);

  useEffect(() => {
    setDescriptionExpanded(false);
    setPreviewedReaderId(null);
    setShowAllReaders(false);
    setReaderFilter("");
    setChapterFilter("");
    setChapterPill("all");
    setPendingBackwardJump(null);
    setBookmarkFeedback(null);
    setManageMenuOpen(false);
    setBookmarkMenuOpen(false);
    setStopTrackingOpen(false);
    autoAnchorKeyRef.current = null;
  }, [book?.id]);

  const [zone2Tab, setZone2Tab] = useState<"circle" | "discussions" | "reviews">("circle");

  useEffect(() => {
    setZone2Tab("circle");
  }, [book?.id]);

  useEffect(() => {
    setEditEditionOpen(false);
    setDeleteEditionOpen(false);
    setPendingBackwardJump(null);
    setChapterFilter("");
    setChapterPill("all");
  }, [edition?.id]);

  useEffect(() => {
    if (error) {
      setBookmarkFeedback(null);
    }
  }, [error]);

  useEffect(() => {
    return () => {
      if (feedbackTimerRef.current !== null) {
        window.clearTimeout(feedbackTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia("(min-width: 1024px)");
    const onChange = (event: MediaQueryListEvent) => setIsDesktopLayout(event.matches);
    setIsDesktopLayout(mq.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  useEffect(() => {
    if (!manageMenuOpen) return;
    const frame = requestAnimationFrame(() => {
      manageMenuPopupRef.current
        ?.querySelector<HTMLButtonElement>("button:not(:disabled)")
        ?.focus();
    });
    function onMouseDown(event: MouseEvent) {
      if (
        manageDetailsRef.current &&
        !manageDetailsRef.current.contains(event.target as Node)
      ) {
        setManageMenuOpen(false);
      }
    }
    document.addEventListener("mousedown", onMouseDown);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener("mousedown", onMouseDown);
    };
  }, [manageMenuOpen]);

  useEffect(() => {
    if (!bookmarkMenuOpen) return;
    const frame = requestAnimationFrame(() => {
      bookmarkMenuPopupRef.current
        ?.querySelector<HTMLButtonElement>('[role="menuitem"]:not(:disabled)')
        ?.focus();
    });
    function onMouseDown(event: MouseEvent) {
      if (
        bookmarkMenuRef.current &&
        !bookmarkMenuRef.current.contains(event.target as Node)
      ) {
        setBookmarkMenuOpen(false);
      }
    }
    document.addEventListener("mousedown", onMouseDown);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener("mousedown", onMouseDown);
    };
  }, [bookmarkMenuOpen]);

  const editionLabelsById = useMemo(() => {
    const map = new Map<string, string>();
    for (const item of book?.editions ?? []) {
      map.set(item.id, item.label);
    }
    return map;
  }, [book?.editions]);

  const pendingSet = useMemo(() => {
    if (!pendingChapterIds) return new Set<string>();
    return pendingChapterIds instanceof Set
      ? pendingChapterIds
      : new Set(pendingChapterIds);
  }, [pendingChapterIds]);

  const checkedSet = useMemo(
    () => new Set(mine?.checked_chapter_ids ?? []),
    [mine?.checked_chapter_ids],
  );

  const hasOptimisticChecks = Boolean(
    optimisticCheck || (optimisticChecks && Object.keys(optimisticChecks).length > 0),
  );

  const effectiveCheckedSet = useMemo(() => {
    const next = new Set(checkedSet);
    if (optimisticChecks) {
      for (const [id, checked] of Object.entries(optimisticChecks)) {
        if (checked) next.add(id);
        else next.delete(id);
      }
    }
    if (optimisticCheck) {
      if (optimisticCheck.checked) next.add(optimisticCheck.id);
      else next.delete(optimisticCheck.id);
    }
    return next;
  }, [checkedSet, optimisticCheck, optimisticChecks]);

  const sortedChapters = useMemo(() => {
    if (!edition) return [];
    return [...edition.chapters].sort((a, b) => a.position - b.position);
  }, [edition]);

  const readers = progress?.readers ?? book?.readers ?? [];
  const trackTargetEditionId = edition?.id ?? firstEditionId;
  const trackingViewedEdition = Boolean(trackTargetEditionId) && mine?.edition_id === trackTargetEditionId;

  const showManagementActions =
    Boolean(book) &&
    (Boolean(spaceId && (canAddBooks || canEditBooks)) ||
      (canEditBooks && (Boolean(onEditMetadata) || Boolean(onEditChapters) || Boolean(edition))) ||
      (Boolean(spaceId) && canDeleteBooks));

  const myFinished = useMemo(() => {
    if (!trackingViewedEdition || sortedChapters.length === 0) return false;
    return sortedChapters.every((ch) => effectiveCheckedSet.has(ch.id));
  }, [effectiveCheckedSet, sortedChapters, trackingViewedEdition]);

  const myCurrentChapter = useMemo(() => {
    if (!trackingViewedEdition || !edition || sortedChapters.length === 0 || myFinished) {
      return null;
    }
    if (!hasOptimisticChecks && mine?.current_chapter_id) {
      const explicit = sortedChapters.find((ch) => ch.id === mine.current_chapter_id);
      if (explicit) return explicit;
    }
    if (effectiveCheckedSet.size > 0) {
      return sortedChapters.find((ch) => !effectiveCheckedSet.has(ch.id)) ?? null;
    }
    return null;
  }, [
    edition,
    effectiveCheckedSet,
    hasOptimisticChecks,
    mine?.current_chapter_id,
    myFinished,
    sortedChapters,
    trackingViewedEdition,
  ]);

  const effectiveDoneCount = useMemo(() => {
    if (!trackingViewedEdition) return mine?.done ?? 0;
    return sortedChapters.filter((ch) => effectiveCheckedSet.has(ch.id)).length;
  }, [effectiveCheckedSet, mine?.done, sortedChapters, trackingViewedEdition]);

  const resolvedReaders = useMemo<ResolvedReader[]>(() => {
    const list = readers.map((rawReader) => {
      const member = membersById[rawReader.user_id];
      const displayName = member?.profile.display_name ?? "Reader";
      const avatarUrl = member?.profile.avatar_url ?? null;
      const portfolioHandle =
        member?.profile.portfolio_public && member.profile.handle
          ? member.profile.handle
          : null;
      const editionLabel = cleanEditionLabel(
        editionLabelsById.get(rawReader.edition_id) ?? "Edition",
        book?.title,
      );
      const isYou = currentUserId !== null && rawReader.user_id === currentUserId;
      const applyOptimistic =
        isYou &&
        hasOptimisticChecks &&
        Boolean(edition && mine && mine.edition_id === edition.id) &&
        sortedChapters.length > 0;
      const reader = applyOptimistic
        ? (() => {
            const done = sortedChapters.filter((ch) => effectiveCheckedSet.has(ch.id)).length;
            const total = sortedChapters.length;
            return {
              ...rawReader,
              done,
              total,
              percent: Math.round((done / total) * 100),
            };
          })()
        : rawReader;
      const hasChapters = reader.percent !== null && (reader.total > 0 || reader.status === "finished" || reader.current_page !== undefined);
      const tone = getReaderTone(reader.user_id, isYou);
      const effectiveOptimisticFlag = hasOptimisticChecks
        ? optimisticCheck ?? { id: "", checked: false }
        : undefined;
      const chapterStatus = resolveReaderChapter(
        reader,
        isYou,
        mine,
        edition,
        sortedChapters,
        effectiveCheckedSet,
        effectiveOptimisticFlag,
      );

      return {
        reader,
        displayName,
        shortName: firstName(displayName),
        avatarUrl,
        portfolioHandle,
        editionLabel,
        isYou,
        hasChapters,
        tone,
        chapterStatus,
      };
    });

    return list.sort((a, b) => {
      const aPct = a.hasChapters && a.reader.percent !== null ? a.reader.percent : -1;
      const bPct = b.hasChapters && b.reader.percent !== null ? b.reader.percent : -1;
      if (bPct !== aPct) return bPct - aPct;
      if (b.reader.done !== a.reader.done) return b.reader.done - a.reader.done;
      if (a.isYou !== b.isYou) return a.isYou ? 1 : -1;
      return a.displayName.localeCompare(b.displayName);
    });
  }, [
    book?.title,
    currentUserId,
    edition,
    editionLabelsById,
    effectiveCheckedSet,
    hasOptimisticChecks,
    membersById,
    mine,
    optimisticCheck,
    readers,
    sortedChapters,
  ]);

  const otherReaders = useMemo(
    () => resolvedReaders.filter((item) => !item.isYou),
    [resolvedReaders],
  );

  // Resizable chapters column at xl; gridTemplateColumns is only set at xl
  // with a persisted/custom width, otherwise default grid classes apply.
  const chaptersPanelResize = useResizableChaptersPanel({
    layout: "three-column",
  });

  const trackReaders = useMemo(
    () => resolvedReaders.filter((item) => item.hasChapters && item.reader.percent !== null),
    [resolvedReaders],
  );

  const leadingPercent = useMemo(() => {
    let max = 0;
    for (const item of trackReaders) {
      const value =
        item.reader.status === "finished" || (item.reader.total > 0 && item.reader.done >= item.reader.total)
          ? 100
          : (item.reader.percent ?? 0);
      if (value > max) max = value;
    }
    return Math.max(0, Math.min(100, max));
  }, [trackReaders]);

  const rulerClusters = useMemo(() => {
    const items = trackReaders
      .map((item) => {
        const rawPct =
          item.reader.status === "finished" || (item.reader.total > 0 && item.reader.done >= item.reader.total)
            ? 100
            : (item.reader.percent ?? 0);
        return {
          item,
          pct: Math.max(0, Math.min(100, rawPct)),
        };
      })
      .sort((a, b) => a.pct - b.pct);

    const clusters: { pct: number; members: ResolvedReader[] }[] = [];
    for (const entry of items) {
      const last = clusters.at(-1);
      if (last && Math.abs(entry.pct - last.pct) < 4) {
        last.members.push(entry.item);
      } else {
        clusters.push({ pct: entry.pct, members: [entry.item] });
      }
    }

    return clusters.map((cluster) => {
      const prioritized = [...cluster.members].sort((a, b) => {
        const aScore =
          (a.reader.user_id === previewedReaderId ? 2 : 0) + (a.isYou ? 1 : 0);
        const bScore =
          (b.reader.user_id === previewedReaderId ? 2 : 0) + (b.isYou ? 1 : 0);
        return bScore - aScore;
      });
      return { pct: cluster.pct, members: prioritized };
    });
  }, [previewedReaderId, trackReaders]);

  const friendsByChapterId = useMemo(() => {
    const map = new Map<string, ResolvedReader[]>();
    if (!edition || sortedChapters.length === 0) return map;

    const validIds = new Set(sortedChapters.map((ch) => ch.id));
    for (const item of resolvedReaders) {
      if (item.isYou) continue;
      const status = item.chapterStatus;
      if (status.kind !== "chapter") continue;

      let targetChapterId: string | null = null;
      if (status.id && validIds.has(status.id)) {
        targetChapterId = status.id;
      } else if (item.reader.edition_id === edition.id) {
        const byPos =
          sortedChapters.find((ch) => ch.position === status.number - 1) ??
          sortedChapters[status.number - 1];
        targetChapterId = byPos?.id ?? null;
      }

      if (!targetChapterId) continue;
      const existing = map.get(targetChapterId);
      if (existing) existing.push(item);
      else map.set(targetChapterId, [item]);
    }
    return map;
  }, [edition, resolvedReaders, sortedChapters]);

  const previewedReader = useMemo(() => {
    if (!previewedReaderId) return null;
    return resolvedReaders.find((item) => item.reader.user_id === previewedReaderId) ?? null;
  }, [previewedReaderId, resolvedReaders]);

  const previewedFriendChapterIndex = useMemo(() => {
    if (!previewedReader) return -1;
    return getReaderChapterIndex(previewedReader, edition, sortedChapters);
  }, [edition, previewedReader, sortedChapters]);

  const previewedChapterId =
    previewedFriendChapterIndex >= 0
      ? (sortedChapters[previewedFriendChapterIndex]?.id ?? null)
      : null;

  const myChapterIndex = useMemo(() => {
    if (!trackingViewedEdition || !myCurrentChapter) return -1;
    return sortedChapters.findIndex((ch) => ch.id === myCurrentChapter.id);
  }, [myCurrentChapter, sortedChapters, trackingViewedEdition]);

  const myCurrentChapterNumber =
    myChapterIndex >= 0 ? sortedChapters[myChapterIndex]!.position + 1 : null;

  const myChapterRangeIndex = useMemo(() => {
    if (myChapterIndex >= 0) {
      return Math.floor(myChapterIndex / CHAPTER_RANGE_SIZE);
    }
    if (trackingViewedEdition && myFinished && sortedChapters.length > 0) {
      return Math.floor((sortedChapters.length - 1) / CHAPTER_RANGE_SIZE);
    }
    return 0;
  }, [myChapterIndex, myFinished, sortedChapters.length, trackingViewedEdition]);

  const [activeRangeIndex, setActiveRangeIndex] = useState<number>(() => myChapterRangeIndex);

  const anchorKey =
    edition && sortedChapters.length > 0
      ? `${book?.id ?? ""}:${edition.id}:${trackingViewedEdition ? "t" : "u"}:${initialChapterId ?? ""}`
      : null;

  const initialChapterIndex = useMemo(() => {
    if (!initialChapterId || sortedChapters.length === 0) return -1;
    return sortedChapters.findIndex((ch) => ch.id === initialChapterId);
  }, [initialChapterId, sortedChapters]);

  useEffect(() => {
    if (!anchorKey) return;
    if (autoAnchorKeyRef.current !== anchorKey) {
      autoAnchorKeyRef.current = anchorKey;
      if (previewedFriendChapterIndex >= 0) {
        setActiveRangeIndex(Math.floor(previewedFriendChapterIndex / CHAPTER_RANGE_SIZE));
      } else if (initialChapterIndex >= 0) {
        setActiveRangeIndex(Math.floor(initialChapterIndex / CHAPTER_RANGE_SIZE));
        pendingScrollChapterRef.current = sortedChapters[initialChapterIndex]!.id;
      } else {
        setActiveRangeIndex(myChapterRangeIndex);
        if (myCurrentChapter) {
          pendingScrollChapterRef.current = myCurrentChapter.id;
        }
      }
    }
  }, [
    anchorKey,
    initialChapterIndex,
    myChapterRangeIndex,
    myCurrentChapter,
    previewedFriendChapterIndex,
    sortedChapters,
  ]);

  const chapterRanges = useMemo(() => {
    const ranges: {
      index: number;
      start: number;
      end: number;
      label: string;
      hasMine: boolean;
      friendTones: ReaderTone[];
    }[] = [];

    for (let i = 0; i < sortedChapters.length; i += CHAPTER_RANGE_SIZE) {
      const startIdx = i;
      const endIdx = Math.min(i + CHAPTER_RANGE_SIZE, sortedChapters.length);
      const slice = sortedChapters.slice(startIdx, endIdx);
      const hasMine = Boolean(
        trackingViewedEdition &&
          myCurrentChapter &&
          slice.some((ch) => ch.id === myCurrentChapter.id),
      );
      const seenRings = new Set<string>();
      const tones: ReaderTone[] = [];
      for (const ch of slice) {
        for (const friend of friendsByChapterId.get(ch.id) ?? []) {
          if (!seenRings.has(friend.tone.ring)) {
            seenRings.add(friend.tone.ring);
            tones.push(friend.tone);
          }
        }
      }
      ranges.push({
        index: ranges.length,
        start: startIdx + 1,
        end: endIdx,
        label: `${startIdx + 1}–${endIdx}`,
        hasMine,
        friendTones: tones.slice(0, 3),
      });
    }
    return ranges;
  }, [friendsByChapterId, myCurrentChapter, sortedChapters, trackingViewedEdition]);

  const safeActiveRangeIndex = Math.min(
    activeRangeIndex,
    Math.max(0, chapterRanges.length - 1),
  );

  const normalizedChapterFilter = chapterFilter.trim().toLowerCase();

  const bookmarkedCount = useMemo(
    () => sortedChapters.filter((ch) => effectiveCheckedSet.has(ch.id)).length,
    [effectiveCheckedSet, sortedChapters],
  );

  const visibleChapterItems = useMemo(() => {
    const indexed = sortedChapters.map((chapter, index) => ({
      chapter,
      index,
      number: chapter.position + 1,
    }));

    // Bookmarked pill ANDs with any text filter below.
    const pool =
      chapterPill === "bookmarked"
        ? indexed.filter((item) => effectiveCheckedSet.has(item.chapter.id))
        : indexed;

    if (normalizedChapterFilter) {
      const numericMatch = normalizedChapterFilter.match(/^(?:#|ch\.?\s*|chapter\s*)?(\d+)$/i);
      if (numericMatch) {
        const digits = numericMatch[1]!;
        return pool.filter(
          (item) =>
            String(item.number) === digits ||
            String(item.number).startsWith(digits) ||
            item.chapter.title.toLowerCase().includes(normalizedChapterFilter),
        );
      }
      return pool.filter((item) => {
        const titleLower = item.chapter.title.toLowerCase();
        return (
          titleLower.includes(normalizedChapterFilter) ||
          String(item.number).includes(normalizedChapterFilter) ||
          `ch. ${item.number}`.includes(normalizedChapterFilter) ||
          `chapter ${item.number}`.includes(normalizedChapterFilter)
        );
      });
    }

    if (chapterPill === "bookmarked") {
      return pool;
    }

    if (sortedChapters.length <= CHAPTER_RANGE_SIZE) {
      return indexed;
    }

    const start = safeActiveRangeIndex * CHAPTER_RANGE_SIZE;
    return indexed.slice(start, start + CHAPTER_RANGE_SIZE);
  }, [chapterPill, effectiveCheckedSet, normalizedChapterFilter, safeActiveRangeIndex, sortedChapters]);

  const visibleReaders = useMemo(() => {
    const normalized = readerFilter.trim().toLowerCase();
    if (showAllReaders) {
      if (!normalized) return resolvedReaders;
      return resolvedReaders.filter((item) => {
        const statusText =
          item.chapterStatus.kind === "chapter"
            ? `ch. ${item.chapterStatus.number} ${item.chapterStatus.title}`
            : item.chapterStatus.kind;
        return (
          item.displayName.toLowerCase().includes(normalized) ||
          statusText.toLowerCase().includes(normalized) ||
          item.editionLabel.toLowerCase().includes(normalized)
        );
      });
    }

    if (resolvedReaders.length <= COLLAPSED_READER_LIMIT) {
      return resolvedReaders;
    }

    const top = resolvedReaders.slice(0, COLLAPSED_READER_LIMIT);
    const you = resolvedReaders.find((item) => item.isYou);
    if (you && !top.some((item) => item.isYou)) {
      return [...resolvedReaders.slice(0, COLLAPSED_READER_LIMIT - 1), you];
    }
    return top;
  }, [readerFilter, resolvedReaders, showAllReaders]);

  const effectiveMobileTab: "circle" | "chapters" = useMemo(() => {
    if (book?.id && mobileTabOverride?.bookId === book.id) {
      return mobileTabOverride.tab;
    }
    if (openToChapters || initialChapterId) {
      return "chapters";
    }
    if (book?.id) {
      const remembered = mobileTabByBookId.get(book.id);
      if (remembered) return remembered;
    }
    return otherReaders.length ? "circle" : "chapters";
  }, [book?.id, initialChapterId, mobileTabOverride, openToChapters, otherReaders.length]);

  useEffect(() => {
    const targetId = pendingScrollChapterRef.current;
    if (!targetId) return;
    const container = chapterScrollRef.current;
    const row = chapterRowRefs.current.get(targetId);
    if (!container || !row) return;
    pendingScrollChapterRef.current = null;
    if (container.scrollHeight > container.clientHeight) {
      const containerRect = container.getBoundingClientRect();
      const rowRect = row.getBoundingClientRect();
      const targetTop =
        container.scrollTop +
        (rowRect.top - containerRect.top) -
        (container.clientHeight - rowRect.height) / 2;
      container.scrollTop = Math.max(0, targetTop);
    }
  }, [activeRangeIndex, effectiveMobileTab, sortedChapters]);

  function selectMobileTab(tab: "circle" | "chapters") {
    if (book?.id) {
      mobileTabByBookId.set(book.id, tab);
      setMobileTabOverride({ bookId: book.id, tab });
    }
  }

  function showTransientFeedback(message: string) {
    if (feedbackTimerRef.current !== null) {
      window.clearTimeout(feedbackTimerRef.current);
    }
    setBookmarkFeedback(message);
    feedbackTimerRef.current = window.setTimeout(() => {
      setBookmarkFeedback(null);
      feedbackTimerRef.current = null;
    }, 3500);
  }

  function scrollChapterIntoView(chapterId: string) {
    requestAnimationFrame(() => {
      const container = chapterScrollRef.current;
      const row = chapterRowRefs.current.get(chapterId);
      if (container && row && container.scrollHeight > container.clientHeight) {
        const containerRect = container.getBoundingClientRect();
        const rowRect = row.getBoundingClientRect();
        const targetTop =
          container.scrollTop +
          (rowRect.top - containerRect.top) -
          (container.clientHeight - rowRect.height) / 2;
        container.scrollTo?.({ top: Math.max(0, targetTop), behavior: "smooth" });
        return;
      }
      row?.scrollIntoView?.({ block: "nearest", behavior: "smooth" });
    });
  }

  function handleBackToMyChapter() {
    setPreviewedReaderId(null);
    setChapterFilter("");
    setChapterPill("all");
    setActiveRangeIndex(myChapterRangeIndex);
    if (myCurrentChapter) {
      scrollChapterIntoView(myCurrentChapter.id);
    }
  }

  function handleSelectReader(item: ResolvedReader) {
    if (item.isYou) {
      handleBackToMyChapter();
      selectMobileTab("chapters");
      return;
    }

    if (previewedReaderId === item.reader.user_id) {
      setPreviewedReaderId(null);
      return;
    }

    setPreviewedReaderId(item.reader.user_id);
    setChapterFilter("");
    setChapterPill("all");

    const idx = getReaderChapterIndex(item, edition, sortedChapters);
    if (idx >= 0) {
      setActiveRangeIndex(Math.floor(idx / CHAPTER_RANGE_SIZE));
      const targetChapter = sortedChapters[idx];
      if (targetChapter) {
        scrollChapterIntoView(targetChapter.id);
      }
    } else if (edition && item.reader.edition_id === edition.id && sortedChapters.length > 0) {
      if (item.chapterStatus.kind === "finished") {
        setActiveRangeIndex(Math.max(0, chapterRanges.length - 1));
      } else if (item.chapterStatus.kind === "not_started") {
        setActiveRangeIndex(0);
      }
    }

    selectMobileTab("chapters");
  }

  async function executeSetPosition(
    mode: ChapterPositionMode,
    chapter?: Chapter,
  ) {
    if (!onSetPosition) return;
    setPendingBackwardJump(null);
    setBookmarkMenuOpen(false);

    const result = await onSetPosition(mode, chapter?.id ?? null);
    if (result === false) return;

    if (mode === "current" && chapter) {
      showTransientFeedback(`Bookmark updated to Ch. ${chapter.position + 1}`);
    } else if (mode === "finished") {
      showTransientFeedback("Marked book as finished");
    } else if (mode === "reset") {
      showTransientFeedback("Progress reset");
    }
  }

  async function executeSetStatus(nextStatus: ReadingStatus) {
    if (!onSetStatus || progressBusy) return;
    const result = await onSetStatus(nextStatus);
    if (result === false) return;
    showTransientFeedback(`Status set to ${READING_STATUS_META[nextStatus].label}`);
  }

  async function handleConfirmStopTracking() {
    if (!onStopTracking || stoppingTracking) return;
    setStoppingTracking(true);
    try {
      const result = await onStopTracking();
      if (result === false) return;
      setStopTrackingOpen(false);
      showTransientFeedback("Stopped tracking this book");
    } finally {
      setStoppingTracking(false);
    }
  }

  function handleRequestSetChapter(chapter: Chapter, chapterIndex: number) {
    if (!onSetPosition || progressBusy) return;
    const uncheckCount = trackingViewedEdition
      ? sortedChapters
          .slice(chapterIndex)
          .filter((ch) => effectiveCheckedSet.has(ch.id)).length
      : 0;

    if (uncheckCount > 0) {
      setPendingBackwardJump({
        chapter,
        chapterNumber: chapter.position + 1,
        uncheckCount,
      });
      return;
    }

    void executeSetPosition("current", chapter);
  }

  function closeDeleteDialog() {
    setDeleteOpen(false);
    setDeleteConfirm(null);
    setDeleteError(null);
  }

  async function handleDelete(confirmationDigest?: string) {
    if (!book || !spaceId || deleting) return;
    setDeleting(true);
    setDeleteError(null);
    try {
      await api.POST("/spaces/{spaceId}/books/{bookId}/delete", {
        params: { path: { spaceId, bookId: book.id } },
        body: {
          version: book.version,
          ...(confirmationDigest ? { confirmation: confirmationDigest } : {}),
        },
      });
      setDeleteConfirm(null);
      setDeleteError(null);
      setDeleteOpen(false);
      onDeleted?.(book.id);
    } catch (cause) {
      if (
        cause instanceof ApiError &&
        cause.payload.code === "confirmation_required"
      ) {
        setDeleteConfirm({
          affectedCount: cause.payload.details.affected_count,
          digest: cause.payload.details.digest,
        });
      } else if (cause instanceof ApiError && cause.code === "stale_version") {
        setDeleteError("This book changed elsewhere. Reload and try again.");
      } else {
        setDeleteError(cause instanceof ApiError ? cause.message : "Could not delete book.");
      }
    } finally {
      setDeleting(false);
    }
  }

  useEffect(() => {
    if (!open || notesOpen) return;
    function onEscape(event: KeyboardEvent) {
      if (event.key !== "Escape" || event.defaultPrevented || event.repeat ||
          document.querySelector('[role="listbox"], dialog[open], [aria-modal="true"]')) return;
      event.preventDefault();
      if (manageMenuOpen) {
        setManageMenuOpen(false);
        manageSummaryRef.current?.focus();
      } else if (bookmarkMenuOpen) {
        setBookmarkMenuOpen(false);
        bookmarkMenuButtonRef.current?.focus();
      } else if (pendingBackwardJump) {
        setPendingBackwardJump(null);
      } else if (previewedReaderId) {
        setPreviewedReaderId(null);
      } else {
        onClose();
      }
    }
    document.addEventListener("keydown", onEscape);
    return () => document.removeEventListener("keydown", onEscape);
  }, [open, notesOpen, manageMenuOpen, bookmarkMenuOpen, pendingBackwardJump, previewedReaderId, onClose]);

  if (!open) return null;

  const trimmedDescription = book?.description?.trim() ?? "";
  const isLongDescription = trimmedDescription.length > 240;

  const displayEditionLabel = cleanEditionLabel(
    edition?.label ?? book?.editions[0]?.label ?? "Edition",
    book?.title,
  );

  const isViewingDifferentRange =
    trackingViewedEdition &&
    myChapterIndex >= 0 &&
    chapterRanges.length > 1 &&
    !normalizedChapterFilter &&
    safeActiveRangeIndex !== myChapterRangeIndex;

  const previewIsOtherEdition = Boolean(
    previewedReader && edition && previewedReader.reader.edition_id !== edition.id,
  );

  const isZeroChapterPageEdition = Boolean(
    edition && sortedChapters.length === 0 && (edition.pages ?? 0) > 0,
  );
  const myPage = myCurrentChapter && mine?.current_chapter_id === myCurrentChapter.id
    ? mine.current_page
    : trackingViewedEdition && isZeroChapterPageEdition && mine?.status !== "finished"
      ? mine?.current_page
      : undefined;

  const canShowPageBookmark = Boolean(
    edition &&
      (myCurrentChapter ||
        (trackingViewedEdition && isZeroChapterPageEdition && mine?.status !== "finished")),
  );
  const pageBookmarkKey = canShowPageBookmark && edition
    ? `${edition.id}:${myCurrentChapter?.id ?? "pages"}`
    : "";
  const activePageBookmark =
    pageBookmarkState.key === pageBookmarkKey
      ? pageBookmarkState
      : { key: pageBookmarkKey, editing: false, draft: "", error: "", announcement: "" };

  function updatePageBookmarkState(
    patch: Partial<Omit<typeof pageBookmarkState, "key">>,
  ) {
    setPageBookmarkState((prev) => {
      const base =
        prev.key === pageBookmarkKey
          ? prev
          : { key: pageBookmarkKey, editing: false, draft: "", error: "", announcement: "" };
      return { ...base, ...patch };
    });
  }

  const pageBookmark = canShowPageBookmark && edition ? (
    <PageBookmark
      key={pageBookmarkKey}
      page={myPage}
      maxPage={edition.pages ?? 100000}
      disabled={progressBusy || isTrackingPending}
      editing={activePageBookmark.editing}
      onEditingChange={(editing) => updatePageBookmarkState({ editing })}
      draft={activePageBookmark.draft}
      onDraftChange={(draft) => updatePageBookmarkState({ draft })}
      error={activePageBookmark.error}
      onErrorChange={(nextError) => updatePageBookmarkState({ error: nextError })}
      announcement={activePageBookmark.announcement}
      onAnnouncementChange={(announcement) => updatePageBookmarkState({ announcement })}
      suggestChapter={
        myCurrentChapter && sortedChapters.some((ch) => ch.start_page != null || ch.end_page != null)
          ? (pageNum) => {
              const target = findChapterForPage(sortedChapters, pageNum);
              if (!target || target.id === myCurrentChapter.id) return null;
              return { id: target.id, number: target.position + 1, title: target.title };
            }
          : undefined
      }
      onMoveToChapterAndSave={
        canTrackProgress && myCurrentChapter && onMoveToChapterAndPage
          ? onMoveToChapterAndPage
          : undefined
      }
      onSave={canTrackProgress && onSetPageBookmark
        ? (page) => onSetPageBookmark(myCurrentChapter?.id ?? null, page)
        : undefined}
    />
  ) : null;

  const myBookmarkStatusLabel = mine?.status ? READING_STATUS_META[mine.status].label : null;
  const myBookmarkSummaryText = trackingViewedEdition
    ? myFinished || mine?.status === "finished"
      ? "Finished"
      : myCurrentChapter
        ? `Ch. ${myCurrentChapter.position + 1} · ${myCurrentChapter.title}`
        : isZeroChapterPageEdition && myPage !== undefined && edition?.pages
          ? `Page ${myPage} of ${edition.pages}`
          : myBookmarkStatusLabel ?? "Not started"
    : mine
      ? `Tracking ${cleanEditionLabel(editionLabelsById.get(mine.edition_id) ?? "another edition", book?.title)}`
      : "Not started";

  const pdfPanel = spaceId && book && edition && book.open_id && currentUserId ? (
    <Suspense fallback={<p>Loading open book…</p>}>
      <OpenBookPanel key={book.id} id={book.open_id} user={currentUserId} spaceId={spaceId} bookId={book.id}
        initialChapter={Math.max(0, edition.chapters.findIndex(c=>c.id===progress?.mine?.current_chapter_id))}
        chapterIds={edition.chapters.map(c=>c.id)} initialPage={progress?.mine?.current_page}
        sync={canTrackProgress?onSyncReadingPage:undefined} onChange={onPdfReadingChange}/>
    </Suspense>
  ) : spaceId && book && edition ? (
    <PrivatePdfPanel
      inLibrary={inLibrary}
      spaceId={spaceId}
      bookId={book.id}
      editionId={edition.id}
      bookTitle={book.title}
      edition={edition}
      currentUserId={currentUserId}
      canUpload={Boolean(canAddBooks || canEditBooks)}
      canEditBooks={Boolean(canEditBooks)}
      canManageAnyPdf={Boolean(
        canEditBooks ||
          canDeleteBooks ||
          (currentUserId && membersById[currentUserId]?.is_owner),
      )}
      initialPage={progress?.mine?.edition_id === edition.id ? progress.mine.current_page ?? null : null}
      progressVersion={progress?.mine?.version ?? "0"}
      onEditionUpdated={onEditionUpdated}
      onReaderActiveChange={active => {
        if (active) setNotesOpen(false);
        onPdfReadingChange?.(active);
      }}
      onSyncPage={
        canTrackProgress
          ? onSyncReadingPage
            ? (page, options) => onSyncReadingPage(page, options)
            : onSetPageBookmark &&
                progress?.mine?.edition_id === edition.id &&
                (progress.mine.current_chapter_id || isZeroChapterPageEdition)
              ? (page) => {
                  if (progress.mine?.edition_id === edition.id) {
                    return onSetPageBookmark(
                      progress.mine.current_chapter_id ?? null,
                      page,
                    );
                  }
                  return false;
                }
              : undefined
          : undefined
      }
    />
  ) : null;

  const hasActionsBeforeDelete = Boolean(
    (spaceId && (canAddBooks || canEditBooks)) ||
      (canEditBooks && onEditMetadata) ||
      (canEditBooks && edition && (onEditChapters || spaceId)),
  );

  return (
    <>
      <section
        ref={sectionRef}
        tabIndex={-1}
        aria-labelledby={titleId}
        aria-describedby={book ? authorId : undefined}
        className={cx(
          "reading-page w-full focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent",
          inLibrary
            ? "library-desk-sheet flex h-full min-h-0 flex-col"
            : "reading-desk-viewport pb-8 lg:flex lg:flex-col lg:pb-0",
        )}
      >
        {notesOpen && currentUserId && spaceId && book && (
          <div className="pointer-events-none fixed inset-0 z-[100] [&>section]:pointer-events-auto">
            <PrivateNotesBoard key={book.id} spaceId={spaceId} subject={currentUserId}
              bookId={book.id} bookTitle={book.title} onClose={() => setNotesOpen(false)} />
          </div>
        )}
        {/* Top Utility Strip */}
        <div
          className={cx(
            "flex shrink-0 flex-wrap items-center justify-between gap-2",
            inLibrary
              ? "pointer-events-none"
              : "border-b border-line/85 py-2.5 lg:py-2",
          )}
        >
          <div className={cx(
            "flex min-w-0 flex-wrap items-center gap-2.5",
            inLibrary && "library-glass-bar pointer-events-auto",
          )}>
            {inLibrary ? (
              <>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={onClose}
                  className="min-h-8 shrink-0"
                >
                  <ArrowLeft size={15} aria-hidden="true" /> Stand up
                </Button>
                <DeskControls.Consumer>{controls => controls}</DeskControls.Consumer>
                {book && <ShelfPicker bookId={book.id} />}
                {onOpenShelf ? (
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={onOpenShelf}
                    className="min-h-8 shrink-0"
                  >
                    <Library size={14} aria-hidden="true" /> Shelf
                  </Button>
                ) : null}
              </>
            ) : (
              <Button
                variant="ghost"
                size="sm"
                onClick={onClose}
                className="-ml-2.5 min-h-9 text-muted hover:text-ink"
              >
                <ArrowLeft size={16} aria-hidden="true" /> Back
              </Button>
            )}
            {inLibrary ? (
              <>
                <span aria-hidden="true" className="hidden h-3.5 w-px bg-line/80 sm:block" />
                <span className="hidden items-center gap-1.5 pr-1 text-xs font-medium text-muted sm:inline-flex">
                  <span
                    aria-hidden="true"
                    className="h-1.5 w-1.5 rounded-full bg-accent"
                  />
                  <span>Seated in the library</span>
                </span>
              </>
            ) : null}
          </div>
          {book && (
            <div className={cx("pointer-events-auto flex items-center gap-2", inLibrary && "library-glass-bar")}>
              {currentUserId && spaceId && (
                <Button variant="ghost" size="sm" aria-expanded={notesOpen} onClick={() => setNotesOpen(true)}>
                  <NotebookPen size={15} aria-hidden /> Private notes
                </Button>
              )}
              <StudyControls bookId={book.id} />
            </div>
          )}
          {book && edition && (sortedChapters.length > 0 || edition.pages) ? (
            <div
              className={cx(
                "flex items-center gap-2 text-xs text-muted tabular-nums",
                inLibrary && "library-glass-bar pointer-events-auto hidden lg:flex px-3 py-1.5",
              )}
            >
              {sortedChapters.length > 0 ? (
                <span>
                  {sortedChapters.length}{" "}
                  {sortedChapters.length === 1 ? "chapter" : "chapters"}
                </span>
              ) : null}
              {sortedChapters.length > 0 && edition.pages ? (
                <span aria-hidden="true" className="text-line">
                  ·
                </span>
              ) : null}
              {edition.pages ? <span>{edition.pages} pages</span> : null}
            </div>
          ) : null}
        </div>

        {error ? (
          <ErrorBanner
            message={error}
            onRetry={progressBusy ? undefined : onRetry}
            className="mt-3 shrink-0"
          />
        ) : null}

        {deleteError && !deleteOpen ? (
          <ErrorBanner
            message={deleteError}
            onDismiss={() => setDeleteError(null)}
            className="mt-3 shrink-0"
          />
        ) : null}

        {isLoading && !book ? (
          <div className={cx("py-12", inLibrary && "library-glass-pane mt-3 flex flex-1 items-center justify-center")}>
            <h2 id={titleId} className="sr-only">
              Book details
            </h2>
            <LoadingState label="Loading book details..." />
          </div>
        ) : !book ? (
          <div className={cx("py-12 text-center", inLibrary && "library-glass-pane mt-3 flex flex-1 items-center justify-center")}>
            <h2 id={titleId} className="sr-only">
              Book details
            </h2>
            <p className="text-sm text-muted">Book details are unavailable.</p>
          </div>
        ) : (
          <div
            ref={chaptersPanelResize.containerRef}
            style={
              !inLibrary && chaptersPanelResize.gridTemplateColumns
                ? { gridTemplateColumns: chaptersPanelResize.gridTemplateColumns }
                : undefined
            }
            className={cx(
              "grid min-w-0 grid-cols-[minmax(0,1fr)] lg:min-h-0 lg:flex-1",
              inLibrary
                ? "mt-3.5 items-start gap-4 lg:grid-cols-[minmax(0,1.05fr)_minmax(0,1fr)] lg:grid-rows-[auto_minmax(0,1fr)] xl:grid-cols-[minmax(360px,430px)_minmax(340px,1fr)_minmax(310px,360px)] xl:grid-rows-[minmax(0,1fr)] xl:gap-5"
                : "lg:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)] lg:grid-rows-[auto_minmax(0,1fr)] xl:grid-cols-[minmax(380px,1.15fr)_minmax(320px,1fr)_280px] xl:grid-rows-[minmax(0,1fr)]",
            )}
          >
            {/* ZONE 1 — Calm Right Book Dossier */}
            <aside
              className={cx(
                "min-w-0 editorial-scroll",
                inLibrary
                  ? "library-glass-pane p-4 lg:col-span-2 lg:order-1 lg:max-h-[40dvh] lg:overflow-y-auto xl:col-span-1 xl:order-3 xl:max-h-full xl:overflow-y-auto xl:p-5"
                  : "border-b border-line/85 py-4 lg:col-span-2 lg:order-1 lg:max-h-[42dvh] lg:overflow-y-auto lg:py-3.5 xl:col-span-1 xl:order-3 xl:min-h-0 xl:max-h-none xl:border-b-0 xl:border-r-0 xl:py-5 xl:pl-7 xl:pr-0",
              )}
            >
              <div
                className={cx(
                  "flex min-w-0 flex-row items-start gap-4",
                  !inLibrary && "xl:flex-col xl:items-stretch xl:gap-5",
                )}
              >
                {/* Borderless Tonal Plinth + 3D Hardcover Showcase */}
                <div
                  className={cx(
                    "relative flex shrink-0 items-center justify-center rounded-xl",
                    inLibrary
                      ? "p-1 pr-2.5"
                      : "bg-[var(--shelf-plinth)] px-3.5 py-3 pr-5 xl:w-full xl:px-5 xl:py-5",
                  )}
                >
                  <div
                    aria-hidden="true"
                    className={cx(
                      "pointer-events-none absolute bottom-1.5 h-3 w-16 rounded-full bg-[radial-gradient(ellipse_at_center,var(--shelf-plinth-shadow)_0%,transparent_72%)]",
                      !inLibrary && "bottom-2.5 h-3.5 w-20 xl:bottom-3.5 xl:h-4 xl:w-36",
                    )}
                  />
                  <div className="book-stage-volume" data-book-stage-target>
                    <span className="book-stage-face">
                      <BookCover
                        id={book.id}
                        title={book.title}
                        cover={book.cover}
                        size="lg"
                        className={cx(
                          inLibrary
                            ? "h-[7.25rem] w-[5rem] rounded-none shadow-none ring-0"
                            : "h-24 w-[4.2rem] rounded-none shadow-none ring-0 sm:h-28 sm:w-[4.9rem] xl:h-52 xl:w-[9.1rem]",
                        )}
                      />
                    </span>
                    <span className="book-stage-pages" aria-hidden="true" />
                  </div>
                </div>

                {/* Title, Author, Edition & Quiet Manage Menu */}
                <div className="min-w-0 flex-1 space-y-2.5">
                  <div className="min-w-0">
                    <h2
                      id={titleId}
                      dir="auto"
                      className={cx(
                        "font-serif text-2xl leading-[1.1] tracking-[-0.028em] text-ink wrap-anywhere",
                        inLibrary ? "xl:text-[1.6rem]" : "xl:text-[1.75rem]",
                      )}
                    >
                      {book.title}
                    </h2>
                    <p id={authorId} dir="auto" className="mt-1 text-sm text-muted wrap-anywhere">
                      {book.author}
                    </p>
                  </div>

                  {/* Edition Switcher (>1) or Plain Metadata Text (1) */}
                  {book.editions.length > 1 && onSelectEdition ? (
                    <div className="min-w-0 max-w-xs space-y-1">
                      <label
                        htmlFor={editionSelectId}
                        className="block text-[10px] font-semibold tracking-[0.14em] text-muted uppercase"
                      >
                        Edition
                      </label>
                      <SelectMenu
                        id={editionSelectId}
                        value={trackTargetEditionId}
                        disabled={progressBusy}
                        onChange={(value) => void onSelectEdition(value)}
                        options={book.editions.map((item) => ({
                          value: item.id,
                          label: cleanEditionLabel(item.label, book.title),
                        }))}
                        className="w-full"
                      />
                      {edition?.isbn13 ? (
                        <p className="mt-1 text-[11px] text-muted tabular-nums">
                          ISBN {edition.isbn13}
                        </p>
                      ) : null}
                    </div>
                  ) : book.editions.length > 0 ? (
                    <div className="space-y-0.5 text-xs leading-snug text-muted">
                      <p>{displayEditionLabel}</p>
                      {edition?.pages || edition?.isbn13 ? (
                        <p className="text-[11px] text-muted/85 tabular-nums">
                          {edition?.pages ? `${edition.pages} pages` : null}
                          {edition?.pages && edition?.isbn13 ? " · " : null}
                          {edition?.isbn13 ? `ISBN ${edition.isbn13}` : null}
                        </p>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              </div>

              {/* Hero Reading Action (Private Space PDF) */}
              {pdfPanel}

              {/* Explicit Read here action for physical / external books (live room presence — only in full-page fallback, already seated when inLibrary) */}
              {!inLibrary && spaceId && book && (onStartManualReading || onStopManualReading) ? (
                <div className="mt-3 flex items-center justify-between gap-2 rounded-lg border border-line/80 bg-surface/65 px-3 py-2">
                  <div className="min-w-0">
                    <p className="text-xs font-medium text-ink">
                      {manualReading ? "Reading in the library" : "Reading a physical or external copy?"}
                    </p>
                    <p className="text-[11px] text-muted">
                      {manualReading
                        ? "Other members see you seated with an open book."
                        : "Take a chair in the room without changing progress."}
                    </p>
                  </div>
                  {manualReading ? (
                    <Button size="sm" variant="secondary" onClick={onStopManualReading}>
                      End reading
                    </Button>
                  ) : (
                    <Button size="sm" variant="secondary" onClick={onStartManualReading}>
                      Read here
                    </Button>
                  )}
                </div>
              ) : null}

              {/* Collapsible Synopsis */}
              {trimmedDescription ? (
                <div className="mt-4 border-t border-line/70 pt-3">
                  <p
                    dir="auto"
                    className={cx(
                      "text-[13px] leading-relaxed whitespace-pre-line text-ink/80",
                      isLongDescription && !descriptionExpanded && "line-clamp-4",
                    )}
                  >
                    {book.description}
                  </p>
                  {isLongDescription ? (
                    <button
                      type="button"
                      onClick={() => setDescriptionExpanded((prev) => !prev)}
                      className="mt-1.5 inline-flex items-center gap-1 text-xs font-semibold text-accent hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                    >
                      <span>{descriptionExpanded ? "Show less" : "Read more"}</span>
                      <ChevronDown
                        className={cx(
                          "h-3.5 w-3.5 transition-transform duration-150 reduce-motion",
                          descriptionExpanded && "rotate-180",
                        )}
                        aria-hidden="true"
                      />
                    </button>
                  ) : null}
                </div>
              ) : null}

              {/* Book organization metadata (Tags, Series, Collections) inside Zone 1 dossier */}
              {spaceId && book ? (
                <BookOrganizationSection
                  spaceId={spaceId}
                  book={book}
                  canEditBooks={canEditBooks}
                  collections={collections}
                  onBookUpdated={onBookUpdated}
                  onCollectionsChange={onCollectionsChange}
                />
              ) : null}

              {/* Quiet Manage Book Popover Menu */}
              {showManagementActions ? (
                <div className="mt-3.5 border-t border-line/70 pt-2.5">
                  <details
                    ref={manageDetailsRef}
                    open={manageMenuOpen}
                    className="relative inline-block"
                  >
                    <summary
                      ref={manageSummaryRef}
                      onClick={(event) => {
                        event.preventDefault();
                        setManageMenuOpen((prev) => !prev);
                      }}
                      className="-ml-2 inline-flex cursor-pointer list-none items-center gap-1 rounded-lg px-2 py-1.5 text-xs font-medium text-muted transition-colors select-none hover:bg-ink/[0.05] hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent [&::-webkit-details-marker]:hidden"
                    >
                      <span>Manage book</span>
                      <ChevronDown
                        className={cx(
                          "h-3.5 w-3.5 transition-transform duration-150 reduce-motion",
                          manageMenuOpen && "rotate-180",
                        )}
                        aria-hidden="true"
                      />
                    </summary>

                    <div
                      ref={manageMenuPopupRef}
                      onKeyDown={(event) =>
                        handleMenuKeyDown(event, "button:not(:disabled)", () =>
                          setManageMenuOpen(false),
                        )
                      }
                      className={cx(
                        "absolute left-0 top-full z-30 mt-1.5 w-48 rounded-xl border border-line bg-surface p-1.5 shadow-[var(--shelf-shadow-menu)]",
                        "lg:top-auto lg:bottom-full lg:mt-0 lg:mb-1.5",
                      )}
                    >
                      {spaceId && (canAddBooks || canEditBooks) ? (
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => {
                            setManageMenuOpen(false);
                            setAddEditionOpen(true);
                          }}
                          className="min-h-9 w-full justify-start rounded-lg px-2.5 text-xs font-medium text-ink/90 hover:bg-canvas hover:text-ink"
                        >
                          <Plus className="h-3.5 w-3.5 text-muted" aria-hidden="true" />
                          <span>Add Edition</span>
                        </Button>
                      ) : null}
                      {canEditBooks && onEditMetadata ? (
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => {
                            setManageMenuOpen(false);
                            onEditMetadata();
                          }}
                          className="min-h-9 w-full justify-start rounded-lg px-2.5 text-xs font-medium text-ink/90 hover:bg-canvas hover:text-ink"
                        >
                          <Pencil className="h-3.5 w-3.5 text-muted" aria-hidden="true" />
                          <span>Edit details</span>
                        </Button>
                      ) : null}
                      {spaceId && canEditBooks && edition ? (
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => {
                            setManageMenuOpen(false);
                            setEditEditionOpen(true);
                          }}
                          className="min-h-9 w-full justify-start rounded-lg px-2.5 text-xs font-medium text-ink/90 hover:bg-canvas hover:text-ink"
                        >
                          <SquarePen className="h-3.5 w-3.5 text-muted" aria-hidden="true" />
                          <span>Edit Edition</span>
                        </Button>
                      ) : null}
                      {canEditBooks && edition && onEditChapters ? (
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => {
                            setManageMenuOpen(false);
                            onEditChapters();
                          }}
                          className="min-h-9 w-full justify-start rounded-lg px-2.5 text-xs font-medium text-ink/90 hover:bg-canvas hover:text-ink"
                        >
                          <ListOrdered className="h-3.5 w-3.5 text-muted" aria-hidden="true" />
                          <span>Edit Chapters</span>
                        </Button>
                      ) : null}
                      {spaceId && canEditBooks && edition ? (
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={book.editions.length <= 1}
                          title={
                            book.editions.length <= 1
                              ? "A book must keep at least one edition."
                              : undefined
                          }
                          onClick={() => {
                            setManageMenuOpen(false);
                            setDeleteEditionOpen(true);
                          }}
                          className="min-h-9 w-full justify-start rounded-lg px-2.5 text-xs font-medium text-muted hover:bg-danger-soft hover:text-danger-text disabled:hover:bg-transparent disabled:hover:text-muted"
                        >
                          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Delete Edition</span>
                          {book.editions.length <= 1 ? (
                            <span className="ml-auto text-[10px] font-normal text-muted">
                              Only
                            </span>
                          ) : null}
                        </Button>
                      ) : null}
                      {spaceId && canDeleteBooks ? (
                        <>
                          {hasActionsBeforeDelete ? (
                            <div className="my-1 border-t border-line/75" role="separator" />
                          ) : null}
                          <Button
                            size="sm"
                            variant="ghost"
                            disabled={deleting}
                            onClick={() => {
                              setManageMenuOpen(false);
                              setDeleteConfirm(null);
                              setDeleteError(null);
                              setDeleteOpen(true);
                            }}
                            className="min-h-9 w-full justify-start rounded-lg px-2.5 text-xs font-medium text-muted hover:bg-danger-soft hover:text-danger-text"
                          >
                            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>{deleting ? "Deleting..." : "Delete Book"}</span>
                          </Button>
                        </>
                      ) : null}
                    </div>
                  </details>
                </div>
              ) : null}
            </aside>

            {/* Mobile (<1024px) Pinned Bookmark Bar + Segmented Reading Circle | Chapters Switch */}
            <div className={cx("min-w-0 lg:hidden", inLibrary && "library-glass-pane px-3.5 pt-0.5")}>
              <div className="flex items-center justify-between gap-3 border-b border-line/70 py-2.5">
                <div className="flex min-w-0 items-center gap-2">
                  <Bookmark className="h-3.5 w-3.5 shrink-0 text-accent" aria-hidden="true" />
                  <span className="truncate text-xs font-medium text-ink">
                    {myBookmarkSummaryText}
                  </span>
                </div>
                {trackingViewedEdition && sortedChapters.length > 0 ? (
                  <span className="shrink-0 text-xs font-semibold text-accent tabular-nums">
                    {effectiveDoneCount}/{sortedChapters.length}
                  </span>
                ) : trackingViewedEdition && isZeroChapterPageEdition && mine?.percent != null ? (
                  <span className="shrink-0 text-xs font-semibold text-accent tabular-nums">
                    {mine.percent}%
                  </span>
                ) : null}
              </div>

              {!isDesktopLayout ? pageBookmark : null}

              <div
                role="tablist"
                aria-label="Reading desk sections"
                onKeyDown={handleTabKeys}
                className="grid grid-cols-2 border-b border-line/85"
              >
                <button
                  type="button"
                  role="tab"
                  id={circleTabId}
                  tabIndex={effectiveMobileTab === "circle" ? 0 : -1}
                  aria-selected={effectiveMobileTab === "circle"}
                  aria-controls={circlePanelId}
                  onClick={() => selectMobileTab("circle")}
                  className={cx(
                    "min-h-11 border-b-2 px-3 py-2 text-xs font-semibold transition-colors",
                    effectiveMobileTab === "circle"
                      ? "border-accent text-ink"
                      : "border-transparent text-muted hover:text-ink",
                  )}
                >
                  Reading Circle ({resolvedReaders.length})
                </button>
                <button
                  type="button"
                  role="tab"
                  id={chaptersTabId}
                  tabIndex={effectiveMobileTab === "chapters" ? 0 : -1}
                  aria-selected={effectiveMobileTab === "chapters"}
                  aria-controls={chaptersPanelId}
                  onClick={() => selectMobileTab("chapters")}
                  className={cx(
                    "min-h-11 border-b-2 px-3 py-2 text-xs font-semibold tabular-nums transition-colors",
                    effectiveMobileTab === "chapters"
                      ? "border-accent text-ink"
                      : "border-transparent text-muted hover:text-ink",
                  )}
                >
                  Chapters (
                  {trackingViewedEdition && sortedChapters.length > 0
                    ? `${effectiveDoneCount}/${sortedChapters.length}`
                    : sortedChapters.length}
                  )
                </button>
              </div>
            </div>

            {/* ZONE 2 — Middle Reading Circle (Flat Editorial Friend Ledger) */}
            <section
              id={circlePanelId}
              aria-labelledby={friendsHeadingId}
              className={cx(
                "min-w-0 editorial-scroll",
                inLibrary
                  ? "library-glass-pane p-4 lg:order-3 lg:max-h-full lg:overflow-y-auto lg:p-5 xl:order-2 xl:max-w-[34rem] xl:justify-self-center xl:w-full"
                  : "py-4 lg:order-3 lg:min-h-0 lg:sticky lg:top-13 lg:self-start lg:max-h-full lg:bg-canvas lg:overflow-y-auto lg:border-r-0 lg:py-5 lg:pl-6 lg:pr-0 xl:order-2 xl:border-r xl:border-line/80 xl:px-7",
                effectiveMobileTab !== "circle" && "max-lg:hidden",
              )}
            >
              <div className="flex items-baseline justify-between gap-3">
                <div className="min-w-0">
                  <h3
                    id={friendsHeadingId}
                    className="flex items-center gap-1.5 font-serif text-xl font-medium tracking-[-0.02em] text-ink"
                  >
                    <span>Reading Circle</span>
                    <Pin
                      className="hidden h-3.5 w-3.5 shrink-0 text-muted lg:inline-block"
                      aria-hidden="true"
                    />
                  </h3>
                </div>
                <span className="shrink-0 text-xs font-medium text-muted tabular-nums">
                  {resolvedReaders.length}{" "}
                  {resolvedReaders.length === 1 ? "reader" : "readers"}
                </span>
              </div>

              {spaceId && book ? (
                <div
                  role="tablist"
                  aria-label="Community and notes"
                  className="mt-3 grid grid-cols-3 rounded-lg border border-line bg-surface/75 p-0.5 text-xs font-medium"
                >
                  {(
                    [
                      { id: "circle", label: "Circle" },
                      { id: "discussions", label: "Notes & Chat" },
                      { id: "reviews", label: "Reviews" },
                    ] as const
                  ).map((tab) => {
                    const selected = zone2Tab === tab.id;
                    return (
                      <button
                        key={tab.id}
                        type="button"
                        role="tab"
                        aria-selected={selected}
                        onClick={() => setZone2Tab(tab.id)}
                        className={cx(
                          "min-h-8 rounded-md px-2 py-1 text-center transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent",
                          selected
                            ? "bg-accent text-surface shadow-xs"
                            : "text-muted hover:text-ink",
                        )}
                      >
                        {tab.label}
                      </button>
                    );
                  })}
                </div>
              ) : null}

              <div hidden={Boolean(spaceId && book) && zone2Tab !== "circle"}>
              {/* Single Crisp Horizontal Chapter Ruler */}
              {(sortedChapters.length > 0 || trackReaders.length > 0) ? (
                <div className="mt-3 rounded-lg border border-line bg-surface/75 px-3 pt-2 pb-2.5">
                  <div className="relative mx-3 flex h-8 items-center">
                    <div className="relative h-[3px] w-full overflow-hidden rounded-full bg-line/90">
                      <div
                        className="h-full rounded-full bg-accent/25 transition-[width] duration-300 reduce-motion"
                        style={{ width: `${leadingPercent}%` }}
                      />
                      {[25, 50, 75].map((mark) => (
                        <span
                          key={mark}
                          aria-hidden="true"
                          style={{ left: `${mark}%` }}
                          className="absolute inset-y-0 w-px bg-canvas"
                        />
                      ))}
                    </div>

                    {rulerClusters.map((cluster) => {
                      const shown = cluster.members.slice(0, 2);
                      const overflow = cluster.members.length - shown.length;
                      const clusterTransform =
                        cluster.members.length === 1
                          ? "translate(-50%, -50%)"
                          : cluster.pct <= 0
                            ? "translate(-10px, -50%)"
                            : cluster.pct >= 100
                              ? "translate(calc(-100% + 10px), -50%)"
                              : "translate(-50%, -50%)";
                      const clusterHasActive = cluster.members.some(
                        (member) =>
                          member.reader.user_id === previewedReaderId || member.isYou,
                      );

                      return (
                        <div
                          key={`${cluster.pct}:${cluster.members.map((m) => m.reader.user_id).join(",")}`}
                          data-ruler-cluster={cluster.members.length > 1 ? "true" : undefined}
                          style={{
                            left: `${cluster.pct}%`,
                            transform: clusterTransform,
                            zIndex: clusterHasActive ? 30 : 10,
                          }}
                          className={cx(
                            "absolute top-1/2 flex items-center",
                            cluster.members.length > 1 && "-space-x-2",
                          )}
                        >
                          {shown.map((item, idx) => {
                            const baseStatusLabel =
                              item.chapterStatus.kind === "finished"
                                ? "Finished"
                                : item.chapterStatus.kind === "chapter"
                                  ? `Ch. ${item.chapterStatus.number} · ${item.chapterStatus.title}`
                                  : item.chapterStatus.kind === "page"
                                    ? `Page ${item.chapterStatus.page}`
                                    : item.reader.status === "want_to_read"
                                      ? "Want to read"
                                      : item.reader.status === "dnf"
                                        ? "Did not finish"
                                        : item.reader.status === "paused"
                                          ? "Paused"
                                          : "Not started";
                            const statusLabel =
                              (item.chapterStatus.kind === "chapter" || item.chapterStatus.kind === "page") &&
                              (item.reader.status === "paused" || item.reader.status === "dnf")
                                ? `${READING_STATUS_META[item.reader.status].shortLabel} · ${baseStatusLabel}`
                                : baseStatusLabel;
                            const isPinActive = previewedReaderId === item.reader.user_id;

                            return (
                              <button
                                key={item.reader.user_id}
                                type="button"
                                title={`${item.displayName}: ${statusLabel}`}
                                aria-label={`${item.displayName}: ${statusLabel}`}
                                onClick={() => handleSelectReader(item)}
                                style={{
                                  zIndex: isPinActive ? 30 : item.isYou ? 20 : 10 + idx,
                                }}
                                className="relative rounded-full p-0.5 transition-transform duration-200 hover:z-30 hover:scale-110 focus-visible:z-30 focus-visible:scale-110 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent reduce-motion"
                              >
                                <MiniReaderDot
                                  name={item.displayName}
                                  avatarUrl={item.avatarUrl}
                                  tone={item.tone}
                                  active={isPinActive}
                                />
                              </button>
                            );
                          })}
                          {overflow > 0 ? (
                            <button
                              type="button"
                              title={cluster.members
                                .slice(2)
                                .map((m) => m.displayName)
                                .join(", ")}
                              aria-label={`${overflow} more ${overflow === 1 ? "reader" : "readers"} at ${Math.round(cluster.pct)}%`}
                              onClick={() => setShowAllReaders(true)}
                              className="relative z-10 inline-flex h-5.5 min-w-5.5 items-center justify-center rounded-full bg-surface px-1 text-[9px] font-semibold text-ink shadow-[0_0_0_1.5px_var(--shelf-line),var(--shelf-shadow-sm)] transition-transform duration-200 hover:scale-110 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent reduce-motion"
                            >
                              +{overflow}
                            </button>
                          ) : null}
                        </div>
                      );
                    })}
                  </div>
                  <div className="mt-1 flex items-center justify-between text-[10px] font-medium tracking-[0.06em] text-muted/85 uppercase">
                    <span>Start</span>
                    {sortedChapters.length > 0 ? (
                      <span className="tabular-nums">
                        {sortedChapters.length}{" "}
                        {sortedChapters.length === 1 ? "chapter" : "chapters"}
                      </span>
                    ) : null}
                    <span>Finish</span>
                  </div>
                </div>
              ) : null}

              {resolvedReaders.length === 0 && (
                <p className="mt-3 rounded-lg border border-line/80 bg-surface/65 px-3 py-3 text-sm text-muted">
                  No readers are tracking this book yet.
                </p>
              )}

              {/* Inline Search When Expanded for Large Reading Circles (> 6 readers) */}
              {showAllReaders && resolvedReaders.length > COLLAPSED_READER_LIMIT ? (
                <div className="mt-3 flex items-center gap-2">
                  <div className="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-lg border border-line bg-surface/85 px-2.5 focus-within:border-accent/55">
                    <Search className="h-3.5 w-3.5 shrink-0 text-muted" aria-hidden="true" />
                    <input
                      type="text"
                      aria-label="Filter readers"
                      placeholder="Filter readers..."
                      value={readerFilter}
                      onChange={(event) => setReaderFilter(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key !== "Escape") return;
                        event.preventDefault();
                        event.stopPropagation();
                        if (readerFilter) setReaderFilter("");
                        else event.currentTarget.blur();
                      }}
                      className="h-full min-w-0 flex-1 rounded-sm bg-transparent text-xs text-ink placeholder:text-muted/75 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent"
                    />
                    {readerFilter ? (
                      <button
                        type="button"
                        aria-label="Clear reader filter"
                        onClick={() => setReaderFilter("")}
                        className="text-muted hover:text-ink"
                      >
                        <X className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    ) : null}
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setShowAllReaders(false);
                      setReaderFilter("");
                    }}
                    className="shrink-0 text-xs font-medium text-muted hover:text-ink"
                  >
                    Show fewer
                  </button>
                </div>
              ) : null}

              {/* Flat Hairline-Divided Friend Ledger */}
              <ul
                aria-label="Reading circle members"
                className="mt-1 divide-y divide-line/65"
              >
                {visibleReaders.map((item) => {
                  const { reader, chapterStatus } = item;
                  const isPreviewed = previewedReaderId === reader.user_id;
                  const isDifferentEdition = Boolean(edition && reader.edition_id !== edition.id);
                  const delta = computeReaderDelta(
                    item,
                    edition,
                    trackingViewedEdition,
                    myCurrentChapterNumber,
                    myFinished,
                    effectiveDoneCount,
                    sortedChapters.length,
                  );

                  return (
                    <li key={reader.user_id} className="min-w-0">
                      <div className="flex min-w-0 flex-col">
                      <button
                        type="button"
                        aria-pressed={!item.isYou ? isPreviewed : undefined}
                        onClick={() => handleSelectReader(item)}
                        className={cx(
                          "relative flex w-full min-w-0 items-start justify-between gap-3 rounded-md px-2 py-3 text-left transition-colors focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-accent",
                          isPreviewed
                            ? "bg-accent/[0.065]"
                            : item.isYou
                              ? "bg-accent/[0.03] hover:bg-accent/[0.055]"
                              : "hover:bg-ink/[0.03]",
                        )}
                      >
                        {isPreviewed ? (
                          <span
                            aria-hidden="true"
                            style={{ backgroundColor: item.tone.ring }}
                            className="absolute inset-y-2 left-0 w-[2.5px] rounded-full"
                          />
                        ) : null}

                        <div className="flex min-w-0 flex-1 items-start gap-2.5">
                          <span
                            className="mt-0.5 inline-flex shrink-0 rounded-full"
                            style={{ boxShadow: `0 0 0 1.5px ${item.tone.ring}` }}
                          >
                            <Avatar
                              name={item.displayName}
                              avatarUrl={item.avatarUrl}
                              size="sm"
                              className="ring-0"
                            />
                          </span>
                          <div className="min-w-0 flex-1">
                            <p className="text-sm font-medium leading-snug text-ink">
                              <span>{item.displayName}</span>
                              {item.isYou ? (
                                <span className="ml-1.5 text-xs font-normal text-muted">
                                  you
                                </span>
                              ) : null}
                              {isDifferentEdition ? (
                                <span className="ml-1.5 text-[11px] font-normal text-muted">
                                  · {item.editionLabel}
                                </span>
                              ) : null}
                            </p>
                            <p
                              dir="auto"
                              className={cx(
                                "mt-0.5 text-[13px] leading-snug wrap-anywhere",
                                chapterStatus.kind === "finished"
                                  ? "font-medium text-accent"
                                  : chapterStatus.kind === "chapter"
                                    ? "text-ink/85"
                                    : "text-muted",
                              )}
                            >
                              {chapterStatus.kind === "chapter"
                                ? `Ch. ${chapterStatus.number} · ${chapterStatus.title}${reader.current_page !== undefined ? ` · Page ${reader.current_page}` : ""}`
                                : chapterStatus.kind === "page"
                                  ? `Page ${chapterStatus.page}${edition?.pages && !isDifferentEdition ? ` of ${edition.pages}` : ""}`
                                  : chapterStatus.kind === "finished"
                                    ? "Finished"
                                    : reader.status === "dnf"
                                      ? "Did not finish"
                                      : reader.status === "paused"
                                        ? "Paused"
                                        : reader.status === "want_to_read"
                                          ? "Want to read"
                                          : chapterStatus.kind === "no_chapters"
                                            ? "No chapters yet"
                                            : "Not started"}
                            </p>
                          </div>
                        </div>

                        {delta || reader.status === "paused" || reader.status === "dnf" || reader.status === "want_to_read" ? (
                          <div className="shrink-0 pt-0.5 text-right tabular-nums">
                            {reader.status === "paused" || reader.status === "dnf" || (reader.status === "want_to_read" && chapterStatus.kind !== "not_started") ? (
                              <span
                                className={cx(
                                  "mb-0.5 inline-block rounded-full border px-1.5 py-0.5 text-[10px] font-medium whitespace-nowrap",
                                  READING_STATUS_META[reader.status].badgeClass,
                                )}
                              >
                                {READING_STATUS_META[reader.status].shortLabel}
                              </span>
                            ) : null}
                            {delta ? (
                              <span
                                className={cx(
                                  "block text-xs whitespace-nowrap",
                                  delta.tone === "ahead" && "font-semibold text-[var(--shelf-reader-0-text)]",
                                  delta.tone === "same" && "font-semibold text-accent",
                                  delta.tone === "finished" && "font-semibold text-accent",
                                  delta.tone === "self" && "font-semibold text-ink",
                                  (delta.tone === "behind" || delta.tone === "muted") &&
                                    "font-medium text-muted",
                                )}
                              >
                                {delta.text}
                              </span>
                            ) : null}
                            {isPreviewed ? (
                              <span className="mt-0.5 block text-[10px] font-medium text-accent">
                                Viewing
                              </span>
                            ) : null}
                          </div>
                        ) : null}
                      </button>
                      {item.portfolioHandle ? (
                        <div className="-mt-1.5 px-2 pb-2 pl-11">
                          <a
                            href={`/u/${encodeURIComponent(item.portfolioHandle.toLowerCase())}`}
                            aria-label={`View ${item.displayName}'s reading portfolio`}
                            onClick={(event) => {
                              if (
                                onOpenPortfolio &&
                                !event.metaKey &&
                                !event.ctrlKey &&
                                !event.shiftKey &&
                                !event.altKey &&
                                event.button === 0
                              ) {
                                event.preventDefault();
                                onOpenPortfolio(item.portfolioHandle!);
                              }
                            }}
                            className="inline-flex items-center text-[11px] font-medium text-accent hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                          >
                            @{item.portfolioHandle}
                          </a>
                        </div>
                      ) : null}
                      </div>
                    </li>
                  );
                })}
              </ul>

              {!showAllReaders && resolvedReaders.length > COLLAPSED_READER_LIMIT ? (
                <div className="mt-2 border-t border-line/65 pt-2.5">
                  <button
                    type="button"
                    onClick={() => setShowAllReaders(true)}
                    className="text-xs font-semibold text-accent hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                  >
                    View all {resolvedReaders.length} readers
                  </button>
                </div>
              ) : null}

              {showAllReaders && visibleReaders.length === 0 ? (
                <p className="py-4 text-xs text-muted">No matching readers.</p>
              ) : null}
              </div>

              {spaceId && book ? (
                <div hidden={zone2Tab !== "reviews"}>
                  <BookReviewsSection
                    spaceId={spaceId}
                    bookId={book.id}
                    currentUserId={currentUserId}
                    onOpenPortfolio={onOpenPortfolio}
                  />
                </div>
              ) : null}

              {spaceId && book ? (
                <div hidden={zone2Tab !== "discussions"}>
                  <BookDiscussionsSection
                    spaceId={spaceId}
                    bookId={book.id}
                    editionId={edition?.id ?? null}
                    chapters={(edition?.chapters ?? []).map((chapter) => ({
                      id: chapter.id,
                      title: chapter.title,
                      position: chapter.position,
                      checked: checkedSet.has(chapter.id),
                    }))}
                    currentUserId={currentUserId}
                    isOwner={Boolean(currentUserId && membersById[currentUserId]?.is_owner)}
                    onCommentCountsChange={setCommentCounts}
                  />
                </div>
              ) : null}
            </section>

            {/* ZONE 3 — Left Chapter Navigator & Pinned Bookmark */}
            <section
              ref={chaptersPanelResize.panelRef}
              id={chaptersPanelId}
              aria-labelledby={chaptersHeadingId}
              className={cx(
                "relative flex min-w-0 flex-col",
                inLibrary
                  ? "library-glass-pane p-4 lg:order-2 lg:max-h-full lg:p-5 lg:pb-3 xl:order-1"
                  : "py-4 lg:min-h-0 lg:pt-5 lg:pb-0 lg:pl-0 lg:pr-6 lg:order-2 lg:border-r lg:border-line/80 xl:order-1 xl:pl-0 xl:pr-7",
                effectiveMobileTab !== "chapters" && "max-lg:hidden",
              )}
            >
              {/* Resize Handle — xl only (full-page index detail only; seated frosted glass uses breathable floating cards). */}
              {!inLibrary ? (
              <div
                role="separator"
                aria-orientation="vertical"
                aria-label="Resize chapters panel"
                aria-valuemin={CHAPTERS_PANEL_MIN_WIDTH}
                aria-valuemax={chaptersPanelResize.maxWidth}
                aria-valuenow={chaptersPanelResize.ariaValueNow}
                tabIndex={0}
                data-testid="chapters-resize-handle"
                onPointerDown={chaptersPanelResize.handlePointerDown}
                onKeyDown={chaptersPanelResize.handleKeyDown}
                onDoubleClick={chaptersPanelResize.resetWidth}
                className={cx(
                  "group absolute inset-y-0 right-0 z-20 hidden w-3 cursor-col-resize touch-none items-stretch justify-center focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent xl:flex",
                  chaptersPanelResize.isDragging && "bg-accent/10",
                )}
              >
                <span
                  aria-hidden="true"
                  className={cx(
                    "w-px shrink-0 transition-colors group-hover:bg-accent/60 group-focus-visible:bg-accent reduce-motion",
                    chaptersPanelResize.isDragging ? "bg-accent" : "bg-line/70",
                  )}
                />
                <span
                  aria-hidden="true"
                  className={cx(
                    "absolute top-1/2 left-1/2 h-8 w-[3px] -translate-x-1/2 -translate-y-1/2 rounded-full transition-all group-hover:h-11 group-hover:bg-accent/70 group-focus-visible:h-11 group-focus-visible:bg-accent reduce-motion",
                    chaptersPanelResize.isDragging ? "h-11 bg-accent" : "bg-ink/20",
                  )}
                />
              </div>
              ) : null}

              {/* Pinned Top Control Header (Never Scrolls Away on Desktop;
                  sticky in page-scroll/mobile contexts so progress stays visible) */}
              <div
                className={cx(
                  "shrink-0 border-b border-line/85 pb-3",
                  inLibrary
                    ? "max-lg:sticky max-lg:top-0 max-lg:z-10 max-lg:-mx-4 max-lg:-mt-4 max-lg:px-4 max-lg:pt-4 library-glass-sticky"
                    : "max-lg:sticky max-lg:top-13 max-lg:z-10 max-lg:bg-canvas max-lg:pt-2",
                )}
              >
                {/* Line 1: Your bookmark + current chapter + tabular progress + ••• menu */}
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <h3
                      id={chaptersHeadingId}
                      className="text-[10px] font-semibold tracking-[0.14em] text-muted uppercase"
                    >
                      Your bookmark
                    </h3>
                    <div className="mt-0.5 hidden min-w-0 lg:block">
                      {trackingViewedEdition && (myFinished || mine?.status === "finished") ? (
                        <p className="inline-flex items-center gap-1.5 text-sm font-semibold text-accent">
                          <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
                          <span>Finished</span>
                        </p>
                      ) : trackingViewedEdition && myCurrentChapter ? (
                        <p dir="auto" className="truncate text-sm font-semibold text-ink">
                          Ch. {myCurrentChapter.position + 1} · {myCurrentChapter.title}
                        </p>
                      ) : trackingViewedEdition && isZeroChapterPageEdition && myPage !== undefined && edition?.pages ? (
                        <p className="text-sm font-semibold text-ink tabular-nums">
                          Page {myPage} of {edition.pages}
                        </p>
                      ) : trackingViewedEdition ? (
                        <p className="text-sm font-medium text-muted">
                          {myBookmarkStatusLabel ?? "Not started"}
                        </p>
                      ) : mine ? (
                        <p className="truncate text-sm text-muted">
                          Tracking{" "}
                          {cleanEditionLabel(
                            editionLabelsById.get(mine.edition_id) ?? "another edition",
                            book.title,
                          )}
                        </p>
                      ) : (
                        <p className="text-sm text-muted">Not started</p>
                      )}
                    </div>
                  </div>

                  <div className="flex shrink-0 items-center gap-1.5 pt-0.5">
                    {trackingViewedEdition && sortedChapters.length > 0 ? (
                      <span className="text-xs font-semibold text-accent tabular-nums">
                        {effectiveDoneCount}/{sortedChapters.length}
                      </span>
                    ) : trackingViewedEdition && isZeroChapterPageEdition && mine?.percent != null ? (
                      <span className="text-xs font-semibold text-accent tabular-nums">
                        {mine.percent}%
                      </span>
                    ) : mine && mine.total > 0 ? (
                      <span className="text-xs font-semibold text-muted tabular-nums">
                        {mine.done}/{mine.total}
                      </span>
                    ) : mine && mine.percent != null ? (
                      <span className="text-xs font-semibold text-muted tabular-nums">
                        {mine.percent}%
                      </span>
                    ) : null}

                    {canTrackProgress &&
                    ((edition && (sortedChapters.length > 0 || (edition.pages ?? 0) > 0) && onSetPosition) ||
                      (mine && onStopTracking)) ? (
                      <div ref={bookmarkMenuRef} className="relative">
                        <button
                          ref={bookmarkMenuButtonRef}
                          type="button"
                          aria-label="Bookmark actions"
                          aria-haspopup="menu"
                          aria-expanded={bookmarkMenuOpen}
                          disabled={progressBusy || isTrackingPending}
                          onClick={() => setBookmarkMenuOpen((prev) => !prev)}
                          className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-muted transition-colors hover:bg-ink/[0.06] hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:cursor-not-allowed disabled:opacity-45"
                        >
                          <MoreHorizontal className="h-4 w-4" aria-hidden="true" />
                        </button>

                        {bookmarkMenuOpen ? (
                          <div
                            ref={bookmarkMenuPopupRef}
                            role="menu"
                            aria-label="Bookmark actions"
                            onKeyDown={(event) =>
                              handleMenuKeyDown(
                                event,
                                '[role="menuitem"]:not(:disabled)',
                                () => setBookmarkMenuOpen(false),
                              )
                            }
                            className="absolute right-0 top-full z-30 mt-1 w-44 rounded-xl border border-line bg-surface p-1.5 shadow-[var(--shelf-shadow-menu)]"
                          >
                            {edition && (sortedChapters.length > 0 || (edition.pages ?? 0) > 0) && onSetPosition ? (
                              <>
                                <button
                                  type="button"
                                  role="menuitem"
                                  disabled={progressBusy || isTrackingPending}
                                  onClick={() => void executeSetPosition("finished")}
                                  className="flex min-h-9 w-full items-center gap-2 rounded-lg px-2.5 text-left text-xs font-medium text-ink transition-colors hover:bg-canvas disabled:cursor-not-allowed disabled:opacity-50"
                                >
                                  <Check className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
                                  <span>Mark finished</span>
                                </button>
                                <button
                                  type="button"
                                  role="menuitem"
                                  disabled={progressBusy || isTrackingPending}
                                  onClick={() => void executeSetPosition("reset")}
                                  className="flex min-h-9 w-full items-center gap-2 rounded-lg px-2.5 text-left text-xs font-medium text-muted transition-colors hover:bg-canvas hover:text-ink disabled:cursor-not-allowed disabled:opacity-50"
                                >
                                  <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                                  <span>Reset progress</span>
                                </button>
                              </>
                            ) : null}
                            {mine && onStopTracking ? (
                              <>
                                {edition && (sortedChapters.length > 0 || (edition.pages ?? 0) > 0) && onSetPosition ? (
                                  <div className="my-1 border-t border-line/75" role="separator" />
                                ) : null}
                                <button
                                  type="button"
                                  role="menuitem"
                                  disabled={progressBusy || isTrackingPending || stoppingTracking}
                                  onClick={() => {
                                    setBookmarkMenuOpen(false);
                                    setStopTrackingOpen(true);
                                  }}
                                  className="flex min-h-9 w-full items-center gap-2 rounded-lg px-2.5 text-left text-xs font-medium text-muted transition-colors hover:bg-danger-soft hover:text-danger-text disabled:cursor-not-allowed disabled:opacity-50"
                                >
                                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                                  <span>Stop tracking</span>
                                </button>
                              </>
                            ) : null}
                          </div>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                </div>

                {canTrackProgress && mine && onSetStatus ? (
                  <div className="mt-2 flex items-center gap-2">
                    <label
                      htmlFor={`${chaptersHeadingId}-status`}
                      className="shrink-0 text-[10px] font-semibold tracking-[0.12em] text-muted uppercase"
                    >
                      Status
                    </label>
                    <SelectMenu
                      id={`${chaptersHeadingId}-status`}
                      aria-label="Reading status"
                      size="sm"
                      value={
                        mine.status ??
                        (myFinished
                          ? "finished"
                          : effectiveDoneCount > 0 || myPage !== undefined
                            ? "reading"
                            : "want_to_read")
                      }
                      disabled={progressBusy || isTrackingPending || stoppingTracking}
                      onChange={(value) => void executeSetStatus(value as ReadingStatus)}
                      options={READING_STATUS_OPTIONS}
                    />
                  </div>
                ) : null}

                {isDesktopLayout && pageBookmark && (
                  <div className={"hidden lg:block"}>
                    {pageBookmark}
                  </div>
                )}


                {/* Inline Track Prompt When Untracked or Viewing Another Edition */}
                {canTrackProgress && !trackingViewedEdition && trackTargetEditionId ? (
                  <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2.5 border-t border-line/65 pt-2.5">
                    <p className="text-xs text-ink/80">
                      {mine
                        ? `Tracking ${cleanEditionLabel(editionLabelsById.get(mine.edition_id) ?? "another edition", book.title)}.`
                        : spaceId==="midnight-shelf" ? "Track chapters and save your reading page privately." : "Start tracking to mark your chapter and appear in the reading circle."}
                    </p>
                    <Button
                      variant="primary"
                      size="sm"
                      disabled={progressBusy || isTrackingPending || !onTrackProgress}
                      onClick={() => void onTrackProgress?.(trackTargetEditionId)}
                      className="min-h-8 shrink-0 px-3 text-xs"
                    >
                      {isTrackingPending
                        ? "Saving..."
                        : mine
                          ? "Track this edition"
                          : "Track my progress"}
                    </Button>
                  </div>
                ) : null}

                {/* Read-Only Notice */}
                {!canTrackProgress ? (
                  <p className="mt-2 text-xs text-muted">
                    {mine
                      ? "Progress is read-only with your current permissions."
                      : "You have view-only access for reading progress."}
                  </p>
                ) : null}

                {/* Line 2: Compact Filter / Jump Input */}
                {edition && sortedChapters.length > 0 ? (
                  <div className="mt-2.5 flex h-9 min-w-0 items-center gap-2 rounded-lg border border-line bg-surface/85 px-2.5 transition-colors focus-within:border-accent/55 focus-within:bg-surface">
                    <Search className="h-3.5 w-3.5 shrink-0 text-muted" aria-hidden="true" />
                    <input
                      type="text"
                      aria-label="Filter chapters"
                      placeholder="Filter chapters or jump to #..."
                      value={chapterFilter}
                      onChange={(event) => setChapterFilter(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key !== "Escape") return;
                        event.preventDefault();
                        event.stopPropagation();
                        if (chapterFilter) setChapterFilter("");
                        else event.currentTarget.blur();
                      }}
                      className="h-full min-w-0 flex-1 rounded-sm bg-transparent text-xs text-ink placeholder:text-muted/75 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent"
                    />
                    {chapterFilter ? (
                      <button
                        type="button"
                        aria-label="Clear chapter filter"
                        onClick={() => setChapterFilter("")}
                        className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded text-muted hover:bg-ink/[0.06] hover:text-ink"
                      >
                        <X className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    ) : null}
                  </div>
                ) : null}

                {/* All / Completed pills — only meaningful while tracking this edition */}
                {trackingViewedEdition && sortedChapters.length > 0 ? (
                  <div
                    role="group"
                    aria-label="Chapter filter"
                    className="mt-2.5 flex flex-wrap items-center gap-1.5"
                  >
                    <button
                      type="button"
                      aria-pressed={chapterPill === "all"}
                      onClick={() => setChapterPill("all")}
                      className={cx(
                        "inline-flex min-h-8 items-center rounded-full px-3 py-1 text-[11px] font-medium tabular-nums transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent reduce-motion",
                        chapterPill === "all"
                          ? "bg-accent font-semibold text-surface ring-1 ring-accent ring-inset"
                          : "border border-line bg-surface/85 text-muted hover:border-accent/40 hover:text-ink",
                      )}
                    >
                      All ({sortedChapters.length})
                    </button>
                    <button
                      type="button"
                      aria-pressed={chapterPill === "bookmarked"}
                      onClick={() => setChapterPill("bookmarked")}
                      className={cx(
                        "inline-flex min-h-8 items-center gap-1.5 rounded-full px-3 py-1 text-[11px] font-medium tabular-nums transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent reduce-motion",
                        chapterPill === "bookmarked"
                          ? "bg-accent font-semibold text-surface ring-1 ring-accent ring-inset"
                          : "border border-line bg-surface/85 text-muted hover:border-accent/40 hover:text-ink",
                      )}
                    >
                      <CheckCircle2
                        className="h-3 w-3 shrink-0"
                        aria-hidden="true"
                      />
                      <span>Completed ({bookmarkedCount})</span>
                    </button>
                  </div>
                ) : null}

                {/* Segmented 20-Chapter Range Strip */}
                {edition && chapterRanges.length > 1 && !normalizedChapterFilter && chapterPill === "all" ? (
                  <div
                    role="group"
                    aria-label="Chapter ranges"
                    className="mt-2.5 flex max-w-full items-center gap-1 overflow-x-auto pb-0.5 editorial-scroll"
                  >
                    {chapterRanges.map((range) => {
                      const isActive = range.index === safeActiveRangeIndex;
                      return (
                        <button
                          key={range.label}
                          type="button"
                          aria-pressed={isActive}
                          aria-label={
                            range.hasMine
                              ? `Chapters ${range.label} (your current chapter)`
                              : `Chapters ${range.label}`
                          }
                          onClick={() => setActiveRangeIndex(range.index)}
                          className={cx(
                            "inline-flex min-h-8 shrink-0 items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium tabular-nums transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent",
                            isActive
                              ? "bg-accent/12 font-semibold text-accent ring-1 ring-inset ring-accent/25"
                              : "text-muted hover:bg-ink/[0.05] hover:text-ink",
                          )}
                        >
                          <span>{range.label}</span>
                          {range.hasMine || range.friendTones.length > 0 ? (
                            <span className="inline-flex items-center gap-0.5" aria-hidden="true">
                              {range.hasMine ? (
                                <span
                                  data-range-dot="self"
                                  className="h-1.5 w-1.5 rounded-full bg-accent"
                                />
                              ) : null}
                              {range.friendTones.map((tone) => (
                                <span
                                  key={tone.ring}
                                  data-range-dot="friend"
                                  style={{ backgroundColor: tone.ring }}
                                  className="h-1.5 w-1.5 rounded-full"
                                />
                              ))}
                            </span>
                          ) : null}
                        </button>
                      );
                    })}
                  </div>
                ) : null}
              </div>

              {/* Inline Friend Preview Banner / Back-to-My-Chapter Strip */}
              {previewedReader ? (
                <div
                  role="status"
                  className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-line/75 bg-ink/[0.03] px-3 py-2 text-xs"
                >
                  <div className="flex min-w-0 items-center gap-1.5 text-ink">
                    <Eye
                      className="h-3.5 w-3.5 shrink-0"
                      style={{ color: previewedReader.tone.ring }}
                      aria-hidden="true"
                    />
                    <span className="truncate">
                      Viewing <strong>{previewedReader.displayName}&apos;s</strong> position
                      {previewedReader.reader.current_page !== undefined
                        ? ` · Page ${previewedReader.reader.current_page}`
                        : ""}
                      {previewIsOtherEdition ? ` (${previewedReader.editionLabel})` : ""}
                    </span>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    {previewIsOtherEdition && onSelectEdition ? (
                      <button
                        type="button"
                        disabled={progressBusy}
                        onClick={() => void onSelectEdition(previewedReader.reader.edition_id)}
                        className="font-semibold text-accent hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:opacity-50"
                      >
                        View {previewedReader.editionLabel}
                      </button>
                    ) : null}
                    <button
                      type="button"
                      onClick={handleBackToMyChapter}
                      className="font-semibold text-ink/85 hover:text-ink hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                    >
                      Back to my chapter
                    </button>
                  </div>
                </div>
              ) : isViewingDifferentRange ? (
                <div className="flex shrink-0 items-center justify-between gap-2 border-b border-line/70 px-2 py-1.5 text-xs text-muted">
                  <span>
                    Browsing Ch. {chapterRanges[safeActiveRangeIndex]?.label}
                  </span>
                  <button
                    type="button"
                    onClick={handleBackToMyChapter}
                    className="font-semibold text-accent hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                  >
                    Back to my chapter
                  </button>
                </div>
              ) : null}

              {/* Safe Backward Jump Confirmation Strip */}
              {pendingBackwardJump ? (
                <div
                  role="alert"
                  className="flex shrink-0 flex-wrap items-center justify-between gap-2.5 border-b border-[var(--shelf-reader-0-ring)]/30 bg-[var(--shelf-reader-0-soft)] px-3 py-2.5 text-xs text-ink"
                >
                  <p className="min-w-0 flex-1 leading-snug">
                    Move bookmark back to Ch. {pendingBackwardJump.chapterNumber}? This will
                    uncheck {pendingBackwardJump.uncheckCount} completed{" "}
                    {pendingBackwardJump.uncheckCount === 1 ? "chapter" : "chapters"}.
                  </p>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={progressBusy}
                      onClick={() => setPendingBackwardJump(null)}
                      className="min-h-8 px-2.5 text-xs"
                    >
                      Cancel
                    </Button>
                    <Button
                      size="sm"
                      variant="primary"
                      disabled={progressBusy}
                      onClick={() =>
                        void executeSetPosition("current", pendingBackwardJump.chapter)
                      }
                      className="min-h-8 px-3 text-xs"
                    >
                      Confirm
                    </Button>
                  </div>
                </div>
              ) : null}

              {/* Quiet Inline Bookmark Update Confirmation */}
              {bookmarkFeedback && !pendingBackwardJump ? (
                <div
                  role="status"
                  aria-live="polite"
                  className="flex shrink-0 items-center justify-between gap-2 border-b border-accent/20 bg-accent/[0.05] px-3 py-1.5 text-xs font-medium text-accent"
                >
                  <span>{bookmarkFeedback}</span>
                  <button
                    type="button"
                    aria-label="Dismiss notification"
                    onClick={() => setBookmarkFeedback(null)}
                    className="text-accent/70 hover:text-accent"
                  >
                    <X className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </div>
              ) : null}

              {/* Single Scrollable Chapter List Container */}
              <div ref={chapterScrollRef} className="min-h-0 flex-1 editorial-scroll lg:overflow-y-auto">
                {edition ? (
                  sortedChapters.length === 0 ? (
                    <div className="flex flex-col items-start gap-2.5 py-6">
                      <p className="text-sm text-muted">
                        No chapters added to this edition yet.
                      </p>
                      {isZeroChapterPageEdition && edition.pages ? (
                        <p className="text-xs text-muted">
                          You can track progress by page (1–{edition.pages.toLocaleString()}).
                        </p>
                      ) : null}
                      <div className="flex flex-wrap items-center gap-2">
                        {canTrackProgress &&
                        isZeroChapterPageEdition &&
                        trackingViewedEdition &&
                        mine?.status !== "finished" &&
                        onSetPosition ? (
                          <Button
                            size="sm"
                            variant="secondary"
                            disabled={progressBusy || isTrackingPending}
                            onClick={() => void executeSetPosition("finished")}
                            className="min-h-9 text-xs"
                          >
                            <Check className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
                            <span>Mark finished</span>
                          </Button>
                        ) : null}
                        {canEditBooks && onEditChapters ? (
                          <Button
                            size="sm"
                            variant="secondary"
                            onClick={onEditChapters}
                            className="min-h-9 text-xs"
                          >
                            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>Add chapters</span>
                          </Button>
                        ) : null}
                      </div>
                      {canEditBooks && spaceId && book && edition ? (
                        <MissingTocActions
                          spaceId={spaceId}
                          bookId={book.id}
                          bookTitle={book.title}
                          bookAuthor={book.author}
                          olWorkId={book.ol_work_id}
                          edition={edition}
                          hasStandalonePageBookmark={Boolean(mine?.current_page)}
                          onEditionUpdated={onEditionUpdated}
                          onOpenManualEditor={onEditChapters}
                        />
                      ) : null}
                    </div>
                  ) : visibleChapterItems.length === 0 ? (
                    <div className="flex flex-col items-start gap-2 py-6">
                      <p className="text-sm text-muted">
                        {chapterPill === "bookmarked" && !normalizedChapterFilter
                          ? "No completed chapters yet — chapters you mark complete will appear here."
                          : chapterPill === "bookmarked"
                            ? <>No completed chapters match &ldquo;{chapterFilter.trim()}&rdquo;.</>
                            : <>No chapters match &ldquo;{chapterFilter.trim()}&rdquo;.</>}
                      </p>
                      <button
                        type="button"
                        onClick={() => {
                          setChapterFilter("");
                          setChapterPill("all");
                        }}
                        className="text-xs font-semibold text-accent hover:underline"
                      >
                        {chapterPill === "bookmarked" && !normalizedChapterFilter
                          ? "Show all chapters"
                          : "Clear filter"}
                      </button>
                    </div>
                  ) : (
                    <>
                      {normalizedChapterFilter || chapterPill === "bookmarked" ? (
                        <div className="flex items-center justify-between border-b border-line/65 px-2 py-1.5 text-[11px] text-muted tabular-nums">
                          <span>
                            {visibleChapterItems.length} of {sortedChapters.length}{" "}
                            {sortedChapters.length === 1 ? "chapter" : "chapters"}
                          </span>
                          <button
                            type="button"
                            onClick={() => {
                              setChapterFilter("");
                              setChapterPill("all");
                            }}
                            className="font-medium text-accent hover:underline"
                          >
                            Clear
                          </button>
                        </div>
                      ) : null}

                      <ul aria-label="Chapters" className="divide-y divide-line/65 pb-4">
                        {visibleChapterItems.map(({ chapter, index, number }) => {
                          const hasSingleOptimistic = optimisticCheck?.id === chapter.id;
                          const hasMapOptimistic = Boolean(
                            optimisticChecks && Object.hasOwn(optimisticChecks, chapter.id),
                          );
                          const updating = hasSingleOptimistic || hasMapOptimistic;
                          const isChecked =
                            trackingViewedEdition &&
                            (hasSingleOptimistic
                              ? optimisticCheck.checked
                              : hasMapOptimistic
                                ? Boolean(optimisticChecks?.[chapter.id])
                                : checkedSet.has(chapter.id));
                          const isPending = updating || pendingSet.has(chapter.id);
                          const interactive = trackingViewedEdition && canTrackProgress;
                          const isMyCurrent =
                            trackingViewedEdition && myCurrentChapter?.id === chapter.id;
                          const isPreviewedChapter =
                            Boolean(previewedReader) && previewedChapterId === chapter.id;
                          const chapterFriends = friendsByChapterId.get(chapter.id) ?? [];

                          return (
                            <li
                              key={chapter.id}
                              ref={(node) => {
                                if (node) chapterRowRefs.current.set(chapter.id, node);
                                else chapterRowRefs.current.delete(chapter.id);
                              }}
                              data-previewed={isPreviewedChapter ? "true" : undefined}
                              style={
                                isPreviewedChapter && previewedReader
                                  ? { outlineColor: previewedReader.tone.ring }
                                  : undefined
                              }
                              className={cx(
                                "group relative flex min-h-11 items-center gap-2.5 px-2 py-2 transition-colors reduce-motion sm:gap-3 sm:px-3",
                                isMyCurrent && "bg-accent/[0.08]",
                                isPreviewedChapter &&
                                  "outline-1 outline-dashed -outline-offset-1",
                                isPreviewedChapter && !isMyCurrent && "bg-ink/[0.03]",
                                !isMyCurrent && !isPreviewedChapter && "hover:bg-ink/[0.025]",
                                isPending && "opacity-65",
                              )}
                            >
                              {isMyCurrent ? (
                                <span
                                  aria-hidden="true"
                                  className="absolute inset-y-0 left-0 w-[3px] bg-accent"
                                />
                              ) : null}

                              <span
                                aria-hidden="true"
                                className={cx(
                                  "w-7 shrink-0 text-right font-mono text-[11px] tabular-nums",
                                  isMyCurrent ? "font-semibold text-accent" : "text-muted/75",
                                )}
                              >
                                {number}
                              </span>

                              {trackingViewedEdition ? (
                                <div className="flex min-w-0 flex-1 items-center gap-2.5">
                                  <button
                                    type="button"
                                    aria-pressed={isChecked}
                                    aria-label={
                                      isChecked
                                        ? `Mark chapter ${number} incomplete: ${chapter.title}`
                                        : `Mark chapter ${number} complete: ${chapter.title}`
                                    }
                                    disabled={!interactive}
                                    aria-disabled={
                                      !interactive || isPending || progressBusy || !onToggleChapter
                                    }
                                    onMouseDown={(event) => {
                                      if (event.shiftKey) event.preventDefault();
                                    }}
                                    onClick={(event) => {
                                      if (!interactive || isPending || progressBusy || !onToggleChapter) {
                                        return;
                                      }
                                      const nextChecked = !isChecked;
                                      const anchorId = lastToggledChapterIdRef.current;
                                      lastToggledChapterIdRef.current = chapter.id;
                                      if (event.shiftKey && anchorId && anchorId !== chapter.id) {
                                        const anchorIdx = sortedChapters.findIndex((ch) => ch.id === anchorId);
                                        const currentIdx = sortedChapters.findIndex((ch) => ch.id === chapter.id);
                                        if (anchorIdx >= 0 && currentIdx >= 0) {
                                          const start = Math.min(anchorIdx, currentIdx);
                                          const end = Math.max(anchorIdx, currentIdx);
                                          const rangeChanges: { chapterId: string; checked: boolean }[] = [];
                                          for (let i = start; i <= end; i += 1) {
                                            const item = sortedChapters[i]!;
                                            const itemPending =
                                              pendingSet.has(item.id) ||
                                              optimisticCheck?.id === item.id ||
                                              Boolean(optimisticChecks && Object.hasOwn(optimisticChecks, item.id));
                                            if (itemPending) continue;
                                            if (effectiveCheckedSet.has(item.id) !== nextChecked) {
                                              rangeChanges.push({ chapterId: item.id, checked: nextChecked });
                                            }
                                          }
                                          if (rangeChanges.length > 0) {
                                            if (onToggleChaptersBatch) {
                                              void onToggleChaptersBatch(rangeChanges);
                                            } else {
                                              for (const change of rangeChanges) {
                                                void onToggleChapter(change.chapterId, change.checked);
                                              }
                                            }
                                            return;
                                          }
                                        }
                                      }
                                      void onToggleChapter(chapter.id, nextChecked);
                                    }}
                                    className={cx(
                                      "inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full transition-all focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent reduce-motion",
                                      isChecked
                                        ? "text-accent hover:bg-accent/10 hover:scale-110 active:scale-95"
                                        : "text-muted/60 hover:bg-accent/10 hover:text-accent hover:scale-110 focus-visible:text-accent active:scale-95",
                                      "disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:scale-100",
                                    )}
                                  >
                                    {isChecked ? (
                                      <CheckCircle2
                                        aria-hidden="true"
                                        className="h-[18px] w-[18px] transition-colors reduce-motion bookmark-pop"
                                      />
                                    ) : (
                                      <Circle
                                        aria-hidden="true"
                                        className="h-[18px] w-[18px] transition-colors reduce-motion"
                                      />
                                    )}
                                  </button>
                                  <span
                                    dir="auto"
                                    className={cx(
                                      "min-w-0 flex-1 text-sm leading-snug break-words",
                                      isChecked
                                        ? "text-muted line-through decoration-muted/35"
                                        : isMyCurrent
                                          ? "font-semibold text-ink"
                                          : "text-ink",
                                    )}
                                  >
                                    {chapter.title}
                                    {(() => {
                                      const range = formatChapterPageRange(chapter.start_page, chapter.end_page);
                                      return range ? (
                                        <span className="ml-2 text-xs font-normal text-muted tabular-nums no-underline">
                                          {range}
                                        </span>
                                      ) : null;
                                    })()}
                                  </span>
                                </div>
                              ) : (
                                <span
                                  dir="auto"
                                  className="min-w-0 flex-1 text-sm leading-snug text-ink break-words"
                                >
                                  {chapter.title}
                                  {(() => {
                                    const range = formatChapterPageRange(chapter.start_page, chapter.end_page);
                                    return range ? (
                                      <span className="ml-2 text-xs font-normal text-muted tabular-nums">
                                        {range}
                                      </span>
                                    ) : null;
                                  })()}
                                </span>
                              )}

                              <div className="flex shrink-0 items-center gap-2">
                                {commentCounts[chapter.id] ? (
                                  <span
                                    title={`${commentCounts[chapter.id]} chapter ${commentCounts[chapter.id] === 1 ? "comment" : "comments"}`}
                                    aria-label={`${commentCounts[chapter.id]} chapter ${commentCounts[chapter.id] === 1 ? "comment" : "comments"}`}
                                    className="inline-flex items-center gap-1 rounded-full bg-canvas px-1.5 py-0.5 text-[11px] font-medium text-muted tabular-nums"
                                  >
                                    <MessageSquare className="h-3 w-3" aria-hidden="true" />
                                    <span>{commentCounts[chapter.id]}</span>
                                  </span>
                                ) : null}

                                {isPreviewedChapter && previewedReader ? (
                                  <span
                                    style={{
                                      color: previewedReader.tone.text,
                                      borderColor: previewedReader.tone.ring,
                                    }}
                                    className="inline-flex items-center rounded-full border border-dashed bg-surface px-2 py-0.5 text-[11px] font-semibold"
                                  >
                                    {previewedReader.shortName} is here
                                  </span>
                                ) : null}

                                {chapterFriends.length > 0 ? (
                                  <span
                                    title={
                                      chapterFriends.length === 1
                                        ? `${chapterFriends[0]!.displayName} is on this chapter`
                                        : `${chapterFriends.map((f) => f.displayName).join(", ")} are on this chapter`
                                    }
                                    aria-label={
                                      chapterFriends.length === 1
                                        ? `${chapterFriends[0]!.displayName} is on this chapter`
                                        : `${chapterFriends.map((f) => f.displayName).join(", ")} are on this chapter`
                                    }
                                    className="inline-flex items-center gap-1.5 text-[11px] font-medium text-muted"
                                  >
                                    <span className="flex items-center -space-x-1.5">
                                      {chapterFriends.slice(0, 3).map((friend) => (
                                        <MiniReaderDot
                                          key={friend.reader.user_id}
                                          name={friend.displayName}
                                          avatarUrl={friend.avatarUrl}
                                          tone={friend.tone}
                                          size="xs"
                                        />
                                      ))}
                                    </span>
                                    {!isPreviewedChapter ? (
                                      <span className="hidden max-w-20 truncate sm:inline">
                                        {chapterFriends.length === 1
                                          ? chapterFriends[0]!.shortName
                                          : `${chapterFriends[0]!.shortName} +${chapterFriends.length - 1}`}
                                      </span>
                                    ) : null}
                                  </span>
                                ) : null}

                                {isMyCurrent ? (
                                  <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-accent">
                                    <Bookmark
                                      className="h-3 w-3 fill-current"
                                      aria-hidden="true"
                                    />
                                    <span>Current</span>
                                  </span>
                                ) : canTrackProgress && onSetPosition ? (
                                  <button
                                    type="button"
                                    disabled={progressBusy || isPending}
                                    aria-label={`Set ${chapter.title} as current chapter`}
                                    onClick={() => handleRequestSetChapter(chapter, index)}
                                    className="pointer-events-none inline-flex min-h-7 max-w-0 items-center gap-1 overflow-hidden rounded-md bg-surface/95 px-0 py-1 text-[11px] font-medium whitespace-nowrap text-accent opacity-0 shadow-sm ring-0 ring-line/70 transition-[opacity,max-width,padding] hover:bg-accent/10 group-hover:pointer-events-auto group-hover:max-w-40 group-hover:px-2 group-hover:opacity-100 group-hover:ring-1 group-focus-within:pointer-events-auto group-focus-within:max-w-40 group-focus-within:px-2 group-focus-within:opacity-100 group-focus-within:ring-1 focus-visible:pointer-events-auto focus-visible:max-w-40 focus-visible:px-2 focus-visible:opacity-100 focus-visible:ring-1 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:cursor-not-allowed disabled:opacity-40 [@media(hover:none)]:pointer-events-auto [@media(hover:none)]:max-w-none [@media(hover:none)]:overflow-visible [@media(hover:none)]:px-2 [@media(hover:none)]:opacity-100 [@media(hover:none)]:ring-1"
                                  >
                                    <Bookmark className="h-3 w-3 shrink-0" aria-hidden="true" />
                                    <span className="max-sm:sr-only">Set current</span>
                                  </button>
                                ) : null}
                              </div>
                            </li>
                          );
                        })}
                      </ul>
                    </>
                  )
                ) : null}
              </div>
            </section>
          </div>
        )}
      </section>

      {spaceId && book && (canAddBooks || canEditBooks) ? (
        <AddEditionModal
          open={addEditionOpen}
          onClose={() => setAddEditionOpen(false)}
          spaceId={spaceId}
          bookId={book.id}
          bookTitle={book.title}
          bookAuthor={book.author}
          olWorkId={book.ol_work_id}
          onCreated={(created) => {
            setAddEditionOpen(false);
            onEditionCreated?.(created);
          }}
        />
      ) : null}

      {spaceId && book && edition && canEditBooks ? (
        <>
          <EditEditionModal
            open={editEditionOpen}
            onClose={() => setEditEditionOpen(false)}
            spaceId={spaceId}
            bookId={book.id}
            edition={edition}
            onUpdated={(updated) => {
              setEditEditionOpen(false);
              onEditionUpdated?.(updated);
            }}
          />
          <DeleteEditionDialog
            open={deleteEditionOpen}
            onClose={() => setDeleteEditionOpen(false)}
            spaceId={spaceId}
            book={book}
            edition={edition}
            readers={readers}
            onDeleted={(deletedId, migratedToId) => {
              setDeleteEditionOpen(false);
              onEditionDeleted?.(deletedId, migratedToId);
            }}
          />
        </>
      ) : null}

      <Dialog
        open={Boolean(stopTrackingOpen && book && mine && onStopTracking)}
        onClose={() => {
          if (!stoppingTracking) setStopTrackingOpen(false);
        }}
        title="Stop tracking this book?"
        description="This removes your reading status, checked chapters, and page bookmark, and removes you from the Reading Circle. The book stays on the shelf."
        size="sm"
        dismissible={!stoppingTracking}
      >
        <div className="space-y-4">
          {error ? <ErrorBanner message={error} /> : null}
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <Button
              variant="secondary"
              disabled={stoppingTracking}
              onClick={() => setStopTrackingOpen(false)}
            >
              Cancel
            </Button>
            <Button
              variant="danger"
              disabled={stoppingTracking}
              onClick={() => void handleConfirmStopTracking()}
            >
              {stoppingTracking ? "Stopping..." : "Stop tracking"}
            </Button>
          </div>
        </div>
      </Dialog>

      <Dialog
        open={Boolean(deleteOpen && book && canDeleteBooks)}
        onClose={closeDeleteDialog}
        title="Move book to trash?"
        description="Readers will no longer see it on the shelf, but history is preserved if restored."
        size="sm"
        dismissible={!deleting}
      >
        {book ? (
          <div className="space-y-4">
            {deleteError && <ErrorBanner message={deleteError} />}
            {deleteConfirm && (
              <p className="text-sm text-ink">
                <strong>{deleteConfirm.affectedCount}</strong>{" "}
                {deleteConfirm.affectedCount === 1 ? "reader has" : "readers have"} tracking
                history for this book.
              </p>
            )}
            <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <Button
                variant="secondary"
                disabled={deleting}
                onClick={closeDeleteDialog}
              >
                Cancel
              </Button>
              <Button
                variant="danger"
                disabled={deleting}
                onClick={() => void handleDelete(deleteConfirm?.digest)}
              >
                {deleting ? "Moving to trash..." : "Move to trash"}
              </Button>
            </div>
          </div>
        ) : null}
      </Dialog>
    </>
  );
}
