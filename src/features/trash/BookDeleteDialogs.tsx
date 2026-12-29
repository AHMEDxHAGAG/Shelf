import { useCallback, useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { AlertTriangle, Trash2 } from "lucide-react";
import { ApiError, api } from "@/api/client";
import type { components } from "@/api/generated/schema";
import { Button, Dialog, ErrorBanner, LoadingState } from "@/ui";

export type PurgeBookResult = components["schemas"]["PurgeBookResult"];

export interface DeleteBookTarget {
  id: string;
  title: string;
  author?: string;
  version: string;
}

export interface PurgeImpact {
  affectedReaders: number;
  editionsCount: number;
  pdfsCount: number;
  digest: string;
}

function readPurgeImpact(
  details: {
    affected_count: number;
    affected_readers?: number;
    editions_count?: number;
    pdfs_count?: number;
    digest: string;
  },
): PurgeImpact {
  return {
    affectedReaders: details.affected_readers ?? details.affected_count,
    editionsCount: details.editions_count ?? 0,
    pdfsCount: details.pdfs_count ?? 0,
    digest: details.digest,
  };
}

export interface MoveBookToTrashDialogProps {
  open: boolean;
  spaceId: string;
  book: DeleteBookTarget | null;
  onClose: () => void;
  onTrashed: (bookId: string) => void;
}

export function MoveBookToTrashDialog({
  open,
  spaceId,
  book,
  onClose,
  onTrashed,
}: MoveBookToTrashDialogProps) {
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<{ affectedCount: number; digest: string } | null>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) {
      setDeleting(false);
      setError(null);
      setConfirm(null);
    }
  }, [open, book?.id]);

  async function handleConfirm(confirmationDigest?: string) {
    if (!book || deleting) return;
    setDeleting(true);
    setError(null);
    try {
      await api.POST("/spaces/{spaceId}/books/{bookId}/delete", {
        params: { path: { spaceId, bookId: book.id } },
        body: {
          version: book.version,
          ...(confirmationDigest ? { confirmation: confirmationDigest } : {}),
        },
      });
      setConfirm(null);
      setError(null);
      onTrashed(book.id);
    } catch (cause) {
      if (cause instanceof ApiError && cause.payload.code === "confirmation_required") {
        setConfirm({
          affectedCount: cause.payload.details.affected_count,
          digest: cause.payload.details.digest,
        });
      } else if (cause instanceof ApiError && cause.code === "stale_version") {
        setError("This book changed elsewhere. Reload and try again.");
      } else {
        setError(cause instanceof ApiError ? cause.message : "Could not move book to trash.");
      }
    } finally {
      setDeleting(false);
    }
  }

  return (
    <Dialog
      open={Boolean(open && book)}
      onClose={() => {
        if (!deleting) onClose();
      }}
      title="Move book to trash?"
      description="Readers will no longer see it on the shelf, but history is preserved if restored."
      size="sm"
      initialFocusRef={cancelRef}
      dismissible={!deleting}
    >
      {book ? (
        <div className="space-y-4">
          <p className="text-sm text-ink">
            <bdi dir="auto" className="font-serif font-semibold">{book.title}</bdi>
            {book.author ? <span className="text-muted"> — <bdi dir="auto">{book.author}</bdi></span> : null}
          </p>
          {error ? <ErrorBanner message={error} /> : null}
          {confirm ? (
            <p className="rounded-lg border border-warning-border bg-warning-soft px-3.5 py-2.5 text-sm text-ink">
              <strong>{confirm.affectedCount}</strong>{" "}
              {confirm.affectedCount === 1 ? "reader has" : "readers have"} tracking
              history for this book.
            </p>
          ) : null}
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <Button
              ref={cancelRef}
              variant="secondary"
              disabled={deleting}
              onClick={onClose}
            >
              Cancel
            </Button>
            <Button
              variant="danger"
              disabled={deleting}
              onClick={() => void handleConfirm(confirm?.digest)}
            >
              {deleting ? "Moving to trash..." : "Move to trash"}
            </Button>
          </div>
        </div>
      ) : null}
    </Dialog>
  );
}

export interface PurgeBookDialogProps {
  open: boolean;
  spaceId: string;
  book: DeleteBookTarget | null;
  onClose: () => void;
  onPurged: (result: PurgeBookResult, bookId: string) => void;
}

export function PurgeBookDialog({
  open,
  spaceId,
  book,
  onClose,
  onPurged,
}: PurgeBookDialogProps) {
  const [impact, setImpact] = useState<PurgeImpact | null>(null);
  const [loadingImpact, setLoadingImpact] = useState(false);
  const [purging, setPurging] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [changedNotice, setChangedNotice] = useState<string | null>(null);
  const [stale, setStale] = useState(false);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const onPurgedRef = useRef(onPurged);
  onPurgedRef.current = onPurged;

  const loadImpact = useCallback(
    async (target: DeleteBookTarget) => {
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      setLoadingImpact(true);
      setImpact(null);
      setError(null);
      setChangedNotice(null);
      setStale(false);
      try {
        const { data } = await api.POST("/spaces/{spaceId}/books/{bookId}/purge", {
          params: { path: { spaceId, bookId: target.id } },
          body: { version: target.version },
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        if (data) {
          onPurgedRef.current(data, target.id);
        }
      } catch (cause) {
        if (controller.signal.aborted) return;
        if (cause instanceof DOMException && cause.name === "AbortError") return;
        if (cause instanceof ApiError && cause.payload.code === "confirmation_required") {
          setImpact(readPurgeImpact(cause.payload.details));
        } else if (cause instanceof ApiError && cause.code === "stale_version") {
          setStale(true);
          setError("This book changed since you opened it. Close this dialog, refresh the shelf, and try again.");
        } else if (cause instanceof ApiError && cause.status === 404) {
          setError("This book is no longer available in this space.");
        } else {
          setError(cause instanceof ApiError ? cause.message : "Could not calculate deletion impact.");
        }
      } finally {
        if (abortRef.current === controller) {
          setLoadingImpact(false);
        }
      }
    },
    [spaceId],
  );

  useEffect(() => {
    if (!open || !book) {
      abortRef.current?.abort();
      setImpact(null);
      setLoadingImpact(false);
      setPurging(false);
      setError(null);
      setChangedNotice(null);
      setStale(false);
      return;
    }
    void loadImpact(book);
    return () => {
      abortRef.current?.abort();
    };
  }, [book?.id, book?.version, loadImpact, open]);

  useEffect(() => {
    if (impact && !loadingImpact) {
      cancelRef.current?.focus({ preventScroll: true });
    }
  }, [impact, loadingImpact]);

  async function handlePurge() {
    if (!book || !impact || purging || loadingImpact) return;
    setPurging(true);
    setError(null);
    setChangedNotice(null);
    try {
      const { data } = await api.POST("/spaces/{spaceId}/books/{bookId}/purge", {
        params: { path: { spaceId, bookId: book.id } },
        body: { version: book.version, confirm_digest: impact.digest },
      });
      if (!data) throw new Error("Could not permanently delete this book.");
      onPurged(data, book.id);
    } catch (cause) {
      if (cause instanceof ApiError && cause.payload.code === "confirmation_required") {
        setImpact(readPurgeImpact(cause.payload.details));
        setChangedNotice(
          "Impact changed since you opened this dialog. Review the updated counts before confirming permanent deletion.",
        );
      } else if (cause instanceof ApiError && cause.code === "stale_version") {
        setStale(true);
        setImpact(null);
        setError("This book changed elsewhere before it could be deleted. Close this dialog and review the latest version.");
      } else if (cause instanceof ApiError && cause.status === 404) {
        setImpact(null);
        setError("This book has already been removed from this space.");
      } else {
        setError(cause instanceof ApiError ? cause.message : "Could not permanently delete this book.");
      }
    } finally {
      setPurging(false);
    }
  }

  return (
    <Dialog
      open={Boolean(open && book)}
      onClose={() => {
        if (!purging) onClose();
      }}
      title="Delete permanently (global)?"
      description="Removes this book for everyone in the space immediately. This cannot be undone."
      size="sm"
      initialFocusRef={cancelRef}
      dismissible={!purging}
    >
      {book ? (
        <div className="space-y-4">
          <div className="rounded-xl border border-danger-border/60 bg-danger-soft/55 p-3.5">
            <div className="flex items-start gap-2.5">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-danger-text" aria-hidden="true" />
              <div className="min-w-0 space-y-1">
                <p className="font-serif text-base font-semibold text-ink wrap-anywhere">
                  <bdi dir="auto">{book.title}</bdi>
                </p>
                {book.author ? (
                  <p className="text-xs text-muted wrap-anywhere">
                    <bdi dir="auto">{book.author}</bdi>
                  </p>
                ) : null}
                <p className="text-xs leading-relaxed text-ink/90">
                  Unlike moving to trash, this bypasses trash and permanently removes the book, its
                  editions, chapters, reading progress, reviews, and attached files for every member.
                  Study session history is kept without a book link.
                </p>
              </div>
            </div>
          </div>

          {error ? <ErrorBanner message={error} /> : null}

          {changedNotice ? (
            <div role="alert" className="rounded-lg border border-warning-border bg-warning-soft px-3.5 py-2.5 text-xs leading-relaxed text-ink">
              {changedNotice}
            </div>
          ) : null}

          {loadingImpact ? (
            <LoadingState compact label="Checking impact across this space..." />
          ) : impact ? (
            <div className="space-y-2" role="region" aria-label="Permanent deletion impact">
              <p className="text-[11px] font-semibold tracking-[0.12em] text-muted uppercase">
                Impact summary
              </p>
              <dl className="grid grid-cols-3 gap-2">
                <div className="rounded-lg border border-line bg-canvas/70 px-3 py-2.5 text-center">
                  <dt className="text-[11px] text-muted">
                    {impact.affectedReaders === 1 ? "Reader" : "Readers"}
                  </dt>
                  <dd className="mt-0.5 font-serif text-xl font-semibold text-ink tabular-nums">
                    {impact.affectedReaders}
                  </dd>
                </div>
                <div className="rounded-lg border border-line bg-canvas/70 px-3 py-2.5 text-center">
                  <dt className="text-[11px] text-muted">
                    {impact.editionsCount === 1 ? "Edition" : "Editions"}
                  </dt>
                  <dd className="mt-0.5 font-serif text-xl font-semibold text-ink tabular-nums">
                    {impact.editionsCount}
                  </dd>
                </div>
                <div className="rounded-lg border border-line bg-canvas/70 px-3 py-2.5 text-center">
                  <dt className="text-[11px] text-muted">
                    {impact.pdfsCount === 1 ? "PDF" : "PDFs"}
                  </dt>
                  <dd className="mt-0.5 font-serif text-xl font-semibold text-ink tabular-nums">
                    {impact.pdfsCount}
                  </dd>
                </div>
              </dl>
            </div>
          ) : null}

          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <Button
              ref={cancelRef}
              variant="secondary"
              disabled={purging}
              onClick={onClose}
            >
              Cancel
            </Button>
            {!impact && !loadingImpact && !stale && error ? (
              <Button
                variant="secondary"
                onClick={() => void loadImpact(book)}
              >
                Retry impact check
              </Button>
            ) : null}
            <Button
              variant="danger"
              disabled={!impact || loadingImpact || purging || stale}
              onClick={() => void handlePurge()}
            >
              {purging ? "Deleting permanently..." : "Delete permanently"}
            </Button>
          </div>
        </div>
      ) : null}
    </Dialog>
  );
}

export interface BookDeleteMenuProps {
  bookTitle: string;
  onMoveToTrash: () => void;
  onDeletePermanently: () => void;
  className?: string;
}

export function BookDeleteMenu({
  bookTitle,
  onMoveToTrash,
  onDeletePermanently,
  className,
}: BookDeleteMenuProps) {
  const [open, setOpen] = useState(false);
  const [coords, setCoords] = useState<{ top: number; left: number; openUp: boolean }>({
    top: 0,
    left: 0,
    openUp: false,
  });
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const closeMenu = useCallback((restoreFocus = false) => {
    setOpen(false);
    if (restoreFocus) {
      requestAnimationFrame(() => {
        if (triggerRef.current?.isConnected) triggerRef.current.focus();
      });
    }
  }, []);

  const updatePosition = useCallback(() => {
    const rect = triggerRef.current?.getBoundingClientRect();
    if (!rect) return;
    const menuWidth = 224;
    const estimatedHeight = 92;
    const viewportW = window.innerWidth || 1024;
    const viewportH = window.innerHeight || 768;
    const openUp = rect.bottom + estimatedHeight + 8 > viewportH && rect.top > estimatedHeight + 8;
    const top = openUp ? Math.max(8, rect.top - estimatedHeight - 4) : Math.min(viewportH - estimatedHeight - 8, rect.bottom + 4);
    const left = Math.max(8, Math.min(viewportW - menuWidth - 8, rect.right - menuWidth));
    setCoords({ top, left, openUp });
  }, []);

  useEffect(() => {
    if (!open) return;
    updatePosition();
    const frame = requestAnimationFrame(() => {
      menuRef.current?.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus();
    });
    const onMouseDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (triggerRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        closeMenu(true);
      }
    };
    const onScrollOrResize = () => setOpen(false);
    document.addEventListener("mousedown", onMouseDown);
    document.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("resize", onScrollOrResize);
    window.addEventListener("scroll", onScrollOrResize, true);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener("mousedown", onMouseDown);
      document.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("resize", onScrollOrResize);
      window.removeEventListener("scroll", onScrollOrResize, true);
    };
  }, [closeMenu, open, updatePosition]);

  function handleMenuKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (event.key === "Tab") {
      setOpen(false);
      return;
    }
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    const items = Array.from(menuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? []);
    if (items.length === 0) return;
    event.preventDefault();
    const currentIndex = items.indexOf(document.activeElement as HTMLButtonElement);
    let nextIndex = 0;
    if (event.key === "Home") nextIndex = 0;
    else if (event.key === "End") nextIndex = items.length - 1;
    else if (event.key === "ArrowDown") nextIndex = currentIndex < 0 ? 0 : (currentIndex + 1) % items.length;
    else nextIndex = currentIndex < 0 ? items.length - 1 : (currentIndex - 1 + items.length) % items.length;
    items[nextIndex]?.focus();
  }

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        aria-label={`Delete options for ${bookTitle}`}
        aria-haspopup="menu"
        aria-expanded={open}
        title={`Delete options for ${bookTitle}`}
        onClick={(event) => {
          event.stopPropagation();
          setOpen((prev) => !prev);
        }}
        className={
          className ??
          "inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-muted transition-colors hover:bg-danger-soft/80 hover:text-danger-text focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent"
        }
      >
        <Trash2 size={14} aria-hidden="true" />
      </button>
      {open
        ? createPortal(
            <div
              ref={menuRef}
              role="menu"
              aria-label={`Delete options for ${bookTitle}`}
              onKeyDown={handleMenuKeyDown}
              style={{ position: "fixed", top: coords.top, left: coords.left, width: 224 }}
              className="z-[var(--z-popover,60)] rounded-xl border border-line bg-surface p-1.5 text-ink shadow-[var(--shelf-shadow-menu)]"
            >
              <button
                type="button"
                role="menuitem"
                onClick={(event) => {
                  event.stopPropagation();
                  setOpen(false);
                  onMoveToTrash();
                }}
                className="flex min-h-9 w-full items-center gap-2 rounded-lg px-2.5 text-left text-xs font-medium text-ink transition-colors hover:bg-canvas focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-accent"
              >
                <Trash2 className="h-3.5 w-3.5 shrink-0 text-muted" aria-hidden="true" />
                <span>Move to Trash</span>
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={(event) => {
                  event.stopPropagation();
                  setOpen(false);
                  onDeletePermanently();
                }}
                className="flex min-h-9 w-full items-center gap-2 rounded-lg px-2.5 text-left text-xs font-medium text-danger-text transition-colors hover:bg-danger-soft focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-accent"
              >
                <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>Delete Permanently</span>
              </button>
            </div>,
            document.body,
          )
        : null}
    </>
  );
}
