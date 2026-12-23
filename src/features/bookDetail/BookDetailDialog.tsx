import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from "react";
import {
  ArrowLeft,
  Bookmark,
  BookOpen,
  Check,
  CheckCircle2,
  ChevronDown,
  ListOrdered,
  Pencil,
  Plus,
  Trash2,
  Users,
} from "lucide-react";
import { ApiError, api } from "@/api/client";
import type { components } from "@/api/generated/schema";
import {
  ChapterEditor,
  MAX_CHAPTER_TITLE_LENGTH,
  createChapterRow,
  rowsToChapterInputs,
  type ChapterEditorRow,
} from "@/features/chapters";
import {
  Avatar,
  BookCover,
  Button,
  Dialog,
  ErrorBanner,
  LoadingState,
  cx,
  getInitials,
} from "@/ui";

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
  open: boolean;
  onClose: () => void;
  book: Book | null;
  progress: Progress | null;
  edition: Edition | null;
  membersById: Readonly<Record<string, Member>>;
  currentUserId: string | null;
  canTrackProgress: boolean;
  spaceId?: string;
  canAddBooks?: boolean;
  canEditBooks?: boolean;
  canDeleteBooks?: boolean;
  isLoading?: boolean;
  error?: string | null;
  onRetry?: () => void;
  onTrackProgress?: (editionId: string) => Promise<void> | void;
  onToggleChapter?: (chapterId: string, checked: boolean) => Promise<void> | void;
  onSetPosition?: (
    mode: ChapterPositionMode,
    chapterId?: string | null,
  ) => Promise<void> | void;
  onSelectEdition?: (editionId: string) => Promise<void> | void;
  onEditMetadata?: () => void;
  onEditChapters?: () => void;
  onEditionCreated?: (edition: Edition) => void;
  onDeleted?: (bookId: string) => void;
  pendingChapterIds?: ReadonlySet<string> | readonly string[];
  isTrackingPending?: boolean;
  progressBusy?: boolean;
  optimisticCheck?: { id: string; checked: boolean };
}

type ReaderTone = {
  ring: string;
  soft: string;
  text: string;
};

const selfTone: ReaderTone = {
  ring: "#1f4734",
  soft: "rgba(31, 71, 52, 0.14)",
  text: "#1f4734",
};

const friendTones: readonly ReaderTone[] = [
  { ring: "#8c3c29", soft: "rgba(140, 60, 41, 0.14)", text: "#6b2b1c" },
  { ring: "#3b5678", soft: "rgba(59, 86, 120, 0.14)", text: "#2a3e59" },
  { ring: "#8a6328", soft: "rgba(138, 99, 40, 0.15)", text: "#634519" },
  { ring: "#6d4567", soft: "rgba(109, 69, 103, 0.14)", text: "#4f2e4b" },
  { ring: "#2f6b64", soft: "rgba(47, 107, 100, 0.14)", text: "#1f4d48" },
];

type ResolvedChapterStatus =
  | { kind: "no_chapters" }
  | { kind: "finished" }
  | { kind: "chapter"; id: string | null; title: string; number: number }
  | { kind: "not_started" };

interface ResolvedReader {
  reader: Reader;
  displayName: string;
  shortName: string;
  avatarUrl: string | null;
  editionLabel: string;
  isYou: boolean;
  hasChapters: boolean;
  tone: ReaderTone;
  chapterStatus: ResolvedChapterStatus;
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
    if (cleaned.toLowerCase().startsWith(prefix + " · ")) {
      const rest = cleaned.slice(prefix.length + 3).trim();
      if (rest) cleaned = rest;
    }
  }
  return cleaned || label;
}

function formatPercent(done: number, total: number, percent: number | null): string {
  if (total === 0 || percent === null) return "No chapters yet";
  return `${done}/${total} · ${percent}%`;
}

function resolveReaderChapter(
  reader: Reader,
  isYou: boolean,
  mine: Mine | null,
  edition: Edition | null,
  sortedChapters: readonly Chapter[],
  effectiveCheckedSet: ReadonlySet<string>,
): ResolvedChapterStatus {
  if (reader.total === 0 || reader.percent === null) {
    return { kind: "no_chapters" };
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
    if (isYou && mine && mine.edition_id === edition.id) {
      const next = sortedChapters.find((ch) => !effectiveCheckedSet.has(ch.id));
      if (!next) return { kind: "finished" };
      return {
        kind: "chapter",
        id: next.id,
        title: next.title,
        number: next.position + 1,
      };
    }
    if (reader.done >= 0 && reader.done < sortedChapters.length) {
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
  if (reader.done === 0 && reader.total > 0) {
    return { kind: "not_started" };
  }
  return { kind: "not_started" };
}

function ProgressBar({
  percent,
  label,
  color,
  height = "sm",
}: {
  percent: number;
  label: string;
  color?: string;
  height?: "xs" | "sm";
}) {
  const clamped = Math.max(0, Math.min(100, percent));
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuenow={clamped}
      aria-valuemin={0}
      aria-valuemax={100}
      className={cx(
        "w-full overflow-hidden rounded-full bg-line/65",
        height === "xs" ? "h-1.5" : "h-2",
      )}
    >
      <div
        className="h-full rounded-full bg-accent transition-[width] duration-200 reduce-motion"
        style={{ width: `${clamped}%`, ...(color ? { backgroundColor: color } : {}) }}
      />
    </div>
  );
}

function ReaderAvatarRing({
  name,
  avatarUrl,
  percent,
  color,
}: {
  name: string;
  avatarUrl: string | null;
  percent: number | null;
  color: string;
}) {
  const clamped = percent === null ? 0 : Math.max(0, Math.min(100, percent));
  const radius = 17;
  const circumference = 2 * Math.PI * radius;
  const dashOffset = circumference - (clamped / 100) * circumference;

  return (
    <span className="relative inline-flex h-10 w-10 shrink-0 items-center justify-center">
      <svg
        className="pointer-events-none absolute inset-0 h-full w-full -rotate-90"
        viewBox="0 0 40 40"
        aria-hidden="true"
      >
        <circle
          cx="20"
          cy="20"
          r={radius}
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          className="text-line/85"
        />
        {clamped > 0 ? (
          <circle
            cx="20"
            cy="20"
            r={radius}
            fill="none"
            stroke={color}
            strokeWidth="2.25"
            strokeLinecap="round"
            strokeDasharray={circumference}
            strokeDashoffset={dashOffset}
            className="transition-[stroke-dashoffset] duration-300 reduce-motion"
          />
        ) : null}
      </svg>
      <Avatar name={name} avatarUrl={avatarUrl} size="sm" className="ring-0" />
    </span>
  );
}

function MiniReaderDot({
  name,
  avatarUrl,
  tone,
  size = "sm",
  className,
}: {
  name: string;
  avatarUrl: string | null;
  tone: ReaderTone;
  size?: "xs" | "sm";
  className?: string;
}) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);

  useEffect(() => {
    setFailedUrl(null);
  }, [avatarUrl]);

  const showImage = Boolean(avatarUrl) && failedUrl !== avatarUrl;
  const dim = size === "xs" ? "h-4.5 w-4.5 text-[9px]" : "h-5.5 w-5.5 text-[9px]";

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
        style={{ boxShadow: `0 0 0 1.5px ${tone.ring}, 0 1px 2px rgba(28, 22, 14, 0.16)` }}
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
        boxShadow: `0 0 0 1.5px ${tone.ring}`,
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
  onCreated: (edition: Edition) => void;
}

function AddEditionModal({ open, onClose, spaceId, bookId, onCreated }: AddEditionModalProps) {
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

    const chapters = rowsToChapterInputs(rows).map((ch) => ({ title: ch.title }));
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

        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label htmlFor={isbnId} className="block text-sm font-medium text-ink">
              ISBN-10 or ISBN-13 <span className="font-normal text-muted">(optional)</span>
            </label>
            <input
              id={isbnId}
              type="text"
              value={isbn13}
              onChange={(event) => setIsbn13(event.target.value)}
              className="mt-1.5 min-h-11 w-full rounded-lg border border-line bg-canvas/50 px-3.5 py-2 text-sm text-ink focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent"
            />
          </div>

          <div>
            <label htmlFor={olEdId} className="block text-sm font-medium text-ink">
              Open Library edition ID <span className="font-normal text-muted">(optional)</span>
            </label>
            <input
              id={olEdId}
              type="text"
              value={olEditionId}
              onChange={(event) => setOlEditionId(event.target.value)}
              className="mt-1.5 min-h-11 w-full rounded-lg border border-line bg-canvas/50 px-3.5 py-2 text-sm text-ink focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent"
            />
          </div>
        </div>

        <ChapterEditor
          rows={rows}
          tocSource={tocSource}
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
  open,
  onClose,
  book,
  progress,
  edition,
  membersById,
  currentUserId,
  canTrackProgress,
  spaceId,
  canAddBooks = false,
  canEditBooks = false,
  canDeleteBooks = false,
  isLoading = false,
  error = null,
  onRetry,
  onTrackProgress,
  onToggleChapter,
  onSetPosition,
  onSelectEdition,
  onEditMetadata,
  onEditChapters,
  onEditionCreated,
  onDeleted,
  pendingChapterIds,
  isTrackingPending = false,
  progressBusy = false,
  optimisticCheck,
}: BookDetailDialogProps) {
  const backButtonRef = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const authorId = useId();
  const editionSelectId = useId();
  const friendsHeadingId = useId();
  const progressHeadingId = useId();
  const [addEditionOpen, setAddEditionOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [deleteConfirm, setDeleteConfirm] = useState<{
    affectedCount: number;
    digest: string;
  } | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [descriptionExpanded, setDescriptionExpanded] = useState(false);

  const firstEditionId = book?.editions[0]?.id ?? "";
  const mine = progress?.mine ?? null;

  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement;
    const scrollTop = window.scrollY;
    backButtonRef.current?.focus({ preventScroll: true });
    backButtonRef.current?.scrollIntoView?.({ block: "nearest" });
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
      setDeleteOpen(false);
      setDeleteConfirm(null);
      setDeleteError(null);
      setDeleting(false);
    }
  }, [open]);

  useEffect(() => {
    setDescriptionExpanded(false);
  }, [book?.id]);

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

  const effectiveCheckedSet = useMemo(() => {
    const next = new Set(checkedSet);
    if (optimisticCheck) {
      if (optimisticCheck.checked) next.add(optimisticCheck.id);
      else next.delete(optimisticCheck.id);
    }
    return next;
  }, [checkedSet, optimisticCheck]);

  const sortedChapters = useMemo(() => {
    if (!edition) return [];
    return [...edition.chapters].sort((a, b) => a.position - b.position);
  }, [edition]);

  const readers = progress?.readers ?? book?.readers ?? [];
  const trackTargetEditionId = edition?.id ?? firstEditionId;
  const trackingViewedEdition = mine?.edition_id === trackTargetEditionId;
  const showManagementActions =
    Boolean(book) &&
    (Boolean(spaceId && (canAddBooks || canEditBooks)) ||
      (canEditBooks && (Boolean(onEditMetadata) || Boolean(onEditChapters))) ||
      (Boolean(spaceId) && canDeleteBooks));

  const myCurrentChapter = useMemo(() => {
    if (!trackingViewedEdition || !edition || sortedChapters.length === 0) return null;
    if (!optimisticCheck && mine?.current_chapter_id) {
      const explicit = sortedChapters.find((ch) => ch.id === mine.current_chapter_id);
      if (explicit) return explicit;
    }
    return sortedChapters.find((ch) => !effectiveCheckedSet.has(ch.id)) ?? null;
  }, [edition, effectiveCheckedSet, mine?.current_chapter_id, optimisticCheck, sortedChapters, trackingViewedEdition]);

  const myFinished = useMemo(() => {
    if (!trackingViewedEdition || sortedChapters.length === 0) return false;
    return sortedChapters.every((ch) => effectiveCheckedSet.has(ch.id));
  }, [effectiveCheckedSet, sortedChapters, trackingViewedEdition]);

  const resolvedReaders = useMemo<ResolvedReader[]>(() => {
    const list = readers.map((reader) => {
      const member = membersById[reader.user_id];
      const displayName = member?.profile.display_name ?? "Reader";
      const avatarUrl = member?.profile.avatar_url ?? null;
      const editionLabel = cleanEditionLabel(
        editionLabelsById.get(reader.edition_id) ?? "Edition",
      );
      const isYou = currentUserId !== null && reader.user_id === currentUserId;
      const hasChapters = reader.total > 0 && reader.percent !== null;
      const tone = getReaderTone(reader.user_id, isYou);
      const chapterStatus = resolveReaderChapter(
        reader,
        isYou,
        mine,
        edition,
        sortedChapters,
        effectiveCheckedSet,
      );

      return {
        reader,
        displayName,
        shortName: firstName(displayName),
        avatarUrl,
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
    currentUserId,
    edition,
    editionLabelsById,
    effectiveCheckedSet,
    membersById,
    mine,
    readers,
    sortedChapters,
  ]);

  const trackReaders = useMemo(
    () => resolvedReaders.filter((item) => item.hasChapters && item.reader.percent !== null),
    [resolvedReaders],
  );

  const leadingPercent = useMemo(() => {
    let max = 0;
    for (const item of trackReaders) {
      const value = item.reader.done >= item.reader.total ? 100 : (item.reader.percent ?? 0);
      if (value > max) max = value;
    }
    return Math.max(0, Math.min(100, max));
  }, [trackReaders]);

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

  if (!open) return null;

  const trimmedDescription = book?.description?.trim() ?? "";
  const isLongDescription = trimmedDescription.length > 240;
  const assignSelectValue = trackingViewedEdition
    ? myFinished
      ? "__finished__"
      : (myCurrentChapter?.id ?? "")
    : "";

  const displayEditionLabel = cleanEditionLabel(
    edition?.label ?? book?.editions[0]?.label ?? "Edition",
    book?.title,
  );

  return (
    <>
      <section
        aria-labelledby={titleId}
        aria-describedby={book ? authorId : undefined}
        onKeyDown={(event) => {
          if (
            event.key === "Escape" &&
            !addEditionOpen &&
            !deleteOpen &&
            !event.defaultPrevented
          ) {
            event.stopPropagation();
            onClose();
          }
        }}
        className="reading-page mx-auto w-full max-w-6xl pb-10"
      >
        <div className="mb-5 flex items-center justify-between gap-3">
          <Button
            ref={backButtonRef}
            variant="ghost"
            size="sm"
            onClick={onClose}
            className="-ml-2.5 text-muted hover:text-ink"
          >
            <ArrowLeft size={16} aria-hidden="true" /> Back
          </Button>
          {book && edition ? (
            <div className="hidden items-center gap-2 text-xs text-muted sm:flex">
              {sortedChapters.length > 0 ? (
                <span className="tabular-nums">
                  {sortedChapters.length}{" "}
                  {sortedChapters.length === 1 ? "chapter" : "chapters"}
                </span>
              ) : null}
              {sortedChapters.length > 0 && edition.pages ? (
                <span aria-hidden="true" className="text-line">
                  ·
                </span>
              ) : null}
              {edition.pages ? (
                <span className="tabular-nums">{edition.pages} pages</span>
              ) : null}
            </div>
          ) : null}
        </div>

        {error ? (
          <ErrorBanner
            message={error}
            onRetry={progressBusy ? undefined : onRetry}
            className="mb-5"
          />
        ) : null}

        {deleteError ? (
          <ErrorBanner
            message={deleteError}
            onDismiss={() => setDeleteError(null)}
            className="mb-5"
          />
        ) : null}

        {isLoading && !book ? (
          <div className="rounded-2xl border border-line bg-surface px-6 py-10">
            <h2 id={titleId} className="sr-only">
              Book details
            </h2>
            <LoadingState label="Loading book details..." />
          </div>
        ) : !book ? (
          <div className="rounded-2xl border border-line bg-surface px-6 py-10 text-center">
            <h2 id={titleId} className="sr-only">
              Book details
            </h2>
            <p className="text-sm text-muted">Book details are unavailable.</p>
          </div>
        ) : (
          <div className="grid gap-7 lg:grid-cols-[minmax(0,22rem)_minmax(0,1fr)] lg:items-start xl:grid-cols-[minmax(0,24.5rem)_minmax(0,1fr)]">
            {/* Left Pane — Book Dossier */}
            <aside className="space-y-5 lg:sticky lg:top-20">
              <div className="relative flex items-center justify-center overflow-hidden rounded-2xl border border-line/90 bg-gradient-to-b from-[#f1ede3] to-[#e9e3d5]/80 p-6 py-8 shadow-[inset_0_1px_0_rgba(255,255,255,0.6)]">
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_50%_40%,rgba(255,253,248,0.72),transparent_68%)]"
                />
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute bottom-4 h-5 w-44 rounded-full bg-[radial-gradient(ellipse_at_center,rgba(34,25,14,0.22)_0%,transparent_72%)]"
                />
                <div className="book-stage-volume" data-book-stage-target>
                  <span className="book-stage-face">
                    <BookCover
                      id={book.id}
                      title={book.title}
                      cover={book.cover}
                      size="lg"
                      className="h-60 w-[10.5rem] rounded-none shadow-none ring-0"
                    />
                  </span>
                  <span className="book-stage-pages" aria-hidden="true" />
                </div>
              </div>

              <div className="space-y-4 px-0.5">
                <div>
                  <h2
                    id={titleId}
                    dir="auto"
                    className="font-serif text-3xl leading-[1.08] tracking-[-0.03em] text-ink wrap-anywhere"
                  >
                    {book.title}
                  </h2>
                  <p id={authorId} dir="auto" className="mt-1.5 text-sm text-muted">
                    {book.author}
                  </p>
                </div>

                {book.editions.length > 1 && onSelectEdition ? (
                  <div className="flex flex-wrap items-center gap-2.5">
                    <label
                      htmlFor={editionSelectId}
                      className="text-[11px] font-semibold tracking-[0.12em] text-muted uppercase"
                    >
                      Edition
                    </label>
                    <select
                      id={editionSelectId}
                      value={trackTargetEditionId}
                      disabled={progressBusy}
                      onChange={(event) => void onSelectEdition(event.target.value)}
                      className="min-h-10 max-w-full flex-1 rounded-lg border border-line bg-surface px-3 py-1.5 text-sm font-medium text-ink shadow-[0_1px_2px_rgba(36,40,30,0.04)] focus:border-accent focus:outline-none"
                    >
                      {book.editions.map((item) => (
                        <option key={item.id} value={item.id}>
                          {item.label}
                        </option>
                      ))}
                    </select>
                  </div>
                ) : book.editions.length > 0 ? (
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="inline-flex items-center gap-1.5 rounded-full border border-line/90 bg-surface/85 px-3 py-1 text-xs font-medium text-muted">
                      <span>{displayEditionLabel}</span>
                      {edition?.pages ? (
                        <>
                          <span aria-hidden="true" className="text-line">
                            ·
                          </span>
                          <span className="tabular-nums">{edition.pages} pages</span>
                        </>
                      ) : null}
                    </span>
                  </div>
                ) : null}

                {trimmedDescription ? (
                  <div className="border-t border-line/70 pt-3.5">
                    <p
                      dir="auto"
                      className={cx(
                        "text-sm leading-relaxed whitespace-pre-line text-ink/85",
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

                {showManagementActions ? (
                  <details className="group rounded-xl border border-line/80 bg-surface/65 px-3.5 py-2.5">
                    <summary className="flex cursor-pointer list-none items-center justify-between py-1 text-xs font-semibold tracking-[0.08em] text-muted uppercase select-none hover:text-ink">
                      <span>Manage book</span>
                      <ChevronDown
                        className="h-4 w-4 text-muted transition-transform duration-150 group-open:rotate-180 reduce-motion"
                        aria-hidden="true"
                      />
                    </summary>
                    <div className="mt-2 flex flex-wrap gap-1.5 border-t border-line/70 pt-2.5">
                      {spaceId && (canAddBooks || canEditBooks) ? (
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => setAddEditionOpen(true)}
                          className="min-h-9 text-xs"
                        >
                          <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Add Edition</span>
                        </Button>
                      ) : null}
                      {canEditBooks && onEditMetadata ? (
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={onEditMetadata}
                          className="min-h-9 text-xs"
                        >
                          <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Edit details</span>
                        </Button>
                      ) : null}
                      {canEditBooks && edition && onEditChapters ? (
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={onEditChapters}
                          className="min-h-9 text-xs"
                        >
                          <ListOrdered className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Edit Chapters</span>
                        </Button>
                      ) : null}
                      {spaceId && canDeleteBooks ? (
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={deleting}
                          onClick={() => {
                            setDeleteConfirm(null);
                            setDeleteOpen(true);
                          }}
                          className="min-h-9 text-xs text-muted hover:text-[#8d2a1f]"
                        >
                          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>{deleting ? "Deleting..." : "Delete Book"}</span>
                        </Button>
                      ) : null}
                    </div>
                  </details>
                ) : null}
              </div>
            </aside>

            {/* Right Pane — Independently Scrollable Progress & Reading Circle Hub */}
            <div className="flex flex-col rounded-2xl border border-line bg-surface shadow-[0_14px_40px_-22px_rgba(28,22,14,0.2)] lg:max-h-[calc(100dvh-7.25rem)] lg:overflow-y-auto">
              {/* Top Section (Hero): Friends' Reading Circle */}
              <section
                aria-labelledby={friendsHeadingId}
                className="shrink-0 border-b border-line/85 bg-canvas/55"
              >
                <div className="border-b border-line/70 bg-canvas/75 px-5 py-4 sm:px-6">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <p className="text-[10px] font-semibold tracking-[0.16em] text-accent/85 uppercase">
                        Reading circle
                      </p>
                      <h3
                        id={friendsHeadingId}
                        className="mt-0.5 font-serif text-xl font-semibold tracking-[-0.02em] text-ink"
                      >
                        Friends&apos; Progress
                      </h3>
                    </div>
                    <span className="inline-flex items-center gap-1.5 rounded-full border border-line bg-surface px-2.5 py-1 text-xs font-medium text-muted tabular-nums shadow-[0_1px_2px_rgba(34,37,29,0.03)]">
                      <Users className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
                      <span>
                        {resolvedReaders.length}{" "}
                        {resolvedReaders.length === 1 ? "reader" : "readers"}
                      </span>
                    </span>
                  </div>

                  {/* Visual Reading Track */}
                  {trackReaders.length > 0 && sortedChapters.length > 0 ? (
                    <div className="mt-4">
                      <div className="relative mx-2.5 flex h-7 items-center">
                        <div className="relative h-1.5 w-full overflow-hidden rounded-full bg-line/80">
                          <div
                            className="h-full rounded-full bg-accent/25 transition-[width] duration-300 reduce-motion"
                            style={{ width: `${leadingPercent}%` }}
                          />
                          {sortedChapters.length > 1 && sortedChapters.length <= 24
                            ? sortedChapters.slice(1).map((ch, idx) => (
                                <span
                                  key={ch.id}
                                  aria-hidden="true"
                                  style={{
                                    left: `${((idx + 1) / sortedChapters.length) * 100}%`,
                                  }}
                                  className="absolute inset-y-0 w-px bg-surface/85"
                                />
                              ))
                            : [25, 50, 75].map((mark) => (
                                <span
                                  key={mark}
                                  aria-hidden="true"
                                  style={{ left: `${mark}%` }}
                                  className="absolute inset-y-0 w-px bg-surface/85"
                                />
                              ))}
                        </div>

                        {trackReaders.map((item, idx) => {
                          const rawPct =
                            item.reader.done >= item.reader.total
                              ? 100
                              : (item.reader.percent ?? 0);
                          const pct = Math.max(0, Math.min(100, rawPct));
                          const samePosBefore = trackReaders
                            .slice(0, idx)
                            .filter((prev) => {
                              const prevPct =
                                prev.reader.done >= prev.reader.total
                                  ? 100
                                  : (prev.reader.percent ?? 0);
                              return Math.abs(prevPct - pct) < 4;
                            }).length;
                          const offsetX =
                            samePosBefore === 0
                              ? 0
                              : (samePosBefore % 2 === 1 ? 1 : -1) *
                                Math.ceil(samePosBefore / 2) *
                                13;
                          const statusLabel =
                            item.chapterStatus.kind === "finished"
                              ? "Finished"
                              : item.chapterStatus.kind === "chapter"
                                ? `Ch. ${item.chapterStatus.number} · ${item.chapterStatus.title}`
                                : `${pct}%`;

                          return (
                            <span
                              key={item.reader.user_id}
                              title={`${item.displayName}: ${statusLabel}`}
                              style={{
                                left: `${pct}%`,
                                transform: `translate(calc(-50% + ${offsetX}px), 0)`,
                                zIndex: item.isYou ? 20 : 10 + idx,
                              }}
                              className="absolute top-1/2 -mt-[11px] transition-[left,transform] duration-300 reduce-motion"
                            >
                              <MiniReaderDot
                                name={item.displayName}
                                avatarUrl={item.avatarUrl}
                                tone={item.tone}
                              />
                            </span>
                          );
                        })}
                      </div>
                      <div className="mt-1 flex items-center justify-between text-[10px] font-medium tracking-[0.06em] text-muted/85 uppercase">
                        <span>Start</span>
                        <span className="tabular-nums">
                          {sortedChapters.length}{" "}
                          {sortedChapters.length === 1 ? "chapter" : "chapters"}
                        </span>
                        <span className="tabular-nums">100%</span>
                      </div>
                    </div>
                  ) : null}
                </div>

                {/* Reader Cards */}
                <div className="px-5 py-3.5 sm:px-6">
                  {resolvedReaders.length === 0 ? (
                    <div className="flex items-center gap-3 rounded-xl border border-dashed border-line bg-surface/75 px-4 py-3.5 text-sm text-muted">
                      <BookOpen className="h-4 w-4 shrink-0 text-accent/70" aria-hidden="true" />
                      <span>No one is tracking this book yet.</span>
                    </div>
                  ) : (
                    <ul
                      className={cx(
                        "grid gap-2.5",
                        resolvedReaders.length > 1 && "sm:grid-cols-2",
                      )}
                    >
                      {resolvedReaders.map((item) => {
                        const { reader, chapterStatus } = item;
                        return (
                          <li
                            key={reader.user_id}
                            className={cx(
                              "rounded-xl border px-3.5 py-2.5 transition-colors",
                              item.isYou
                                ? "border-accent/30 bg-surface shadow-[0_2px_8px_-6px_rgba(31,71,52,0.22)]"
                                : "border-line/90 bg-surface/90 hover:border-line",
                            )}
                          >
                            <div className="flex items-start justify-between gap-2">
                              <div className="flex min-w-0 items-center gap-2.5">
                                <ReaderAvatarRing
                                  name={item.displayName}
                                  avatarUrl={item.avatarUrl}
                                  percent={item.hasChapters ? reader.percent : 0}
                                  color={item.tone.ring}
                                />
                                <div className="min-w-0">
                                  <p className="truncate text-sm font-medium text-ink">
                                    <span>{item.displayName}</span>
                                    {item.isYou ? (
                                      <span className="ml-1.5 text-[11px] font-normal text-muted">
                                        (you)
                                      </span>
                                    ) : null}
                                  </p>
                                  <p className="truncate text-[11px] text-muted">
                                    {item.editionLabel}
                                  </p>
                                </div>
                              </div>
                              <span className="shrink-0 pt-0.5 text-xs font-semibold text-ink tabular-nums">
                                {formatPercent(reader.done, reader.total, reader.percent)}
                              </span>
                            </div>

                            {chapterStatus.kind !== "no_chapters" ? (
                              <div className="mt-2.5 flex items-center gap-2">
                                {chapterStatus.kind === "finished" ? (
                                  <span className="inline-flex items-center gap-1 rounded-full bg-accent/12 px-2.5 py-0.5 text-xs font-semibold text-accent">
                                    <CheckCircle2
                                      className="h-3.5 w-3.5 shrink-0"
                                      aria-hidden="true"
                                    />
                                    <span>Finished</span>
                                  </span>
                                ) : chapterStatus.kind === "chapter" ? (
                                  <span className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-line/90 bg-canvas/75 px-2.5 py-0.5 text-xs text-ink">
                                    <Bookmark
                                      className="h-3 w-3 shrink-0"
                                      style={{ color: item.tone.ring }}
                                      aria-hidden="true"
                                    />
                                    <span dir="auto" className="truncate font-medium">
                                      Ch. {chapterStatus.number} · {chapterStatus.title}
                                    </span>
                                  </span>
                                ) : (
                                  <span className="inline-flex items-center rounded-full border border-line/80 bg-canvas/55 px-2.5 py-0.5 text-xs text-muted">
                                    Not started
                                  </span>
                                )}
                              </div>
                            ) : null}

                            {item.hasChapters && reader.percent !== null ? (
                              <div className="mt-2">
                                <ProgressBar
                                  percent={reader.percent}
                                  label={`${item.displayName}'s progress`}
                                  color={item.tone.ring}
                                  height="xs"
                                />
                              </div>
                            ) : null}
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </div>
              </section>

              {/* My Progress & Interactive Chapter Map */}
              <div className="px-5 py-5 sm:px-6">
                <section aria-labelledby={progressHeadingId}>
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <h3
                      id={progressHeadingId}
                      className="font-serif text-lg font-semibold text-ink"
                    >
                      My Progress
                    </h3>
                    {mine ? (
                      <span className="text-sm font-semibold text-accent tabular-nums">
                        {mine.total === 0 || mine.percent === null
                          ? "No chapters yet"
                          : `${mine.done}/${mine.total} (${mine.percent}%)`}
                      </span>
                    ) : null}
                  </div>

                  {mine?.percent != null ? (
                    <div className="mt-2.5">
                      <ProgressBar percent={mine.percent} label="My reading progress" />
                    </div>
                  ) : null}

                  {canTrackProgress && !trackingViewedEdition && trackTargetEditionId ? (
                    <div className="mt-3.5 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-accent/20 bg-accent/[0.045] px-4 py-3">
                      <p className="text-sm text-ink/85">
                        {mine
                          ? `Tracking ${cleanEditionLabel(editionLabelsById.get(mine.edition_id) ?? "another edition")}.`
                          : "Start tracking to mark your chapter and appear in the reading circle."}
                      </p>
                      <Button
                        variant="primary"
                        size="sm"
                        disabled={progressBusy || isTrackingPending || !onTrackProgress}
                        onClick={() => void onTrackProgress?.(trackTargetEditionId)}
                      >
                        {isTrackingPending
                          ? "Saving..."
                          : mine
                            ? "Track this edition"
                            : "Track my progress"}
                      </Button>
                    </div>
                  ) : null}

                  {/* Quick Chapter Assigner */}
                  {canTrackProgress && edition && sortedChapters.length > 0 && onSetPosition ? (
                    <div className="mt-4 rounded-xl border border-line/90 bg-canvas/65 p-3.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-1.5 text-xs">
                          <Bookmark
                            className="h-3.5 w-3.5 shrink-0 text-accent"
                            aria-hidden="true"
                          />
                          <span className="font-semibold tracking-[0.06em] text-muted uppercase">
                            My chapter
                          </span>
                          <span aria-hidden="true" className="text-line">
                            ·
                          </span>
                          {trackingViewedEdition && myFinished ? (
                            <span className="inline-flex items-center gap-1 font-semibold text-accent">
                              <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                              Finished all chapters!
                            </span>
                          ) : trackingViewedEdition && myCurrentChapter ? (
                            <span dir="auto" className="truncate font-medium text-ink">
                              Currently on: Ch. {myCurrentChapter.position + 1} ·{" "}
                              {myCurrentChapter.title}
                            </span>
                          ) : (
                            <span className="text-muted">
                              Pick a chapter to jump straight in
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="mt-2.5 flex flex-wrap items-center gap-2">
                        <select
                          aria-label="Assign current chapter"
                          value={assignSelectValue}
                          disabled={progressBusy || isTrackingPending}
                          onChange={(event) => {
                            const next = event.target.value;
                            if (!next) return;
                            if (next === "__finished__") {
                              void onSetPosition("finished");
                            } else if (next === "__reset__") {
                              void onSetPosition("reset");
                            } else {
                              void onSetPosition("current", next);
                            }
                          }}
                          className="min-h-10 min-w-0 flex-1 rounded-lg border border-line bg-surface px-3 py-1.5 text-sm font-medium text-ink shadow-[0_1px_2px_rgba(36,40,30,0.04)] focus:border-accent focus:outline-none disabled:cursor-not-allowed disabled:opacity-60"
                        >
                          {!trackingViewedEdition ? (
                            <option value="" disabled>
                              Choose your current chapter...
                            </option>
                          ) : null}
                          {sortedChapters.map((chapter) => (
                            <option key={chapter.id} value={chapter.id}>
                              Ch. {chapter.position + 1} · {chapter.title}
                            </option>
                          ))}
                          <option value="__finished__">Finished book</option>
                          <option value="__reset__">Reset (Not started)</option>
                        </select>

                        {!(trackingViewedEdition && myFinished) ? (
                          <Button
                            size="sm"
                            variant="secondary"
                            disabled={progressBusy || isTrackingPending}
                            onClick={() => void onSetPosition("finished")}
                            className="shrink-0 text-xs"
                          >
                            <Check className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
                            <span>Mark finished</span>
                          </Button>
                        ) : null}
                      </div>
                    </div>
                  ) : null}

                  {!canTrackProgress ? (
                    <p className="mt-3 text-xs text-muted">
                      {mine
                        ? "Progress is read-only with your current permissions."
                        : "You have view-only access for reading progress."}
                    </p>
                  ) : null}

                  {/* Interactive Chapter List */}
                  {edition ? (
                    sortedChapters.length === 0 ? (
                      <p className="mt-4 text-sm text-muted">No chapters yet</p>
                    ) : (
                      <ul
                        aria-label="Chapters"
                        className="mt-4 divide-y divide-line/80 overflow-hidden rounded-xl border border-line bg-surface"
                      >
                        {sortedChapters.map((chapter, index) => {
                          const updating = optimisticCheck?.id === chapter.id;
                          const isChecked =
                            trackingViewedEdition &&
                            (updating ? optimisticCheck.checked : checkedSet.has(chapter.id));
                          const isPending = updating || pendingSet.has(chapter.id);
                          const interactive = trackingViewedEdition && canTrackProgress;
                          const isMyCurrent =
                            trackingViewedEdition && myCurrentChapter?.id === chapter.id;
                          const chapterFriends = friendsByChapterId.get(chapter.id) ?? [];

                          return (
                            <li
                              key={chapter.id}
                              className={cx(
                                "group relative flex min-h-12 items-center gap-3 px-4 py-2.5 transition-colors reduce-motion",
                                isMyCurrent ? "bg-accent/[0.06]" : "hover:bg-canvas/65",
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
                                  "w-5 shrink-0 text-right font-mono text-[11px] tabular-nums",
                                  isMyCurrent ? "font-semibold text-accent" : "text-muted/70",
                                )}
                              >
                                {String(index + 1).padStart(2, "0")}
                              </span>

                              {trackingViewedEdition ? (
                                <label
                                  className={cx(
                                    "flex min-w-0 flex-1 items-center gap-3",
                                    interactive && "cursor-pointer",
                                  )}
                                >
                                  <input
                                    type="checkbox"
                                    checked={isChecked}
                                    disabled={!interactive}
                                    aria-disabled={
                                      !interactive || isPending || progressBusy || !onToggleChapter
                                    }
                                    onChange={(event) => {
                                      if (interactive && !isPending && !progressBusy) {
                                        void onToggleChapter?.(chapter.id, event.target.checked);
                                      }
                                    }}
                                    className="h-4.5 w-4.5 shrink-0 rounded border-line accent-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                                  />
                                  <span
                                    dir="auto"
                                    className={cx(
                                      "min-w-0 flex-1 text-sm leading-snug",
                                      isChecked
                                        ? "text-muted line-through decoration-muted/50"
                                        : isMyCurrent
                                          ? "font-semibold text-ink"
                                          : "text-ink",
                                    )}
                                  >
                                    {chapter.title}
                                  </span>
                                </label>
                              ) : (
                                <span
                                  dir="auto"
                                  className="min-w-0 flex-1 text-sm leading-snug text-ink"
                                >
                                  {chapter.title}
                                </span>
                              )}

                              <div className="flex shrink-0 items-center gap-2">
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
                                    className="inline-flex items-center gap-1.5 rounded-full border border-line/90 bg-canvas px-2 py-0.5 text-[11px] font-medium text-ink shadow-[0_1px_2px_rgba(34,37,29,0.04)]"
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
                                    <span className="max-w-20 truncate">
                                      {chapterFriends.length === 1
                                        ? chapterFriends[0]!.shortName
                                        : `${chapterFriends[0]!.shortName} +${chapterFriends.length - 1}`}
                                    </span>
                                  </span>
                                ) : null}

                                {isMyCurrent ? (
                                  <span className="inline-flex items-center gap-1 rounded-full bg-accent px-2 py-0.5 text-[11px] font-semibold text-surface shadow-[0_1px_2px_rgba(24,42,32,0.18)]">
                                    <Bookmark
                                      className="h-3 w-3 fill-current"
                                      aria-hidden="true"
                                    />
                                    <span>You&apos;re here</span>
                                  </span>
                                ) : canTrackProgress && onSetPosition ? (
                                  <button
                                    type="button"
                                    disabled={progressBusy || isPending}
                                    aria-label={`Set ${chapter.title} as current chapter`}
                                    onClick={() => void onSetPosition("current", chapter.id)}
                                    className="inline-flex min-h-8 items-center gap-1 rounded-full border border-line/85 bg-canvas/60 px-2.5 py-1 text-[11px] font-medium text-muted transition-all hover:border-accent/45 hover:bg-accent/[0.07] hover:text-accent focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:cursor-not-allowed disabled:opacity-45 sm:opacity-60 sm:group-hover:opacity-100 sm:group-focus-within:opacity-100"
                                  >
                                    <Bookmark className="h-3 w-3 shrink-0" aria-hidden="true" />
                                    <span>I&apos;m here</span>
                                  </button>
                                ) : null}
                              </div>
                            </li>
                          );
                        })}
                      </ul>
                    )
                  ) : null}
                </section>
              </div>
            </div>
          </div>
        )}
      </section>

      {spaceId && book && (canAddBooks || canEditBooks) ? (
        <AddEditionModal
          open={addEditionOpen}
          onClose={() => setAddEditionOpen(false)}
          spaceId={spaceId}
          bookId={book.id}
          onCreated={(created) => {
            setAddEditionOpen(false);
            onEditionCreated?.(created);
          }}
        />
      ) : null}

      <Dialog
        open={Boolean(deleteOpen && book && canDeleteBooks)}
        onClose={() => setDeleteOpen(false)}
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
                onClick={() => setDeleteOpen(false)}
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
