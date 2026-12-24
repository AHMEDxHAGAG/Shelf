import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type FormEvent,
} from "react";
import {
  ArrowLeft,
  ArrowUpRight,
  BookMarked,
  BookOpen,
  Check,
  CheckCircle2,
  ExternalLink,
  LayoutGrid,
  Library,
  Link2,
  Lock,
  Pencil,
  X,
} from "lucide-react";
import { ApiError, api } from "@/api/client";
import type { components } from "@/api/generated/schema";
import { Shelf3D } from "@/features/shelf/Shelf3D";
import type { Card } from "@/features/shelf/types";
import { ShelfBrand } from "@/features/spaces/ShelfBookplate";
import { Avatar, BookCover, Button, ErrorBanner, LoadingState, cx } from "@/ui";

type Cover = components["schemas"]["Cover"];
type Portfolio = components["schemas"]["Portfolio"];
type PortfolioBook = components["schemas"]["PortfolioBook"];
type UpdatePortfolio = components["schemas"]["UpdatePortfolio"];

export interface PortfolioPageProps {
  /** "self" loads/edits GET+PATCH /api/v1/me/portfolio; "public" loads unauthenticated GET /api/v1/portfolios/{handle} */
  mode: "self" | "public";
  /** Required when mode === "public" */
  handle?: string;
  /** Whether the visitor is signed in (for public-view header CTA) */
  isAuthenticated?: boolean;
  /** Called to return to the user's shelf */
  onBack?: () => void;
  /** Called when owner clicks "View public page" to navigate to /u/{handle} */
  onOpenPublicPortfolio?: (handle: string) => void;
  /** Called when signed-out visitor clicks "Start your own shelf" */
  onStartOwnShelf?: () => void;
}

type LibraryView = "covers" | "shelf";

interface FinishedYearGroup {
  key: string;
  label: string;
  books: PortfolioBook[];
}

const MAX_BIO_LENGTH = 280;
const MAX_HANDLE_LENGTH = 40;
const HANDLE_PATTERN = /^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/;
const COPY_RESET_MS = 2500;

const RESERVED_HANDLES = new Set([
  "api",
  "auth",
  "login",
  "join",
  "spaces",
  "profile",
  "portfolio",
  "settings",
  "admin",
  "shelf",
  "health",
]);

const monthYearFormatter = new Intl.DateTimeFormat("en-US", {
  month: "short",
  year: "numeric",
  timeZone: "UTC",
});

function toCover(book: PortfolioBook): Cover | null {
  return book.cover_url ? { id: book.book_id, public_url: book.cover_url } : null;
}

function parseIsoDate(value?: string): Date | null {
  if (!value) return null;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function formatMonthYear(value?: string): string | null {
  const date = parseIsoDate(value);
  return date ? monthYearFormatter.format(date) : null;
}

function formatCompletionLine(book: PortfolioBook): string {
  const parts: string[] = [];
  const monthYear = formatMonthYear(book.finished_at);
  if (monthYear) parts.push(monthYear);
  if (typeof book.pages === "number" && book.pages > 0) {
    parts.push(`${book.pages.toLocaleString()} pp`);
  }
  if (parts.length > 0) return parts.join(" · ");
  if (book.total_chapters > 0) {
    return `${book.total_chapters} ch.`;
  }
  return "Finished";
}

function groupFinishedByYear(books: readonly PortfolioBook[]): FinishedYearGroup[] {
  const byYear = new Map<number, PortfolioBook[]>();
  const undated: PortfolioBook[] = [];

  for (const book of books) {
    const date = parseIsoDate(book.finished_at);
    if (!date) {
      undated.push(book);
      continue;
    }
    const year = date.getUTCFullYear();
    const list = byYear.get(year);
    if (list) list.push(book);
    else byYear.set(year, [book]);
  }

  const groups: FinishedYearGroup[] = [...byYear.entries()]
    .sort(([yearA], [yearB]) => yearB - yearA)
    .map(([year, items]) => ({
      key: String(year),
      label: String(year),
      books: items,
    }));

  if (undated.length > 0) {
    groups.push({
      key: "completed",
      label: "Completed",
      books: undated,
    });
  }

  return groups;
}

function getReaderMilestone(booksFinished: number): string | null {
  if (booksFinished >= 25) return "Master Archivist";
  if (booksFinished >= 10) return "Curated Library";
  if (booksFinished >= 5) return "Dedicated Reader";
  if (booksFinished >= 1) return "First Edition";
  return null;
}

function clampPercent(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, Math.round(value)));
}

function isHandleTakenError(cause: unknown): boolean {
  if (cause instanceof ApiError) {
    return cause.status === 409 || cause.code === "handle_taken";
  }
  return false;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

async function copyTextToClipboard(text: string): Promise<boolean> {
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to legacy textarea copy.
    }
  }
  if (typeof document === "undefined") return false;
  const textarea = document.createElement("textarea");
  textarea.value = text;
  textarea.setAttribute("readonly", "");
  textarea.style.position = "fixed";
  textarea.style.opacity = "0";
  textarea.style.pointerEvents = "none";
  document.body.appendChild(textarea);
  textarea.select();
  try {
    return document.execCommand("copy");
  } catch {
    return false;
  } finally {
    document.body.removeChild(textarea);
  }
}

function getShareOrigin(): string {
  if (typeof window !== "undefined" && window.location?.origin) {
    return window.location.origin;
  }
  return "";
}

function buildShareUrl(handle: string): string {
  const origin = getShareOrigin();
  const path = `/u/${encodeURIComponent(handle)}`;
  return origin ? `${origin}${path}` : path;
}

function PortfolioSwitch({
  checked,
  disabled,
  ariaLabel,
  onToggle,
}: {
  checked: boolean;
  disabled?: boolean;
  ariaLabel: string;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      disabled={disabled}
      onClick={onToggle}
      className={cx(
        "relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition-colors duration-150 reduce-motion focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:cursor-not-allowed disabled:opacity-55",
        checked ? "border-accent bg-accent" : "border-ink/20 bg-line",
      )}
    >
      <span
        aria-hidden="true"
        className={cx(
          "block h-3.5 w-3.5 rounded-full bg-surface shadow-[0_1px_2px_rgba(24,20,14,0.28)] transition-transform duration-150 reduce-motion",
          checked ? "translate-x-[17px]" : "translate-x-[2px]",
        )}
      />
    </button>
  );
}

interface EditProfileDialogProps {
  open: boolean;
  portfolio: Portfolio;
  initialFocusField?: "handle" | "bio";
  onClose: () => void;
  onSaved: (updated: Portfolio) => void;
}

function EditProfileDialog({
  open,
  portfolio,
  initialFocusField = "handle",
  onClose,
  onSaved,
}: EditProfileDialogProps) {
  const [draftHandle, setDraftHandle] = useState(portfolio.handle ?? "");
  const [draftBio, setDraftBio] = useState(portfolio.bio ?? "");
  const [draftPublic, setDraftPublic] = useState(portfolio.portfolio_public);
  const [handleError, setHandleError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const handleInputRef = useRef<HTMLInputElement>(null);
  const bioInputRef = useRef<HTMLTextAreaElement>(null);
  const savingRef = useRef(false);
  const titleId = useId();
  const descId = useId();
  const handleInputId = useId();
  const handleHintId = useId();
  const handleErrorId = useId();
  const bioInputId = useId();

  useEffect(() => {
    if (!open) return;
    setDraftHandle(portfolio.handle ?? "");
    setDraftBio(portfolio.bio ?? "");
    setDraftPublic(portfolio.portfolio_public);
    setHandleError(null);
    setFormError(null);
    setSaving(false);
    savingRef.current = false;
    const frame = requestAnimationFrame(() => {
      if (initialFocusField === "bio") bioInputRef.current?.focus();
      else handleInputRef.current?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [open, initialFocusField, portfolio.handle, portfolio.bio, portfolio.portfolio_public]);

  if (!open) return null;

  const normalizedHandle = draftHandle.trim().toLowerCase();
  const bioCount = Array.from(draftBio).length;
  const bioTooLong = bioCount > MAX_BIO_LENGTH;
  const showNormalizedPreview =
    normalizedHandle.length > 0 && draftHandle !== normalizedHandle;

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (savingRef.current) return;

    setHandleError(null);
    setFormError(null);

    const existingHandle = portfolio.handle ?? "";
    if (normalizedHandle.length > 0 && normalizedHandle !== existingHandle) {
      if (!HANDLE_PATTERN.test(normalizedHandle)) {
        setHandleError(
          "Use 3–40 lowercase letters, numbers, or hyphens, starting and ending with a letter or number.",
        );
        handleInputRef.current?.focus();
        return;
      }
      if (RESERVED_HANDLES.has(normalizedHandle)) {
        setHandleError("That portfolio handle is reserved. Please choose another.");
        handleInputRef.current?.focus();
        return;
      }
    }

    const trimmedBio = draftBio.trim();
    if (Array.from(trimmedBio).length > MAX_BIO_LENGTH) {
      setFormError(`Reader bio must be ${MAX_BIO_LENGTH} characters or fewer.`);
      return;
    }

    const body: UpdatePortfolio = {
      handle: normalizedHandle.length > 0 ? normalizedHandle : null,
      bio: trimmedBio.length > 0 ? trimmedBio : null,
      portfolio_public: draftPublic,
    };

    savingRef.current = true;
    setSaving(true);
    try {
      const { data } = await api.PATCH("/me/portfolio", { body });
      if (!data) {
        throw new Error("Could not save your reading profile.");
      }
      onSaved(data);
      onClose();
    } catch (cause: unknown) {
      if (isHandleTakenError(cause)) {
        setHandleError("That portfolio handle is already taken.");
        handleInputRef.current?.focus();
      } else if (cause instanceof ApiError) {
        setFormError(cause.message);
      } else if (cause instanceof Error && cause.message) {
        setFormError(cause.message);
      } else {
        setFormError("Could not save your reading profile. Please try again.");
      }
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      aria-describedby={descId}
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#1e1a15]/40 p-4 backdrop-blur-[3px]"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !savingRef.current) {
          onClose();
        }
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape" && !savingRef.current) {
          event.preventDefault();
          onClose();
        }
      }}
    >
      <form
        noValidate
        onSubmit={(event) => void handleSubmit(event)}
        className="w-full max-w-lg overflow-hidden rounded-2xl border border-line bg-surface text-ink shadow-[0_24px_64px_-16px_rgba(24,20,14,0.38)] ring-1 ring-ink/5"
      >
        <div className="flex items-start justify-between gap-4 border-b border-line/80 bg-canvas/70 px-6 py-5">
          <div className="min-w-0">
            <p className="text-[10px] font-semibold tracking-[0.16em] text-[#7c5922] uppercase">
              Ex Libris Settings
            </p>
            <h2
              id={titleId}
              className="mt-1 font-serif text-2xl leading-tight tracking-[-0.02em] text-ink"
            >
              Edit reading profile
            </h2>
            <p id={descId} className="mt-1 text-xs leading-relaxed text-muted">
              Customize your public portfolio address, short bio, and sharing visibility.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            aria-label="Close"
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-muted transition-colors hover:bg-ink/8 hover:text-ink disabled:opacity-50"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <div className="space-y-5 px-6 py-5">
          {formError ? <ErrorBanner message={formError} /> : null}

          <div className="space-y-1.5">
            <label htmlFor={handleInputId} className="block text-sm font-medium text-ink">
              Portfolio handle
            </label>
            <div
              className={cx(
                "flex min-h-11 items-center overflow-hidden rounded-lg border bg-canvas/55 transition-colors focus-within:bg-surface focus-within:ring-2",
                handleError
                  ? "border-[#a23225] focus-within:border-[#a23225] focus-within:ring-[#a23225]/20"
                  : "border-line focus-within:border-accent focus-within:ring-accent/20",
              )}
            >
              <span
                aria-hidden="true"
                className="shrink-0 border-r border-line/80 bg-canvas/90 px-3 py-2.5 font-mono text-xs text-muted select-none"
              >
                shelf / u /
              </span>
              <input
                ref={handleInputRef}
                id={handleInputId}
                type="text"
                value={draftHandle}
                onChange={(event) => {
                  setDraftHandle(event.target.value);
                  if (handleError) setHandleError(null);
                  if (formError) setFormError(null);
                }}
                readOnly={saving}
                maxLength={MAX_HANDLE_LENGTH}
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                placeholder="your-handle"
                aria-invalid={handleError ? "true" : undefined}
                aria-describedby={handleError ? `${handleErrorId} ${handleHintId}` : handleHintId}
                className="min-h-11 min-w-0 flex-1 bg-transparent px-3 py-2 font-mono text-sm text-ink placeholder:text-muted/60 focus:outline-none"
              />
            </div>

            {showNormalizedPreview ? (
              <p className="font-mono text-xs text-accent">
                Link preview: /u/{normalizedHandle}
              </p>
            ) : null}

            {handleError ? (
              <p id={handleErrorId} role="alert" className="text-xs font-medium text-[#a23225]">
                {handleError}
              </p>
            ) : null}

            <p id={handleHintId} className="text-xs text-muted">
              3–40 lowercase letters, numbers, or hyphens.
              {draftPublic && normalizedHandle.length === 0
                ? " Leave blank to generate one automatically."
                : ""}
            </p>
          </div>

          <div className="space-y-1.5">
            <div className="flex items-baseline justify-between gap-2">
              <label htmlFor={bioInputId} className="block text-sm font-medium text-ink">
                Reader bio
              </label>
              <span
                className={cx(
                  "text-xs font-medium tabular-nums",
                  bioTooLong ? "text-[#a23225]" : "text-muted",
                )}
              >
                {bioCount} / {MAX_BIO_LENGTH}
              </span>
            </div>
            <textarea
              ref={bioInputRef}
              id={bioInputId}
              rows={3}
              value={draftBio}
              onChange={(event) => {
                setDraftBio(event.target.value);
                if (formError) setFormError(null);
              }}
              readOnly={saving}
              maxLength={MAX_BIO_LENGTH}
              dir="auto"
              placeholder="History, literary fiction, and late-night sci-fi..."
              className="w-full resize-none rounded-lg border border-line bg-canvas/55 px-3.5 py-2.5 text-sm leading-relaxed text-ink placeholder:text-muted/65 transition-colors focus:border-accent focus:bg-surface focus:outline-none focus-visible:ring-2 focus-visible:ring-accent/20"
            />
          </div>

          <div className="flex items-center justify-between gap-4 border-t border-line/80 pt-4">
            <div className="min-w-0">
              <p className="text-sm font-medium text-ink">Public portfolio</p>
              <p className="mt-0.5 text-xs leading-relaxed text-muted">
                Anyone with your link can view your finished library and reading totals.
              </p>
            </div>
            <PortfolioSwitch
              checked={draftPublic}
              disabled={saving}
              ariaLabel="Public portfolio"
              onToggle={() => setDraftPublic((current) => !current)}
            />
          </div>
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-line/70 bg-canvas/40 px-6 py-3.5">
          <Button
            variant="ghost"
            size="sm"
            onClick={onClose}
            disabled={saving}
            className="text-muted hover:text-ink"
          >
            Cancel
          </Button>
          <Button
            type="submit"
            variant="primary"
            size="sm"
            disabled={saving || bioTooLong}
            className="px-4"
          >
            {saving ? "Saving…" : "Save changes"}
          </Button>
        </div>
      </form>
    </div>
  );
}

export function PortfolioPage({
  mode,
  handle,
  isAuthenticated = false,
  onBack,
  onOpenPublicPortfolio,
  onStartOwnShelf,
}: PortfolioPageProps) {
  const [portfolio, setPortfolio] = useState<Portfolio | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notFound, setNotFound] = useState(false);
  const [attempt, setAttempt] = useState(0);

  const [view, setView] = useState<LibraryView>("shelf");
  const [selectedTrophyId, setSelectedTrophyId] = useState<string | null>(null);

  const [isTogglingPublic, setIsTogglingPublic] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const [editFocusField, setEditFocusField] = useState<"handle" | "bio">("handle");

  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const editTriggerRef = useRef<HTMLElement | null>(null);

  const trimmedPublicHandle = handle?.trim() ?? "";

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

  useEffect(() => {
    setPortfolio(null);
    setError(null);
    setNotFound(false);
    setActionError(null);
    setSelectedTrophyId(null);

    if (mode === "public" && !trimmedPublicHandle) {
      setLoading(false);
      setNotFound(true);
      return;
    }

    const controller = new AbortController();
    setLoading(true);

    async function load() {
      try {
        if (mode === "self") {
          const { data } = await api.GET("/me/portfolio", { signal: controller.signal });
          if (controller.signal.aborted) return;
          if (!data) {
            throw new Error("Could not load your reading portfolio.");
          }
          setPortfolio(data);
        } else {
          const response = await fetch(
            `/api/v1/portfolios/${encodeURIComponent(trimmedPublicHandle)}`,
            {
              headers: { Accept: "application/json" },
              signal: controller.signal,
            },
          );
          if (controller.signal.aborted) return;

          if (response.status === 404) {
            setNotFound(true);
            return;
          }

          if (!response.ok) {
            let message = "Could not load this reading portfolio.";
            try {
              const body: unknown = await response.json();
              if (
                isRecord(body) &&
                isRecord(body.error) &&
                typeof body.error.message === "string"
              ) {
                message = body.error.message;
              }
            } catch {
              // Ignore non-JSON error bodies.
            }
            setError(message);
            return;
          }

          const data = (await response.json()) as Portfolio;
          if (controller.signal.aborted) return;
          setPortfolio(data);
        }
      } catch (cause: unknown) {
        if (controller.signal.aborted) return;
        if (cause instanceof DOMException && cause.name === "AbortError") return;
        if (cause instanceof ApiError) {
          setError(cause.message);
        } else if (cause instanceof Error && cause.message) {
          setError(cause.message);
        } else {
          setError(
            mode === "self"
              ? "Could not load your reading portfolio."
              : "Could not load this reading portfolio.",
          );
        }
      } finally {
        if (!controller.signal.aborted) {
          setLoading(false);
        }
      }
    }

    void load();
    return () => controller.abort();
  }, [mode, trimmedPublicHandle, attempt]);

  const handleRetry = useCallback(() => {
    setAttempt((current) => current + 1);
  }, []);

  const handleTogglePublic = useCallback(
    async (nextPublic: boolean) => {
      if (mode !== "self" || isTogglingPublic) return;
      setIsTogglingPublic(true);
      setActionError(null);
      try {
        const { data } = await api.PATCH("/me/portfolio", {
          body: { portfolio_public: nextPublic },
        });
        if (!data) {
          throw new Error("Could not update portfolio visibility.");
        }
        setPortfolio(data);
      } catch (cause: unknown) {
        if (cause instanceof ApiError) {
          setActionError(cause.message);
        } else if (cause instanceof Error && cause.message) {
          setActionError(cause.message);
        } else {
          setActionError("Could not update portfolio visibility. Please try again.");
        }
      } finally {
        setIsTogglingPublic(false);
      }
    },
    [mode, isTogglingPublic],
  );

  const handleCopyLink = useCallback(async () => {
    if (!portfolio?.handle) return;
    const url = buildShareUrl(portfolio.handle);
    const ok = await copyTextToClipboard(url);
    if (!ok) {
      setActionError("Could not copy the link automatically. You can copy it from the address bar.");
      return;
    }
    setActionError(null);
    setCopied(true);
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    copyTimerRef.current = setTimeout(() => {
      setCopied(false);
    }, COPY_RESET_MS);
  }, [portfolio?.handle]);

  const openEditDialog = useCallback(
    (trigger?: HTMLElement | null, field: "handle" | "bio" = "handle") => {
      editTriggerRef.current =
        trigger ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
      setEditFocusField(field);
      setEditOpen(true);
    },
    [],
  );

  const closeEditDialog = useCallback(() => {
    setEditOpen(false);
    requestAnimationFrame(() => {
      if (editTriggerRef.current?.isConnected) {
        editTriggerRef.current.focus({ preventScroll: true });
      }
    });
  }, []);

  const finishedBooks = portfolio?.finished_books ?? [];
  const currentlyReading = portfolio?.currently_reading ?? [];

  const yearGroups = useMemo(() => groupFinishedByYear(finishedBooks), [finishedBooks]);

  const trophyCards = useMemo<Card[]>(
    () =>
      finishedBooks.map((book) => ({
        id: book.book_id,
        title: book.title,
        author: book.author,
        cover: toCover(book),
        version: "1",
        readers: [],
      })),
    [finishedBooks],
  );

  const selectedTrophyBook = useMemo(
    () =>
      selectedTrophyId
        ? finishedBooks.find((book) => book.book_id === selectedTrophyId) ?? null
        : null,
    [finishedBooks, selectedTrophyId],
  );

  const milestone = portfolio ? getReaderMilestone(portfolio.stats.books_finished) : null;
  const shareUrl = portfolio?.handle ? buildShareUrl(portfolio.handle) : null;
  const publicCta = isAuthenticated ? onBack : onStartOwnShelf ?? onBack;

  return (
    <div className="min-h-dvh bg-canvas text-ink">
      {mode === "public" ? (
        <header className="sticky top-0 z-30 border-b border-line/85 bg-canvas/92 text-ink backdrop-blur-md">
          <div className="mx-auto flex min-h-13 max-w-[1760px] items-center justify-between gap-3 px-5 sm:px-8 xl:px-12">
            <div className="flex min-w-0 items-center gap-2 sm:gap-3">
              <ShelfBrand />
              <span
                aria-hidden="true"
                className="shrink-0 select-none text-sm font-light text-muted/45"
              >
                /
              </span>
              <span className="truncate text-sm font-medium text-muted">Reading Portfolio</span>
            </div>

            {publicCta ? (
              <Button
                variant={isAuthenticated ? "secondary" : "primary"}
                size="sm"
                onClick={publicCta}
                className="min-h-9 shrink-0 whitespace-nowrap px-3 text-xs sm:px-3.5"
              >
                {isAuthenticated ? (
                  <>
                    <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Back to my shelf</span>
                  </>
                ) : (
                  <>
                    <span>Start your own shelf</span>
                    <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
                  </>
                )}
              </Button>
            ) : null}
          </div>
        </header>
      ) : null}

      <main className="mx-auto w-full max-w-[1760px] px-5 pt-5 pb-16 sm:px-8 sm:pt-7 xl:px-12">
        {mode === "self" ? (
          <div className="mb-6 flex flex-wrap items-center justify-between gap-x-4 gap-y-3 border-b border-line/70 pb-4 sm:mb-8 sm:pb-5">
            {onBack ? (
              <Button
                variant="ghost"
                size="sm"
                onClick={onBack}
                className="-ml-2.5 min-h-9 shrink-0 px-2.5 text-xs font-medium text-muted hover:text-ink"
              >
                <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Back to shelf</span>
              </Button>
            ) : (
              <span />
            )}

            {portfolio ? (
              <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2 sm:gap-2.5">
                <div className="inline-flex min-h-9 items-center gap-2.5 rounded-lg border border-line/85 bg-surface/75 px-3 py-1">
                  <span className="text-xs font-medium text-ink">Public link</span>
                  <PortfolioSwitch
                    checked={portfolio.portfolio_public}
                    disabled={isTogglingPublic}
                    ariaLabel="Public link"
                    onToggle={() => void handleTogglePublic(!portfolio.portfolio_public)}
                  />
                </div>

                {portfolio.portfolio_public && portfolio.handle ? (
                  <>
                    <span
                      title={shareUrl ?? `/u/${portfolio.handle}`}
                      className="inline-flex min-h-9 max-w-[180px] min-w-0 items-center truncate rounded-lg border border-line/85 bg-surface/85 px-2.5 font-mono text-xs text-muted sm:max-w-[240px]"
                    >
                      /u/{portfolio.handle}
                    </span>

                    <Button
                      variant="primary"
                      size="sm"
                      onClick={() => void handleCopyLink()}
                      className="min-h-9 shrink-0 px-3 text-xs"
                    >
                      {copied ? (
                        <>
                          <Check className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Copied!</span>
                        </>
                      ) : (
                        <>
                          <Link2 className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Copy link</span>
                        </>
                      )}
                    </Button>

                    {onOpenPublicPortfolio ? (
                      <Button
                        variant="ghost"
                        size="sm"
                        title="View public page"
                        onClick={() => onOpenPublicPortfolio(portfolio.handle!)}
                        className="min-h-9 shrink-0 px-2.5 text-xs text-muted hover:text-ink"
                      >
                        <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Preview</span>
                      </Button>
                    ) : null}
                  </>
                ) : (
                  <>
                    <span className="inline-flex items-center gap-1.5 px-1 text-xs font-medium text-muted">
                      <Lock className="h-3 w-3" aria-hidden="true" />
                      <span>Private</span>
                    </span>
                    <Button
                      variant="primary"
                      size="sm"
                      disabled={isTogglingPublic}
                      onClick={() => void handleTogglePublic(true)}
                      className="min-h-9 shrink-0 px-3 text-xs"
                    >
                      {isTogglingPublic ? "Publishing…" : "Publish & share"}
                    </Button>
                  </>
                )}

                <Button
                  variant="secondary"
                  size="sm"
                  onClick={(event) => openEditDialog(event.currentTarget)}
                  className="min-h-9 shrink-0 px-3 text-xs"
                >
                  <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Edit profile</span>
                </Button>
              </div>
            ) : null}
          </div>
        ) : null}

        <span className="sr-only" role="status" aria-live="polite">
          {copied ? "Portfolio link copied to clipboard." : ""}
        </span>

        {actionError ? (
          <ErrorBanner
            message={actionError}
            onDismiss={() => setActionError(null)}
            className="mb-6"
          />
        ) : null}

        {loading ? (
          <LoadingState
            label={
              mode === "self"
                ? "Loading your reading portfolio..."
                : "Loading reading portfolio..."
            }
          />
        ) : notFound ? (
          <section
            aria-label="Portfolio unavailable"
            className="mx-auto flex max-w-lg flex-col items-center py-20 text-center sm:py-28"
          >
            <div
              aria-hidden="true"
              className="mb-5 flex h-12 w-12 items-center justify-center rounded-lg border border-[#9a7234]/35 bg-[#efeae0]/60 text-[#9a7234]"
            >
              <BookOpen className="h-5 w-5" strokeWidth={1.6} />
            </div>
            <p className="text-[11px] font-semibold tracking-[0.18em] text-[#7c5922] uppercase">
              Ex Libris
            </p>
            <h1 className="mt-2 font-serif text-3xl leading-tight tracking-[-0.03em] text-ink sm:text-4xl">
              This reading portfolio isn&apos;t available.
            </h1>
            <p className="mt-3 max-w-md text-sm leading-relaxed text-muted">
              It may be set to private or the link may have changed.
            </p>
            {publicCta ? (
              <Button variant="primary" size="md" onClick={publicCta} className="mt-7">
                {isAuthenticated ? "Back to my shelf" : "Start your own shelf"}
              </Button>
            ) : null}
          </section>
        ) : error ? (
          <div className="mx-auto max-w-xl py-8">
            <ErrorBanner message={error} onRetry={handleRetry} />
          </div>
        ) : portfolio ? (
          <>
            {/* Asymmetric "Ex Libris" Reader Masthead */}
            <section
              aria-label="Reader overview"
              className="grid gap-8 border-b border-line/85 pb-8 sm:pb-10 lg:grid-cols-[minmax(0,1fr)_auto] lg:items-end lg:gap-12"
            >
              <div className="flex min-w-0 items-start gap-4 sm:gap-6">
                <Avatar
                  name={portfolio.display_name}
                  avatarUrl={portfolio.avatar_url}
                  size="lg"
                  className="mt-1 h-16 w-16 bg-[#e7e9dd] text-lg text-[#23382c] ring-1 ring-[#9a7234]/35 ring-offset-2 ring-offset-canvas sm:h-20 sm:w-20 sm:text-xl dark:bg-[#e7e9dd] dark:text-[#23382c]"
                />
                <div className="min-w-0 flex-1">
                  <p className="text-[11px] font-semibold tracking-[0.18em] text-[#7c5922] uppercase">
                    Ex Libris · Reading Portfolio
                  </p>
                  <h1
                    dir="auto"
                    className="mt-1.5 font-serif text-[clamp(2rem,3.6vw,3.35rem)] leading-[1.04] font-normal tracking-[-0.035em] text-ink wrap-anywhere"
                  >
                    {portfolio.display_name}
                  </h1>

                  {portfolio.handle || milestone ? (
                    <div className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1.5">
                      {portfolio.handle ? (
                        <span className="font-mono text-xs text-muted">
                          @{portfolio.handle}
                        </span>
                      ) : null}
                      {milestone ? (
                        <span
                          aria-label={`Reader milestone: ${milestone}`}
                          className="inline-flex items-center gap-1.5 border border-[#9a7234]/45 bg-[#9a7234]/[0.06] px-2.5 py-0.5 text-[11px] font-medium tracking-[0.06em] text-[#7c5922] uppercase"
                        >
                          <span aria-hidden="true" className="text-[9px] text-[#9a7234]">
                            ◆
                          </span>
                          {milestone}
                        </span>
                      ) : null}
                    </div>
                  ) : null}

                  <div className="mt-4 max-w-xl">
                    {portfolio.bio ? (
                      <p
                        dir="auto"
                        className="text-[15px] leading-relaxed text-ink/80 wrap-anywhere"
                      >
                        {portfolio.bio}
                      </p>
                    ) : mode === "self" ? (
                      <button
                        type="button"
                        onClick={(event) => openEditDialog(event.currentTarget, "bio")}
                        className="text-left text-sm italic text-muted underline decoration-line underline-offset-4 transition-colors hover:text-accent hover:decoration-accent/50"
                      >
                        Add a short bio about what you love to read
                      </button>
                    ) : null}
                  </div>
                </div>
              </div>

              {/* Borderless Editorial Typographic Ledger */}
              <div className="min-w-0 lg:text-right">
                <dl className="grid grid-cols-3 divide-x divide-line/90 border-t border-line/70 pt-5 lg:flex lg:items-end lg:border-t-0 lg:pt-0">
                  <div className="min-w-0 pr-3 sm:pr-6 lg:px-7 lg:first:pl-0">
                    <dd className="font-serif text-[clamp(1.75rem,3vw,2.75rem)] leading-none tracking-[-0.03em] text-ink tabular-nums">
                      {portfolio.stats.books_finished.toLocaleString()}
                    </dd>
                    <dt className="mt-2 text-[11px] font-medium tracking-[0.08em] text-muted uppercase">
                      Books finished
                    </dt>
                  </div>
                  <div className="min-w-0 px-3 sm:px-6 lg:px-7">
                    <dd className="font-serif text-[clamp(1.75rem,3vw,2.75rem)] leading-none tracking-[-0.03em] text-ink tabular-nums">
                      {portfolio.stats.pages_read.toLocaleString()}
                    </dd>
                    <dt className="mt-2 text-[11px] font-medium tracking-[0.08em] text-muted uppercase">
                      Pages read
                    </dt>
                  </div>
                  <div className="min-w-0 pl-3 sm:pl-6 lg:px-7 lg:last:pr-0">
                    <dd className="font-serif text-[clamp(1.75rem,3vw,2.75rem)] leading-none tracking-[-0.03em] text-ink tabular-nums">
                      {portfolio.stats.chapters_read.toLocaleString()}
                    </dd>
                    <dt className="mt-2 text-[11px] font-medium tracking-[0.08em] text-muted uppercase">
                      Chapters completed
                    </dt>
                  </div>
                </dl>

                {portfolio.stats.currently_reading > 0 ? (
                  <p className="mt-3.5 inline-flex items-center gap-2 text-xs font-medium text-muted tabular-nums">
                    <span
                      aria-hidden="true"
                      className="h-1.5 w-1.5 rounded-full bg-accent"
                    />
                    {portfolio.stats.currently_reading} in progress
                  </p>
                ) : null}
              </div>
            </section>

            {/* Hero Section — Finished Library */}
            <section aria-labelledby="finished-library-heading" className="pt-8 sm:pt-10">
              <div className="flex flex-wrap items-end justify-between gap-4 pb-6 sm:pb-8">
                <div className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1">
                  <h2
                    id="finished-library-heading"
                    className="font-serif text-[clamp(1.5rem,2.4vw,2.1rem)] leading-tight tracking-[-0.025em] text-ink"
                  >
                    Finished Library
                  </h2>
                  <span className="text-xs font-medium tracking-[0.08em] text-muted uppercase tabular-nums">
                    {finishedBooks.length}{" "}
                    {finishedBooks.length === 1 ? "volume" : "volumes"}
                  </span>
                </div>

                {finishedBooks.length > 0 ? (
                  <div
                    role="group"
                    aria-label="Finished library view"
                    className="inline-flex rounded-lg border border-line bg-surface/80 p-0.5"
                  >
                    <button
                      type="button"
                      aria-pressed={view === "covers"}
                      onClick={() => setView("covers")}
                      className={cx(
                        "inline-flex min-h-8 items-center gap-1.5 rounded-md px-3 py-1 text-xs font-medium transition-colors reduce-motion",
                        view === "covers"
                          ? "bg-accent text-surface shadow-[0_1px_2px_rgba(24,42,32,0.16)]"
                          : "text-muted hover:text-ink",
                      )}
                    >
                      <LayoutGrid className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>3D Covers</span>
                    </button>
                    <button
                      type="button"
                      aria-pressed={view === "shelf"}
                      onClick={() => setView("shelf")}
                      className={cx(
                        "inline-flex min-h-8 items-center gap-1.5 rounded-md px-3 py-1 text-xs font-medium transition-colors reduce-motion",
                        view === "shelf"
                          ? "bg-accent text-surface shadow-[0_1px_2px_rgba(24,42,32,0.16)]"
                          : "text-muted hover:text-ink",
                      )}
                    >
                      <Library className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Trophy Shelf</span>
                    </button>
                  </div>
                ) : null}
              </div>

              {finishedBooks.length === 0 ? (
                <div className="mx-auto flex max-w-lg flex-col items-center py-12 text-center sm:py-16">
                  <div
                    aria-hidden="true"
                    className="mb-5 flex h-12 w-12 items-center justify-center rounded-lg border border-[#9a7234]/35 bg-[#efeae0]/55 text-[#9a7234]"
                  >
                    <BookMarked className="h-5 w-5" strokeWidth={1.6} />
                  </div>
                  <h3 className="font-serif text-2xl leading-snug tracking-[-0.025em] text-ink sm:text-[1.75rem]">
                    {mode === "self"
                      ? "Your finished library begins with one final chapter."
                      : "No finished books displayed yet."}
                  </h3>
                  <p className="mt-2.5 max-w-md text-sm leading-relaxed text-muted">
                    {mode === "self"
                      ? "Check off the final chapter of any book on your shelf and it will take its place here — bound, dated, and ready to share."
                      : `Completed books from ${portfolio.display_name} will appear here as they finish reading.`}
                  </p>
                  {mode === "self" && onBack ? (
                    <Button variant="primary" size="sm" onClick={onBack} className="mt-6 px-4">
                      Back to shelf
                    </Button>
                  ) : null}
                </div>
              ) : view === "covers" ? (
                <div className="space-y-11 sm:space-y-12">
                  {yearGroups.map((group) => (
                    <div key={group.key}>
                      <div className="mb-6 flex items-center gap-3.5">
                        <h3 className="flex shrink-0 items-baseline gap-2">
                          <span className="font-serif text-xl tracking-[-0.02em] text-ink tabular-nums">
                            {group.label}
                          </span>{" "}
                          <span className="text-xs font-medium text-muted tabular-nums">
                            · {group.books.length}{" "}
                            {group.books.length === 1 ? "book" : "books"}
                          </span>
                        </h3>
                        <span aria-hidden="true" className="h-px flex-1 bg-line/85" />
                      </div>

                      <div className="grid grid-cols-2 gap-x-5 gap-y-8 sm:grid-cols-3 sm:gap-x-7 sm:gap-y-9 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
                        {group.books.map((book) => (
                          <article
                            key={book.book_id}
                            className="group flex min-w-0 flex-col"
                          >
                            <div className="relative flex items-center justify-center rounded-lg bg-[#efeae0]/55 px-3 py-5 pr-5 transition-colors duration-200 reduce-motion group-hover:bg-[#efeae0]/85 sm:px-4 sm:pr-6">
                              <div
                                aria-hidden="true"
                                className="pointer-events-none absolute bottom-3 h-3 w-20 rounded-full bg-[radial-gradient(ellipse_at_center,rgba(34,25,14,0.18)_0%,transparent_72%)] sm:w-24"
                              />
                              <div className="book-stage-volume">
                                <span className="book-stage-face">
                                  <BookCover
                                    id={book.book_id}
                                    title={book.title}
                                    cover={toCover(book)}
                                    size="lg"
                                    className="h-32 w-[5.75rem] rounded-none shadow-none ring-0 sm:h-40 sm:w-[7rem]"
                                  />
                                </span>
                                <span className="book-stage-pages" aria-hidden="true" />
                              </div>
                            </div>

                            <div className="mt-3 min-w-0 space-y-1">
                              <h4
                                dir="auto"
                                className="line-clamp-2 font-serif text-[1.02rem] leading-[1.22] tracking-[-0.015em] text-ink wrap-anywhere"
                              >
                                {book.title}
                              </h4>
                              <p dir="auto" className="truncate text-xs text-muted">
                                {book.author}
                              </p>
                              <p className="flex items-center gap-1.5 pt-0.5 text-[11px] font-medium text-muted tabular-nums">
                                <CheckCircle2
                                  className="h-3 w-3 shrink-0 text-accent"
                                  strokeWidth={2}
                                  aria-hidden="true"
                                />
                                <span className="truncate">{formatCompletionLine(book)}</span>
                              </p>
                            </div>
                          </article>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="space-y-5">
                  {/* Cap small trophy shelves so a handful of finished books
                      sits in a centered cabinet instead of a full-width plank.
                      Formula: spine 52px + 4px gap per book, plus ~240px for
                      frame/insets and room for a pulled-out cover. */}
                  <div
                    data-testid="trophy-shelf-wrap"
                    className="mx-auto w-full"
                    style={
                      trophyCards.length > 0 && trophyCards.length <= 8
                        ? { maxWidth: trophyCards.length * 56 + 240 }
                        : undefined
                    }
                  >
                    <Shelf3D
                      books={trophyCards}
                      selectedBookId={selectedTrophyId}
                      onSelectBook={(id) =>
                        setSelectedTrophyId((current) => (current === id ? null : id))
                      }
                    />
                  </div>

                  {selectedTrophyBook ? (
                    <aside
                      aria-label={`Selected finished volume: ${selectedTrophyBook.title}`}
                      className="flex flex-wrap items-start justify-between gap-4 border border-line bg-surface px-5 py-4"
                    >
                      <div className="flex min-w-0 flex-1 items-start gap-4">
                        <BookCover
                          id={selectedTrophyBook.book_id}
                          title={selectedTrophyBook.title}
                          cover={toCover(selectedTrophyBook)}
                          size="sm"
                          className="h-16 w-11 shrink-0"
                        />
                        <div className="min-w-0 flex-1">
                          <p className="text-[10px] font-semibold tracking-[0.16em] text-[#7c5922] uppercase">
                            Ex Libris · Finished Volume
                          </p>
                          <h3
                            dir="auto"
                            className="mt-0.5 font-serif text-xl leading-snug tracking-[-0.02em] text-ink wrap-anywhere"
                          >
                            {selectedTrophyBook.title}
                          </h3>
                          <p dir="auto" className="text-xs text-muted wrap-anywhere">
                            {selectedTrophyBook.author}
                          </p>
                          <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted tabular-nums">
                            {selectedTrophyBook.edition_label ? (
                              <span>{selectedTrophyBook.edition_label}</span>
                            ) : null}
                            {typeof selectedTrophyBook.pages === "number" &&
                            selectedTrophyBook.pages > 0 ? (
                              <span>{selectedTrophyBook.pages.toLocaleString()} pages</span>
                            ) : null}
                            {selectedTrophyBook.total_chapters > 0 ? (
                              <span>
                                {selectedTrophyBook.completed_chapters}/
                                {selectedTrophyBook.total_chapters} chapters
                              </span>
                            ) : null}
                            {formatMonthYear(selectedTrophyBook.finished_at) ? (
                              <span className="inline-flex items-center gap-1 font-medium text-accent">
                                <Check className="h-3 w-3" aria-hidden="true" />
                                Finished {formatMonthYear(selectedTrophyBook.finished_at)}
                              </span>
                            ) : null}
                          </div>
                        </div>
                      </div>
                      <button
                        type="button"
                        aria-label="Close volume details"
                        onClick={() => setSelectedTrophyId(null)}
                        className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-muted transition-colors hover:bg-ink/6 hover:text-ink"
                      >
                        <X className="h-4 w-4" aria-hidden="true" />
                      </button>
                    </aside>
                  ) : (
                    <p className="text-xs text-muted">
                      Select any spine to inspect its edition and completion date.
                    </p>
                  )}
                </div>
              )}
            </section>

            {/* Currently Reading Strip ("On the Nightstand") */}
            {currentlyReading.length > 0 ? (
              <section
                aria-labelledby="currently-reading-heading"
                className="mt-14 border-t border-line/85 pt-8 sm:mt-16 sm:pt-10"
              >
                <div className="flex flex-wrap items-baseline justify-between gap-3">
                  <h2
                    id="currently-reading-heading"
                    className="font-serif text-[clamp(1.35rem,2vw,1.75rem)] leading-tight tracking-[-0.025em] text-ink"
                  >
                    On the Nightstand
                  </h2>
                  <span className="text-xs font-medium tracking-[0.06em] text-muted uppercase tabular-nums">
                    {currentlyReading.length} currently reading
                  </span>
                </div>

                <div className="mt-5 grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
                  {currentlyReading.map((book) => {
                    const percent = clampPercent(book.percent);
                    return (
                      <article
                        key={book.book_id}
                        className="relative flex min-w-0 items-center gap-3.5 overflow-hidden rounded-lg border border-line/90 bg-surface/75 p-3.5 pb-4"
                      >
                        <BookCover
                          id={book.book_id}
                          title={book.title}
                          cover={toCover(book)}
                          size="sm"
                          className="h-16 w-11 shrink-0"
                        />
                        <div className="min-w-0 flex-1">
                          <h3
                            dir="auto"
                            className="truncate font-serif text-[1.02rem] leading-snug text-ink"
                          >
                            {book.title}
                          </h3>
                          <p dir="auto" className="truncate text-xs text-muted">
                            {book.author}
                          </p>
                          <p className="mt-2 flex items-baseline gap-1.5 text-xs tabular-nums">
                            <span className="font-semibold text-accent">{percent}%</span>
                            <span aria-hidden="true" className="text-muted/60">
                              ·
                            </span>
                            <span className="truncate text-muted">
                              {book.completed_chapters}/{book.total_chapters} ch.
                            </span>
                          </p>
                        </div>
                        <span
                          aria-hidden="true"
                          className="pointer-events-none absolute inset-x-0 bottom-0 h-[2px] bg-line/65"
                        >
                          <span
                            className="block h-full bg-accent transition-[width] duration-300 reduce-motion"
                            style={{ width: `${percent}%` }}
                          />
                        </span>
                      </article>
                    );
                  })}
                </div>
              </section>
            ) : null}

            {mode === "public" ? (
              <footer className="mt-16 flex flex-wrap items-center justify-between gap-3 border-t border-line/70 pt-6 text-xs text-muted">
                <span>Ex Libris · Curated on Shelf</span>
                {!isAuthenticated && publicCta ? (
                  <button
                    type="button"
                    onClick={publicCta}
                    className="font-medium text-accent underline decoration-accent/40 underline-offset-4 transition-colors hover:decoration-accent"
                  >
                    Start your own shelf
                  </button>
                ) : null}
              </footer>
            ) : null}

            {mode === "self" ? (
              <EditProfileDialog
                open={editOpen}
                portfolio={portfolio}
                initialFocusField={editFocusField}
                onClose={closeEditDialog}
                onSaved={(updated) => {
                  setPortfolio(updated);
                  setActionError(null);
                }}
              />
            ) : null}
          </>
        ) : null}
      </main>
    </div>
  );
}
