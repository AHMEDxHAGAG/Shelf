import { useEffect, useId, useRef, useState, type FormEvent, type RefObject } from "react";
import { AlertTriangle, CheckCircle2, ExternalLink, LogOut, ShieldCheck, Trash2, X } from "lucide-react";
import { ApiError, api } from "@/api/client";
import type { components } from "@/api/generated/schema";
import type { AccountInfo } from "@/auth/AuthProvider";
import { Avatar, Button, ErrorBanner } from "@/ui";

type Portfolio = components["schemas"]["Portfolio"];
type BlockingSpace = NonNullable<
  NonNullable<components["schemas"]["LastOwnerError"]["details"]>["spaces"]
>[number];

export interface AccountSettingsDialogProps {
  open: boolean;
  portfolio: Portfolio;
  accountInfo?: AccountInfo | null;
  returnFocusRef?: RefObject<HTMLElement | null>;
  onClose: () => void;
  onSignOut?: () => void | Promise<void>;
  onAccountDeleted?: () => void;
  onOpenSpace?: (spaceId: string) => void;
  /** Test seam; defaults to `DELETE /api/v1/me` expecting 204. */
  onDeleteAccount?: () => Promise<void>;
}

const CONFIRM_PHRASE = "DELETE";

const sessionDateFormatter = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  year: "numeric",
});

function formatSessionDate(value?: string): string | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : sessionDateFormatter.format(date);
}

function readBlockingSpaces(error: ApiError): BlockingSpace[] {
  const payload = error.payload;
  if (
    payload.code !== "last_owner" ||
    !("details" in payload) ||
    !payload.details ||
    !Array.isArray(payload.details.spaces)
  ) {
    return [];
  }
  return payload.details.spaces.filter(
    (item): item is BlockingSpace =>
      typeof item === "object" &&
      item !== null &&
      typeof item.id === "string" &&
      typeof item.name === "string",
  );
}

async function deleteAccountRequest(): Promise<void> {
  const { response } = await api.DELETE("/me");
  if (response.status !== 204) {
    throw new Error("Could not delete your account.");
  }
}

export function AccountSettingsDialog({
  open,
  portfolio,
  accountInfo,
  returnFocusRef,
  onClose,
  onSignOut,
  onAccountDeleted,
  onOpenSpace,
  onDeleteAccount,
}: AccountSettingsDialogProps) {
  const [confirming, setConfirming] = useState(false);
  const [confirmation, setConfirmation] = useState("");
  const [deleting, setDeleting] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastOwnerBlocked, setLastOwnerBlocked] = useState(false);
  const [blockingSpaces, setBlockingSpaces] = useState<BlockingSpace[]>([]);

  const panelRef = useRef<HTMLDivElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const deletingRef = useRef(false);
  const busyRef = useRef(false);
  const titleId = useId();
  const descId = useId();
  const inputId = useId();
  const hintId = useId();

  useEffect(() => {
    if (!open) return;
    setConfirming(false);
    setConfirmation("");
    setDeleting(false);
    setSigningOut(false);
    setError(null);
    setLastOwnerBlocked(false);
    setBlockingSpaces([]);
    deletingRef.current = false;
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const returnRef = returnFocusRef;
    requestAnimationFrame(() => {
      closeButtonRef.current?.focus({ preventScroll: true });
    });

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        if (!busyRef.current) {
          event.preventDefault();
          onClose();
        }
        return;
      }
      if (event.key !== "Tab" || !panelRef.current) return;
      const focusable = Array.from(
        panelRef.current.querySelectorAll<HTMLElement>(
          'button:not([disabled]), input:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])',
        ),
      );
      if (focusable.length === 0) return;
      const first = focusable[0]!;
      const last = focusable[focusable.length - 1]!;
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    }

    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("keydown", handleKeyDown);
      document.body.style.overflow = previousOverflow;
      requestAnimationFrame(() => {
        if (returnRef?.current?.isConnected && document.activeElement === document.body) {
          returnRef.current.focus({ preventScroll: true });
        }
      });
    };
  }, [open, onClose, returnFocusRef]);

  useEffect(() => {
    if (open && confirming) {
      inputRef.current?.focus({ preventScroll: true });
    }
  }, [open, confirming]);

  if (!open) return null;

  const busy = deleting || signingOut;
  busyRef.current = busy;
  const matches = confirmation === CONFIRM_PHRASE;
  const sessionCreated = formatSessionDate(accountInfo?.sessionCreatedAt);
  const sessionExpires = formatSessionDate(accountInfo?.sessionExpiresAt);

  async function handleSignOut() {
    if (!onSignOut || signingOut || deleting) return;
    setSigningOut(true);
    try {
      onClose();
      await onSignOut();
    } finally {
      setSigningOut(false);
    }
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (deletingRef.current) return;
    if (!matches) {
      setError(`Type "${CONFIRM_PHRASE}" exactly to confirm account deletion.`);
      inputRef.current?.focus();
      return;
    }

    deletingRef.current = true;
    setDeleting(true);
    setError(null);
    setLastOwnerBlocked(false);
    setBlockingSpaces([]);

    try {
      await (onDeleteAccount ?? deleteAccountRequest)();
      onClose();
      onAccountDeleted?.();
    } catch (cause) {
      if (cause instanceof ApiError && cause.code === "last_owner") {
        setLastOwnerBlocked(true);
        setBlockingSpaces(readBlockingSpaces(cause));
        setError(
          cause.message ||
            "Transfer ownership or delete the spaces you solely own before deleting your account.",
        );
      } else {
        setError(
          cause instanceof ApiError
            ? cause.message
            : "Could not delete your account. Please try again.",
        );
      }
    } finally {
      deletingRef.current = false;
      setDeleting(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-ink/45 p-4 backdrop-blur-[2px]"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !busy) {
          onClose();
        }
      }}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descId}
        className="max-h-[calc(100dvh-2rem)] w-full max-w-lg overflow-y-auto rounded-2xl border border-line bg-surface text-ink shadow-[0_24px_64px_-16px_rgba(24,20,14,0.38)] ring-1 ring-ink/5"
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
              Account settings
            </h2>
            <p id={descId} className="mt-1 text-xs leading-relaxed text-muted">
              Review your connected Google account, active session, and account controls.
            </p>
          </div>
          <button
            ref={closeButtonRef}
            type="button"
            onClick={onClose}
            disabled={busy}
            aria-label="Close"
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-muted transition-colors hover:bg-ink/8 hover:text-ink disabled:opacity-50 sm:h-9 sm:w-9"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <div className="space-y-6 px-6 py-5">
        <section
          aria-label="Connected account and session"
          className="space-y-4 rounded-xl border border-line bg-canvas/55 p-4"
        >
          <div className="flex items-start justify-between gap-3">
            <div className="flex min-w-0 items-center gap-3">
              <Avatar
                name={portfolio.display_name}
                avatarUrl={portfolio.avatar_url}
                size="md"
              />
              <div className="min-w-0">
                <p dir="auto" className="truncate font-serif text-base font-medium text-ink">
                  {portfolio.display_name}
                </p>
                {portfolio.handle ? (
                  <p className="truncate font-mono text-xs text-muted">@{portfolio.handle}</p>
                ) : null}
              </div>
            </div>
            <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-accent/25 bg-accent/10 px-2.5 py-0.5 text-[11px] font-medium text-accent">
              <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
              Active session
            </span>
          </div>

          <dl className="grid gap-2 border-t border-line/80 pt-3 text-sm">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <dt className="text-muted">Connected account</dt>
              <dd className="flex items-center gap-1.5 font-medium text-ink">
                <span className="truncate">{accountInfo?.email ?? "Google account"}</span>
                {accountInfo?.email && accountInfo.emailVerified ? (
                  <span
                    className="inline-flex items-center gap-0.5 text-xs font-normal text-accent"
                    title="Verified by Google"
                  >
                    <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                    Verified
                  </span>
                ) : null}
              </dd>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <dt className="text-muted">Sign-in provider</dt>
              <dd className="text-ink">Google</dd>
            </div>
            {sessionCreated ? (
              <div className="flex flex-wrap items-center justify-between gap-2">
                <dt className="text-muted">Session started</dt>
                <dd className="text-ink tabular-nums">{sessionCreated}</dd>
              </div>
            ) : null}
            {sessionExpires ? (
              <div className="flex flex-wrap items-center justify-between gap-2">
                <dt className="text-muted">Session expires</dt>
                <dd className="text-ink tabular-nums">{sessionExpires}</dd>
              </div>
            ) : null}
          </dl>

          {onSignOut ? (
            <div className="border-t border-line/80 pt-3">
              <Button
                variant="secondary"
                size="sm"
                disabled={deleting || signingOut}
                onClick={() => void handleSignOut()}
              >
                <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{signingOut ? "Signing out…" : "Sign out"}</span>
              </Button>
            </div>
          ) : null}
        </section>

        <section
          aria-labelledby="account-danger-zone-heading"
          className="space-y-4 rounded-xl border border-danger/35 bg-danger/[0.04] p-4"
        >
          <div className="space-y-1.5">
            <h3
              id="account-danger-zone-heading"
              className="flex items-center gap-2 text-sm font-semibold text-danger"
            >
              <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
              Delete account
            </h3>
            <p className="text-sm leading-relaxed text-ink/85">
              Permanently removes your Shelf profile, custom avatar, handle, bio, reading
              progress, and memberships, and signs you out of active sessions. Books and spaces
              shared with other members remain available with your attribution anonymized.
            </p>
            <p className="text-xs leading-relaxed text-muted">
              Spaces where you are the only owner must be transferred or deleted before your
              account can be removed.
            </p>
          </div>

          {lastOwnerBlocked ? (
            <div
              role="alert"
              className="space-y-2.5 rounded-lg border border-danger/45 bg-surface p-3.5 text-sm text-ink"
            >
              <p className="font-semibold text-danger">Transfer or delete owned spaces first</p>
              <p className="leading-relaxed text-ink/90">{error}</p>
              {blockingSpaces.length > 0 ? (
                <ul className="space-y-1.5 pt-1" aria-label="Spaces blocking account deletion">
                  {blockingSpaces.map((space) => (
                    <li
                      key={space.id}
                      className="flex items-center justify-between gap-2 rounded-md border border-line bg-canvas/70 px-3 py-2"
                    >
                      <span dir="auto" className="min-w-0 truncate font-medium text-ink">
                        {space.name}
                      </span>
                      {onOpenSpace ? (
                        <button
                          type="button"
                          onClick={() => {
                            onClose();
                            onOpenSpace(space.id);
                          }}
                          className="inline-flex shrink-0 items-center gap-1 text-xs font-medium text-accent underline decoration-accent/40 underline-offset-4 hover:decoration-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                        >
                          <span>Open space</span>
                          <ExternalLink className="h-3 w-3" aria-hidden="true" />
                        </button>
                      ) : null}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-xs text-muted">
                  Open each space you own to transfer ownership to another member or delete the
                  space, then return here to delete your account.
                </p>
              )}
            </div>
          ) : error ? (
            <ErrorBanner message={error} onDismiss={() => setError(null)} />
          ) : null}

          {!confirming ? (
            <div className="flex flex-wrap items-center gap-2">
              <Button
                variant="danger"
                size="sm"
                disabled={deleting || signingOut}
                onClick={() => {
                  setError(null);
                  setLastOwnerBlocked(false);
                  setBlockingSpaces([]);
                  setConfirmation("");
                  setConfirming(true);
                }}
              >
                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Delete account</span>
              </Button>
            </div>
          ) : (
            <form className="space-y-3" noValidate onSubmit={(event) => void handleSubmit(event)}>
              <div className="space-y-1.5">
                <label htmlFor={inputId} className="block text-sm font-medium text-ink">
                  Type <strong className="font-mono">{CONFIRM_PHRASE}</strong> to confirm permanent
                  deletion
                </label>
                <input
                  ref={inputRef}
                  id={inputId}
                  type="text"
                  value={confirmation}
                  autoComplete="off"
                  autoCapitalize="off"
                  spellCheck={false}
                  readOnly={deleting}
                  aria-describedby={hintId}
                  onChange={(event) => {
                    setConfirmation(event.target.value);
                    if (error && !lastOwnerBlocked) setError(null);
                  }}
                  className="min-h-11 w-full rounded-lg border border-line bg-canvas px-3 font-mono text-sm text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-danger"
                />
                <p id={hintId} className="text-xs text-muted">
                  This action cannot be undone. Deletion stays disabled until you type{" "}
                  {CONFIRM_PHRASE} exactly.
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <Button type="submit" variant="danger" size="sm" disabled={!matches || deleting}>
                  {deleting ? "Deleting account…" : "Permanently delete account"}
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={deleting}
                  onClick={() => {
                    setConfirming(false);
                    setConfirmation("");
                    setError(null);
                    setLastOwnerBlocked(false);
                    setBlockingSpaces([]);
                  }}
                >
                  Cancel
                </Button>
              </div>
            </form>
          )}
        </section>
        </div>
      </div>
    </div>
  );
}
