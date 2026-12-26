import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from "react";
import { ApiError, api } from "@/api/client";
import type { components } from "@/api/generated/schema";
import { parseOptionalIsbn13 } from "@/features/bookForm/isbn";
import { Button, Dialog, ErrorBanner, SelectMenu } from "@/ui";

type Book = components["schemas"]["Book"];
type Edition = components["schemas"]["Edition"];
type Reader = components["schemas"]["Reader"];
type UpdateEdition = components["schemas"]["UpdateEdition"];

const MAX_EDITION_LABEL_LENGTH = 200;
const OL_EDITION_PATTERN = /^(?:\/books\/)?[Oo][Ll][0-9]+[Mm]$/;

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

export interface EditEditionModalProps {
  open: boolean;
  onClose: () => void;
  spaceId: string;
  bookId: string;
  edition: Edition;
  onUpdated: (edition: Edition) => void;
}

export function EditEditionModal({
  open,
  onClose,
  spaceId,
  bookId,
  edition: initial,
  onUpdated,
}: EditEditionModalProps) {
  const [edition, setBaseline] = useState(initial);
  const [conflict, setConflict] = useState(false);
  const [label, setLabel] = useState(edition.label);
  const [isbn13, setIsbn13] = useState(edition.isbn13 ?? "");
  const [olEditionId, setOlEditionId] = useState(edition.ol_edition_id ?? "");
  const [pages, setPages] = useState(edition.pages === null ? "" : String(edition.pages));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const wasOpenRef = useRef(false);
  const initializedEditionIdRef = useRef<string | null>(null);
  const labelId = useId();
  const isbnId = useId();
  const olEdId = useId();
  const pagesId = useId();

  useEffect(() => {
    if (!open) {
      wasOpenRef.current = false;
      initializedEditionIdRef.current = null;
      return;
    }
    if (!wasOpenRef.current || initializedEditionIdRef.current !== initial.id) {
      wasOpenRef.current = true;
      setBaseline(initial);
      setConflict(false);
      initializedEditionIdRef.current = initial.id;
      setLabel(initial.label);
      setIsbn13(initial.isbn13 ?? "");
      setOlEditionId(initial.ol_edition_id ?? "");
      setPages(initial.pages === null ? "" : String(initial.pages));
      setSaving(false);
      setError(null);
    }
  }, [open, initial]);

  async function reloadLatest() {
    setSaving(true);
    try {
      const { data } = await api.GET("/spaces/{spaceId}/books/{bookId}/editions/{editionId}", {
        params: { path: { spaceId, bookId, editionId: edition.id } }, cache: "no-store",
      });
      if (!data) throw new Error();
      if (label === edition.label) setLabel(data.label);
      if (isbn13 === (edition.isbn13 ?? "")) setIsbn13(data.isbn13 ?? "");
      if (olEditionId === (edition.ol_edition_id ?? "")) setOlEditionId(data.ol_edition_id ?? "");
      if (pages === String(edition.pages ?? "")) setPages(String(data.pages ?? ""));
      setBaseline(data);
      setConflict(false);
      setError(null);
    } catch {
      setError("Could not load the latest version. Your draft is still here.");
    } finally {
      setSaving(false);
    }
  }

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

    let nextPages: number | null = null;
    const trimmedPages = pages.trim();
    if (trimmedPages) {
      if (!/^\d+$/.test(trimmedPages)) {
        setError("Pages must be a whole number between 1 and 100,000.");
        return;
      }
      const numeric = Number(trimmedPages);
      if (!Number.isInteger(numeric) || numeric < 1 || numeric > 100_000) {
        setError("Pages must be a whole number between 1 and 100,000.");
        return;
      }
      nextPages = numeric;
    }

    const parsedIsbn = parseOptionalIsbn13(isbn13);
    if (!parsedIsbn.ok) {
      setError(parsedIsbn.error);
      return;
    }

    const trimmedOlEdition = olEditionId.trim();
    let nextOlEdition: string | null = null;
    if (trimmedOlEdition) {
      if (!OL_EDITION_PATTERN.test(trimmedOlEdition)) {
        setError("Enter a valid Open Library edition ID (e.g. OL7353617M), or leave it blank.");
        return;
      }
      nextOlEdition = trimmedOlEdition.replace(/^\/books\//, "").toUpperCase();
    }

    const body: UpdateEdition = { version: edition.version };
    let hasChange = false;
    if (trimmedLabel !== edition.label) {
      body.label = trimmedLabel;
      hasChange = true;
    }
    if (parsedIsbn.value !== edition.isbn13) {
      body.isbn13 = parsedIsbn.value;
      hasChange = true;
    }
    if (nextOlEdition !== edition.ol_edition_id) {
      body.ol_edition_id = nextOlEdition;
      hasChange = true;
    }
    if (nextPages !== edition.pages) {
      body.pages = nextPages;
      hasChange = true;
    }

    if (!hasChange) {
      onClose();
      return;
    }

    setSaving(true);
    setError(null);
    try {
      const { data } = await api.PATCH("/spaces/{spaceId}/books/{bookId}/editions/{editionId}", {
        params: { path: { spaceId, bookId, editionId: edition.id } },
        body,
      });
      if (!data) throw new Error("Could not update edition.");
      onUpdated(data);
    } catch (cause) {
      if (cause instanceof ApiError && cause.code === "stale_version") {
        setConflict(true);
        setError("This edition changed elsewhere. Reload the latest version to review changes before saving.");
      } else if (cause instanceof ApiError && cause.code === "duplicate_book") {
        setError("Another book or edition on this shelf already uses that ISBN or edition ID.");
      } else if (cause instanceof ApiError && cause.code === "identity_conflict") {
        setError("Those edition identifiers conflict with another book.");
      } else if (cause instanceof ApiError && cause.payload.code === "invalid_input") {
        const fields = cause.payload.details.fields.join(", ");
        setError(fields ? `Invalid edition field(s): ${fields}.` : cause.message);
      } else {
        setError(cause instanceof ApiError ? cause.message : "Could not update edition.");
      }
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Edit edition"
      description="Update the edition label, page count, ISBN, or Open Library edition ID."
      size="md"
      dismissible={!saving}
    >
      <form onSubmit={(event) => void handleSubmit(event)} noValidate className="space-y-4">
        {conflict && (
          <Button type="button" variant="secondary" size="sm" disabled={saving} onClick={() => void reloadLatest()}>
            Reload latest and keep my edits
          </Button>
        )}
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
              disabled={saving}
              onChange={(event) => {
                setLabel(event.target.value);
                if (error) setError(null);
              }}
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
              disabled={saving}
              onChange={(event) => {
                setPages(event.target.value);
                if (error) setError(null);
              }}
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
            disabled={saving}
            onChange={(event) => {
              setIsbn13(event.target.value);
              if (error) setError(null);
            }}
            className="mt-1.5 min-h-11 w-full rounded-lg border border-line bg-canvas/50 px-3.5 py-2 text-sm text-ink focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent sm:max-w-xs"
          />
        </div>

        <details
          open={Boolean(olEditionId.trim())}
          className="rounded-lg border border-line/70 bg-canvas/35 px-3.5 py-2.5"
        >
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
              disabled={saving}
              onChange={(event) => {
                setOlEditionId(event.target.value);
                if (error) setError(null);
              }}
              placeholder="e.g. OL7353617M"
              className="mt-1.5 min-h-11 w-full rounded-lg border border-line bg-canvas/50 px-3.5 py-2 text-sm text-ink placeholder:text-muted/70 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent"
            />
          </div>
        </details>

        <div className="flex flex-col-reverse gap-2 border-t border-line/80 pt-4 sm:flex-row sm:justify-end">
          <Button variant="secondary" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" disabled={saving}>
            {saving ? "Saving..." : "Save changes"}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

export interface DeleteEditionDialogProps {
  open: boolean;
  onClose: () => void;
  spaceId: string;
  book: Book;
  edition: Edition;
  readers: readonly Reader[];
  onDeleted: (editionId: string, migratedToEditionId: string | null) => void;
}

export function DeleteEditionDialog({
  open,
  onClose,
  spaceId,
  book,
  edition,
  readers,
  onDeleted,
}: DeleteEditionDialogProps) {
  const survivingEditions = useMemo(
    () => book.editions.filter((item) => item.id !== edition.id),
    [book.editions, edition.id],
  );
  const isLastEdition = survivingEditions.length === 0;
  const activeTrackingCount = useMemo(
    () => readers.filter((reader) => reader.edition_id === edition.id).length,
    [edition.id, readers],
  );

  const [targetEditionId, setTargetEditionId] = useState(survivingEditions[0]?.id ?? "");
  const [serverAffectedCount, setServerAffectedCount] = useState<number | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const wasOpenRef = useRef(false);
  const initializedEditionIdRef = useRef<string | null>(null);
  const targetSelectId = useId();

  useEffect(() => {
    if (!open) {
      wasOpenRef.current = false;
      initializedEditionIdRef.current = null;
      return;
    }
    if (!wasOpenRef.current || initializedEditionIdRef.current !== edition.id) {
      wasOpenRef.current = true;
      initializedEditionIdRef.current = edition.id;
      setTargetEditionId(survivingEditions[0]?.id ?? "");
      setServerAffectedCount(null);
      setDeleting(false);
      setError(null);
    } else if (
      targetEditionId &&
      !survivingEditions.some((item) => item.id === targetEditionId)
    ) {
      setTargetEditionId(survivingEditions[0]?.id ?? "");
    }
  }, [open, edition.id, survivingEditions, targetEditionId]);

  const affectedCount = Math.max(activeTrackingCount, serverAffectedCount ?? 0);
  const needsMigrationTarget = !isLastEdition && affectedCount > 0;
  const editionDisplayLabel = cleanEditionLabel(edition.label, book.title);

  async function handleDelete() {
    if (deleting || isLastEdition) return;
    if (needsMigrationTarget && !targetEditionId) {
      setError("Choose another edition to move tracking readers to.");
      return;
    }

    setDeleting(true);
    setError(null);
    try {
      await api.DELETE("/spaces/{spaceId}/books/{bookId}/editions/{editionId}", {
        params: {
          path: { spaceId, bookId: book.id, editionId: edition.id },
          query: {
            version: edition.version,
            ...(needsMigrationTarget && targetEditionId
              ? { target_edition_id: targetEditionId }
              : {}),
          },
        },
      });
      onDeleted(edition.id, needsMigrationTarget ? targetEditionId : null);
    } catch (cause) {
      if (cause instanceof ApiError && cause.payload.code === "confirmation_required") {
        setServerAffectedCount(cause.payload.details.affected_count);
      } else if (cause instanceof ApiError && cause.code === "last_edition") {
        setError("A book must keep at least one edition.");
      } else if (cause instanceof ApiError && cause.code === "stale_version") {
        setError("This edition changed elsewhere. Close and reopen to load the latest version.");
      } else {
        setError(cause instanceof ApiError ? cause.message : "Could not delete edition.");
      }
    } finally {
      setDeleting(false);
    }
  }

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Delete edition?"
      description={`Remove "${editionDisplayLabel}" from "${book.title}". Its chapters and any attached PDF will be permanently deleted.`}
      size="sm"
      dismissible={!deleting}
    >
      <div className="space-y-4">
        {error ? <ErrorBanner message={error} onDismiss={() => setError(null)} /> : null}

        {isLastEdition ? (
          <p
            role="alert"
            className="rounded-lg border border-line bg-canvas/70 px-3 py-2.5 text-sm text-ink"
          >
            This is the only edition of this book. Add another edition before deleting this one.
          </p>
        ) : needsMigrationTarget ? (
          <div
            role="alert"
            className="space-y-3 rounded-xl border border-accent/40 bg-accent/10 p-3.5"
          >
            <p className="text-sm text-ink">
              <strong>{affectedCount}</strong>{" "}
              {affectedCount === 1 ? "reader is" : "readers are"} currently tracking this edition
              {serverAffectedCount !== null && activeTrackingCount === 0
                ? " (including departed members)"
                : ""}
              . Deleting it will move them to the edition below and clear any page bookmark on this
              edition.
            </p>
            <div>
              <label htmlFor={targetSelectId} className="block text-xs font-medium text-ink">
                Move tracking readers to
              </label>
              <SelectMenu
                id={targetSelectId}
                value={targetEditionId}
                disabled={deleting}
                onChange={(value) => {
                  setTargetEditionId(value);
                  if (error) setError(null);
                }}
                options={survivingEditions.map((item) => ({
                  value: item.id,
                  label: cleanEditionLabel(item.label, book.title),
                }))}
                className="mt-1 w-full"
              />
            </div>
          </div>
        ) : null}

        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button variant="secondary" disabled={deleting} onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="danger"
            disabled={deleting || isLastEdition}
            onClick={() => void handleDelete()}
          >
            {deleting ? "Deleting..." : "Delete edition"}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
