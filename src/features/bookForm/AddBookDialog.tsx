import { inspectPdfPageCount, MAX_PDF_BYTES } from "../pdfs/api";
import { PdfCompressionControls } from "../pdfs/PdfCompressionControls";
import { formatPdfSize } from "../pdfs/pdfCompress";
import { pdfUploadManager } from "../pdfs/uploadManager";
import { Textarea } from "@/ui/Fields";
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { ArrowLeft } from "lucide-react";
import { ApiError, api } from "@/api/client";
import type { components } from "@/api/generated/schema";
import {
  ChapterEditor,
  MAX_CHAPTERS,
  MAX_CHAPTER_TITLE_LENGTH,
  PdfOutlineBanner,
  createChapterRow,
  rowsToChapterInputs,
  validateChapterPageRanges,
  type ChapterEditorRow,
} from "@/features/chapters";
import type { OpenLibraryTocEntry } from "@/lib/toc";
import { Button, Dialog, ErrorBanner } from "@/ui";
import { parseOptionalIsbn13 } from "./isbn";

type Book = components["schemas"]["Book"];
type BookDraft = components["schemas"]["BookDraft"];
type Candidate = components["schemas"]["Candidate"];
type Cover = components["schemas"]["Cover"];
type Decision = components["schemas"]["Decision"];
type Edition = components["schemas"]["Edition"];
type EditionDraft = components["schemas"]["EditionDraft"];
type Prefill = components["schemas"]["Prefill"];

export interface AddBookPrefill extends Prefill {
  ol_toc_entries?: readonly OpenLibraryTocEntry[];
}

export interface AddBookSearchStepHelpers {
  onSelectPrefill: (prefill: AddBookPrefill) => void;
  onSwitchToManual: () => void;
}

export interface AddBookCoverPickerHelpers {
  coverId: string | null;
  coverUrl: string | null;
  cover: Cover | null;
  title: string;
  providerCover: { provider: Prefill["provider"]; cover_ref: string } | null;
  onChange: (cover: Cover | null) => void;
  onBusyChange: (busy: boolean) => void;
  disabled: boolean;
}

export interface AddBookDialogProps {
  currentUserId?: string;
  shelfTarget?: import("@/features/library/layout").ShelfTarget;
  open: boolean;
  onClose: () => void;
  spaceId: string;
  canAddBooks?: boolean;
  canEditBooks?: boolean;
  canTrackProgress?: boolean;
  onCreated?: (book: Book) => void;
  onEditionAdded?: (bookId: string, edition: Edition) => void;
  onTrackExisting?: (bookId: string) => void;
  onRestoreDeleted?: (bookId: string, candidate: Candidate["book"]) => void;
  renderSearchStep?: (helpers: AddBookSearchStepHelpers) => ReactNode;
  renderCoverPicker?: (helpers: AddBookCoverPickerHelpers) => ReactNode;
  initialMode?: "search" | "manual";
  onOpenBulkPdfImport?: () => void;
}

type ConflictState =
  | {
      kind: "duplicate_book";
      matchedBy: "ol_work_id" | "isbn13" | "ol_edition_id";
      matchedValue?: string;
      candidates: Candidate[];
      actions: ("track_existing" | "add_edition")[];
    }
  | {
      kind: "possible_duplicate";
      candidates: Candidate[];
      actions: ("track_existing" | "confirm_distinct")[];
      digest: string;
    }
  | {
      kind: "deleted_match";
      matchedBy: "ol_work_id" | "isbn13" | "ol_edition_id" | "title_author";
      candidates: Candidate[];
      actions: ("restore" | "create_new_after_delete")[];
      digest: string;
    }
  | {
      kind: "identity_conflict";
      message: string;
      candidates: Candidate[];
    };

const DEFAULT_EDITION_LABEL = "Default Edition";
const MAX_TITLE_LENGTH = 300;
const MAX_AUTHOR_LENGTH = 300;
const MAX_DESCRIPTION_LENGTH = 10_000;
const MAX_EDITION_LABEL_LENGTH = 200;
const MAX_PAGES = 100_000;

function createInitialRows(): ChapterEditorRow[] {
  return [createChapterRow(), createChapterRow()];
}

function describeMatchField(field: "ol_work_id" | "isbn13" | "ol_edition_id" | "title_author"): string {
  switch (field) {
    case "ol_work_id":
      return "Open Library work ID";
    case "isbn13":
      return "ISBN-13";
    case "ol_edition_id":
      return "Open Library edition ID";
    case "title_author":
      return "title and author";
  }
}

export function AddBookDialog({
  currentUserId,
  shelfTarget,
  open,
  onClose,
  spaceId,
  canAddBooks = true,
  canEditBooks = false,
  canTrackProgress = false,
  onCreated,
  onEditionAdded,
  onTrackExisting,
  onRestoreDeleted,
  renderSearchStep,
  renderCoverPicker,
  initialMode,
  onOpenBulkPdfImport,
}: AddBookDialogProps) {
  const defaultMode: "search" | "manual" =
    renderSearchStep ? (initialMode ?? "search") : "manual";

  const [mode, setMode] = useState<"search" | "manual">(defaultMode);
  const [title, setTitle] = useState("");
  const [author, setAuthor] = useState("");
  const [description, setDescription] = useState("");
  const [olWorkId, setOlWorkId] = useState("");
  const [size, setSize] = useState<BookDraft["book_size"]>();
  const [cover, setCover] = useState<Cover | null>(null);
  const [providerCover, setProviderCover] = useState<AddBookCoverPickerHelpers["providerCover"]>(null);
  const [editionLabel, setEditionLabel] = useState(DEFAULT_EDITION_LABEL);
  const [isbn13, setIsbn13] = useState("");
  const [olEditionId, setOlEditionId] = useState("");
  const pdfPageCount = useRef(0);
  const [pdf, setPdf] = useState<File | null>(null);
  const [compressedPdf, setCompressedPdf] = useState<File | null>(null);
  const [compressingPdf, setCompressingPdf] = useState(false);
  const [attested, setAttested] = useState(false);
  const effectivePdf = compressedPdf ?? pdf;
  const isEpub = /\.epub$/i.test(pdf?.name ?? "");
  const [pages, setPages] = useState("");
  const [chapterRows, setChapterRows] = useState<ChapterEditorRow[]>(createInitialRows);
  const [tocSource, setTocSource] = useState<EditionDraft["toc_source"]>("manual");
  const [olTocEntries, setOlTocEntries] = useState<readonly OpenLibraryTocEntry[] | undefined>(undefined);
  const [coverBusy, setCoverBusy] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [conflict, setConflict] = useState<ConflictState | null>(null);
  const [pendingEditionBookId, setPendingEditionBookId] = useState<string | null>(null);

  const conflictRef = useRef<HTMLDivElement>(null);
  const submittingRef = useRef(false);
  const titleInputRef = useRef<HTMLInputElement>(null);
  const titleId = useId();
  const authorId = useId();
  const descriptionId = useId();
  const workIdId = useId();
  const editionLabelId = useId();
  const isbnId = useId();
  const olEditionIdId = useId();
  const pagesId = useId();
  const conflictHintId = useId();

  function resetDraftFields() {
    setTitle("");
    setAuthor("");
    setDescription("");
    setOlWorkId("");
    setSize(undefined);
    setCover(null);
    setProviderCover(null);
    setEditionLabel(DEFAULT_EDITION_LABEL);
    setIsbn13("");
    setOlEditionId("");
    setPdf(null);
    setCompressedPdf(null);
    setCompressingPdf(false);
    setAttested(false);
    setPages("");
    setChapterRows(createInitialRows());
    setTocSource("manual");
    setOlTocEntries(undefined);
    setError(null);
    setConflict(null);
  }

  useEffect(() => {
    if (!open) return;
    setMode(defaultMode);
    resetDraftFields();
    setSubmitting(false);
    setPendingEditionBookId(null);
  }, [open, defaultMode]);

  useEffect(() => {
    if (!open) return;
    if (mode === "manual") {
      titleInputRef.current?.focus();
    } else if (mode === "search") {
      const searchInput = document.getElementById("book-search-input");
      if (searchInput instanceof HTMLElement) {
        searchInput.focus({ preventScroll: true });
      }
    }
  }, [open, mode]);

  useEffect(() => {
    if (!open || !pdf || !isEpub) return;
    const controller = new AbortController();
    void import("../pdfs/privateEpub").then(m => m.inspectEpub(pdf, controller.signal)).then(meta => {
      if (controller.signal.aborted) return;
      setTitle(v => v.trim() ? v : meta.title.slice(0, MAX_TITLE_LENGTH));
      setAuthor(v => v.trim() ? v : meta.author.slice(0, MAX_AUTHOR_LENGTH));
      setPages(v => v.trim() ? v : String(meta.pageCount));
      setChapterRows(rows => rows.some(r => r.title.trim()) || meta.chapters.length > MAX_CHAPTERS
        ? rows : meta.chapters.map(c => createChapterRow(c.title, undefined, c.start_page, c.end_page)));
    }).catch(() => {
      if (!controller.signal.aborted) setError("Couldn’t read this EPUB. Choose an unlocked text-based edition.");
    });
    return () => controller.abort();
  }, [open, pdf, isEpub]);

  function clearFieldFeedback() {
    if (error) setError(null);
    if (conflict) setConflict(null);
  }

  function handleSelectPrefill(prefill: AddBookPrefill) {
    setTitle(prefill.title);
    setAuthor(prefill.author ?? "");
    setDescription(prefill.description ?? "");
    setSize(undefined);
    setCover(null);
    setProviderCover(prefill.cover_ref ? { provider: prefill.provider, cover_ref: prefill.cover_ref } : null);
    setOlWorkId(prefill.ol_work_id ?? "");
    const firstEdition = prefill.editions[0];
    const tocEdition = prefill.editions.find((ed) => ed.chapters.length > 0) ?? firstEdition;
    const resolvedIsbn =
      firstEdition?.isbn13 ??
      prefill.editions.find((ed) => ed.isbn13)?.isbn13 ??
      prefill.isbn13 ??
      "";
    setEditionLabel(firstEdition?.label ?? DEFAULT_EDITION_LABEL);
    setIsbn13(resolvedIsbn);
    setOlEditionId(firstEdition?.ol_edition_id ?? "");
    setPages(
      firstEdition?.pages != null
        ? String(firstEdition.pages)
        : prefill.pages != null
          ? String(prefill.pages)
          : "",
    );
    if (tocEdition && tocEdition.chapters.length > 0) {
      setChapterRows(
        tocEdition.chapters.map((ch) => createChapterRow(ch.title, undefined, ch.start_page, ch.end_page)),
      );
      setTocSource(tocEdition.toc_source);
    } else {
      setChapterRows(createInitialRows());
      setTocSource("manual");
    }
    const providerToc = tocEdition && tocEdition.chapters.length > 0
      ? tocEdition.chapters.map(({ title: chapterTitle }) => ({ title: chapterTitle, level: 0 }))
      : undefined;
    setOlTocEntries(prefill.ol_toc_entries ?? providerToc);
    setConflict(null);
    setError(null);
    setMode("manual");
  }

  function buildEditionDraft(): EditionDraft | string {
    const trimmedLabel = editionLabel.trim();
    if (!trimmedLabel) return "Edition label is required.";
    if (Array.from(trimmedLabel).length > MAX_EDITION_LABEL_LENGTH) {
      return `Edition label must be ${MAX_EDITION_LABEL_LENGTH} characters or fewer.`;
    }

    let parsedPages: number | null = null;
    const trimmedPages = pages.trim();
    if (trimmedPages.length > 0) {
      const numericPages = Number(trimmedPages);
      if (!Number.isInteger(numericPages) || numericPages < 1 || numericPages > MAX_PAGES) {
        return `Pages must be a whole number between 1 and ${MAX_PAGES.toLocaleString()}.`;
      }
      parsedPages = numericPages;
    }

    const parsedIsbn = parseOptionalIsbn13(isbn13);
    if (!parsedIsbn.ok) return parsedIsbn.error;

    const pageRangeError = validateChapterPageRanges(chapterRows, parsedPages);
    if (pageRangeError) return pageRangeError;

    const chapters = rowsToChapterInputs(chapterRows).map((ch) => ({
      title: ch.title,
      ...(ch.start_page != null ? { start_page: ch.start_page } : {}),
      ...(ch.end_page != null ? { end_page: ch.end_page } : {}),
    }));
    if (chapters.length > MAX_CHAPTERS) {
      return `An edition can have at most ${MAX_CHAPTERS.toLocaleString()} chapters.`;
    }
    if (chapters.some((ch) => Array.from(ch.title).length > MAX_CHAPTER_TITLE_LENGTH)) {
      return `Each chapter title must be ${MAX_CHAPTER_TITLE_LENGTH} characters or fewer.`;
    }

    return {
      label: trimmedLabel,
      isbn13: parsedIsbn.value,
      ol_edition_id: olEditionId.trim() || null,
      pages: parsedPages,
      toc_source: tocSource,
      chapters,
    };
  }

  function buildBookDraft(decision?: Decision): BookDraft | string {
    const trimmedTitle = title.trim();
    const trimmedAuthor = author.trim();
    const trimmedDescription = description.trim();
    const trimmedWorkId = olWorkId.trim();

    if (!trimmedTitle) {
      titleInputRef.current?.focus();
      return "Title is required.";
    }
    if (Array.from(trimmedTitle).length > MAX_TITLE_LENGTH) {
      return `Title must be ${MAX_TITLE_LENGTH} characters or fewer.`;
    }
    if (!trimmedAuthor) return "Author is required.";
    if (Array.from(trimmedAuthor).length > MAX_AUTHOR_LENGTH) {
      return `Author must be ${MAX_AUTHOR_LENGTH} characters or fewer.`;
    }
    if (Array.from(trimmedDescription).length > MAX_DESCRIPTION_LENGTH) {
      return `Description must be ${MAX_DESCRIPTION_LENGTH} characters or fewer.`;
    }

    const edition = buildEditionDraft();
    if (typeof edition === "string") return edition;

    return {
      title: trimmedTitle,
      author: trimmedAuthor,
      description: trimmedDescription || null,
      ol_work_id: trimmedWorkId || null,
      cover_id: cover?.id ?? null,
      ...(size ? { book_size: size } : {}),
      edition,
      ...(decision ? { decision } : {}),
    };
  }

  useEffect(() => {
    if (conflict) {
      conflictRef.current?.focus();
      conflictRef.current?.scrollIntoView?.({ block: "nearest" });
    }
  }, [conflict]);

  async function submitDraft(decision?: Decision) {
    if (submittingRef.current || coverBusy || compressingPdf || (conflict && !decision)) return;
    const draft = buildBookDraft(decision);
    if (typeof draft === "string") {
      setError(draft);
      return;
    }

    setError(null);
    submittingRef.current = true;
    setSubmitting(true);
    try {
      pdfPageCount.current = 0;
      if (effectivePdf) {
        if (!attested || !currentUserId) {
          setError("Confirm you have permission to share this PDF.");
          return;
        }
        if (!/\.(pdf|epub)$/i.test(effectivePdf.name) || effectivePdf.size < 5 || effectivePdf.size > MAX_PDF_BYTES || effectivePdf.name.length > 255) {
          setError("Choose a PDF or EPUB up to 50 MiB with a filename under 256 characters.");
          return;
        }
        const header = await effectivePdf.slice(0, 5).text().catch(() => "");
        pdfPageCount.current = isEpub || header === "%PDF-" ? await inspectPdfPageCount(effectivePdf) ?? 0 : 0;
        if (!pdfPageCount.current) {
          setError(isEpub ? "Couldn’t read this EPUB." : "Couldn’t read this PDF. Choose an unlocked PDF or remove the attachment.");
          return;
        }
      }
      if (!size && cover?.public_url) {
        const image = new Image();
        image.src = cover.public_url;
        try {
          await Promise.race([image.decode(), new Promise(resolve => setTimeout(resolve, 1500))]);
          if (image.naturalWidth > image.naturalHeight) draft.book_size = "landscape";
        } catch { /* A failed preview must not block adding a book. */ }
      }
      const { data } = await api.POST("/spaces/{spaceId}/books", {
        params: { path: { spaceId } },
        body: shelfTarget ? {
          ...draft,
          shelf_bay_id: shelfTarget.id,
          shelf_row_id: shelfTarget.rowId,
        } : draft,
      });
      if (!data) throw new Error("Could not add book.");
      setConflict(null);
      if (effectivePdf && currentUserId && data.editions[0]) {
        void pdfUploadManager.startUpload({
          userId: currentUserId, spaceId, bookId: data.id, editionId: data.editions[0].id,
          bookTitle: data.title, file: effectivePdf, legalAttestation: attested, pageCount: pdfPageCount.current,
        });
      }
      onCreated?.(data);
    } catch (cause) {
      if (cause instanceof ApiError && cause.status === 409) {
        const { payload } = cause;
        if (payload.code === "duplicate_book") {
          const matchedBy = payload.details.matched_by;
          const matchedValue =
            matchedBy === "ol_work_id"
              ? draft.ol_work_id
              : matchedBy === "isbn13"
                ? draft.edition.isbn13
                : draft.edition.ol_edition_id;
          setConflict({
            kind: "duplicate_book",
            matchedBy,
            matchedValue: matchedValue ?? undefined,
            candidates: payload.details.candidates,
            actions: payload.details.actions,
          });
          return;
        }
        if (payload.code === "possible_duplicate") {
          setConflict({
            kind: "possible_duplicate",
            candidates: payload.details.candidates,
            actions: payload.details.actions,
            digest: payload.details.digest,
          });
          return;
        }
        if (payload.code === "deleted_match") {
          setConflict({
            kind: "deleted_match",
            matchedBy: payload.details.matched_by,
            candidates: payload.details.candidates,
            actions: payload.details.actions,
            digest: payload.details.digest,
          });
          return;
        }
        if (payload.code === "identity_conflict") {
          setConflict({
            kind: "identity_conflict",
            message: cause.message,
            candidates: payload.details.candidates,
          });
          return;
        }
      }
      setError(cause instanceof ApiError ? cause.message : "Could not add the book. Please try again.");
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  }

  async function handleAddEditionToExisting(bookId: string) {
    if (pendingEditionBookId || compressingPdf) return;
    const edition = buildEditionDraft();
    if (typeof edition === "string") {
      setError(edition);
      return;
    }

    setError(null);
    setPendingEditionBookId(bookId);
    try {
      const { data } = await api.POST("/spaces/{spaceId}/books/{bookId}/editions", {
        params: { path: { spaceId, bookId } },
        body: edition,
      });
      if (!data) throw new Error("Could not add edition.");
      setConflict(null);
      if (effectivePdf && currentUserId && attested && effectivePdf.size <= MAX_PDF_BYTES) {
        void pdfUploadManager.startUpload({
          userId: currentUserId, spaceId, bookId, editionId: data.id, bookTitle: title,
          file: effectivePdf, legalAttestation: true, pageCount: pdfPageCount.current,
        });
      }
      onEditionAdded?.(bookId, data);
    } catch (cause) {
      if (cause instanceof ApiError && cause.code === "duplicate_book") {
        setError(
          "Another book or edition on this shelf already uses that ISBN-13 or Open Library edition ID. Update the edition details and try again.",
        );
      } else if (cause instanceof ApiError && cause.code === "identity_conflict") {
        setError(
          "Those edition identifiers conflict with another book on this shelf. Verify the ISBN-13 and Open Library edition ID.",
        );
      } else {
        setError(cause instanceof ApiError ? cause.message : "Could not add another edition.");
      }
    } finally {
      setPendingEditionBookId(null);
    }
  }

  function handleFormSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void submitDraft();
  }

  const canAttachEdition = canAddBooks || canEditBooks;

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Add a book"
      description={shelfTarget ? `Placing in ${shelfTarget.label}` : undefined}
      size="xl"
      initialFocusRef={mode === "manual" ? titleInputRef : undefined}
      dismissible={!submitting && !pendingEditionBookId}
    >
      <div className="space-y-5">
        {onOpenBulkPdfImport && currentUserId && canAddBooks && !submitting && !pendingEditionBookId ? (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line/80 bg-canvas/45 px-3.5 py-2 text-xs text-muted">
            <span>Have several private PDFs to add at once?</span>
            <button
              type="button"
              onClick={onOpenBulkPdfImport}
              className="font-medium text-accent hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
            >
              Bulk import PDFs
            </button>
          </div>
        ) : null}

        {error ? <ErrorBanner message={error} onDismiss={() => setError(null)} /> : null}

        {conflict ? (
          <div
            ref={conflictRef}
            tabIndex={-1}
            role="region"
            aria-label="Duplicate or conflict notice"
            className="space-y-3 rounded-xl border border-accent/40 bg-accent/10 p-4"
          >
            {conflict.kind === "duplicate_book" ? (
              <>
                <h3 className="font-serif text-lg font-semibold text-ink">
                  Already on this shelf
                </h3>
                <p className="text-sm text-ink/90">
                  A book on this shelf matches this {describeMatchField(conflict.matchedBy)}
                  {conflict.matchedValue ? ` (${conflict.matchedValue})` : ""}.
                  {conflict.matchedBy !== "ol_work_id"
                    ? " Change the identifier if you meant to add a different edition."
                    : ""}
                </p>
              </>
            ) : conflict.kind === "possible_duplicate" ? (
              <>
                <h3 className="font-serif text-lg font-semibold text-ink">
                  Possible duplicate
                </h3>
                <p className="text-sm text-ink/90">
                  A book with this title and author is already on the shelf. Track the existing
                  book or add this anyway as a distinct book.
                </p>
              </>
            ) : conflict.kind === "deleted_match" ? (
              <>
                <h3 className="font-serif text-lg font-semibold text-ink">
                  Matching book found in trash
                </h3>
                <p className="text-sm text-ink/90">
                  A deleted book matches this {describeMatchField(conflict.matchedBy)}. Restore it
                  or create a new book.
                </p>
              </>
            ) : (
              <>
                <h3 className="font-serif text-lg font-semibold text-ink">
                  Conflicting book identifiers
                </h3>
                <p className="text-sm text-ink/90">
                  {conflict.message || "The Open Library work ID and ISBN point to different books. Please verify your metadata."}
                </p>
              </>
            )}

            {conflict.candidates.length > 0 ? (
              <ul className="space-y-2">
                {conflict.candidates.map((candidate) => (
                  <li
                    key={candidate.book.id}
                    className="space-y-2 rounded-lg border border-line bg-surface p-3"
                  >
                    <div>
                      <p dir="auto" className="font-serif text-base font-semibold text-ink">
                        {candidate.book.title}
                      </p>
                      <p dir="auto" className="text-xs text-muted">
                        {candidate.book.author}
                      </p>
                      {candidate.editions.length > 0 ? (
                        <p className="mt-1 text-xs text-muted">
                          Editions: {candidate.editions.map((ed) => ed.label).join(", ")}
                        </p>
                      ) : null}
                    </div>

                    <div className="flex flex-wrap gap-2">
                      {(conflict.kind === "duplicate_book" || conflict.kind === "possible_duplicate") &&
                      conflict.actions.includes("track_existing") &&
                      canTrackProgress &&
                      onTrackExisting ? (
                        <Button
                          size="sm"
                          variant="primary"
                          disabled={submitting || pendingEditionBookId !== null}
                          onClick={() => onTrackExisting(candidate.book.id)}
                        >
                          {conflict.kind === "possible_duplicate"
                            ? "Track existing book"
                            : "Track my progress"}
                        </Button>
                      ) : null}

                      {conflict.kind === "duplicate_book" &&
                      conflict.matchedBy === "ol_work_id" &&
                      conflict.actions.includes("add_edition") &&
                      canAttachEdition ? (
                        <Button
                          size="sm"
                          variant="secondary"
                          disabled={submitting || compressingPdf || pendingEditionBookId !== null}
                          onClick={() => void handleAddEditionToExisting(candidate.book.id)}
                        >
                          {pendingEditionBookId === candidate.book.id
                            ? "Adding edition..."
                            : "Add another edition"}
                        </Button>
                      ) : null}

                      {conflict.kind === "deleted_match" &&
                      conflict.actions.includes("restore") &&
                      onRestoreDeleted ? (
                        <Button
                          size="sm"
                          variant="primary"
                          onClick={() => onRestoreDeleted(candidate.book.id, candidate.book)}
                        >
                          Restore deleted book
                        </Button>
                      ) : null}
                    </div>
                  </li>
                ))}
              </ul>
            ) : null}

            <div className="flex flex-wrap gap-2 pt-1">
              {conflict.kind === "possible_duplicate" &&
              conflict.actions.includes("confirm_distinct") ? (
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={submitting || coverBusy}
                  onClick={() =>
                    void submitDraft({
                      confirm_distinct: true,
                      digest: conflict.digest,
                    })
                  }
                >
                  {submitting ? "Adding..." : "Add anyway as distinct book"}
                </Button>
              ) : null}

              {conflict.kind === "deleted_match" &&
              conflict.actions.includes("create_new_after_delete") ? (
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={submitting || coverBusy}
                  onClick={() =>
                    void submitDraft({
                      create_new_after_delete: true,
                      digest: conflict.digest,
                    })
                  }
                >
                  {submitting ? "Creating..." : "Create as new book"}
                </Button>
              ) : null}

              <Button
                size="sm"
                variant="ghost"
                disabled={submitting}
                onClick={() => {
                  setConflict(null);
                  titleInputRef.current?.focus();
                }}
              >
                Edit details
              </Button>
            </div>
          </div>
        ) : null}

        {renderSearchStep ? (
          <div hidden={mode !== "search"}>
            {renderSearchStep({
              onSelectPrefill: handleSelectPrefill,
              onSwitchToManual: () => {
                resetDraftFields();
                setMode("manual");
              },
            })}
          </div>
        ) : null}

        {mode === "manual" || !renderSearchStep ? (
          <form onSubmit={handleFormSubmit} noValidate className="space-y-5">
            {renderSearchStep ? (
              <div>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={submitting}
                  onClick={() => {
                    setConflict(null);
                    setError(null);
                    setMode("search");
                  }}
                  className="-ml-2 text-xs text-muted hover:text-ink"
                >
                  <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Back to search</span>
                </Button>
              </div>
            ) : null}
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
                    clearFieldFeedback();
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
                    clearFieldFeedback();
                  }}
                  placeholder="e.g. Ursula K. Le Guin"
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
                inputMode="text"
                value={isbn13}
                onChange={(event) => {
                  setIsbn13(event.target.value);
                  clearFieldFeedback();
                }}
                placeholder="e.g. 9780441478125"
                className="mt-1.5 min-h-11 w-full rounded-lg border border-line bg-canvas/50 px-3.5 py-2 text-sm text-ink placeholder:text-muted/70 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent sm:max-w-xs"
              />
            </div>

            {currentUserId && (
              <fieldset disabled={submitting} className="min-w-0 space-y-3 rounded-xl border border-line p-4">
                <legend className="px-1 text-sm font-medium">Private PDF or EPUB · optional</legend>
                {pdf ? (
                  <div className="space-y-2.5">
                    <div className="flex items-center gap-3 text-sm">
                      <span className="min-w-0 flex-1 truncate" title={pdf.name}>{pdf.name}</span>
                      <span className="shrink-0 tabular-nums text-xs text-muted">
                        {formatPdfSize(effectivePdf?.size ?? pdf.size)}
                      </span>
                      <button
                        type="button"
                        className="min-h-11 shrink-0 text-accent"
                        onClick={() => {
                          setPdf(null);
                          setCompressedPdf(null);
                          setCompressingPdf(false);
                          setAttested(false);
                          setError(null);
                        }}
                      >
                        {isEpub ? "Remove EPUB" : "Remove PDF"}
                      </button>
                    </div>
                    {!isEpub && <PdfCompressionControls
                      file={pdf}
                      disabled={submitting}
                      onEffectiveFileChange={(next) => setCompressedPdf(next === pdf ? null : next)}
                      onBusyChange={setCompressingPdf}
                    />}
                  </div>
                ) : (
                  <input type="file" aria-label="Attach PDF or EPUB" accept=".pdf,application/pdf,.epub,application/epub+zip"
                    className="block w-full min-w-0 text-sm file:mr-3 file:min-h-11 file:rounded-lg file:bg-accent file:px-4 file:text-canvas"
                    onChange={event => {
                      setPdf(event.target.files?.[0] ?? null);
                      setCompressedPdf(null);
                      setCompressingPdf(false);
                      setAttested(false);
                    }} />
                )}
                <p className="text-xs text-muted">Up to 50 MiB. Upload starts after the book is added and continues while you browse.</p>
                {isEpub ? <p className="text-xs text-muted">Book details and chapters fill empty fields. The embedded cover stays in the private reader.</p> : effectivePdf && effectivePdf.size <= MAX_PDF_BYTES ? (
                  <PdfOutlineBanner
                    file={effectivePdf}
                    hasExistingChapters={chapterRows.some((row) => row.title.trim().length > 0)}
                    disabled={submitting}
                    onDetectedPageCount={(detected) => {
                      setPages((prev) => (prev.trim() ? prev : String(detected)));
                    }}
                    onApplyOutline={(entries) => {
                      const nextRows = entries
                        .slice(0, MAX_CHAPTERS)
                        .map((entry) => createChapterRow(entry.title, undefined, entry.startPage, entry.endPage));
                      if (nextRows.length > 0) {
                        setChapterRows(nextRows);
                        setTocSource("manual");
                        if (error) setError(null);
                      }
                    }}
                  />
                ) : null}
                {pdf && <label className="flex items-start gap-3 text-sm">
                  <input type="checkbox" className="mt-1 size-4 shrink-0" checked={attested} onChange={e => setAttested(e.target.checked)} />
                  I confirm I have the legal right to upload this {isEpub ? "EPUB" : "PDF"} for private reading with members of this space.
                </label>}
              </fieldset>
            )}

            <fieldset>
              <legend className="text-sm font-medium">Shelf format</legend>
              <div className="mt-2 grid grid-cols-5 gap-1">
                {([["Auto", undefined, 16,22], ["Pocket","pocket",12,18], ["Standard","standard",16,23],
                  ["Large","large",21,28], ["Wide","landscape",28,19]] as const).map(([label, value, w, h]) =>
                  <button type="button" key={label} disabled={submitting} aria-pressed={size === value}
                    onClick={() => setSize(value)}
                    className="flex min-h-16 flex-col items-center justify-end gap-1 rounded-lg border border-line pb-2 text-xs text-muted aria-pressed:border-accent aria-pressed:bg-accent/10 aria-pressed:text-accent">
                    <span aria-hidden style={{width:w,height:h}} className="rounded-sm border border-l-[3px] border-current bg-current/10"/>
                    {label}
                  </button>)}
              </div>
              <p className="mt-1 text-xs text-muted">Auto follows the cover orientation. Wide suits albums and landscape books.</p>
            </fieldset>
              {renderCoverPicker ? (
                <div>
                  {renderCoverPicker({
                    cover,
                    title,
                    providerCover,
                    coverId: cover?.id ?? null,
                    coverUrl: cover?.public_url ?? null,
                    onChange: setCover,
                    onBusyChange: setCoverBusy,
                    disabled: submitting,
                  })}
                </div>
              ) : null}

            <details className="space-y-4 border-t border-line pt-4">
              <summary className="cursor-pointer text-sm font-medium text-accent">Description and edition details</summary>
            <div>
              <label htmlFor={descriptionId} className="block text-sm font-medium text-ink">
                Description <span className="font-normal text-muted">(optional)</span>
              </label>
              <Textarea
                id={descriptionId}
                rows={2}
                value={description}
                onChange={(event) => {
                  setDescription(event.target.value);
                  if (error) setError(null);
                }}
                placeholder="Short synopsis or reading note"
                className="mt-1.5 w-full bg-canvas/50"
              />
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
                      if (error) setError(null);
                    }}
                    className="mt-1.5 min-h-11 w-full rounded-lg border border-line bg-canvas/50 px-3.5 py-2 text-base text-ink focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent"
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
                      if (error) setError(null);
                    }}
                    placeholder="e.g. 304"
                    className="mt-1.5 min-h-11 w-full rounded-lg border border-line bg-canvas/50 px-3.5 py-2 text-base text-ink placeholder:text-muted/70 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent"
                  />
                </div>
              </div>

              <details
                open={Boolean(olWorkId.trim() || olEditionId.trim())}
                className="rounded-lg border border-line/70 bg-canvas/35 px-3.5 py-2.5"
              >
                <summary className="cursor-pointer text-xs font-medium text-muted hover:text-ink">
                  Advanced catalog IDs
                </summary>
                <div className="mt-3 grid gap-4 sm:grid-cols-2">
                  <div>
                    <label htmlFor={workIdId} className="block text-sm font-medium text-ink">
                      Open Library work ID <span className="font-normal text-muted">(optional)</span>
                    </label>
                    <input
                      id={workIdId}
                      type="text"
                      value={olWorkId}
                      onChange={(event) => {
                        setOlWorkId(event.target.value);
                        clearFieldFeedback();
                      }}
                      placeholder="e.g. OL45804W"
                      className="mt-1.5 min-h-11 w-full rounded-lg border border-line bg-canvas/50 px-3.5 py-2 text-sm text-ink placeholder:text-muted/70 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent"
                    />
                  </div>
                  <div>
                    <label htmlFor={olEditionIdId} className="block text-sm font-medium text-ink">
                      Open Library edition ID <span className="font-normal text-muted">(optional)</span>
                    </label>
                    <input
                      id={olEditionIdId}
                      type="text"
                      value={olEditionId}
                      onChange={(event) => {
                        setOlEditionId(event.target.value);
                        clearFieldFeedback();
                      }}
                      placeholder="e.g. OL7353617M"
                      className="mt-1.5 min-h-11 w-full rounded-lg border border-line bg-canvas/50 px-3.5 py-2 text-sm text-ink placeholder:text-muted/70 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent"
                    />
                  </div>
                </div>
              </details>
            </details>

            <ChapterEditor
              rows={chapterRows}
              tocSource={tocSource}
              olEntries={olTocEntries}
              maxPage={pages.trim() && Number.isInteger(Number(pages.trim())) ? Number(pages.trim()) : null}
              lookupKey={JSON.stringify([spaceId, title, author, isbn13, olEditionId, olWorkId])}
              onFetchChapters={async (signal) => {
                const parsedIsbn = parseOptionalIsbn13(isbn13);
                const validIsbn = parsedIsbn.ok ? parsedIsbn.value : null;
                const { data } = await api.GET("/spaces/{spaceId}/chapters/suggest", {
                  signal,
                  params: {
                    path: { spaceId },
                    query: {
                      title: title.trim(),
                      ...(author.trim() ? { author: author.trim() } : {}),
                      ...(olWorkId.trim() ? { ol_work_id: olWorkId.trim() } : {}),
                      ...(olEditionId.trim() ? { ol_edition_id: olEditionId.trim() } : {}),
                      ...(validIsbn ? { isbn13: validIsbn } : {}),
                    },
                  },
                });
                return {
                  chapters: data?.chapters ?? [],
                  source: data?.source ?? null,
                  match_level: data?.match_level ?? null,
                  source_label: data?.source_label ?? null,
                };
              }}
              canFetchChapters={Boolean(title.trim())}
              disabled={submitting}
              onChange={(nextRows, nextSource) => {
                setChapterRows(nextRows);
                setTocSource(nextSource);
                if (error) setError(null);
              }}
              className="border-t border-line/80 pt-5"
            />

            <div className="space-y-2 border-t border-line/80 pt-4">
              {conflict ? (
                <p id={conflictHintId} className="text-xs text-muted sm:text-right">
                  Resolve the duplicate notice above or click Edit details to continue.
                </p>
              ) : null}
              <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
                <Button variant="secondary" onClick={onClose} disabled={submitting}>
                  Cancel
                </Button>
                <Button
                  type="submit"
                  variant="primary"
                  aria-describedby={conflict ? conflictHintId : undefined}
                  disabled={
                    submitting ||
                    coverBusy ||
                    compressingPdf ||
                    Boolean(conflict) ||
                    (!!effectivePdf && (!attested || effectivePdf.size > MAX_PDF_BYTES))
                  }
                >
                  {submitting ? "Adding book..." : compressingPdf ? "Compressing PDF..." : "Add book"}
                </Button>
              </div>
            </div>
          </form>
        ) : null}
      </div>
    </Dialog>
  );
}
