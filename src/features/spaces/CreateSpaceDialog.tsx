import { CommunityFields, CollectionPicker, defaults } from "./CommunityFields";
import { Dialog } from "@/ui/Dialog";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { Library, Plus } from "lucide-react";
import { ApiError, api } from "@/api/client";
import type { components } from "@/api/generated/schema";
import { Button, ErrorBanner } from "@/ui";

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
  const [community, setCommunity] = useState(defaults);
  const [ids, setIds] = useState<string[]>([]);
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const submitting = useRef(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const inputId = useId();
  const titleId = useId();
  const descId = useId();

  useEffect(() => {
    if (open) {
      setName("");
      setCommunity(defaults);
      setIds([]);
      setError(null);
      setIsSubmitting(false);
      requestAnimationFrame(() => inputRef.current?.focus());
    }
  }, [open]);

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
      setError(
        `Space name must be ${SPACE_NAME_MAX_LENGTH} characters or fewer.`,
      );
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
        const { data } = await api.POST("/spaces", {
          body: {
            name: trimmed,
            ...(community.public ? { community } : {}),
            ...(ids.length ? { open_books: ids } : {}),
          },
        });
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
      aria-label="New reading space"
      onSubmit={(event) => void handleSubmit(event)}
      onKeyDown={(event) => {
        if (
          variant !== "modal" &&
          event.key === "Escape" &&
          !submitting.current
        ) {
          event.preventDefault();
          onClose();
        }
      }}
      noValidate
      className={
        variant === "modal"
          ? ""
          : "max-w-lg rounded-2xl border border-line bg-surface text-ink shadow-[var(--shelf-shadow-md)]"
      }
    >
      {variant !== "modal" && (
        <div className="flex items-start gap-3.5 px-6 py-5">
          <span
            aria-hidden="true"
            className="mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-accent/15 bg-accent/10 text-accent"
          >
            <Library className="h-5 w-5" strokeWidth={1.75} />
          </span>
          <div>
            <h2
              id={titleId}
              className="font-serif text-2xl leading-tight tracking-tight text-ink"
            >
              New reading space
            </h2>
            <p id={descId} className="mt-1 text-xs leading-relaxed text-muted">
              A shared bookshelf for your reading group, friends, or personal
              collection.
            </p>
          </div>
        </div>
      )}

      <div className="space-y-4 px-6 py-5">
        {error ? <ErrorBanner message={error} /> : null}

        <div>
          <label
            htmlFor={inputId}
            className="block text-sm font-medium text-ink"
          >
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
            className="mt-1.5 min-h-11 w-full rounded-lg border border-line bg-canvas/50 px-3.5 py-2.5 text-sm text-ink shadow-[var(--shelf-shadow-sm)] transition-colors placeholder:text-muted/70 focus:border-accent focus:bg-surface focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent focus-visible:ring-2 focus-visible:ring-accent/25"
          />

          <div
            className="mt-2.5 flex flex-wrap gap-1.5"
            aria-label="Name ideas"
          >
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

      {!onCreate && (
        <div className="grid gap-5 px-6 pb-5">
          <CommunityFields value={community} onChange={setCommunity} />
          <CollectionPicker selected={ids} onChange={setIds} />
        </div>
      )}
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
        <Button
          type="submit"
          variant="primary"
          size="sm"
          disabled={isSubmitting}
          className="px-4"
        >
          <Plus className="h-4 w-4" aria-hidden="true" />
          {isSubmitting ? "Creating…" : "Create space"}
        </Button>
      </div>
    </form>
  );

  if (variant === "modal") {
    return (
      <Dialog
        open={open}
        title="New reading space"
        onClose={onClose}
        dismissible={!isSubmitting}
        initialFocusRef={inputRef}
        size="sm"
        description="A shared bookshelf for your reading group, friends, or personal collection."
      >
        {formCard}
      </Dialog>
    );
  }

  return formCard;
}
