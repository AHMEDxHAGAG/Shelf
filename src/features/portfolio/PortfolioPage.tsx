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
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  LayoutGrid,
  Library,
  Link2,
  Lock,
  Pencil,
  Pin,
  PinOff,
  RotateCcw,
  Settings,
  SlidersHorizontal,
  Trash2,
  X,
} from "lucide-react";
import { ApiError, api } from "@/api/client";
import type { components } from "@/api/generated/schema";
import type { AccountInfo } from "@/auth/AuthProvider";
import { Shelf3D } from "@/features/shelf/Shelf3D";
import { StarRatingDisplay } from "@/features/reviews";
import {
  BookReadingRunsSection,
  ReadingGoalsCard,
  type GoalsSummary,
  type ReadingRun,
} from "@/features/goals";
import type { Card } from "@/features/shelf/types";
import { ShelfBrand } from "@/features/spaces/ShelfBookplate";
import { resizeCover } from "@/lib/images";
import { Avatar, BookCover, Button, ErrorBanner, LoadingState, ThemeSwitcher, cx } from "@/ui";
import { AccountSettingsDialog } from "./AccountSettingsDialog";
import { downloadReadingHistoryCsv } from "./readingHistoryCsv";

type Cover = components["schemas"]["Cover"];
type Portfolio = components["schemas"]["Portfolio"];
type PortfolioBook = components["schemas"]["PortfolioBook"];
type PortfolioSpace = components["schemas"]["PortfolioSpace"];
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
  onIdentitySaved?: (identity: Pick<Portfolio, "display_name" | "avatar_url">) => void;
  accountInfo?: AccountInfo | null;
  onSignOut?: () => void | Promise<void>;
  onAccountDeleted?: () => void;
  onOpenSpace?: (spaceId: string) => void;
  onOpenBook?: (spaceId: string, bookId: string) => void;
}

type LibraryView = "covers" | "shelf";

interface FinishedBookGroup {
  key: string;
  label: string;
  isPinnedGroup?: boolean;
  books: PortfolioBook[];
}

const MAX_BIO_LENGTH = 280;
const MAX_HANDLE_LENGTH = 40;
const MAX_PINNED_BOOKS = 24;
const HANDLE_PATTERN = /^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/;
const COPY_RESET_MS = 2500;
const CUSTOM_AVATAR_PREFIX = "/api/v1/avatars/";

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

const REQUEST_TIMEOUT_MS = 12_000;

function withRequestTimeout(outer?: AbortSignal): { signal: AbortSignal; cleanup: () => void } {
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort(new DOMException("Request timed out.", "TimeoutError"));
  }, REQUEST_TIMEOUT_MS);

  const onOuterAbort = () => controller.abort(outer?.reason);
  if (outer) {
    if (outer.aborted) {
      controller.abort(outer.reason);
    } else {
      outer.addEventListener("abort", onOuterAbort, { once: true });
    }
  }

  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer);
      outer?.removeEventListener("abort", onOuterAbort);
    },
  };
}

const monthYearFormatter = new Intl.DateTimeFormat("en-US", {
  month: "short",
  year: "numeric",
});

function toCover(book: PortfolioBook): Cover | null {
  return book.cover_url ? { id: book.book_id, public_url: book.cover_url } : null;
}

function isCustomAvatarUrl(url?: string | null): boolean {
  return Boolean(url && url.startsWith(CUSTOM_AVATAR_PREFIX));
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

function formatReadingProgressLine(book: PortfolioBook): string {
  if (book.total_chapters > 0) {
    return `${book.completed_chapters}/${book.total_chapters} ch · ${book.percent}%`;
  }
  return `${book.percent}%`;
}

function groupFinishedBooks(books: readonly PortfolioBook[]): FinishedBookGroup[] {
  const pinned: PortfolioBook[] = [];
  const byYear = new Map<number, PortfolioBook[]>();
  const undated: PortfolioBook[] = [];

  for (const book of books) {
    if (book.pinned) {
      pinned.push(book);
      continue;
    }
    const date = parseIsoDate(book.finished_at);
    if (!date) {
      undated.push(book);
      continue;
    }
    const year = date.getFullYear();
    const list = byYear.get(year);
    if (list) list.push(book);
    else byYear.set(year, [book]);
  }

  const groups: FinishedBookGroup[] = [];
  if (pinned.length > 0) {
    groups.push({
      key: "pinned",
      label: "Pinned",
      isPinnedGroup: true,
      books: pinned,
    });
  }

  const yearGroups = [...byYear.entries()]
    .sort(([yearA], [yearB]) => yearB - yearA)
    .map(([year, items]) => ({
      key: String(year),
      label: String(year),
      books: items,
    }));
  groups.push(...yearGroups);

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

function isHandleTakenError(cause: unknown): boolean {
  if (cause instanceof ApiError) {
    return cause.code === "handle_taken";
  }
  return false;
}

function isStaleVersionError(cause: unknown): boolean {
  if (cause instanceof ApiError) {
    return cause.code === "stale_version";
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
          "block h-3.5 w-3.5 rounded-full bg-surface shadow-[var(--shelf-shadow-sm)] transition-transform duration-150 reduce-motion",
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
  onStale?: () => void;
}

function EditProfileDialog({
  open,
  portfolio,
  initialFocusField = "handle",
  onClose,
  onSaved,
  onStale,
}: EditProfileDialogProps) {
  const [draftName, setDraftName] = useState(portfolio.display_name);
  const [draftPhoto, setDraftPhoto] = useState<string | null>(null);
  const [removePhoto, setRemovePhoto] = useState(false);
  const [preparingPhoto, setPreparingPhoto] = useState(false);
  const [draftHandle, setDraftHandle] = useState(portfolio.handle ?? "");
  const [draftBio, setDraftBio] = useState(portfolio.bio ?? "");
  const [draftPublic, setDraftPublic] = useState(portfolio.portfolio_public);
  const [draftShowReading, setDraftShowReading] = useState(
    portfolio.show_currently_reading ?? false,
  );
  const [draftShowStats, setDraftShowStats] = useState(portfolio.show_stats ?? true);
  const [draftShowDates, setDraftShowDates] = useState(portfolio.show_dates ?? true);
  const [handleError, setHandleError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [resetNotice, setResetNotice] = useState<string | null>(null);

  const formRef = useRef<HTMLFormElement>(null);
  const nameInputRef = useRef<HTMLInputElement>(null);
  const wasOpenRef = useRef(false);
  const nameInputId = useId();
  const photoInputRef = useRef<HTMLInputElement>(null);
  const photoRequest = useRef(0);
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
    if (!open) {
      wasOpenRef.current = false;
      photoRequest.current += 1;
      return;
    }
    if (wasOpenRef.current) return;
    wasOpenRef.current = true;
    setDraftName(portfolio.display_name);
    setDraftPhoto(null);
    setRemovePhoto(false);
    setPreparingPhoto(false);
    setDraftHandle(portfolio.handle ?? "");
    setDraftBio(portfolio.bio ?? "");
    setDraftPublic(portfolio.portfolio_public);
    setDraftShowReading(portfolio.show_currently_reading ?? false);
    setDraftShowStats(portfolio.show_stats ?? true);
    setDraftShowDates(portfolio.show_dates ?? true);
    setHandleError(null);
    setFormError(null);
    setResetNotice(null);
    setSaving(false);
    setResetting(false);
    savingRef.current = false;
    const frame = requestAnimationFrame(() => {
      if (initialFocusField === "bio") bioInputRef.current?.focus();
      else nameInputRef.current?.focus();
    });
    return () => {
      cancelAnimationFrame(frame);
    };
  }, [open, initialFocusField, portfolio]);

  useEffect(() => {
    if (!open) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    function handleKeyDown(event: globalThis.KeyboardEvent) {
      if (event.key === "Escape" && !savingRef.current) {
        event.preventDefault();
        event.stopPropagation();
        onClose();
        return;
      }
      if (event.key === "Tab" && formRef.current) {
        const focusable = Array.from(
          formRef.current.querySelectorAll<HTMLElement>(
            'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
          ),
        ).filter(
          (el) =>
            !el.classList.contains("hidden") &&
            getComputedStyle(el).display !== "none" &&
            !el.hidden,
        );
        if (focusable.length === 0) return;
        const first = focusable[0]!;
        const last = focusable[focusable.length - 1]!;
        const active = document.activeElement;
        if (!formRef.current.contains(active)) {
          event.preventDefault();
          (event.shiftKey ? last : first).focus();
        } else if (event.shiftKey && active === first) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && active === last) {
          event.preventDefault();
          first.focus();
        }
      }
    }

    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("keydown", handleKeyDown);
      document.body.style.overflow = previousOverflow;
    };
  }, [open, onClose]);

  if (!open) return null;

  const hasCustomPhoto = isCustomAvatarUrl(portfolio.avatar_url);
  const canResetToGoogle = Boolean(portfolio.custom_display_name || hasCustomPhoto);
  const previewAvatarUrl = draftPhoto ?? (removePhoto ? null : portfolio.avatar_url);

  const normalizedHandle = draftHandle.trim().toLowerCase();
  const bioCount = Array.from(draftBio).length;
  const bioTooLong = bioCount > MAX_BIO_LENGTH;
  const showNormalizedPreview =
    normalizedHandle.length > 0 && draftHandle !== normalizedHandle;

  async function preparePhoto(file: File) {
    const request = ++photoRequest.current;
    setPreparingPhoto(true);
    setFormError(null);
    setResetNotice(null);
    try {
      const { blob } = await resizeCover(file, {
        preferredMime: "image/jpeg",
        maxDimension: 384,
        maxOutputBytes: 96_000,
      });
      const preview = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(new Error("Could not read the selected photo."));
        reader.readAsDataURL(blob);
      });
      if (request === photoRequest.current) {
        setDraftPhoto(preview);
        setRemovePhoto(false);
      }
    } catch (cause) {
      if (request === photoRequest.current) {
        setFormError(cause instanceof Error ? cause.message : "Could not prepare the photo.");
      }
    } finally {
      if (request === photoRequest.current) setPreparingPhoto(false);
    }
  }

  async function handleResetToGoogle() {
    if (savingRef.current || preparingPhoto) return;
    setFormError(null);
    setHandleError(null);
    setResetNotice(null);

    const body: UpdatePortfolio = {
      ...(portfolio.version ? { version: portfolio.version } : {}),
      display_name: null,
      ...(hasCustomPhoto ? { avatar_jpeg: null } : {}),
    };

    savingRef.current = true;
    setResetting(true);
    const req = withRequestTimeout();
    try {
      const { data } = await api.PATCH("/me/portfolio", { body, signal: req.signal });
      if (!data) {
        throw new Error("Could not reset your profile.");
      }
      let nextPortfolio = data;
      let syncedFromGoogle = false;
      try {
        const syncResult = await api.POST("/me/sync", { signal: req.signal });
        if (syncResult.data) {
          syncedFromGoogle = true;
          const refreshed = await api.GET("/me/portfolio", { signal: req.signal });
          if (refreshed.data) {
            nextPortfolio = refreshed.data;
          } else {
            nextPortfolio = {
              ...data,
              display_name: syncResult.data.display_name,
              avatar_url: syncResult.data.avatar_url,
            };
          }
        }
      } catch {
        // Best-effort sync; Google details will refresh on next sign-in.
      }
      setDraftName(nextPortfolio.display_name);
      setDraftPhoto(null);
      setRemovePhoto(false);
      onSaved(nextPortfolio);
      setResetNotice(
        syncedFromGoogle
          ? "Profile reset to your Google account."
          : "Custom profile cleared. Your Google name and photo will restore on next sign-in.",
      );
    } catch (cause: unknown) {
      if (isStaleVersionError(cause)) {
        setFormError("Your profile changed in another tab. Refreshing latest data…");
        onStale?.();
      } else if (cause instanceof ApiError) {
        setFormError(cause.message);
      } else if (cause instanceof Error && cause.message) {
        setFormError(cause.message);
      } else {
        setFormError("Could not reset your profile. Please try again.");
      }
    } finally {
      req.cleanup();
      savingRef.current = false;
      setResetting(false);
    }
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (savingRef.current || preparingPhoto) return;

    setHandleError(null);
    setFormError(null);
    setResetNotice(null);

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

    const name = draftName.trim();
    if (!name || Array.from(name).length > 120) {
      setFormError("Enter a display name between 1 and 120 characters.");
      document.getElementById(nameInputId)?.focus();
      return;
    }

    const privacyChanged =
      (portfolio.show_currently_reading !== undefined &&
        draftShowReading !== portfolio.show_currently_reading) ||
      (portfolio.show_stats !== undefined && draftShowStats !== portfolio.show_stats) ||
      (portfolio.show_dates !== undefined && draftShowDates !== portfolio.show_dates);

    const body: UpdatePortfolio = {
      ...(portfolio.version ? { version: portfolio.version } : {}),
      ...(name !== portfolio.display_name ? { display_name: name } : {}),
      ...(draftPhoto
        ? { avatar_jpeg: draftPhoto.slice(draftPhoto.indexOf(",") + 1) }
        : removePhoto
          ? { avatar_jpeg: null }
          : {}),
      handle: normalizedHandle.length > 0 ? normalizedHandle : null,
      bio: trimmedBio.length > 0 ? trimmedBio : null,
      portfolio_public: draftPublic,
      ...(privacyChanged
        ? {
            show_currently_reading: draftShowReading,
            show_stats: draftShowStats,
            show_dates: draftShowDates,
          }
        : {}),
    };

    savingRef.current = true;
    setSaving(true);
    const req = withRequestTimeout();
    try {
      const { data } = await api.PATCH("/me/portfolio", { body, signal: req.signal });
      if (!data) {
        throw new Error("Could not save your reading profile.");
      }
      onSaved(data);
      onClose();
    } catch (cause: unknown) {
      if (isHandleTakenError(cause)) {
        setHandleError("That portfolio handle is already taken.");
        handleInputRef.current?.focus();
      } else if (isStaleVersionError(cause)) {
        setFormError("Your profile changed in another tab. Refreshing latest data…");
        onStale?.();
      } else if (cause instanceof DOMException && cause.name === "TimeoutError") {
        setFormError("Saving timed out. Please try again.");
      } else if (cause instanceof ApiError) {
        setFormError(cause.message);
      } else if (cause instanceof Error && cause.message) {
        setFormError(cause.message);
      } else {
        setFormError("Could not save your reading profile. Please try again.");
      }
    } finally {
      req.cleanup();
      savingRef.current = false;
      setSaving(false);
    }
  }

  const busy = saving || resetting;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      aria-describedby={descId}
      className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--shelf-overlay-scrim)] p-4 backdrop-blur-[3px]"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !savingRef.current) {
          onClose();
        }
      }}
    >
      <form
        ref={formRef}
        noValidate
        onSubmit={(event) => void handleSubmit(event)}
        className="max-h-[calc(100dvh-2rem)] w-full max-w-lg overflow-y-auto rounded-2xl border border-line bg-surface text-ink shadow-[var(--shelf-shadow-dialog)] ring-1 ring-ink/5"
      >
        <div className="flex items-start justify-between gap-4 border-b border-line/80 bg-canvas/70 px-6 py-5">
          <div className="min-w-0">
            <p className="text-[10px] font-semibold tracking-[0.16em] text-gold-text uppercase">
              Ex Libris Settings
            </p>
            <h2
              id={titleId}
              className="mt-1 font-serif text-2xl leading-tight tracking-[-0.02em] text-ink"
            >
              Edit reading profile
            </h2>
            <p id={descId} className="mt-1 text-xs leading-relaxed text-muted">
              Update how you appear on Shelf and what you share on your portfolio.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            aria-label="Close"
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-muted transition-colors hover:bg-ink/8 hover:text-ink disabled:opacity-50 sm:h-9 sm:w-9"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <div className="space-y-5 px-6 py-5">
          {formError ? <ErrorBanner message={formError} /> : null}
          {resetNotice ? (
            <p
              role="status"
              className="rounded-lg border border-accent/25 bg-accent/10 px-3 py-2 text-xs font-medium text-accent"
            >
              {resetNotice}
            </p>
          ) : null}

          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-2.5">
              <Avatar name={draftName || portfolio.display_name} avatarUrl={previewAvatarUrl} size="lg" />
              <input
                ref={photoInputRef}
                type="file"
                accept="image/jpeg,image/png,image/webp"
                aria-label="Profile picture"
                className="hidden"
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  event.target.value = "";
                  if (file) void preparePhoto(file);
                }}
              />
              <Button size="sm" disabled={busy || preparingPhoto} onClick={() => photoInputRef.current?.click()}>
                {preparingPhoto ? "Preparing photo…" : "Change photo"}
              </Button>
              {draftPhoto ? (
                <Button size="sm" variant="ghost" disabled={busy || preparingPhoto} onClick={() => setDraftPhoto(null)}>
                  Undo photo change
                </Button>
              ) : removePhoto ? (
                <Button size="sm" variant="ghost" disabled={busy || preparingPhoto} onClick={() => setRemovePhoto(false)}>
                  Undo photo removal
                </Button>
              ) : hasCustomPhoto ? (
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={busy || preparingPhoto}
                  onClick={() => setRemovePhoto(true)}
                  className="text-danger-text hover:text-danger"
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Remove custom photo</span>
                </Button>
              ) : null}
            </div>
            <div>
              <label htmlFor={nameInputId} className="block text-sm font-medium text-ink">Display name</label>
              <input
                ref={nameInputRef}
                id={nameInputId}
                value={draftName}
                onChange={(event) => { setDraftName(event.target.value); setFormError(null); }}
                readOnly={busy}
                maxLength={120}
                autoComplete="name"
                dir="auto"
                className="mt-1 min-h-11 w-full rounded-lg border border-line bg-canvas/55 px-3 text-base text-ink"
              />
            </div>
            {canResetToGoogle ? (
              <div className="flex items-center justify-between gap-2 pt-0.5">
                <p className="text-xs text-muted">
                  Using custom profile details instead of your Google account.
                </p>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={busy || preparingPhoto}
                  onClick={() => void handleResetToGoogle()}
                  className="shrink-0 text-xs text-muted hover:text-ink"
                >
                  <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{resetting ? "Resetting…" : "Reset to Google profile"}</span>
                </Button>
              </div>
            ) : null}
          </div>

          <div className="space-y-1.5">
            <label htmlFor={handleInputId} className="block text-sm font-medium text-ink">
              Portfolio handle
            </label>
            <div
              className={cx(
                "flex min-h-11 items-center overflow-hidden rounded-lg border bg-canvas/55 transition-colors focus-within:bg-surface focus-within:ring-2",
                handleError
                  ? "border-danger focus-within:border-danger focus-within:ring-danger/20"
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
                readOnly={busy}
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
              <p id={handleErrorId} role="alert" className="text-xs font-medium text-danger-text">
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
                  bioTooLong ? "text-danger-text" : "text-muted",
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
              readOnly={busy}
              maxLength={MAX_BIO_LENGTH}
              dir="auto"
              placeholder="History, literary fiction, and late-night sci-fi..."
              className="w-full resize-none rounded-lg border border-line bg-canvas/55 px-3.5 py-2.5 text-sm leading-relaxed text-ink placeholder:text-muted/65 transition-colors focus:border-accent focus:bg-surface focus:outline-none focus-visible:ring-2 focus-visible:ring-accent/20"
            />
          </div>

          <div className="space-y-3 border-t border-line/80 pt-4">
            <div className="flex items-center justify-between gap-4">
              <div className="min-w-0">
                <p className="text-sm font-medium text-ink">Public portfolio</p>
                <p className="mt-0.5 text-xs leading-relaxed text-muted">
                  Anyone with your link can view your finished library.
                </p>
              </div>
              <PortfolioSwitch
                checked={draftPublic}
                disabled={busy}
                ariaLabel="Public portfolio"
                onToggle={() => setDraftPublic((current) => !current)}
              />
            </div>

            <div className="flex items-center justify-between gap-4">
              <div className="min-w-0">
                <p className="text-sm font-medium text-ink">Show currently reading publicly</p>
                <p className="mt-0.5 text-xs leading-relaxed text-muted">
                  Display books you are actively reading on your public page.
                </p>
              </div>
              <PortfolioSwitch
                checked={draftShowReading}
                disabled={busy}
                ariaLabel="Show currently reading publicly"
                onToggle={() => setDraftShowReading((current) => !current)}
              />
            </div>

            <div className="flex items-center justify-between gap-4">
              <div className="min-w-0">
                <p className="text-sm font-medium text-ink">Show reading stats publicly</p>
                <p className="mt-0.5 text-xs leading-relaxed text-muted">
                  Share totals for finished books, pages, and chapters.
                </p>
              </div>
              <PortfolioSwitch
                checked={draftShowStats}
                disabled={busy}
                ariaLabel="Show reading stats publicly"
                onToggle={() => setDraftShowStats((current) => !current)}
              />
            </div>

            <div className="flex items-center justify-between gap-4">
              <div className="min-w-0">
                <p className="text-sm font-medium text-ink">Show completion dates publicly</p>
                <p className="mt-0.5 text-xs leading-relaxed text-muted">
                  Display months, years, and recent reading timestamps.
                </p>
              </div>
              <PortfolioSwitch
                checked={draftShowDates}
                disabled={busy}
                ariaLabel="Show completion dates publicly"
                onToggle={() => setDraftShowDates((current) => !current)}
              />
            </div>
          </div>
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-line/70 bg-canvas/40 px-6 py-3.5">
          <Button
            variant="ghost"
            size="sm"
            onClick={onClose}
            disabled={busy}
            className="text-muted hover:text-ink"
          >
            Cancel
          </Button>
          <Button
            type="submit"
            variant="primary"
            size="sm"
            disabled={busy || bioTooLong || preparingPhoto}
            className="px-4"
          >
            {saving ? "Saving…" : "Save changes"}
          </Button>
        </div>
      </form>
    </div>
  );
}

interface BookDetailPanelProps {
  book: PortfolioBook;
  mode: "self" | "public";
  spaceName?: string | null;
  spaceHidden?: boolean;
  mutating?: boolean;
  canPinMore?: boolean;
  onOpenBook?: (spaceId: string, bookId: string) => void;
  onOpenSpace?: (spaceId: string) => void;
  onTogglePin?: (bookId: string, nextPinned: boolean) => void;
  onToggleHideBook?: (bookId: string, nextHidden: boolean) => void;
  readingRuns?: ReadingRun[];
  onReadingRunsChange?: (updater: (prev: ReadingRun[]) => ReadingRun[]) => void;
  onClose: () => void;
}

function SelectedBookPanel({
  book,
  mode,
  spaceName,
  spaceHidden = false,
  mutating = false,
  canPinMore = true,
  onOpenBook,
  onOpenSpace,
  onTogglePin,
  onToggleHideBook,
  readingRuns = [],
  onReadingRunsChange,
  onClose,
}: BookDetailPanelProps) {
  const canJumpToSpace =
    mode === "self" && Boolean(book.space_id && (onOpenBook || onOpenSpace));
  const finishedMonthYear = formatMonthYear(book.finished_at);
  const [spoilerRevealed, setSpoilerRevealed] = useState(false);

  useEffect(() => {
    setSpoilerRevealed(false);
  }, [book.book_id]);

  return (
    <aside
      aria-label={`Selected finished volume: ${book.title}`}
      className="flex flex-wrap items-start justify-between gap-4 rounded-xl border border-line bg-surface px-5 py-4 shadow-[var(--shelf-shadow-sm)]"
    >
      <div className="flex min-w-0 flex-1 items-start gap-4">
        <BookCover
          id={book.book_id}
          title={book.title}
          cover={toCover(book)}
          size="sm"
          className="h-16 w-11 shrink-0"
        />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-[10px] font-semibold tracking-[0.16em] text-gold-text uppercase">
              Ex Libris · Finished Volume
            </p>
            {book.pinned ? (
              <span className="inline-flex items-center gap-1 rounded border border-[var(--shelf-gold-border)] bg-[var(--shelf-gold-soft)] px-1.5 py-0.5 text-[10px] font-medium text-gold-text">
                <Pin className="h-2.5 w-2.5" aria-hidden="true" />
                Pinned
              </span>
            ) : null}
            {mode === "self" && (book.hidden || spaceHidden) ? (
              <span className="inline-flex items-center gap-1 rounded border border-line bg-canvas px-1.5 py-0.5 text-[10px] font-medium text-muted">
                <EyeOff className="h-2.5 w-2.5" aria-hidden="true" />
                {spaceHidden ? "Space hidden" : "Hidden publicly"}
              </span>
            ) : null}
          </div>
          <h3
            dir="auto"
            className="mt-0.5 font-serif text-xl leading-snug tracking-[-0.02em] text-ink wrap-anywhere"
          >
            {book.title}
          </h3>
          <p dir="auto" className="text-xs text-muted wrap-anywhere">
            {book.author}
          </p>
          <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted tabular-nums">
            {book.edition_label ? <span>{book.edition_label}</span> : null}
            {typeof book.pages === "number" && book.pages > 0 ? (
              <span>{book.pages.toLocaleString()} pages</span>
            ) : null}
            {book.total_chapters > 0 ? (
              <span>
                {book.completed_chapters}/{book.total_chapters} chapters
              </span>
            ) : null}
            {finishedMonthYear ? (
              <span className="inline-flex items-center gap-1 font-medium text-accent">
                <Check className="h-3 w-3" aria-hidden="true" />
                Finished {finishedMonthYear}
              </span>
            ) : null}
            {mode === "self" && spaceName ? (
              <span className="text-muted/80">Space: {spaceName}</span>
            ) : null}
            {typeof book.my_rating === "number" ? (
              <StarRatingDisplay rating={book.my_rating} size="sm" />
            ) : null}
          </div>

          {book.my_review ? (
            book.my_review_spoilers && !spoilerRevealed ? (
              <div className="mt-2.5 flex items-center justify-between gap-2 rounded-lg border border-[var(--shelf-warning-border)] bg-[var(--shelf-warning-soft)] px-3 py-1.5 text-xs text-warning-text">
                <span>Review contains spoilers</span>
                <button
                  type="button"
                  onClick={() => setSpoilerRevealed(true)}
                  className="font-semibold hover:underline"
                >
                  Show spoiler
                </button>
              </div>
            ) : (
              <div className="mt-2.5 space-y-1">
                <p dir="auto" className="text-xs leading-relaxed whitespace-pre-line text-ink/85 wrap-anywhere">
                  {book.my_review}
                </p>
                {book.my_review_spoilers ? (
                  <button
                    type="button"
                    onClick={() => setSpoilerRevealed(false)}
                    className="text-[11px] font-medium text-warning-text hover:underline"
                  >
                    Hide spoiler
                  </button>
                ) : null}
              </div>
            )
          ) : null}

          {mode === "self" ? (
            <div className="mt-3 flex flex-wrap items-center gap-2">
              {canJumpToSpace && book.space_id ? (
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => {
                    if (onOpenBook) onOpenBook(book.space_id!, book.book_id);
                    else if (onOpenSpace) onOpenSpace(book.space_id!);
                  }}
                  className="min-h-8 px-2.5 text-xs"
                >
                  <ExternalLink className="h-3 w-3" aria-hidden="true" />
                  <span>Open in space</span>
                </Button>
              ) : null}
              {onTogglePin ? (
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={mutating || (!book.pinned && !canPinMore)}
                  onClick={() => onTogglePin(book.book_id, !book.pinned)}
                  className="min-h-8 px-2.5 text-xs text-muted hover:text-ink"
                >
                  {book.pinned ? (
                    <>
                      <PinOff className="h-3 w-3" aria-hidden="true" />
                      <span>Unpin</span>
                    </>
                  ) : (
                    <>
                      <Pin className="h-3 w-3" aria-hidden="true" />
                      <span>Pin to top</span>
                    </>
                  )}
                </Button>
              ) : null}
              {onToggleHideBook ? (
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={mutating}
                  onClick={() => onToggleHideBook(book.book_id, !book.hidden)}
                  className="min-h-8 px-2.5 text-xs text-muted hover:text-ink"
                >
                  {book.hidden ? (
                    <>
                      <Eye className="h-3 w-3" aria-hidden="true" />
                      <span>Show publicly</span>
                    </>
                  ) : (
                    <>
                      <EyeOff className="h-3 w-3" aria-hidden="true" />
                      <span>Hide publicly</span>
                    </>
                  )}
                </Button>
              ) : null}
            </div>
          ) : null}

          {mode === "self" && book.space_id && onReadingRunsChange ? (
            <BookReadingRunsSection
              spaceId={book.space_id}
              bookId={book.book_id}
              runs={readingRuns}
              onRunsChange={onReadingRunsChange}
            />
          ) : null}
        </div>
      </div>
      <button
        type="button"
        aria-label="Close volume details"
        onClick={onClose}
        className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-muted transition-colors hover:bg-ink/6 hover:text-ink"
      >
        <X className="h-4 w-4" aria-hidden="true" />
      </button>
    </aside>
  );
}

export function PortfolioPage({
  mode,
  handle,
  isAuthenticated = false,
  onBack,
  onOpenPublicPortfolio,
  onStartOwnShelf,
  onIdentitySaved,
  accountInfo,
  onSignOut,
  onAccountDeleted,
  onOpenSpace,
  onOpenBook,
}: PortfolioPageProps) {
  const [portfolio, setPortfolio] = useState<Portfolio | null>(null);
  const [goalsSummary, setGoalsSummary] = useState<GoalsSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notFound, setNotFound] = useState(false);
  const [attempt, setAttempt] = useState(0);

  const [view, setView] = useState<LibraryView>("shelf");
  const [selectedBookId, setSelectedBookId] = useState<string | null>(null);

  const [isMutating, setIsMutating] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [csvDownloaded, setCsvDownloaded] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const [editFocusField, setEditFocusField] = useState<"handle" | "bio">("handle");
  const [privacyOpen, setPrivacyOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);

  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const csvTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const editTriggerRef = useRef<HTMLElement | null>(null);
  const settingsTriggerRef = useRef<HTMLButtonElement | null>(null);

  const trimmedPublicHandle = handle?.trim().toLowerCase() ?? "";

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      if (csvTimerRef.current) clearTimeout(csvTimerRef.current);
    };
  }, []);

  useEffect(() => {
    setPortfolio(null);
    setError(null);
    setNotFound(false);
    setActionError(null);
    setSelectedBookId(null);

    if (mode === "public" && !trimmedPublicHandle) {
      setLoading(false);
      setNotFound(true);
      return;
    }

    const controller = new AbortController();
    setLoading(true);

    async function load() {
      const req = withRequestTimeout(controller.signal);
      try {
        if (mode === "self") {
          const { data } = await api.GET("/me/portfolio", { signal: req.signal });
          if (controller.signal.aborted) return;
          if (!data) {
            throw new Error("Could not load your reading portfolio.");
          }
          setPortfolio(data);
          void api
            .GET("/me/reading-goals", { signal: req.signal })
            .then(({ data: g, response }) => {
              if (
                !controller.signal.aborted &&
                response.status === 200 &&
                g &&
                Array.isArray(g.monthly_counts) &&
                Array.isArray(g.runs)
              ) {
                setGoalsSummary(g);
              }
            })
            .catch(() => {
              // Quiet fallback when offline or unmocked.
            });
        } else {
          const response = await fetch(
            `/api/v1/portfolios/${encodeURIComponent(trimmedPublicHandle)}`,
            {
              headers: { Accept: "application/json" },
              signal: req.signal,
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
          void api
            .GET("/me/reading-goals", { signal: req.signal })
            .then(({ data: g, response }) => {
              if (
                !controller.signal.aborted &&
                response.status === 200 &&
                g &&
                Array.isArray(g.monthly_counts) &&
                Array.isArray(g.runs)
              ) {
                setGoalsSummary(g);
              }
            })
            .catch(() => {
              // Quiet fallback when offline or unmocked.
            });
        }
      } catch (cause: unknown) {
        if (controller.signal.aborted) return;
        if (cause instanceof DOMException && cause.name === "AbortError") return;
        if (cause instanceof DOMException && cause.name === "TimeoutError") {
          setError("Loading this reading portfolio timed out. Please try again.");
        } else if (cause instanceof ApiError) {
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
        req.cleanup();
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

  const patchPortfolio = useCallback(
    async (patch: UpdatePortfolio, errorFallback: string) => {
      if (mode !== "self" || isMutating) return;
      setIsMutating(true);
      setActionError(null);
      const req = withRequestTimeout();
      try {
        const body: UpdatePortfolio = {
          ...(portfolio?.version ? { version: portfolio.version } : {}),
          ...patch,
        };
        const { data } = await api.PATCH("/me/portfolio", {
          body,
          signal: req.signal,
        });
        if (!data) {
          throw new Error(errorFallback);
        }
        setPortfolio(data);
      } catch (cause: unknown) {
        if (isStaleVersionError(cause)) {
          setActionError("Your portfolio changed in another tab. Refreshing latest data…");
          setAttempt((current) => current + 1);
        } else if (cause instanceof DOMException && cause.name === "TimeoutError") {
          setActionError("Saving timed out. Please try again.");
        } else if (cause instanceof ApiError) {
          setActionError(cause.message);
        } else if (cause instanceof Error && cause.message) {
          setActionError(cause.message);
        } else {
          setActionError(errorFallback);
        }
      } finally {
        req.cleanup();
        setIsMutating(false);
      }
    },
    [mode, isMutating, portfolio?.version],
  );

  const handleTogglePublic = useCallback(
    (nextPublic: boolean) => {
      void patchPortfolio(
        { portfolio_public: nextPublic },
        "Could not update portfolio visibility. Please try again.",
      );
    },
    [patchPortfolio],
  );

  const handleToggleShowCurrentlyReading = useCallback(
    (nextValue: boolean) => {
      void patchPortfolio(
        { show_currently_reading: nextValue },
        "Could not update currently reading visibility. Please try again.",
      );
    },
    [patchPortfolio],
  );

  const handleToggleShowStats = useCallback(
    (nextValue: boolean) => {
      void patchPortfolio(
        { show_stats: nextValue },
        "Could not update reading stats visibility. Please try again.",
      );
    },
    [patchPortfolio],
  );

  const handleToggleShowDates = useCallback(
    (nextValue: boolean) => {
      void patchPortfolio(
        { show_dates: nextValue },
        "Could not update completion date visibility. Please try again.",
      );
    },
    [patchPortfolio],
  );

  const handleToggleHideSpace = useCallback(
    (spaceId: string, nextHidden: boolean) => {
      const current = new Set(portfolio?.hidden_space_ids ?? []);
      if (nextHidden) current.add(spaceId);
      else current.delete(spaceId);
      void patchPortfolio(
        { hidden_space_ids: [...current] },
        "Could not update space visibility. Please try again.",
      );
    },
    [patchPortfolio, portfolio?.hidden_space_ids],
  );

  const handleToggleHideBook = useCallback(
    (bookId: string, nextHidden: boolean) => {
      const current = new Set(portfolio?.hidden_book_ids ?? []);
      if (nextHidden) current.add(bookId);
      else current.delete(bookId);
      void patchPortfolio(
        { hidden_book_ids: [...current] },
        "Could not update book visibility. Please try again.",
      );
    },
    [patchPortfolio, portfolio?.hidden_book_ids],
  );

  const handleTogglePinBook = useCallback(
    (bookId: string, nextPinned: boolean) => {
      const current = (portfolio?.pinned_book_ids ?? []).filter((id) => id !== bookId);
      const next = nextPinned ? [bookId, ...current].slice(0, MAX_PINNED_BOOKS) : current;
      void patchPortfolio(
        { pinned_book_ids: next },
        "Could not update pinned books. Please try again.",
      );
    },
    [patchPortfolio, portfolio?.pinned_book_ids],
  );

  const handleCopyLink = useCallback(async () => {
    if (!portfolio?.handle) return;
    const url = buildShareUrl(portfolio.handle);
    const ok = await copyTextToClipboard(url);
    if (!ok) {
      setActionError(`Could not copy the link automatically. Copy it here: ${url}`);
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
  const handleDownloadCsv = useCallback(() => {
    if (mode !== "self" || !portfolio || portfolio.finished_books.length === 0) return;
    try {
      downloadReadingHistoryCsv(portfolio.finished_books);
      setActionError(null);
      setCsvDownloaded(true);
      if (csvTimerRef.current) clearTimeout(csvTimerRef.current);
      csvTimerRef.current = setTimeout(() => setCsvDownloaded(false), COPY_RESET_MS);
    } catch {
      setActionError("Could not download your reading history CSV. Please try again.");
    }
  }, [mode, portfolio]);
  const currentlyReading = portfolio?.currently_reading ?? [];
  const spaces: PortfolioSpace[] = portfolio?.spaces ?? [];
  const hiddenSpaceIdSet = useMemo(
    () => new Set(portfolio?.hidden_space_ids ?? []),
    [portfolio?.hidden_space_ids],
  );
  const spaceById = useMemo(
    () => new Map(spaces.map((item) => [item.space_id, item])),
    [spaces],
  );

  const bookGroups = useMemo(() => groupFinishedBooks(finishedBooks), [finishedBooks]);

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

  const selectedBook = useMemo(
    () =>
      selectedBookId
        ? finishedBooks.find((book) => book.book_id === selectedBookId) ?? null
        : null,
    [finishedBooks, selectedBookId],
  );

  const showStatsLedger = mode === "self" || portfolio?.show_stats !== false;
  const showCurrentlyReadingSection =
    currentlyReading.length > 0 &&
    (mode === "self" || portfolio?.show_currently_reading !== false);
  const pinnedCount = portfolio?.pinned_book_ids?.length ?? 0;
  const hiddenBookCount = portfolio?.hidden_book_ids?.length ?? 0;
  const hiddenSpaceCount = portfolio?.hidden_space_ids?.length ?? 0;
  const privacyBadgeCount = hiddenBookCount + hiddenSpaceCount;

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

            <div className="flex shrink-0 items-center gap-2">
              <ThemeSwitcher />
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
          </div>
        </header>
      ) : null}

      <main className="mx-auto w-full max-w-[1760px] px-5 pt-5 pb-16 sm:px-8 sm:pt-7 xl:px-12">
        {mode === "self" ? (
          <div className="mb-6 space-y-4 border-b border-line/70 pb-4 sm:mb-8 sm:pb-5">
            <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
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
                      disabled={isMutating}
                      ariaLabel="Public link"
                      onToggle={() => handleTogglePublic(!portfolio.portfolio_public)}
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
                        disabled={isMutating}
                        onClick={() => handleTogglePublic(true)}
                        className="min-h-9 shrink-0 px-3 text-xs"
                      >
                        {isMutating ? "Publishing…" : "Publish & share"}
                      </Button>
                    </>
                  )}

                  <Button
                    variant={privacyOpen ? "primary" : "secondary"}
                    size="sm"
                    aria-expanded={privacyOpen}
                    onClick={() => setPrivacyOpen((open) => !open)}
                    className="min-h-9 shrink-0 px-3 text-xs"
                  >
                    <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Privacy</span>
                    {privacyBadgeCount > 0 ? (
                      <span className="ml-0.5 rounded-full bg-ink/10 px-1.5 text-[10px] tabular-nums">
                        {privacyBadgeCount}
                      </span>
                    ) : null}
                  </Button>

                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={finishedBooks.length === 0}
                    title={
                      finishedBooks.length === 0
                        ? "No finished books to export yet"
                        : "Download your finished books as CSV"
                    }
                    onClick={handleDownloadCsv}
                    className="min-h-9 shrink-0 px-3 text-xs"
                  >
                    <Download className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Download CSV</span>
                  </Button>

                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={(event) => openEditDialog(event.currentTarget)}
                    className="min-h-9 shrink-0 px-3 text-xs"
                  >
                    <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Edit profile</span>
                  </Button>

                  <Button
                    ref={settingsTriggerRef}
                    variant="ghost"
                    size="sm"
                    onClick={() => setSettingsOpen(true)}
                    className="min-h-9 shrink-0 px-2.5 text-xs text-muted hover:text-ink"
                  >
                    <Settings className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Account settings</span>
                  </Button>
                </div>
              ) : null}
            </div>

            {privacyOpen && portfolio ? (
              <section
                aria-label="Portfolio privacy and curation controls"
                className="grid gap-5 rounded-xl border border-line bg-surface/85 p-4 sm:p-5 lg:grid-cols-2"
              >
                <div className="space-y-3">
                  <p className="text-[11px] font-semibold tracking-[0.14em] text-gold-text uppercase">
                    Public Sections
                  </p>
                  <div className="space-y-2.5">
                    <div className="flex items-center justify-between gap-4">
                      <div className="min-w-0">
                        <p className="text-sm font-medium text-ink">Currently reading</p>
                        <p className="text-xs text-muted">
                          Show active books on your public portfolio.
                        </p>
                      </div>
                      <PortfolioSwitch
                        checked={portfolio.show_currently_reading ?? false}
                        disabled={isMutating}
                        ariaLabel="Show currently reading publicly"
                        onToggle={() =>
                          handleToggleShowCurrentlyReading(!(portfolio.show_currently_reading ?? false))
                        }
                      />
                    </div>
                    <div className="flex items-center justify-between gap-4">
                      <div className="min-w-0">
                        <p className="text-sm font-medium text-ink">Reading stats</p>
                        <p className="text-xs text-muted">
                          Show books finished, pages, and chapters read.
                        </p>
                      </div>
                      <PortfolioSwitch
                        checked={portfolio.show_stats ?? true}
                        disabled={isMutating}
                        ariaLabel="Show reading stats publicly"
                        onToggle={() =>
                          handleToggleShowStats(!(portfolio.show_stats ?? true))
                        }
                      />
                    </div>
                    <div className="flex items-center justify-between gap-4">
                      <div className="min-w-0">
                        <p className="text-sm font-medium text-ink">Completion dates</p>
                        <p className="text-xs text-muted">
                          Show finished months, years, and last-read dates.
                        </p>
                      </div>
                      <PortfolioSwitch
                        checked={portfolio.show_dates ?? true}
                        disabled={isMutating}
                        ariaLabel="Show completion dates publicly"
                        onToggle={() =>
                          handleToggleShowDates(!(portfolio.show_dates ?? true))
                        }
                      />
                    </div>
                  </div>
                </div>

                <div className="space-y-3 border-t border-line/75 pt-4 lg:border-t-0 lg:border-l lg:pt-0 lg:pl-5">
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-[11px] font-semibold tracking-[0.14em] text-gold-text uppercase">
                      Spaces on Public Portfolio
                    </p>
                    {hiddenBookCount > 0 ? (
                      <span className="text-xs text-muted tabular-nums">
                        {hiddenBookCount} {hiddenBookCount === 1 ? "book" : "books"} hidden
                      </span>
                    ) : null}
                  </div>
                  {spaces.length === 0 ? (
                    <p className="text-xs text-muted">
                      Join or create a space to manage per-space portfolio visibility.
                    </p>
                  ) : (
                    <ul className="space-y-2">
                      {spaces.map((space) => {
                        const isVisible = !hiddenSpaceIdSet.has(space.space_id);
                        return (
                          <li
                            key={space.space_id}
                            className="flex items-center justify-between gap-3 rounded-lg border border-line/70 bg-canvas/55 px-3 py-2"
                          >
                            <span dir="auto" className="min-w-0 truncate text-sm font-medium text-ink">
                              {space.name}
                            </span>
                            <PortfolioSwitch
                              checked={isVisible}
                              disabled={isMutating}
                              ariaLabel={`Include ${space.name} on public portfolio`}
                              onToggle={() => handleToggleHideSpace(space.space_id, isVisible)}
                            />
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </div>
              </section>
            ) : null}
          </div>
        ) : null}

        <span className="sr-only" role="status" aria-live="polite">
          {copied
            ? "Portfolio link copied to clipboard."
            : csvDownloaded
              ? "Reading history CSV downloaded."
              : ""}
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
              className="mb-5 flex h-12 w-12 items-center justify-center rounded-lg border border-[var(--shelf-gold-border)] bg-[var(--shelf-plinth)] text-gold"
            >
              <BookOpen className="h-5 w-5" strokeWidth={1.6} />
            </div>
            <p className="text-[11px] font-semibold tracking-[0.18em] text-gold-text uppercase">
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
                  className="mt-1 h-16 w-16 bg-[var(--shelf-avatar-self-bg)] text-lg text-[var(--shelf-avatar-self-text)] ring-1 ring-[var(--shelf-gold-border)] ring-offset-2 ring-offset-canvas sm:h-20 sm:w-20 sm:text-xl"
                />
                <div className="min-w-0 flex-1">
                  <p className="text-[11px] font-semibold tracking-[0.18em] text-gold-text uppercase">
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
                          className="inline-flex items-center gap-1.5 border border-[var(--shelf-gold-border)] bg-[var(--shelf-gold-soft)] px-2.5 py-0.5 text-[11px] font-medium tracking-[0.06em] text-gold-text uppercase"
                        >
                          <span aria-hidden="true" className="text-[9px] text-gold">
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
              {showStatsLedger ? (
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
                </div>
              ) : null}
            </section>

            {mode === "self" && goalsSummary ? (
              <div className="pt-8">
                <ReadingGoalsCard
                  summary={goalsSummary}
                  onSummaryChange={setGoalsSummary}
                />
              </div>
            ) : null}

            {/* Currently Reading Shelf */}
            {showCurrentlyReadingSection ? (
              <section
                aria-labelledby="currently-reading-heading"
                className="border-b border-line/75 py-8 sm:py-10"
              >
                <div className="flex flex-wrap items-center justify-between gap-4 pb-5 sm:pb-6">
                  <div className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1">
                    <h2
                      id="currently-reading-heading"
                      className="font-serif text-[clamp(1.35rem,2.1vw,1.85rem)] leading-tight tracking-[-0.025em] text-ink"
                    >
                      Currently Reading
                    </h2>
                    <span className="text-xs font-medium tracking-[0.08em] text-muted uppercase tabular-nums">
                      {portfolio.stats.currently_reading > currentlyReading.length
                        ? `${currentlyReading.length} of ${portfolio.stats.currently_reading}`
                        : `${portfolio.stats.currently_reading || currentlyReading.length} ${
                            (portfolio.stats.currently_reading || currentlyReading.length) === 1
                              ? "volume"
                              : "volumes"
                          }`}
                    </span>
                    {mode === "self" && portfolio.show_currently_reading === false ? (
                      <span className="inline-flex items-center gap-1 rounded border border-line bg-surface px-2 py-0.5 text-[11px] font-medium text-muted">
                        <Lock className="h-3 w-3" aria-hidden="true" />
                        Private
                      </span>
                    ) : null}
                  </div>

                  {mode === "self" ? (
                    <div className="inline-flex items-center gap-2.5 rounded-lg border border-line/85 bg-surface/75 px-3 py-1.5">
                      <span className="text-xs font-medium text-ink">Public</span>
                      <PortfolioSwitch
                        checked={portfolio.show_currently_reading ?? false}
                        disabled={isMutating}
                        ariaLabel="Show currently reading shelf publicly"
                        onToggle={() =>
                          handleToggleShowCurrentlyReading(!(portfolio.show_currently_reading ?? false))
                        }
                      />
                    </div>
                  ) : null}
                </div>

                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
                  {currentlyReading.map((book) => {
                    const spaceHidden = book.space_id ? hiddenSpaceIdSet.has(book.space_id) : false;
                    const canJump =
                      mode === "self" && Boolean(book.space_id && (onOpenBook || onOpenSpace));
                    const lastRead = formatMonthYear(book.last_read_at);

                    return (
                      <article
                        key={book.book_id}
                        className="flex min-w-0 gap-3.5 rounded-xl border border-line/80 bg-surface/80 p-3.5"
                      >
                        <BookCover
                          id={book.book_id}
                          title={book.title}
                          cover={toCover(book)}
                          size="sm"
                          className="h-20 w-14 shrink-0"
                        />
                        <div className="flex min-w-0 flex-1 flex-col justify-between gap-2">
                          <div className="min-w-0">
                            <h3
                              dir="auto"
                              className="line-clamp-1 font-serif text-[1rem] leading-snug tracking-[-0.015em] text-ink wrap-anywhere"
                            >
                              {book.title}
                            </h3>
                            <p dir="auto" className="truncate text-xs text-muted">
                              {book.author}
                            </p>
                          </div>

                          <div className="space-y-1.5">
                            <div
                              role="progressbar"
                              aria-label={`Reading progress for ${book.title}`}
                              aria-valuenow={book.percent}
                              aria-valuemin={0}
                              aria-valuemax={100}
                              className="h-1.5 w-full overflow-hidden rounded-full bg-line/80"
                            >
                              <div
                                className="h-full rounded-full bg-accent transition-[width] duration-200 reduce-motion"
                                style={{ width: `${Math.max(0, Math.min(100, book.percent))}%` }}
                              />
                            </div>
                            <div className="flex items-center justify-between gap-2 text-[11px] text-muted tabular-nums">
                              <span className="truncate">{formatReadingProgressLine(book)}</span>
                              {lastRead ? <span className="shrink-0">{lastRead}</span> : null}
                            </div>
                          </div>

                          {mode === "self" && (canJump || book.hidden || spaceHidden) ? (
                            <div className="flex flex-wrap items-center gap-2 pt-0.5">
                              {canJump && book.space_id ? (
                                <button
                                  type="button"
                                  onClick={() => {
                                    if (onOpenBook) onOpenBook(book.space_id!, book.book_id);
                                    else if (onOpenSpace) onOpenSpace(book.space_id!);
                                  }}
                                  className="inline-flex items-center gap-1 text-[11px] font-medium text-accent underline decoration-accent/40 underline-offset-4 hover:decoration-accent"
                                >
                                  <span>Open in space</span>
                                  <ExternalLink className="h-2.5 w-2.5" aria-hidden="true" />
                                </button>
                              ) : null}
                              {book.hidden || spaceHidden ? (
                                <span className="inline-flex items-center gap-1 text-[11px] text-muted">
                                  <EyeOff className="h-2.5 w-2.5" aria-hidden="true" />
                                  {spaceHidden ? "Space hidden" : "Hidden"}
                                </span>
                              ) : null}
                            </div>
                          ) : null}
                        </div>
                      </article>
                    );
                  })}
                </div>
              </section>
            ) : null}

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
                          ? "bg-accent text-surface shadow-[var(--shelf-shadow-sm)]"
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
                          ? "bg-accent text-surface shadow-[var(--shelf-shadow-sm)]"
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
                    className="mb-5 flex h-12 w-12 items-center justify-center rounded-lg border border-[var(--shelf-gold-border)] bg-[var(--shelf-plinth)] text-gold"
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
                <div className="space-y-10 sm:space-y-12">
                  {bookGroups.map((group) => (
                    <div key={group.key}>
                      <div className="mb-6 flex items-center gap-3.5">
                        <h3 className="flex shrink-0 items-baseline gap-2">
                          <span className="inline-flex items-center gap-1.5 font-serif text-xl tracking-[-0.02em] text-ink tabular-nums">
                            {group.isPinnedGroup ? (
                              <Pin className="h-4 w-4 text-gold" aria-hidden="true" />
                            ) : null}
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
                        {group.books.map((book) => {
                          const selected = selectedBookId === book.book_id;
                          const spaceHidden = book.space_id ? hiddenSpaceIdSet.has(book.space_id) : false;
                          return (
                            <article
                              key={book.book_id}
                              className="group flex min-w-0 flex-col"
                            >
                              <button
                                type="button"
                                aria-pressed={selected}
                                aria-label={`Inspect ${book.title} by ${book.author}`}
                                onClick={() =>
                                  setSelectedBookId((current) =>
                                    current === book.book_id ? null : book.book_id,
                                  )
                                }
                                className="flex w-full min-w-0 flex-col rounded-lg text-left focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent"
                              >
                                <div
                                  className={cx(
                                    "relative flex w-full items-center justify-center rounded-lg bg-[var(--shelf-plinth)] px-3 py-5 pr-5 transition-colors duration-200 reduce-motion group-hover:bg-[var(--shelf-plinth-hover)] sm:px-4 sm:pr-6",
                                    selected ? "ring-2 ring-accent ring-offset-2 ring-offset-canvas" : "",
                                  )}
                                >
                                  {book.pinned ? (
                                    <span
                                      aria-label="Pinned"
                                      className="absolute top-2 left-2 inline-flex h-6 w-6 items-center justify-center rounded-full border border-[var(--shelf-gold-border)] bg-surface/90 text-gold-text shadow-[var(--shelf-shadow-sm)]"
                                    >
                                      <Pin className="h-3 w-3" aria-hidden="true" />
                                    </span>
                                  ) : null}
                                  {mode === "self" && (book.hidden || spaceHidden) ? (
                                    <span
                                      aria-label="Hidden publicly"
                                      className="absolute top-2 right-2 inline-flex h-6 w-6 items-center justify-center rounded-full border border-line bg-surface/90 text-muted shadow-[var(--shelf-shadow-sm)]"
                                    >
                                      <EyeOff className="h-3 w-3" aria-hidden="true" />
                                    </span>
                                  ) : null}
                                  <div
                                    aria-hidden="true"
                                    className="pointer-events-none absolute bottom-3 h-3 w-20 rounded-full bg-[radial-gradient(ellipse_at_center,var(--shelf-plinth-shadow)_0%,transparent_72%)] sm:w-24"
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
                                  {typeof book.my_rating === "number" ? (
                                    <StarRatingDisplay rating={book.my_rating} size="sm" className="pt-0.5" />
                                  ) : null}
                                </div>
                              </button>
                            </article>
                          );
                        })}
                      </div>
                    </div>
                  ))}

                  {selectedBook ? (
                    <SelectedBookPanel
                      book={selectedBook}
                      mode={mode}
                      spaceName={selectedBook.space_id ? spaceById.get(selectedBook.space_id)?.name : null}
                      spaceHidden={selectedBook.space_id ? hiddenSpaceIdSet.has(selectedBook.space_id) : false}
                      mutating={isMutating}
                      canPinMore={pinnedCount < MAX_PINNED_BOOKS}
                      onOpenBook={onOpenBook}
                      onOpenSpace={onOpenSpace}
                      onTogglePin={handleTogglePinBook}
                      onToggleHideBook={handleToggleHideBook}
                      readingRuns={goalsSummary?.runs ?? []}
                      onReadingRunsChange={(updater) =>
                        setGoalsSummary((prev) => (prev ? { ...prev, runs: updater(prev.runs) } : prev))
                      }
                      onClose={() => setSelectedBookId(null)}
                    />
                  ) : (
                    <p className="text-xs text-muted">
                      Select any cover to inspect its edition{mode === "self" ? ", curate visibility, or open it in its space." : " and completion date."}
                    </p>
                  )}
                </div>
              ) : (
                <div className="space-y-8">
                  {/* Cap small trophy shelves so a handful of finished books
                      sits in a centered cabinet without dropping below desktop
                      compact-mode threshold (600px) or clipping Row 1 tooltip. */}
                  <div
                    data-testid="trophy-shelf-wrap"
                    className="mx-auto w-full pb-8"
                    style={
                      trophyCards.length > 0 && trophyCards.length <= 8
                        ? { maxWidth: Math.max(600, trophyCards.length * 56 + 240) }
                        : undefined
                    }
                  >
                    <Shelf3D
                      books={trophyCards}
                      selectedBookId={selectedBookId}
                      onSelectBook={(id) =>
                        setSelectedBookId((current) => (current === id ? null : id))
                      }
                    />
                  </div>

                  {selectedBook ? (
                    <SelectedBookPanel
                      book={selectedBook}
                      mode={mode}
                      spaceName={selectedBook.space_id ? spaceById.get(selectedBook.space_id)?.name : null}
                      spaceHidden={selectedBook.space_id ? hiddenSpaceIdSet.has(selectedBook.space_id) : false}
                      mutating={isMutating}
                      canPinMore={pinnedCount < MAX_PINNED_BOOKS}
                      onOpenBook={onOpenBook}
                      onOpenSpace={onOpenSpace}
                      onTogglePin={handleTogglePinBook}
                      onToggleHideBook={handleToggleHideBook}
                      readingRuns={goalsSummary?.runs ?? []}
                      onReadingRunsChange={(updater) =>
                        setGoalsSummary((prev) => (prev ? { ...prev, runs: updater(prev.runs) } : prev))
                      }
                      onClose={() => setSelectedBookId(null)}
                    />
                  ) : (
                    <p className="text-xs text-muted">
                      Select any spine to inspect its edition{mode === "self" ? ", curate visibility, or open it in its space." : " and completion date."}
                    </p>
                  )}
                </div>
              )}
            </section>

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
              <>
                <EditProfileDialog
                  open={editOpen}
                  portfolio={portfolio}
                  initialFocusField={editFocusField}
                  onClose={closeEditDialog}
                  onSaved={(updated) => {
                    setPortfolio(updated);
                    onIdentitySaved?.(updated);
                    setActionError(null);
                  }}
                  onStale={() => {
                    setEditOpen(false);
                    setAttempt((current) => current + 1);
                  }}
                />
                <AccountSettingsDialog
                  open={settingsOpen}
                  portfolio={portfolio}
                  accountInfo={accountInfo}
                  returnFocusRef={settingsTriggerRef}
                  onClose={() => setSettingsOpen(false)}
                  onSignOut={onSignOut}
                  onAccountDeleted={onAccountDeleted}
                  onOpenSpace={onOpenSpace}
                />
              </>
            ) : null}
          </>
        ) : null}
      </main>
    </div>
  );
}
