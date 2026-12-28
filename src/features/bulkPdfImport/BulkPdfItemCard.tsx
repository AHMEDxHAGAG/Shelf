import { useId } from "react";
import {
  AlertCircle,
  BookOpen,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  ImageOff,
  ListTree,
  Loader2,
  RefreshCw,
  Search,
  SkipForward,
  Trash2,
} from "lucide-react";
import { providerCoverPreviewUrl } from "@/features/search/coverPreview";
import { BookCover, Button, cx } from "@/ui";
import { Input, Textarea } from "@/ui/Fields";
import { PdfDestination } from "./PdfDestination";
import { formatDuplicateReason, formatFileSize } from "./metadata";
import type { BulkPdfItem, CoverChoice, Hit, IsbnCandidate } from "./types";

export interface BulkPdfItemCardProps {
  spaceId: string;
  books: readonly { id: string; title: string; author: string }[];
  onDestination(action: BulkPdfItem["pendingAction"]): void;
  item: BulkPdfItem;
  busy: boolean;
  canAttachEdition: boolean;
  canTrackProgress?: boolean;
  canOpenTrash?: boolean;
  onToggleSelect: (id: string) => void;
  onToggleExpand: (id: string) => void;
  onUpdateField: (
    id: string,
    patch: Partial<
      Pick<
        BulkPdfItem,
        | "title"
        | "titleSource"
        | "author"
        | "authorSource"
        | "description"
        | "isbn13"
        | "isbnSource"
        | "editionLabel"
        | "olWorkId"
        | "olEditionId"
        | "includeChapters"
        | "coverChoice"
      >
    >,
  ) => void;
  onSelectIsbnCandidate: (id: string, candidate: IsbnCandidate) => void;
  onToggleSubheadings: (id: string, includeSubheadings: boolean) => void;
  onToggleChapter: (id: string, chapterId: string) => void;
  onRenameChapter: (id: string, chapterId: string, title: string) => void;
  onApplyProviderChapters: (id: string, useProvider: boolean) => void;
  onLookupQueryChange: (id: string, query: string) => void;
  onSearchProvider: (id: string, mode?: "isbn" | "title") => void;
  onSelectProviderHit: (id: string, hit: Hit) => void;
  onRemove: (id: string) => void;
  onSkip: (id: string) => void;
  onRetry: (id: string, options?: { withoutCover?: boolean }) => void;
  onAttachExisting: (id: string, bookId: string) => void;
  onResolveConflict: (
    id: string,
    resolution:
      | { kind: "skip" }
      | { kind: "edit" }
      | { kind: "add_edition"; bookId: string }
      | { kind: "attach_existing"; bookId: string }
      | { kind: "confirm_distinct"; digest: string }
      | { kind: "create_new_after_delete"; digest: string }
      | { kind: "open_trash" },
  ) => void;
}

function titleSourceLabel(source: BulkPdfItem["titleSource"]): string {
  switch (source) {
    case "pdf_metadata":
      return "PDF metadata";
    case "first_page":
      return "Page 1";
    case "filename":
      return "Filename";
    case "provider":
      return "Provider";
    case "manual":
      return "Edited";
  }
}

function isbnSourceLabel(source: IsbnCandidate["source"]): string {
  switch (source) {
    case "metadata":
      return "metadata";
    case "front_matter":
      return "front matter";
    case "back_cover":
      return "back cover";
    case "filename":
      return "filename";
  }
}

function hitKey(hit: Hit): string {
  return `${hit.provider}:${hit.provider_id}`;
}

function renderStatusBadge(item: BulkPdfItem) {
  if (item.status === "inspecting") {
    return (
      <span className="inline-flex items-center gap-1 rounded-full border border-line bg-canvas px-2 py-0.5 text-[11px] font-medium text-muted">
        <Loader2 className="h-3 w-3 motion-safe:animate-spin" aria-hidden="true" />
        Inspecting…
      </span>
    );
  }
  if (item.status === "imported") {
    return (
      <span className="inline-flex items-center gap-1 rounded-full border border-[var(--shelf-reader-self-ring)]/35 bg-[var(--shelf-reader-self-soft)] px-2 py-0.5 text-[11px] font-medium text-[var(--shelf-reader-self-text)]">
        <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
        {item.attachedExisting ? "PDF attached" : "Imported"}
      </span>
    );
  }
  if (item.status === "skipped") {
    return (
      <span className="inline-flex items-center gap-1 rounded-full border border-line bg-canvas px-2 py-0.5 text-[11px] font-medium text-muted">
        <SkipForward className="h-3 w-3" aria-hidden="true" />
        Skipped
      </span>
    );
  }
  if (item.status === "conflict") {
    return (
      <span className="inline-flex items-center gap-1 rounded-full border border-warning-border bg-warning-soft px-2 py-0.5 text-[11px] font-medium text-warning-text">
        <AlertCircle className="h-3 w-3" aria-hidden="true" />
        Needs resolution
      </span>
    );
  }
  if (item.status === "error" || item.status === "invalid") {
    return (
      <span className="inline-flex items-center gap-1 rounded-full border border-danger-border bg-danger-soft px-2 py-0.5 text-[11px] font-medium text-danger-text">
        <AlertCircle className="h-3 w-3" aria-hidden="true" />
        {item.status === "invalid"
          ? "Invalid PDF"
          : item.createdBookId && item.failureStage === "pdf"
            ? "Book saved · PDF failed"
            : "Failed"}
      </span>
    );
  }
  if (item.status === "waiting_rate_limit") {
    return (
      <span className="inline-flex items-center gap-1 rounded-full border border-warning-border bg-warning-soft px-2 py-0.5 text-[11px] font-medium text-warning-text tabular-nums">
        <Clock className="h-3 w-3" aria-hidden="true" />
        Waiting {item.retryWaitSeconds ?? 0}s
      </span>
    );
  }
  if (
    item.status === "uploading_cover" ||
    item.status === "creating_book" ||
    item.status === "adding_edition" ||
    item.status === "checking_existing" ||
    item.status === "uploading_pdf"
  ) {
    return (
      <span className="inline-flex items-center gap-1 rounded-full border border-accent/35 bg-accent/10 px-2 py-0.5 text-[11px] font-medium text-accent">
        <Loader2 className="h-3 w-3 motion-safe:animate-spin" aria-hidden="true" />
        {item.pdfUploadSubstage ?? "Working…"}
      </span>
    );
  }
  if (item.status === "queued") {
    return (
      <span className="inline-flex items-center gap-1 rounded-full border border-line bg-canvas px-2 py-0.5 text-[11px] font-medium text-muted">
        Queued
      </span>
    );
  }
  if (item.duplicate) {
    return (
      <span className="inline-flex items-center gap-1 rounded-full border border-warning-border bg-warning-soft px-2 py-0.5 text-[11px] font-medium text-warning-text">
        <SkipForward className="h-3 w-3" aria-hidden="true" />
        Duplicate
      </span>
    );
  }
  if (item.validationErrors.length > 0) {
    return (
      <span className="inline-flex items-center gap-1 rounded-full border border-warning-border bg-warning-soft px-2 py-0.5 text-[11px] font-medium text-warning-text">
        <AlertCircle className="h-3 w-3" aria-hidden="true" />
        {item.pendingAction.mode === "create_book" && !item.author.trim() ? "Needs author" : "Needs review"}
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 rounded-full border border-[var(--shelf-reader-self-ring)]/35 bg-[var(--shelf-reader-self-soft)] px-2 py-0.5 text-[11px] font-medium text-[var(--shelf-reader-self-text)]">
      <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
      Ready
    </span>
  );
}

export function BulkPdfItemCard({
  spaceId, books, onDestination,
  item,
  busy,
  canAttachEdition,
  canOpenTrash = false,
  onToggleSelect,
  onToggleExpand,
  onUpdateField,
  onSelectIsbnCandidate,
  onToggleSubheadings,
  onToggleChapter,
  onRenameChapter,
  onApplyProviderChapters,
  onLookupQueryChange,
  onSearchProvider,
  onSelectProviderHit,
  onRemove,
  onSkip,
  onRetry,
  onAttachExisting,
  onResolveConflict,
}: BulkPdfItemCardProps) {
  const titleId = useId();
  const authorId = useId();
  const isbnId = useId();
  const editionId = useId();
  const descId = useId();
  const lookupId = useId();

  const activeConflict = item.conflict;
  const possibleDuplicateDigest =
    activeConflict?.kind === "possible_duplicate" ? activeConflict.digest : "";
  const deletedMatchDigest =
    activeConflict?.kind === "deleted_match" ? activeConflict.digest : "";

  const isLocked =
    busy ||
    item.status === "inspecting" ||
    item.status === "imported" ||
    item.status === "uploading_cover" ||
    item.status === "creating_book" ||
    item.status === "adding_edition" ||
    item.status === "checking_existing" ||
    item.status === "uploading_pdf" ||
    item.status === "waiting_rate_limit";

  const providerPreviewUrl = item.providerCover
    ? providerCoverPreviewUrl(item.providerCover.provider, item.providerCover.cover_ref)
    : null;

  const activePreviewCover =
    item.coverChoice === "pdf" && item.pdfCover?.previewUrl
      ? { id: `${item.id}-pdf`, public_url: item.pdfCover.previewUrl }
      : item.coverChoice === "provider" && providerPreviewUrl
        ? { id: `${item.id}-provider`, public_url: providerPreviewUrl }
        : null;

  const selectedChapterCount = item.chapters.filter((ch) => ch.selected && ch.title.trim()).length;
  const canEditMetadata = !isLocked && item.status !== "invalid" && !item.createdBookId;
  const canRetryItem = item.status === "error" && !busy;
  const canCheckSelection =
    !isLocked && item.status !== "invalid" && item.status !== "imported" && item.status !== "conflict";

  return (
    <li className="rounded-xl border border-line bg-surface/80 shadow-[var(--shelf-shadow-sm)]">
      <div className="flex items-start gap-3 p-3.5">
        <div className="pt-1">
          <input
            type="checkbox"
            aria-label={`Include ${item.filename}`}
            checked={item.selected && item.status !== "skipped" && item.status !== "invalid"}
            disabled={!canCheckSelection}
            onChange={() => onToggleSelect(item.id)}
            className="size-4 accent-accent"
          />
        </div>

        <BookCover
          id={item.id}
          title={item.title || item.filename}
          cover={activePreviewCover}
          size="sm"
          decorative
          className="h-16 w-11 shrink-0 rounded-[3px] shadow-[var(--shelf-shadow-sm)]"
        />

        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <p dir="auto" className="min-w-0 truncate font-serif text-base font-medium text-ink">
              {item.title || item.filename}
            </p>
            {renderStatusBadge(item)}
          </div>

          <p dir="auto" className="truncate text-xs text-muted">
            {item.author ? item.author : "Author required"}
            {item.isbn13 ? ` · ISBN ${item.isbn13}` : ""}
            {item.pageCount ? ` · ${item.pageCount} pp` : ""}
            {` · ${formatFileSize(item.byteSize)}`}
          </p>

          <p className="truncate text-[11px] text-muted/85" title={item.filename}>
            {item.filename}
            {item.sha256 ? ` · SHA ${item.sha256.slice(0, 8)}` : ""}
            {item.titleSource !== "manual" ? ` · Title: ${titleSourceLabel(item.titleSource)}` : ""}
            {item.chapters.length > 0 && item.includeChapters
              ? ` · ${selectedChapterCount} ${selectedChapterCount === 1 ? "chapter" : "chapters"}`
              : ""}
            {item.pdfCover ? " · Cover extracted" : ""}
          </p>

          {item.pendingAction.mode === "attach_existing" && item.pendingAction.targetEditionId && (
            <p className="text-sm text-ink">Link to {item.pendingAction.bookTitle} · {item.pendingAction.editionLabel}</p>
          )}
          {item.pendingAction.mode === "create_book" && item.duplicate && item.status !== "imported" && item.status !== "conflict" ? (
            <div className="mt-1.5 flex flex-wrap items-center gap-2 rounded-lg border border-warning-border bg-warning-soft px-2.5 py-1.5 text-xs text-warning-text">
              <span className="min-w-0 flex-1">
                {formatDuplicateReason(item.duplicate.matchedBy)}: {item.duplicate.message}
                {item.duplicate.existingTitle && item.duplicate.origin === "shelf"
                  ? ` (“${item.duplicate.existingTitle}”${item.duplicate.existingAuthor ? ` by ${item.duplicate.existingAuthor}` : ""})`
                  : ""}
              </span>
              {item.duplicate.origin === "shelf" && item.duplicate.existingBookId && !isLocked ? (
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  onClick={() => onAttachExisting(item.id, item.duplicate!.existingBookId!)}
                >
                  Choose edition
                </Button>
              ) : null}
            </div>
          ) : null}

          {item.status === "error" && item.error ? (
            <div className="mt-1.5 flex flex-wrap items-center gap-2 rounded-lg border border-danger-border bg-danger-soft px-2.5 py-1.5 text-xs text-danger-text" role="alert">
              <span className="min-w-0 flex-1">{item.error}</span>
              {canRetryItem ? (
                <div className="flex shrink-0 flex-wrap gap-1.5">
                  <Button type="button" size="sm" variant="secondary" onClick={() => onRetry(item.id)}>
                    <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                    Retry
                  </Button>
                  {item.failureStage === "cover" ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      onClick={() => onRetry(item.id, { withoutCover: true })}
                    >
                      <ImageOff className="h-3.5 w-3.5" aria-hidden="true" />
                      Import without cover
                    </Button>
                  ) : null}
                </div>
              ) : null}
            </div>
          ) : null}

          {item.status === "invalid" && item.error ? (
            <p className="mt-1 text-xs text-danger-text" role="alert">
              {item.error}
            </p>
          ) : null}

          {item.status === "conflict" && item.conflict ? (
            <div
              role="region"
              aria-label={`Duplicate conflict for ${item.filename}`}
              className="mt-2 space-y-2 rounded-lg border border-warning-border bg-warning-soft p-3 text-xs text-ink"
            >
              <p className="font-semibold text-warning-text">
                {item.conflict.kind === "duplicate_book"
                  ? `Already on this shelf (${formatDuplicateReason(item.conflict.matchedBy)})`
                  : item.conflict.kind === "possible_duplicate"
                    ? "Possible duplicate (title & author)"
                    : item.conflict.kind === "deleted_match"
                      ? `Matching book found in trash (${formatDuplicateReason(item.conflict.matchedBy)})`
                      : "Conflicting book identifiers"}
              </p>
              {item.conflict.kind === "identity_conflict" ? (
                <p className="text-muted">{item.conflict.message}</p>
              ) : null}
              {item.conflict.candidates.length > 0 ? (
                <ul className="space-y-1.5">
                  {item.conflict.candidates.map((candidate) => (
                    <li
                      key={candidate.book.id}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-line bg-surface px-2.5 py-2"
                    >
                      <div className="min-w-0">
                        <p dir="auto" className="truncate font-medium text-ink">
                          {candidate.book.title}
                        </p>
                        <p dir="auto" className="truncate text-[11px] text-muted">
                          {candidate.book.author}
                        </p>
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {item.conflict?.kind === "duplicate_book" &&
                        item.conflict.matchedBy === "ol_work_id" &&
                        canAttachEdition ? (
                          <Button
                            type="button"
                            size="sm"
                            variant="secondary"
                            disabled={busy}
                            onClick={() =>
                              onResolveConflict(item.id, { kind: "add_edition", bookId: candidate.book.id })
                            }
                          >
                            Add as edition
                          </Button>
                        ) : null}
                        {(item.conflict?.kind === "duplicate_book" ||
                          item.conflict?.kind === "possible_duplicate") &&
                        canAttachEdition ? (
                          <Button
                            type="button"
                            size="sm"
                            variant="secondary"
                            disabled={busy}
                            onClick={() =>
                              onResolveConflict(item.id, {
                                kind: "attach_existing",
                                bookId: candidate.book.id,
                              })
                            }
                          >
                            Choose edition
                          </Button>
                        ) : null}
                      </div>
                    </li>
                  ))}
                </ul>
              ) : null}
              <div className="flex flex-wrap gap-2 pt-0.5">
                {item.conflict.kind === "possible_duplicate" ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="primary"
                    disabled={busy}
                    onClick={() =>
                      onResolveConflict(item.id, {
                        kind: "confirm_distinct",
                        digest: possibleDuplicateDigest,
                      })
                    }
                  >
                    Add anyway as distinct book
                  </Button>
                ) : null}
                {item.conflict.kind === "deleted_match" ? (
                  <>
                    <Button
                      type="button"
                      size="sm"
                      variant="primary"
                      disabled={busy}
                      onClick={() =>
                        onResolveConflict(item.id, {
                          kind: "create_new_after_delete",
                          digest: deletedMatchDigest,
                        })
                      }
                    >
                      Create as new book
                    </Button>
                    {canOpenTrash ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="secondary"
                        disabled={busy}
                        onClick={() => onResolveConflict(item.id, { kind: "open_trash" })}
                      >
                        Open Trash
                      </Button>
                    ) : null}
                  </>
                ) : null}
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => onResolveConflict(item.id, { kind: "edit" })}
                >
                  Edit details
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => onResolveConflict(item.id, { kind: "skip" })}
                >
                  Skip PDF
                </Button>
              </div>
            </div>
          ) : null}

          {item.validationErrors.length > 0 && item.status === "ready" ? (
            <p className="text-[11px] text-warning-text">{item.validationErrors[0]}</p>
          ) : null}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {item.status !== "invalid" && item.status !== "imported" && item.status !== "inspecting" ? (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              aria-expanded={item.expanded}
              aria-label={`${item.expanded ? "Collapse" : "Review"} details for ${item.filename}`}
              onClick={() => onToggleExpand(item.id)}
              className="px-2 text-xs text-muted hover:text-ink"
            >
              {item.expanded ? (
                <>
                  Hide <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
                </>
              ) : (
                <>
                  Review <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
                </>
              )}
            </Button>
          ) : null}
          {!isLocked && item.status !== "imported" && item.status !== "skipped" ? (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              aria-label={`Skip ${item.filename}`}
              onClick={() => onSkip(item.id)}
              className="px-2 text-muted hover:text-ink"
            >
              <SkipForward className="h-3.5 w-3.5" aria-hidden="true" />
            </Button>
          ) : null}
          {!isLocked && !item.createdBookId ? (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              aria-label={`Remove ${item.filename}`}
              onClick={() => onRemove(item.id)}
              className="px-2 text-muted hover:text-danger-text"
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
            </Button>
          ) : null}
        </div>
      </div>

      {item.expanded && item.status !== "invalid" && item.status !== "imported" ? (
        <div className="space-y-4 border-t border-line/80 bg-canvas/35 px-4 py-4">
          {canAttachEdition && !item.createdBookId && (books.length > 0 || item.pendingAction.mode === "attach_existing") && (
            <PdfDestination spaceId={spaceId} books={books} item={item} disabled={isLocked} onChange={onDestination} />
          )}
          {item.pendingAction.mode !== "attach_existing" && <>
          {item.warnings.length > 0 ? (
            <ul className="space-y-1 text-xs text-muted">
              {item.warnings.map((warning) => (
                <li key={warning}>• {warning}</li>
              ))}
            </ul>
          ) : null}

          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor={titleId} className="block text-xs font-medium text-ink">
                Title <span className="text-accent">*</span>
                <span className="ml-1.5 font-normal text-muted">
                  ({titleSourceLabel(item.titleSource)})
                </span>
              </label>
              <Input
                id={titleId}
                dir="auto"
                value={item.title}
                disabled={!canEditMetadata}
                onChange={(event) =>
                  onUpdateField(item.id, { title: event.target.value, titleSource: "manual" })
                }
                className="mt-1 w-full"
              />
            </div>

            <div>
              <label htmlFor={authorId} className="block text-xs font-medium text-ink">
                Author <span className="text-accent">*</span>
              </label>
              <Input
                id={authorId}
                dir="auto"
                value={item.author}
                disabled={!canEditMetadata}
                placeholder="Required before import"
                onChange={(event) =>
                  onUpdateField(item.id, { author: event.target.value, authorSource: "manual" })
                }
                className="mt-1 w-full"
              />
            </div>

            <div>
              <label htmlFor={isbnId} className="block text-xs font-medium text-ink">
                ISBN-10 or ISBN-13
                {item.isbnSource ? (
                  <span className="ml-1.5 font-normal text-accent">
                    (validated from {isbnSourceLabel(item.isbnSource)})
                  </span>
                ) : null}
              </label>
              <Input
                id={isbnId}
                value={item.isbn13}
                disabled={!canEditMetadata}
                placeholder="Detected locally when present"
                onChange={(event) =>
                  onUpdateField(item.id, { isbn13: event.target.value, isbnSource: null })
                }
                className="mt-1 w-full tabular-nums"
              />
              {item.isbnCandidates.length > 1 ? (
                <div className="mt-1.5 flex flex-wrap gap-1">
                  {item.isbnCandidates.map((cand) => (
                    <button
                      key={cand.isbn13}
                      type="button"
                      disabled={!canEditMetadata}
                      onClick={() => onSelectIsbnCandidate(item.id, cand)}
                      className={cx(
                        "rounded-full border px-2 py-0.5 text-[10px] tabular-nums transition-colors",
                        item.isbn13 === cand.isbn13
                          ? "border-accent bg-accent/15 text-accent"
                          : "border-line bg-surface text-muted hover:text-ink",
                      )}
                    >
                      {cand.isbn13} ({isbnSourceLabel(cand.source)})
                    </button>
                  ))}
                </div>
              ) : null}
            </div>

            <div>
              <label htmlFor={editionId} className="block text-xs font-medium text-ink">
                Edition label <span className="text-accent">*</span>
              </label>
              <Input
                id={editionId}
                value={item.editionLabel}
                disabled={!canEditMetadata}
                onChange={(event) => onUpdateField(item.id, { editionLabel: event.target.value })}
                className="mt-1 w-full"
              />
            </div>
          </div>

          <div>
            <label htmlFor={descId} className="block text-xs font-medium text-ink">
              Description <span className="font-normal text-muted">(optional)</span>
            </label>
            <Textarea
              id={descId}
              rows={2}
              value={item.description}
              disabled={!canEditMetadata}
              onChange={(event) => onUpdateField(item.id, { description: event.target.value })}
              className="mt-1 w-full"
            />
          </div>

          {/* Cover choice */}
          <fieldset disabled={!canEditMetadata} className="space-y-2">
            <legend className="text-xs font-medium text-ink">Cover image</legend>
            <div className="flex flex-wrap gap-2">
              {([
                { value: "pdf" as CoverChoice, label: "PDF page 1", enabled: Boolean(item.pdfCover) },
                {
                  value: "provider" as CoverChoice,
                  label: item.providerCover?.provider === "google" ? "Google Books cover" : "Open Library cover",
                  enabled: Boolean(item.providerCover),
                },
                { value: "text" as CoverChoice, label: "Text cover", enabled: true },
              ]).map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  disabled={!canEditMetadata || !opt.enabled}
                  aria-pressed={item.coverChoice === opt.value}
                  onClick={() => onUpdateField(item.id, { coverChoice: opt.value })}
                  className="rounded-lg border border-line bg-surface px-3 py-1.5 text-xs text-muted transition-colors aria-pressed:border-accent aria-pressed:bg-accent/10 aria-pressed:text-accent disabled:opacity-45"
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </fieldset>

          {/* Local PDF chapters & optional provider chapters */}
          <div className="space-y-2 rounded-lg border border-line/80 bg-surface/60 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-medium text-ink">
                <ListTree className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
                <span>
                  Chapters{" "}
                  <span className="font-normal text-muted">
                    ({item.chapters.length === 0
                      ? "none detected"
                      : `${selectedChapterCount} selected from ${item.chapterSource === "provider" ? "provider" : "PDF outline"}`})
                  </span>
                </span>
              </div>
              {item.chapters.length > 0 ? (
                <label className="flex items-center gap-2 text-xs text-muted">
                  <input
                    type="checkbox"
                    checked={item.includeChapters}
                    disabled={!canEditMetadata}
                    onChange={(event) =>
                      onUpdateField(item.id, { includeChapters: event.target.checked })
                    }
                    className="size-3.5 accent-accent"
                  />
                  Import chapters
                </label>
              ) : null}
            </div>

            {item.rawOutline.some((entry) => entry.depth > 0) || item.lookup.providerChapters.length > 0 ? (
              <div className="flex flex-wrap gap-2">
                {item.rawOutline.some((entry) => entry.depth > 0) && item.chapterSource === "pdf_outline" ? (
                  <button
                    type="button"
                    disabled={!canEditMetadata}
                    onClick={() => onToggleSubheadings(item.id, !item.includeSubheadings)}
                    className="rounded-md border border-line bg-canvas px-2 py-1 text-[11px] text-muted hover:text-ink disabled:opacity-50"
                  >
                    {item.includeSubheadings ? "Show top-level only" : "Include subheadings"}
                  </button>
                ) : null}
                {item.lookup.providerChapters.length > 0 ? (
                  <button
                    type="button"
                    disabled={!canEditMetadata}
                    onClick={() => onApplyProviderChapters(item.id, item.chapterSource !== "provider")}
                    className="rounded-md border border-line bg-canvas px-2 py-1 text-[11px] text-accent hover:underline disabled:opacity-50"
                  >
                    {item.chapterSource === "provider"
                      ? `Use PDF outline (${item.rawOutline.length})`
                      : `Use provider chapters (${item.lookup.providerChapters.length})`}
                  </button>
                ) : null}
              </div>
            ) : null}

            {item.includeChapters && item.chapters.length > 0 ? (
              <ul className="max-h-48 space-y-1 overflow-y-auto pr-1">
                {item.chapters.map((ch) => (
                  <li key={ch.id} className="flex items-center gap-2 text-xs">
                    <input
                      type="checkbox"
                      aria-label={`Include chapter ${ch.title}`}
                      checked={ch.selected}
                      disabled={!canEditMetadata}
                      onChange={() => onToggleChapter(item.id, ch.id)}
                      className="size-3.5 shrink-0 accent-accent"
                    />
                    <input
                      type="text"
                      value={ch.title}
                      disabled={!canEditMetadata || !ch.selected}
                      onChange={(event) => onRenameChapter(item.id, ch.id, event.target.value)}
                      style={{ paddingLeft: `${Math.min(ch.depth, 3) * 10 + 8}px` }}
                      className="min-w-0 flex-1 rounded border border-line/70 bg-canvas px-2 py-1 text-xs text-ink disabled:opacity-50"
                    />
                    {ch.startPage !== null ? (
                      <span className="shrink-0 text-[11px] text-muted tabular-nums">
                        p. {ch.startPage}
                      </span>
                    ) : null}
                  </li>
                ))}
              </ul>
            ) : null}
          </div>

          {/* Explicit user-triggered metadata provider lookup (never sends PDF) */}
          <div className="space-y-2.5 rounded-lg border border-line/80 bg-surface/60 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="flex items-center gap-1.5 text-xs font-medium text-ink">
                <BookOpen className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
                Metadata provider lookup
              </p>
              <span className="text-[11px] text-muted">
                Sends only the query below — never your PDF or cover
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <label htmlFor={lookupId} className="sr-only">
                Provider search query for {item.filename}
              </label>
              <Input
                id={lookupId}
                value={item.lookup.query}
                disabled={!canEditMetadata || item.lookup.status === "searching"}
                onChange={(event) => onLookupQueryChange(item.id, event.target.value)}
                placeholder="ISBN or title / author"
                className="min-w-[12rem] flex-1"
              />
              {item.isbn13 ? (
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  disabled={!canEditMetadata || item.lookup.status === "searching"}
                  onClick={() => onSearchProvider(item.id, "isbn")}
                >
                  <Search className="h-3.5 w-3.5" aria-hidden="true" />
                  Lookup ISBN
                </Button>
              ) : null}
              <Button
                type="button"
                size="sm"
                variant="secondary"
                disabled={!canEditMetadata || item.lookup.status === "searching"}
                onClick={() => onSearchProvider(item.id, "title")}
              >
                {item.lookup.status === "searching" ? (
                  <Loader2 className="h-3.5 w-3.5 motion-safe:animate-spin" aria-hidden="true" />
                ) : (
                  <Search className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                Search catalog
              </Button>
            </div>

            {item.lookup.error ? (
              <p className="text-xs text-danger-text" role="alert">
                {item.lookup.error}
              </p>
            ) : null}

            {item.lookup.appliedProvider ? (
              <p className="text-[11px] text-accent">
                Applied metadata from {item.lookup.appliedProvider.provider === "ol" ? "Open Library" : "Google Books"}:{" "}
                {item.lookup.appliedProvider.title}
              </p>
            ) : null}

            {item.lookup.searched && item.lookup.status === "idle" && item.lookup.hits.length === 0 && !item.lookup.error ? (
              <p className="text-xs text-muted">No catalog matches found for this query.</p>
            ) : null}

            {item.lookup.hits.length > 0 ? (
              <ul className="max-h-52 divide-y divide-line/60 overflow-y-auto rounded-lg border border-line bg-canvas/50">
                {item.lookup.hits.slice(0, 6).map((hit) => {
                  const key = hitKey(hit);
                  const preview = providerCoverPreviewUrl(hit.provider, hit.cover_ref);
                  const loadingThis = item.lookup.loadingHitKey === key;
                  return (
                    <li key={key}>
                      <button
                        type="button"
                        disabled={!canEditMetadata || item.lookup.loadingHitKey !== null}
                        onClick={() => onSelectProviderHit(item.id, hit)}
                        className="flex w-full items-center gap-2.5 px-2.5 py-2 text-left text-xs transition-colors hover:bg-surface disabled:opacity-60"
                      >
                        <BookCover
                          id={key}
                          title={hit.title}
                          cover={preview ? { id: key, public_url: preview } : null}
                          size="sm"
                          decorative
                          className="h-10 w-7 shrink-0 rounded-[2px]"
                        />
                        <div className="min-w-0 flex-1">
                          <p dir="auto" className="truncate font-medium text-ink">
                            {hit.title}
                          </p>
                          <p dir="auto" className="truncate text-[11px] text-muted">
                            {hit.author ?? "Unknown author"}
                            {hit.isbn13 ? ` · ${hit.isbn13}` : ""}
                            {hit.provider === "ol" ? " · Open Library" : " · Google Books"}
                          </p>
                        </div>
                        {loadingThis ? (
                          <Loader2 className="h-3.5 w-3.5 shrink-0 motion-safe:animate-spin text-accent" aria-hidden="true" />
                        ) : (
                          <span className="shrink-0 font-medium text-accent">Apply</span>
                        )}
                      </button>
                    </li>
                  );
                })}
              </ul>
            ) : null}
          </div>
          </>}
        </div>
      ) : null}
    </li>
  );
}
