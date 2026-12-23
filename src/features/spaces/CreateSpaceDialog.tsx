import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { ApiError, api } from "@/api/client";
import type { components } from "@/api/generated/schema";
import { Button, Dialog, ErrorBanner } from "@/ui";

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
  const hintId = useId();

  useEffect(() => {
    if (open) {
      setName("");
      setError(null);
      setIsSubmitting(false);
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

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="New space"
      description="Create a shared bookshelf for you and your friends."
      size="sm"
      initialFocusRef={inputRef}
      dismissible={!isSubmitting}
    >
      <form onSubmit={(event) => void handleSubmit(event)} noValidate className="space-y-5">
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
            placeholder="e.g. Weekend Book Club"
            aria-describedby={hintId}
            className="mt-1.5 min-h-11 w-full rounded-lg border border-line bg-canvas/50 px-3.5 py-2 text-base text-ink placeholder:text-muted/70 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent"
          />
          <div id={hintId} className="mt-1.5 flex items-center justify-between text-xs text-muted">
            <span>Between 1 and {SPACE_NAME_MAX_LENGTH} characters.</span>
            <span>
              {Array.from(name.trim()).length}/{SPACE_NAME_MAX_LENGTH}
            </span>
          </div>
        </div>

        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button variant="secondary" onClick={onClose} disabled={isSubmitting}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" disabled={isSubmitting}>
            {isSubmitting ? "Creating..." : "Create space"}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
