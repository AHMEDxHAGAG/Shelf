import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react";
import type { components } from "@/api/generated/schema";
import { Button, Dialog, ErrorBanner } from "@/ui";
import { parseOptionalIsbn13 } from "./isbn";

type BookDraft = components["schemas"]["BookDraft"];

interface ChapterRow {
  key: string;
  title: string;
}

export interface ManualBookDialogProps {
  open: boolean;
  onClose: () => void;
  onSubmit: (draft: BookDraft) => Promise<void> | void;
  isSubmitting?: boolean;
  error?: string | null;
}

let rowCounter = 0;

function createChapterRow(title = ""): ChapterRow {
  rowCounter += 1;
  return {
    key: `chapter-${rowCounter}`,
    title,
  };
}

function createInitialRows(): ChapterRow[] {
  return [createChapterRow(), createChapterRow()];
}

const DEFAULT_EDITION_LABEL = "Default Edition";
const MAX_TITLE_LENGTH = 300;
const MAX_AUTHOR_LENGTH = 300;
const MAX_DESCRIPTION_LENGTH = 10_000;
const MAX_EDITION_LABEL_LENGTH = 200;
const MAX_PAGES = 100_000;
const MAX_CHAPTER_TITLE_LENGTH = 500;
const MAX_CHAPTERS = 1_000;

export function ManualBookDialog({
  open,
  onClose,
  onSubmit,
  isSubmitting: externalSubmitting = false,
  error: externalError = null,
}: ManualBookDialogProps) {
  const [title, setTitle] = useState("");
  const [author, setAuthor] = useState("");
  const [description, setDescription] = useState("");
  const [editionLabel, setEditionLabel] = useState(DEFAULT_EDITION_LABEL);
  const [isbn13, setIsbn13] = useState("");
  const [pages, setPages] = useState("");
  const [chapterRows, setChapterRows] = useState<ChapterRow[]>(createInitialRows);
  const [localError, setLocalError] = useState<string | null>(null);
  const [localSubmitting, setLocalSubmitting] = useState(false);
  const submitting = useRef(false);

  const titleInputRef = useRef<HTMLInputElement>(null);
  const chapterInputRefs = useRef<Map<string, HTMLInputElement>>(new Map());
  const addChapterRef = useRef<HTMLButtonElement>(null);
  const pendingFocusKeyRef = useRef<string | null>(null);

  const titleId = useId();
  const authorId = useId();
  const descriptionId = useId();
  const editionLabelId = useId();
  const isbnId = useId();
  const pagesId = useId();
  const chaptersHintId = useId();

  useEffect(() => {
    if (open) {
      setTitle("");
      setAuthor("");
      setDescription("");
      setEditionLabel(DEFAULT_EDITION_LABEL);
      setIsbn13("");
      setPages("");
      setChapterRows(createInitialRows());
      setLocalError(null);
      setLocalSubmitting(false);
      pendingFocusKeyRef.current = null;
    }
  }, [open]);

  useEffect(() => {
    const key = pendingFocusKeyRef.current;
    if (!key) return;
    const input = chapterInputRefs.current.get(key);
    if (input) {
      input.focus();
      pendingFocusKeyRef.current = null;
    }
  }, [chapterRows]);

  const busy = localSubmitting || externalSubmitting;
  const displayedError = localError ?? externalError;
  const nonEmptyChapterCount = chapterRows.filter((row) => row.title.trim().length > 0).length;

  function handleAddChapter() {
    if (chapterRows.length >= MAX_CHAPTERS) {
      setLocalError(`An edition can have at most ${MAX_CHAPTERS} chapters.`);
      return;
    }
    const newRow = createChapterRow();
    pendingFocusKeyRef.current = newRow.key;
    setChapterRows((current) => [...current, newRow]);
    if (localError) setLocalError(null);
  }

  function handleRenameChapter(key: string, nextTitle: string) {
    setChapterRows((current) =>
      current.map((row) => (row.key === key ? { ...row, title: nextTitle } : row)),
    );
    if (localError) setLocalError(null);
  }

  function handleMoveChapter(index: number, direction: -1 | 1) {
    const targetIndex = index + direction;
    pendingFocusKeyRef.current = chapterRows[index]?.key ?? null;
    setChapterRows((current) => {
      if (targetIndex < 0 || targetIndex >= current.length) return current;
      const next = [...current];
      const currentItem = next[index];
      const targetItem = next[targetIndex];
      if (!currentItem || !targetItem) return current;
      next[index] = targetItem;
      next[targetIndex] = currentItem;
      return next;
    });
  }

  function handleRemoveChapter(key: string) {
    const index = chapterRows.findIndex((row) => row.key === key);
    pendingFocusKeyRef.current = chapterRows[index + 1]?.key ?? chapterRows[index - 1]?.key ?? null;
    if (!pendingFocusKeyRef.current) addChapterRef.current?.focus();
    setChapterRows((current) => current.filter((row) => row.key !== key));
    chapterInputRefs.current.delete(key);
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current || externalSubmitting) return;

    const trimmedTitle = title.trim();
    const trimmedAuthor = author.trim();
    const trimmedDescription = description.trim();
    const trimmedEditionLabel = editionLabel.trim();
    const trimmedPages = pages.trim();

    if (!trimmedTitle) {
      setLocalError("Title is required.");
      titleInputRef.current?.focus();
      return;
    }
    if (Array.from(trimmedTitle).length > MAX_TITLE_LENGTH) {
      setLocalError(`Title must be ${MAX_TITLE_LENGTH} characters or fewer.`);
      return;
    }
    if (!trimmedAuthor) {
      setLocalError("Author is required.");
      return;
    }
    if (Array.from(trimmedAuthor).length > MAX_AUTHOR_LENGTH) {
      setLocalError(`Author must be ${MAX_AUTHOR_LENGTH} characters or fewer.`);
      return;
    }
    if (Array.from(trimmedDescription).length > MAX_DESCRIPTION_LENGTH) {
      setLocalError(`Description must be ${MAX_DESCRIPTION_LENGTH} characters or fewer.`);
      return;
    }
    if (!trimmedEditionLabel) {
      setLocalError("Edition label is required.");
      return;
    }
    if (Array.from(trimmedEditionLabel).length > MAX_EDITION_LABEL_LENGTH) {
      setLocalError(`Edition label must be ${MAX_EDITION_LABEL_LENGTH} characters or fewer.`);
      return;
    }

    let parsedPages: number | null = null;
    if (trimmedPages.length > 0) {
      const numericPages = Number(trimmedPages);
      if (
        !Number.isInteger(numericPages) ||
        numericPages < 1 ||
        numericPages > MAX_PAGES
      ) {
        setLocalError(`Pages must be a whole number between 1 and ${MAX_PAGES.toLocaleString()}.`);
        return;
      }
      parsedPages = numericPages;
    }

    const parsedIsbn = parseOptionalIsbn13(isbn13);
    if (!parsedIsbn.ok) {
      setLocalError(parsedIsbn.error);
      return;
    }

    const chapters = chapterRows
      .map((row) => row.title.trim())
      .filter((chapterTitle) => chapterTitle.length > 0);

    if (chapters.some((chapterTitle) => Array.from(chapterTitle).length > MAX_CHAPTER_TITLE_LENGTH)) {
      setLocalError(`Each chapter title must be ${MAX_CHAPTER_TITLE_LENGTH} characters or fewer.`);
      return;
    }

    const draft: BookDraft = {
      title: trimmedTitle,
      author: trimmedAuthor,
      description: trimmedDescription.length > 0 ? trimmedDescription : null,
      ol_work_id: null,
      cover_id: null,
      edition: {
        label: trimmedEditionLabel,
        isbn13: parsedIsbn.value,
        ol_edition_id: null,
        pages: parsedPages,
        toc_source: "manual",
        chapters: chapters.map((chapterTitle) => ({ title: chapterTitle })),
      },
    };

    setLocalError(null);
    submitting.current = true;
    setLocalSubmitting(true);
    try {
      await onSubmit(draft);
    } catch (err: unknown) {
      if (err instanceof Error && err.message) {
        setLocalError(err.message);
      } else {
        setLocalError("Could not add the book. Please try again.");
      }
    } finally {
      submitting.current = false;
      setLocalSubmitting(false);
    }
  }

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Add a book manually"
      description="Enter book details, edition info, and optional chapters."
      size="lg"
      initialFocusRef={titleInputRef}
      dismissible={!busy}
    >
      <form onSubmit={(event) => void handleSubmit(event)} noValidate className="space-y-5">
        {displayedError ? <ErrorBanner message={displayedError} /> : null}

        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label htmlFor={titleId} className="block text-sm font-medium text-ink">
              Title <span className="text-accent">*</span>
            </label>
            <input
              ref={titleInputRef}
              id={titleId}
              type="text"
              required
              value={title}
              onChange={(event) => {
                setTitle(event.target.value);
                if (localError) setLocalError(null);
              }}
              placeholder="e.g. The Left Hand of Darkness"
              className="mt-1.5 min-h-11 w-full rounded-lg border border-line bg-canvas/50 px-3.5 py-2 text-base text-ink placeholder:text-muted/70 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent"
            />
          </div>

          <div>
            <label htmlFor={authorId} className="block text-sm font-medium text-ink">
              Author <span className="text-accent">*</span>
            </label>
            <input
              id={authorId}
              type="text"
              required
              value={author}
              onChange={(event) => {
                setAuthor(event.target.value);
                if (localError) setLocalError(null);
              }}
              placeholder="e.g. Ursula K. Le Guin"
              className="mt-1.5 min-h-11 w-full rounded-lg border border-line bg-canvas/50 px-3.5 py-2 text-base text-ink placeholder:text-muted/70 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent"
            />
          </div>
        </div>

        <div className="grid gap-4 sm:grid-cols-[1fr_9rem]">
          <div>
            <label htmlFor={editionLabelId} className="block text-sm font-medium text-ink">
              Edition label <span className="text-accent">*</span>
            </label>
            <input
              id={editionLabelId}
              type="text"
              required
              value={editionLabel}
              onChange={(event) => {
                setEditionLabel(event.target.value);
                if (localError) setLocalError(null);
              }}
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
              max={MAX_PAGES}
              step={1}
              value={pages}
              onChange={(event) => {
                setPages(event.target.value);
                if (localError) setLocalError(null);
              }}
              placeholder="e.g. 304"
              className="mt-1.5 min-h-11 w-full rounded-lg border border-line bg-canvas/50 px-3.5 py-2 text-base text-ink placeholder:text-muted/70 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent"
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
            onChange={(event) => {
              setIsbn13(event.target.value);
              if (localError) setLocalError(null);
            }}
            placeholder="e.g. 9780441478125"
            className="mt-1.5 min-h-11 w-full rounded-lg border border-line bg-canvas/50 px-3.5 py-2 text-sm text-ink placeholder:text-muted/70 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent sm:max-w-xs"
          />
        </div>

        <div>
          <label htmlFor={descriptionId} className="block text-sm font-medium text-ink">
            Description <span className="font-normal text-muted">(optional)</span>
          </label>
          <textarea
            id={descriptionId}
            rows={2}
            value={description}
            onChange={(event) => {
              setDescription(event.target.value);
              if (localError) setLocalError(null);
            }}
            placeholder="Short synopsis or reading note"
            className="mt-1.5 w-full rounded-lg border border-line bg-canvas/50 px-3.5 py-2 text-base text-ink placeholder:text-muted/70 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent"
          />
        </div>

        <fieldset aria-describedby={chaptersHintId} className="space-y-3 border-t border-line/80 pt-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <legend className="text-sm font-medium text-ink">Chapters</legend>
              <p id={chaptersHintId} className="mt-0.5 text-xs text-muted">
                {nonEmptyChapterCount === 0
                  ? "No chapters yet — blank rows are skipped on save."
                  : `${nonEmptyChapterCount} ${nonEmptyChapterCount === 1 ? "chapter" : "chapters"} will be saved (blank rows are skipped).`}
              </p>
            </div>
            <Button
              variant="secondary"
              size="sm"
              ref={addChapterRef}
              onClick={handleAddChapter}
              disabled={busy || chapterRows.length >= MAX_CHAPTERS}
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              <span>Add chapter</span>
            </Button>
          </div>

          {chapterRows.length > 0 ? (
            <ol className="space-y-2">
              {chapterRows.map((row, index) => (
                <li key={row.key} className="flex items-center gap-1.5 sm:gap-2">
                  <span className="w-6 shrink-0 text-right text-xs font-medium text-muted tabular-nums">
                    {index + 1}.
                  </span>
                  <input
                    ref={(element) => {
                      if (element) {
                        chapterInputRefs.current.set(row.key, element);
                      } else {
                        chapterInputRefs.current.delete(row.key);
                      }
                    }}
                    type="text"
                    aria-label={`Chapter ${index + 1} title`}
                    value={row.title}
                    onChange={(event) => handleRenameChapter(row.key, event.target.value)}
                    placeholder={`Chapter ${index + 1}`}
                    className="min-h-11 min-w-0 flex-1 rounded-lg border border-line bg-canvas/50 px-3 py-2 text-sm text-ink placeholder:text-muted/70 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent"
                  />
                  <div className="flex shrink-0 items-center gap-0.5">
                    <Button
                      variant="ghost"
                      size="sm"
                      aria-label={`Move chapter ${index + 1} up`}
                      disabled={busy || index === 0}
                      onClick={() => handleMoveChapter(index, -1)}
                      className="h-11 w-11 p-0 text-muted hover:text-ink"
                    >
                      <ArrowUp className="h-4 w-4" aria-hidden="true" />
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      aria-label={`Move chapter ${index + 1} down`}
                      disabled={busy || index === chapterRows.length - 1}
                      onClick={() => handleMoveChapter(index, 1)}
                      className="h-11 w-11 p-0 text-muted hover:text-ink"
                    >
                      <ArrowDown className="h-4 w-4" aria-hidden="true" />
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      aria-label={`Remove chapter ${index + 1}`}
                      disabled={busy}
                      onClick={() => handleRemoveChapter(row.key)}
                      className="h-11 w-11 p-0 text-muted hover:text-accent"
                    >
                      <Trash2 className="h-4 w-4" aria-hidden="true" />
                    </Button>
                  </div>
                </li>
              ))}
            </ol>
          ) : (
            <p className="rounded-lg border border-dashed border-line px-4 py-3 text-center text-sm text-muted">
              No chapter rows. Use &ldquo;Add chapter&rdquo; to add one.
            </p>
          )}
        </fieldset>

        <div className="flex flex-col-reverse gap-2 border-t border-line/80 pt-4 sm:flex-row sm:justify-end">
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" disabled={busy}>
            {busy ? "Adding book..." : "Add book"}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
