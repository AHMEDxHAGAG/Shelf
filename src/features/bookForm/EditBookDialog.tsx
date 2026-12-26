import { Input, Textarea } from "@/ui/Fields";
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { ApiError, api } from "@/api/client";
import type { components } from "@/api/generated/schema";
import { Button, Dialog, ErrorBanner } from "@/ui";

type Book = components["schemas"]["Book"];
type Candidate = components["schemas"]["Candidate"];
type Cover = components["schemas"]["Cover"];
type Decision = components["schemas"]["Decision"];
type MetadataPatch = components["schemas"]["MetadataPatch"];

export interface EditBookCoverPickerHelpers {
  cover: Cover | null;
  title: string;
  coverId: string | null;
  coverUrl: string | null;
  onChange: (cover: Cover | null) => void;
  onBusyChange: (busy: boolean) => void;
  disabled: boolean;
}

export interface EditBookDialogProps {
  open: boolean;
  onClose: () => void;
  spaceId: string;
  book: Book;
  onSaved: (book: Book) => void;
  renderCoverPicker?: (helpers: EditBookCoverPickerHelpers) => ReactNode;
}

const MAX_TITLE_LENGTH = 300;
const MAX_AUTHOR_LENGTH = 300;
const MAX_DESCRIPTION_LENGTH = 10_000;

export function EditBookDialog({
  open,
  onClose,
  spaceId,
  book: initial,
  onSaved,
  renderCoverPicker,
}: EditBookDialogProps) {
  const [book, setBaseline] = useState(initial);
  const [conflict, setConflict] = useState(false);
  const [title, setTitle] = useState(book.title);
  const [author, setAuthor] = useState(book.author);
  const [description, setDescription] = useState(book.description ?? "");
  const [olWorkId, setOlWorkId] = useState(book.ol_work_id ?? "");
  const [cover, setCover] = useState<Cover | null>(book.cover);
  const [coverBusy, setCoverBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [possibleDuplicate, setPossibleDuplicate] = useState<{
    candidates: Candidate[];
    digest: string;
  } | null>(null);
  const [deletedMatch, setDeletedMatch] = useState<{
    matchedBy: "ol_work_id" | "isbn13" | "ol_edition_id" | "title_author";
    candidates: Candidate[];
    digest: string;
  } | null>(null);

  const wasOpenRef = useRef(false);
  const initializedBookIdRef = useRef<string | null>(null);
  const titleId = useId();
  const authorId = useId();
  const descriptionId = useId();
  const workIdId = useId();

  useEffect(() => {
    if (!open) {
      wasOpenRef.current = false;
      initializedBookIdRef.current = null;
      return;
    }
    if (!wasOpenRef.current || initializedBookIdRef.current !== initial.id) {
      wasOpenRef.current = true;
      setBaseline(initial);
      setConflict(false);
      initializedBookIdRef.current = initial.id;
      setTitle(initial.title);
      setAuthor(initial.author);
      setDescription(initial.description ?? "");
      setOlWorkId(initial.ol_work_id ?? "");
      setCover(initial.cover);
      setSaving(false);
      setError(null);
      setPossibleDuplicate(null);
      setDeletedMatch(null);
    }
  }, [open, initial]);

  async function reloadLatest() {
    setSaving(true);
    try {
      const { data } = await api.GET("/spaces/{spaceId}/books/{bookId}", {
        params: { path: { spaceId, bookId: book.id } }, cache: "no-store",
      });
      if (!data) throw new Error();
      if (title === book.title) setTitle(data.title);
      if (author === book.author) setAuthor(data.author);
      if (description === (book.description ?? "")) setDescription(data.description ?? "");
      if (olWorkId === (book.ol_work_id ?? "")) setOlWorkId(data.ol_work_id ?? "");
      if (cover?.id === book.cover?.id) setCover(data.cover);
      setBaseline(data);
      setConflict(false);
      setError(null);
    } catch {
      setError("Could not load the latest version. Your draft is still here.");
    } finally {
      setSaving(false);
    }
  }

  function clearIdentityConflicts() {
    if (error) setError(null);
    if (possibleDuplicate) setPossibleDuplicate(null);
    if (deletedMatch) setDeletedMatch(null);
  }

  async function submitPatch(decision?: Decision) {
    if (saving || coverBusy) return;

    const trimmedTitle = title.trim();
    const trimmedAuthor = author.trim();
    const trimmedDescription = description.trim();
    const trimmedWorkId = olWorkId.trim();

    if (!trimmedTitle) {
      setError("Title is required.");
      return;
    }
    if (Array.from(trimmedTitle).length > MAX_TITLE_LENGTH) {
      setError(`Title must be ${MAX_TITLE_LENGTH} characters or fewer.`);
      return;
    }
    if (!trimmedAuthor) {
      setError("Author is required.");
      return;
    }
    if (Array.from(trimmedAuthor).length > MAX_AUTHOR_LENGTH) {
      setError(`Author must be ${MAX_AUTHOR_LENGTH} characters or fewer.`);
      return;
    }
    if (Array.from(trimmedDescription).length > MAX_DESCRIPTION_LENGTH) {
      setError(`Description must be ${MAX_DESCRIPTION_LENGTH} characters or fewer.`);
      return;
    }

    const fields: MetadataPatch = {};
    if (trimmedTitle !== book.title) fields.title = trimmedTitle;
    if (trimmedAuthor !== book.author) fields.author = trimmedAuthor;
    const nextDescription = trimmedDescription || null;
    if (nextDescription !== book.description) fields.description = nextDescription;
    const nextWorkId = trimmedWorkId || null;
    if (nextWorkId !== book.ol_work_id) fields.ol_work_id = nextWorkId;
    const nextCoverId = cover?.id ?? null;
    if (nextCoverId !== (book.cover?.id ?? null)) fields.cover_id = nextCoverId;

    if (Object.keys(fields).length === 0) {
      onClose();
      return;
    }

    setSaving(true);
    setError(null);
    setPossibleDuplicate(null);
    setDeletedMatch(null);
    try {
      const { data } = await api.PATCH("/spaces/{spaceId}/books/{bookId}", {
        params: { path: { spaceId, bookId: book.id } },
        body: {
          version: book.version,
          fields,
          ...(decision ? { decision } : {}),
        },
      });
      if (!data) throw new Error("Could not save book details.");
      onSaved(data);
    } catch (cause) {
      if (cause instanceof ApiError && cause.code === "stale_version") {
        setConflict(true);
        setError("This book changed elsewhere. Reload the latest version to review changes before saving.");
      } else if (
        cause instanceof ApiError &&
        cause.payload.code === "possible_duplicate"
      ) {
        setPossibleDuplicate({
          candidates: cause.payload.details.candidates,
          digest: cause.payload.details.digest,
        });
      } else if (
        cause instanceof ApiError &&
        cause.payload.code === "deleted_match"
      ) {
        setDeletedMatch({
          matchedBy: cause.payload.details.matched_by,
          candidates: cause.payload.details.candidates,
          digest: cause.payload.details.digest,
        });
      } else if (cause instanceof ApiError && cause.code === "duplicate_book") {
        setError("Another book on this shelf already uses that identifier.");
      } else if (cause instanceof ApiError && cause.code === "identity_conflict") {
        setError("The Open Library work ID conflicts with another book or edition.");
      } else {
        setError(cause instanceof ApiError ? cause.message : "Could not save book details.");
      }
    } finally {
      setSaving(false);
    }
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void submitPatch();
  }

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Edit book details"
      description="Update the title, author, description, or cover for this book."
      size="lg"
      dismissible={!saving}
    >
      <form onSubmit={handleSubmit} noValidate className="space-y-5">
        {conflict && (
          <Button type="button" variant="secondary" size="sm" disabled={saving} onClick={() => void reloadLatest()}>
            Reload latest and keep my edits
          </Button>
        )}
        {error ? <ErrorBanner message={error} onDismiss={() => setError(null)} /> : null}

        {possibleDuplicate ? (
          <div
            role="alert"
            aria-label="Possible duplicate title and author"
            className="space-y-3 rounded-xl border border-accent/40 bg-accent/10 p-4"
          >
            <p className="text-sm font-medium text-ink">
              Another book on this shelf already has the same title and author.
              Save these changes anyway as a distinct book?
            </p>
            <div className="flex flex-wrap gap-2">
              <Button
                size="sm"
                variant="primary"
                disabled={saving || coverBusy}
                onClick={() =>
                  void submitPatch({
                    confirm_distinct: true,
                    digest: possibleDuplicate.digest,
                  })
                }
              >
                {saving ? "Saving..." : "Save as distinct book"}
              </Button>
              <Button
                size="sm"
                variant="secondary"
                disabled={saving}
                onClick={() => setPossibleDuplicate(null)}
              >
                Keep editing
              </Button>
            </div>
          </div>
        ) : null}

        {deletedMatch ? (
          <div
            role="alert"
            aria-label="Matching book found in trash"
            className="space-y-3 rounded-xl border border-accent/40 bg-accent/10 p-4"
          >
            <p className="text-sm font-medium text-ink">
              A deleted book in the trash already matches this{" "}
              {deletedMatch.matchedBy === "ol_work_id"
                ? "Open Library work ID"
                : deletedMatch.matchedBy === "isbn13"
                  ? "ISBN-13"
                  : deletedMatch.matchedBy === "ol_edition_id"
                    ? "Open Library edition ID"
                    : "title and author"}
              . Save these changes anyway?
            </p>
            {deletedMatch.candidates.length > 0 ? (
              <ul className="space-y-1 text-xs text-muted">
                {deletedMatch.candidates.map((candidate) => (
                  <li key={candidate.book.id} dir="auto">
                    {candidate.book.title} — {candidate.book.author}
                  </li>
                ))}
              </ul>
            ) : null}
            <div className="flex flex-wrap gap-2">
              <Button
                size="sm"
                variant="primary"
                disabled={saving || coverBusy}
                onClick={() =>
                  void submitPatch({
                    create_new_after_delete: true,
                    digest: deletedMatch.digest,
                  })
                }
              >
                {saving ? "Saving..." : "Save changes anyway"}
              </Button>
              <Button
                size="sm"
                variant="secondary"
                disabled={saving}
                onClick={() => setDeletedMatch(null)}
              >
                Keep editing
              </Button>
            </div>
          </div>
        ) : null}

        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label htmlFor={titleId} className="block text-sm font-medium text-ink">
              Title <span className="text-accent">*</span>
            </label>
            <Input
              id={titleId}
              type="text"
              required
              value={title}
              disabled={saving}
              onChange={(event) => {
                setTitle(event.target.value);
                clearIdentityConflicts();
              }}
              className="mt-1.5 min-h-11 w-full rounded-lg border border-line bg-canvas/50 px-3.5 py-2 text-sm text-ink focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent"
            />
          </div>

          <div>
            <label htmlFor={authorId} className="block text-sm font-medium text-ink">
              Author <span className="text-accent">*</span>
            </label>
            <Input
              id={authorId}
              type="text"
              required
              value={author}
              disabled={saving}
              onChange={(event) => {
                setAuthor(event.target.value);
                clearIdentityConflicts();
              }}
              className="mt-1.5 min-h-11 w-full rounded-lg border border-line bg-canvas/50 px-3.5 py-2 text-sm text-ink focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent"
            />
          </div>
        </div>

        <div>
          <label htmlFor={descriptionId} className="block text-sm font-medium text-ink">
            Description <span className="font-normal text-muted">(optional)</span>
          </label>
          <Textarea
            id={descriptionId}
            rows={3}
            value={description}
            disabled={saving}
            onChange={(event) => {
              setDescription(event.target.value);
              if (error) setError(null);
            }}
            className="mt-1.5 w-full rounded-lg border border-line bg-canvas/50 px-3.5 py-2 text-sm text-ink focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent"
          />
        </div>

        <details
          open={Boolean(olWorkId.trim())}
          className="rounded-lg border border-line/70 bg-canvas/35 px-3.5 py-2.5"
        >
          <summary className="cursor-pointer text-xs font-medium text-muted hover:text-ink">
            Advanced catalog IDs
          </summary>
          <div className="mt-3">
            <label htmlFor={workIdId} className="block text-sm font-medium text-ink">
              Open Library work ID <span className="font-normal text-muted">(optional)</span>
            </label>
            <Input
              id={workIdId}
              type="text"
              value={olWorkId}
              disabled={saving}
              onChange={(event) => {
                setOlWorkId(event.target.value);
                clearIdentityConflicts();
              }}
              placeholder="e.g. OL45804W"
              className="mt-1.5 min-h-11 w-full rounded-lg border border-line bg-canvas/50 px-3.5 py-2 text-sm text-ink placeholder:text-muted/70 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent"
            />
          </div>
        </details>

        {renderCoverPicker ? (
          <div>
            {renderCoverPicker({
              cover,
              title,
              coverId: cover?.id ?? null,
              coverUrl: cover?.public_url ?? null,
              onChange: setCover,
              onBusyChange: setCoverBusy,
              disabled: saving,
            })}
          </div>
        ) : null}

        <div className="flex flex-col-reverse gap-2 border-t border-line/80 pt-4 sm:flex-row sm:justify-end">
          <Button variant="secondary" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" disabled={saving || coverBusy}>
            {saving ? "Saving..." : "Save changes"}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
