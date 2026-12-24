import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { Library, Plus, X } from "lucide-react";
import { ApiError, api } from "@/api/client";
import type { components } from "@/api/generated/schema";
import { Button, ErrorBanner, cx } from "@/ui";

type Space = components["schemas"]["Space"];

export const SPACE_NAME_MIN_LENGTH = 1;
export const SPACE_NAME_MAX_LENGTH = 120;

const SUGGESTED_NAMES = [
  "Weekend Book Club",
  "Engineering Reads",
  "Personal Library",
  "Sci-Fi Shelf",
] as const;

export interface CreateSpaceDialogProps {
  open: boolean;
  onClose: () => void;
  onCreate?: (name: string) => Promise<Space | void> | void;
  onCreated?: (space: Space) => void;
  variant?: "inline" | "modal";
}

export function CreateSpaceDialog({
  open,
  onClose,
  onCreate,
  onCreated,
  variant = "inline",
}: CreateSpaceDialogProps) {
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const submitting = useRef(false);
  const formRef = useRef<HTMLFormElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const inputId = useId();
  const titleId = useId();
  const descId = useId();

  useEffect(() => {
    if (open) {
      setName("");
      setError(null);
      setIsSubmitting(false);
      requestAnimationFrame(() => inputRef.current?.focus());
    }
  }, [open]);

  useEffect(() => {
    if (!open || variant !== "modal") return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    function handleKeyDown(event: globalThis.KeyboardEvent) {
      if (event.key === "Escape" && !submitting.current) {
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
        ).filter((el) => getComputedStyle(el).display !== "none" && !el.hidden);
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
  }, [open, variant, onClose]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current) return;
    const trimmed = name.trim();
    if (trimmed.length < SPACE_NAME_MIN_LENGTH) {
      setError("Please enter a space name.");
      inputRef.current?.focus();
      return;
    }
    if (Array.from(trimmed).length > SPACE_NAME_MAX_LENGTH) {
      setError(`Space name must be ${SPACE_NAME_MAX_LENGTH} characters or fewer.`);
      inputRef.current?.focus();
      return;
    }

    setError(null);
    submitting.current = true;
    setIsSubmitting(true);
    try {
      if (onCreate) {
        const created = await onCreate(trimmed);
        if (created) {
          onCreated?.(created);
        }
      } else {
        const { data } = await api.POST("/spaces", { body: { name: trimmed } });
        if (!data) {
          throw new Error("Could not create the space.");
        }
        onCreated?.(data);
      }
      onClose();
    } catch (err: unknown) {
      if (err instanceof ApiError) {
        setError(err.message);
      } else if (err instanceof Error && err.message) {
        setError(err.message);
      } else {
        setError("Could not create the space. Please try again.");
      }
    } finally {
      submitting.current = false;
      setIsSubmitting(false);
    }
  }

  if (!open) return null;

  const formCard = (
    <form
      ref={formRef}
      aria-labelledby={titleId}
      aria-describedby={descId}
      onSubmit={(event) => void handleSubmit(event)}
      onKeyDown={(event) => {
        if (variant !== "modal" && event.key === "Escape" && !submitting.current) {
          event.preventDefault();
          onClose();
        }
      }}
      noValidate
      className={cx(
        "overflow-hidden rounded-2xl border border-line bg-surface text-ink",
        variant === "modal"
          ? "w-full max-w-md shadow-[0_24px_64px_-16px_rgba(24,20,14,0.38)] ring-1 ring-ink/5"
          : "max-w-lg shadow-[0_4px_20px_-8px_rgba(36,40,30,0.12)]",
      )}
    >
      <div className="flex items-start justify-between gap-4 border-b border-line/80 bg-canvas/70 px-6 py-5">
        <div className="flex items-start gap-3.5">
          <span
            aria-hidden="true"
            className="mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-accent/15 bg-accent/10 text-accent"
          >
            <Library className="h-5 w-5" strokeWidth={1.7} />
          </span>
          <div>
            <h2 id={titleId} className="font-serif text-2xl leading-tight tracking-tight text-ink">
              New reading space
            </h2>
            <p id={descId} className="mt-1 text-xs leading-relaxed text-muted">
              A shared bookshelf for your reading group, friends, or personal collection.
            </p>
          </div>
        </div>
        {variant === "modal" ? (
          <button
            type="button"
            onClick={onClose}
            disabled={isSubmitting}
            aria-label="Close"
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-muted transition-colors hover:bg-ink/8 hover:text-ink disabled:opacity-50 sm:h-9 sm:w-9"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        ) : null}
      </div>

      <div className="space-y-4 px-6 py-5">
        {error ? <ErrorBanner message={error} /> : null}

        <div>
          <label htmlFor={inputId} className="block text-sm font-medium text-ink">
            Space name
          </label>
          <input
            ref={inputRef}
            id={inputId}
            type="text"
            value={name}
            onChange={(event) => {
              setName(event.target.value);
              if (error) setError(null);
            }}
            readOnly={isSubmitting}
            required
            dir="auto"
            maxLength={SPACE_NAME_MAX_LENGTH}
            placeholder="e.g. Weekend Book Club"
            className="mt-1.5 min-h-11 w-full rounded-lg border border-line bg-canvas/50 px-3.5 py-2.5 text-sm text-ink shadow-[inset_0_1px_2px_rgba(36,40,30,0.03)] transition-colors placeholder:text-muted/70 focus:border-accent focus:bg-surface focus:outline-none focus-visible:ring-2 focus-visible:ring-accent/25"
          />

          <div className="mt-2.5 flex flex-wrap gap-1.5" aria-label="Name ideas">
            {SUGGESTED_NAMES.map((idea) => (
              <button
                key={idea}
                type="button"
                disabled={isSubmitting}
                onClick={() => {
                  setName(idea);
                  if (error) setError(null);
                  inputRef.current?.focus();
                }}
                className="rounded-full border border-line/90 bg-canvas/70 px-2.5 py-1 text-[11px] font-medium text-muted transition-colors hover:border-accent/40 hover:bg-accent/8 hover:text-ink disabled:opacity-50"
              >
                {idea}
              </button>
            ))}
          </div>
        </div>
      </div>

      <div className="flex items-center justify-end gap-2 border-t border-line/70 bg-canvas/40 px-6 py-3.5">
        <Button
          variant="ghost"
          size="sm"
          onClick={onClose}
          disabled={isSubmitting}
          className="text-muted hover:text-ink"
        >
          Cancel
        </Button>
        <Button type="submit" variant="primary" size="sm" disabled={isSubmitting} className="px-4">
          <Plus className="h-4 w-4" aria-hidden="true" />
          {isSubmitting ? "Creating…" : "Create space"}
        </Button>
      </div>
    </form>
  );

  if (variant === "modal") {
    return (
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="fixed inset-0 z-50 flex items-center justify-center bg-[#1e1a15]/40 p-4 backdrop-blur-[3px]"
        onMouseDown={(event) => {
          if (event.target === event.currentTarget && !submitting.current) {
            onClose();
          }
        }}
      >
        {formCard}
      </div>
    );
  }

  return formCard;
}
