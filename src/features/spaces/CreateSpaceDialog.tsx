import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { ApiError, api } from "@/api/client";
import type { components } from "@/api/generated/schema";
import { Button, ErrorBanner } from "@/ui";

type Space = components["schemas"]["Space"];

export const SPACE_NAME_MIN_LENGTH = 1;
export const SPACE_NAME_MAX_LENGTH = 120;

export interface CreateSpaceDialogProps {
  open: boolean;
  onClose: () => void;
  onCreate?: (name: string) => Promise<Space | void> | void;
  onCreated?: (space: Space) => void;
}

export function CreateSpaceDialog({
  open,
  onClose,
  onCreate,
  onCreated,
}: CreateSpaceDialogProps) {
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const submitting = useRef(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const inputId = useId();
  const titleId = useId();

  useEffect(() => {
    if (open) {
      setName("");
      setError(null);
      setIsSubmitting(false);
      inputRef.current?.focus();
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

  return (
    <form
      aria-labelledby={titleId}
      onSubmit={(event) => void handleSubmit(event)}
      onKeyDown={(event) => {
        if (event.key === "Escape" && !submitting.current) {
          event.preventDefault();
          onClose();
        }
      }}
      noValidate
      className="max-w-lg"
    >
      <h2 id={titleId} className="font-serif text-xl tracking-tight text-ink">New space</h2>
      {error ? <ErrorBanner message={error} className="mt-3" /> : null}
      <label htmlFor={inputId} className="mt-3 block text-sm font-medium text-ink">
        Space name
      </label>
      <div className="mt-1.5 flex flex-wrap items-center gap-2">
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
          placeholder="e.g. Weekend Book Club"
          className="min-h-11 min-w-40 flex-1 basis-44 rounded-sm border border-line bg-surface px-3 py-2 text-base text-ink placeholder:text-muted/80"
        />
        <div className="flex items-center gap-1">
          <Button type="submit" variant="primary" disabled={isSubmitting} className="rounded-sm px-3">
            {isSubmitting ? "Creating…" : "Create space"}
          </Button>
          <Button variant="ghost" onClick={onClose} disabled={isSubmitting} className="rounded-sm px-2 text-muted">
            Cancel
          </Button>
        </div>
      </div>
    </form>
  );
}
