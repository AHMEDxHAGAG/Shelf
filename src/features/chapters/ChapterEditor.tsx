import { handleTabKeys } from "@/ui/tabKeys";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { AlertTriangle, ArrowDown, ArrowUp, Loader2, Plus, Sparkles, Trash2 } from "lucide-react";
import type { components } from "@/api/generated/schema";
import { ApiError, api } from "@/api/client";
import { parseToc, type OpenLibraryTocEntry } from "@/lib/toc";
import { Button, Dialog, ErrorBanner, cx } from "@/ui";

type ChapterInput = components["schemas"]["ChapterInput"];
type Edition = components["schemas"]["Edition"];
type TocSource = Edition["toc_source"];

export const MAX_CHAPTER_TITLE_LENGTH = 500;
export const MAX_CHAPTERS = 1_000;

export interface ChapterEditorRow {
  key: string;
  id?: string;
  title: string;
}

export interface ChapterEditorProps {
  rows: readonly ChapterEditorRow[];
  tocSource: TocSource;
  onChange: (rows: ChapterEditorRow[], tocSource: TocSource) => void;
  olEntries?: readonly OpenLibraryTocEntry[];
  onFetchChapters?: () => Promise<{ chapters: readonly { title: string }[]; source: "ol" | "catalog" | null }>;
  canFetchChapters?: boolean;
  disabled?: boolean;
  className?: string;
}

type EditorTab = "manual" | "paste" | "ol";

let localRowCounter = 0;

export function createChapterRow(title = "", id?: string): ChapterEditorRow {
  localRowCounter += 1;
  return id !== undefined
    ? { key: `chapter-row-${localRowCounter}`, id, title }
    : { key: `chapter-row-${localRowCounter}`, title };
}

export function chaptersToRows(chapters: readonly ChapterInput[]): ChapterEditorRow[] {
  return chapters.map((chapter) => createChapterRow(chapter.title, chapter.id));
}

export function rowsToChapterInputs(rows: readonly ChapterEditorRow[]): ChapterInput[] {
  return rows
    .map((row) => ({ id: row.id, title: row.title.trim() }))
    .filter((chapter) => chapter.title.length > 0)
    .map((chapter) => (chapter.id ? { id: chapter.id, title: chapter.title } : { title: chapter.title }));
}

function normalizeOlLabel(entry: OpenLibraryTocEntry): string {
  const label = entry.label?.trim() ?? "";
  const title = entry.title.trim();
  if (label && title) {
    if (title.toLowerCase().startsWith(label.toLowerCase())) return title;
    return `${label}: ${title}`;
  }
  return title || label;
}

export function ChapterEditor({
  rows,
  tocSource,
  onChange,
  olEntries,
  onFetchChapters,
  canFetchChapters = true,
  disabled = false,
  className,
}: ChapterEditorProps) {
  const hasOlEntries = Boolean(olEntries && olEntries.length > 0);
  const [activeTab, setActiveTab] = useState<EditorTab>("manual");
  const [pasteText, setPasteText] = useState("");
  const [showAllOlSubheadings, setShowAllOlSubheadings] = useState(false);
  const [isFetchingChapters, setIsFetchingChapters] = useState(false);
  const [fetchStatus, setFetchStatus] = useState<string | null>(null);

  const chapterInputRefs = useRef<Map<string, HTMLInputElement>>(new Map());
  const addButtonRef = useRef<HTMLButtonElement>(null);
  const hintsId = useId();
  const pasteId = useId();

  const parsedPaste = useMemo(() => parseToc(pasteText), [pasteText]);

  const minOlLevel = useMemo(() => {
    if (!olEntries || olEntries.length === 0) return 0;
    return Math.min(...olEntries.map((entry) => entry.level));
  }, [olEntries]);

  const hasNestedOlLevels = useMemo(() => {
    if (!olEntries || olEntries.length === 0) return false;
    return olEntries.some((entry) => entry.level > minOlLevel);
  }, [olEntries, minOlLevel]);

  const visibleOlEntries = useMemo(() => {
    if (!olEntries) return [];
    const filtered = showAllOlSubheadings
      ? olEntries
      : olEntries.filter((entry) => entry.level === minOlLevel);
    return filtered
      .map((entry) => ({ ...entry, display: normalizeOlLabel(entry) }))
      .filter((entry) => entry.display.length > 0);
  }, [olEntries, showAllOlSubheadings, minOlLevel]);

  const nonEmptyCount = rows.filter((row) => row.title.trim().length > 0).length;

  function focusKey(key: string) {
    requestAnimationFrame(() => {
      chapterInputRefs.current.get(key)?.focus();
    });
  }

  function handleAddRow() {
    if (rows.length >= MAX_CHAPTERS) return;
    const nextRow = createChapterRow();
    onChange([...rows, nextRow], tocSource);
    focusKey(nextRow.key);
  }

  function handleRenameRow(key: string, nextTitle: string) {
    onChange(
      rows.map((row) => (row.key === key ? { ...row, title: nextTitle } : row)),
      tocSource,
    );
  }

  function handleMoveRow(index: number, direction: -1 | 1) {
    const targetIndex = index + direction;
    if (targetIndex < 0 || targetIndex >= rows.length) return;
    const next = [...rows];
    const current = next[index];
    const target = next[targetIndex];
    if (!current || !target) return;
    next[index] = target;
    next[targetIndex] = current;
    onChange(next, tocSource);
    focusKey(current.key);
  }

  function handleRemoveRow(key: string) {
    const index = rows.findIndex((row) => row.key === key);
    const nextFocus = rows[index + 1]?.key ?? rows[index - 1]?.key ?? null;
    chapterInputRefs.current.delete(key);
    onChange(
      rows.filter((row) => row.key !== key),
      tocSource,
    );
    if (nextFocus) focusKey(nextFocus);
    else addButtonRef.current?.focus();
  }

  function handleApplyPaste() {
    if (parsedPaste.chapters.length === 0) return;
    const nextRows = parsedPaste.chapters.map((chapter) => createChapterRow(chapter.title));
    onChange(nextRows, "paste");
    setActiveTab("manual");
  }

  function handleApplyOl() {
    if (visibleOlEntries.length === 0) return;
    const nextRows = visibleOlEntries.map((entry) => createChapterRow(entry.display));
    onChange(nextRows, "ol");
    setActiveTab("manual");
  }

  async function handleFetchChapters() {
    if (!onFetchChapters || isFetchingChapters || disabled) return;
    setIsFetchingChapters(true);
    setFetchStatus(null);
    try {
      const result = await onFetchChapters();
      if (result.chapters.length > 0) {
        const nextRows = result.chapters.map((chapter) => createChapterRow(chapter.title));
        onChange(nextRows, "ol");
        setActiveTab("manual");
        setFetchStatus(
          `Found ${nextRows.length} ${nextRows.length === 1 ? "chapter" : "chapters"}. Review or edit below.`,
        );
      } else {
        setFetchStatus("No chapter list found in catalogs. Paste a table of contents or add chapters manually.");
      }
    } catch {
      setFetchStatus("Could not fetch chapters right now. Paste a table of contents or add them manually.");
    } finally {
      setIsFetchingChapters(false);
    }
  }

  const tabs: { id: EditorTab; label: string }[] = [
    ...(hasOlEntries ? [{ id: "ol" as const, label: "Open Library" }] : []),
    { id: "paste", label: "Paste TOC" },
    { id: "manual", label: "Manual" },
  ];

  return (
    <fieldset aria-describedby={hintsId} className={cx("space-y-3", className)}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <legend className="text-sm font-medium text-ink">Chapters</legend>
          <p id={hintsId} className="mt-0.5 text-xs text-muted">
            {nonEmptyCount === 0
              ? "No chapters yet — blank rows are skipped on save."
              : `${nonEmptyCount} ${nonEmptyCount === 1 ? "chapter" : "chapters"} will be saved (source: ${tocSource}).`}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {onFetchChapters ? (
            <Button
              variant="secondary"
              size="sm"
              disabled={disabled || isFetchingChapters || !canFetchChapters}
              onClick={() => void handleFetchChapters()}
            >
              {isFetchingChapters ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 motion-safe:animate-spin" aria-hidden="true" />
                  Fetching...
                </>
              ) : (
                <>
                  <Sparkles className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
                  Fetch chapters
                </>
              )}
            </Button>
          ) : null}

          <div role="tablist" onKeyDown={handleTabKeys} aria-label="Chapter input source" className="flex flex-wrap gap-1">
            {tabs.map((tab) => {
              const selected = activeTab === tab.id;
              return (
                <Button
                  key={tab.id}
                  role="tab"
                  aria-selected={selected}
                  tabIndex={selected ? 0 : -1}
                  size="sm"
                  variant={selected ? "primary" : "secondary"}
                  disabled={disabled}
                  onClick={() => setActiveTab(tab.id)}
                >
                  {tab.label}
                </Button>
              );
            })}
          </div>
        </div>
      </div>

      {fetchStatus ? (
        <p role="status" className="rounded-lg border border-line bg-canvas/70 px-3 py-2 text-xs text-muted">
          {fetchStatus}
        </p>
      ) : null}

      {activeTab === "ol" && hasOlEntries ? (
        <div role="tabpanel" aria-label="Open Library TOC preview" className="space-y-3 rounded-lg border border-line bg-canvas/40 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs text-muted">
              {visibleOlEntries.length} {visibleOlEntries.length === 1 ? "entry" : "entries"} shown
              {hasNestedOlLevels
                ? showAllOlSubheadings
                  ? " (all subheadings)"
                  : " (top-level only)"
                : ""}
            </p>
            {hasNestedOlLevels ? (
              <Button
                variant="secondary"
                size="sm"
                aria-pressed={showAllOlSubheadings}
                disabled={disabled}
                onClick={() => setShowAllOlSubheadings((current) => !current)}
              >
                {showAllOlSubheadings ? "Show top-level only" : "Show all subheadings"}
              </Button>
            ) : null}
          </div>

          <ol className="max-h-56 space-y-1 overflow-y-auto rounded-md border border-line/70 bg-surface px-3 py-2 text-sm text-ink">
            {visibleOlEntries.map((entry, index) => (
              <li
                key={`${entry.level}-${index}-${entry.display}`}
                style={{ paddingLeft: `${Math.max(0, entry.level - minOlLevel) * 14}px` }}
                className="flex items-baseline gap-2 py-0.5"
              >
                <span className="text-xs text-muted tabular-nums">{index + 1}.</span>
                <span dir="auto" className="min-w-0 flex-1">{entry.display}</span>
              </li>
            ))}
          </ol>

          <Button
            variant="primary"
            size="sm"
            disabled={disabled || visibleOlEntries.length === 0}
            onClick={handleApplyOl}
          >
            Use Open Library chapters
          </Button>
        </div>
      ) : null}

      {activeTab === "paste" ? (
        <div role="tabpanel" aria-label="Paste table of contents" className="space-y-3 rounded-lg border border-line bg-canvas/40 p-4">
          <div>
            <label htmlFor={pasteId} className="block text-sm font-medium text-ink">
              Paste table of contents
            </label>
            <textarea
              id={pasteId}
              rows={5}
              disabled={disabled}
              value={pasteText}
              onChange={(event) => setPasteText(event.target.value)}
              placeholder={"Chapter 1 ... 1\nChapter 2 … 17\n00:10:24 Introduction"}
              className="mt-1.5 w-full rounded-lg border border-line bg-surface px-3.5 py-2 text-sm text-ink placeholder:text-muted/70 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent"
            />
          </div>

          <div className="flex flex-wrap items-center gap-3 text-xs text-muted">
            <span className="font-medium text-ink tabular-nums">
              {parsedPaste.chapters.length} {parsedPaste.chapters.length === 1 ? "chapter" : "chapters"} detected
            </span>
            {parsedPaste.excludedCount > 0 ? (
              <span className="tabular-nums">
                {parsedPaste.excludedCount} {parsedPaste.excludedCount === 1 ? "line" : "lines"} excluded
              </span>
            ) : null}
          </div>

          {parsedPaste.warnings.length > 0 ? (
            <ul className="space-y-1.5 rounded-lg border border-[#7c5c2f]/40 bg-[#7c5c2f]/10 px-3 py-2.5 text-xs text-ink">
              {parsedPaste.warnings.map((warning) => (
                <li key={warning} className="flex items-start gap-2">
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#7c5c2f] dark:text-[#deb77c]" aria-hidden="true" />
                  <span>{warning}</span>
                </li>
              ))}
            </ul>
          ) : null}

          {parsedPaste.chapters.length > 0 ? (
            <ol
              aria-label="Parsed chapter preview"
              className="max-h-48 space-y-1 overflow-y-auto rounded-md border border-line/70 bg-surface px-3 py-2 text-sm text-ink"
            >
              {parsedPaste.chapters.map((chapter, index) => (
                <li key={`${index}-${chapter.title}`} className="flex items-baseline gap-2 py-0.5">
                  <span className="w-6 shrink-0 text-right text-xs text-muted tabular-nums">
                    {index + 1}.
                  </span>
                  <span dir="auto" className="min-w-0 flex-1">{chapter.title}</span>
                </li>
              ))}
            </ol>
          ) : null}

          <div className="flex flex-wrap gap-2">
            <Button
              variant="primary"
              size="sm"
              disabled={disabled || parsedPaste.chapters.length === 0}
              onClick={handleApplyPaste}
            >
              Use parsed chapters
            </Button>
            {pasteText ? (
              <Button variant="ghost" size="sm" disabled={disabled} onClick={() => setPasteText("")}>
                Clear text
              </Button>
            ) : null}
          </div>
        </div>
      ) : null}

      {activeTab === "manual" ? (
        <div role="tabpanel" aria-label="Manual chapter list" className="space-y-3">
          <div className="flex justify-end">
            <Button
              ref={addButtonRef}
              variant="secondary"
              size="sm"
              disabled={disabled || rows.length >= MAX_CHAPTERS}
              onClick={handleAddRow}
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              <span>Add chapter</span>
            </Button>
          </div>

          {rows.length > 0 ? (
            <ol className="space-y-2">
              {rows.map((row, index) => (
                <li key={row.key} className="flex items-center gap-1.5 sm:gap-2">
                  <span className="w-6 shrink-0 text-right text-xs font-medium text-muted tabular-nums">
                    {index + 1}.
                  </span>
                  <input
                    ref={(element) => {
                      if (element) chapterInputRefs.current.set(row.key, element);
                      else chapterInputRefs.current.delete(row.key);
                    }}
                    type="text"
                    aria-label={`Chapter ${index + 1} title`}
                    disabled={disabled}
                    value={row.title}
                    onChange={(event) => handleRenameRow(row.key, event.target.value)}
                    placeholder={`Chapter ${index + 1}`}
                    className="min-h-11 min-w-0 flex-1 rounded-lg border border-line bg-canvas/50 px-3 py-2 text-sm text-ink placeholder:text-muted/70 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent"
                  />
                  <div className="flex shrink-0 items-center gap-0.5">
                    <Button
                      variant="ghost"
                      size="sm"
                      aria-label={`Move chapter ${index + 1} up`}
                      disabled={disabled || index === 0}
                      onClick={() => handleMoveRow(index, -1)}
                      className="h-11 w-11 p-0 text-muted hover:text-ink"
                    >
                      <ArrowUp className="h-4 w-4" aria-hidden="true" />
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      aria-label={`Move chapter ${index + 1} down`}
                      disabled={disabled || index === rows.length - 1}
                      onClick={() => handleMoveRow(index, 1)}
                      className="h-11 w-11 p-0 text-muted hover:text-ink"
                    >
                      <ArrowDown className="h-4 w-4" aria-hidden="true" />
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      aria-label={`Remove chapter ${index + 1}`}
                      disabled={disabled}
                      onClick={() => handleRemoveRow(row.key)}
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
        </div>
      ) : null}
    </fieldset>
  );
}

export interface EditChaptersDialogProps {
  open: boolean;
  onClose: () => void;
  spaceId: string;
  bookId: string;
  edition: Edition;
  bookTitle?: string;
  bookAuthor?: string;
  olWorkId?: string | null;
  olEntries?: readonly OpenLibraryTocEntry[];
  onSaved: (edition: Edition) => void;
}

export function EditChaptersDialog({
  open,
  onClose,
  spaceId,
  bookId,
  edition,
  bookTitle,
  bookAuthor,
  olWorkId,
  olEntries,
  onSaved,
}: EditChaptersDialogProps) {
  const [rows, setRows] = useState<ChapterEditorRow[]>(() =>
    chaptersToRows([...edition.chapters].sort((a, b) => a.position - b.position)),
  );
  const [tocSource, setTocSource] = useState<TocSource>(edition.toc_source);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmState, setConfirmState] = useState<{ affectedCount: number; digest: string } | null>(null);

  useEffect(() => {
    if (!open) return;
    setRows(chaptersToRows([...edition.chapters].sort((a, b) => a.position - b.position)));
    setTocSource(edition.toc_source);
    setSaving(false);
    setError(null);
    setConfirmState(null);
  }, [open, edition]);

  async function submitChapters(confirmRemovalDigest?: string) {
    const chapters = rowsToChapterInputs(rows);
    if (chapters.some((chapter) => Array.from(chapter.title).length > MAX_CHAPTER_TITLE_LENGTH)) {
      setError(`Each chapter title must be ${MAX_CHAPTER_TITLE_LENGTH} characters or fewer.`);
      return;
    }

    setSaving(true);
    setError(null);
    try {
      const { data } = await api.PUT(
        "/spaces/{spaceId}/books/{bookId}/editions/{editionId}/chapters",
        {
          params: { path: { spaceId, bookId, editionId: edition.id } },
          body: {
            version: edition.version,
            toc_source: tocSource,
            chapters,
            ...(confirmRemovalDigest ? { confirm_removal: confirmRemovalDigest } : {}),
          },
        },
      );
      if (!data) throw new Error("Could not save chapters.");
      setConfirmState(null);
      onSaved(data);
    } catch (cause) {
      if (
        cause instanceof ApiError &&
        cause.payload.code === "confirmation_required"
      ) {
        const details = cause.payload.details;
        setConfirmState({ affectedCount: details.affected_count, digest: details.digest });
      } else if (cause instanceof ApiError && cause.code === "stale_version") {
        setError("This edition changed elsewhere. Close and reopen to reload the latest chapters.");
      } else {
        setError(cause instanceof ApiError ? cause.message : "Could not save chapters.");
      }
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={`Edit chapters — ${edition.label}`}
      description="Reorder, rename, add, or replace chapters. Existing chapter progress is preserved when IDs are kept."
      size="lg"
      dismissible={!saving}
    >
      <div className="space-y-5">
        {error ? <ErrorBanner message={error} onDismiss={() => setError(null)} /> : null}

        {confirmState ? (
          <div
            role="alert"
            aria-label="Confirm chapter removal"
            className="space-y-3 rounded-xl border border-accent/40 bg-accent/10 p-4"
          >
            <p className="text-sm font-medium text-ink">
              Removing checked chapters affects{" "}
              <strong className="font-semibold">{confirmState.affectedCount}</strong>{" "}
              {confirmState.affectedCount === 1 ? "check" : "checks"}. Continue anyway?
            </p>
            <div className="flex flex-wrap gap-2">
              <Button
                variant="danger"
                size="sm"
                disabled={saving}
                onClick={() => void submitChapters(confirmState.digest)}
              >
                {saving ? "Saving..." : "Confirm and save"}
              </Button>
              <Button
                variant="secondary"
                size="sm"
                disabled={saving}
                onClick={() => setConfirmState(null)}
              >
                Keep editing
              </Button>
            </div>
          </div>
        ) : null}

        <ChapterEditor
          rows={rows}
          tocSource={tocSource}
          olEntries={olEntries}
          onFetchChapters={
            bookTitle?.trim()
              ? async () => {
                  const { data } = await api.GET("/spaces/{spaceId}/chapters/suggest", {
                    params: {
                      path: { spaceId },
                      query: {
                        title: bookTitle.trim(),
                        ...(bookAuthor?.trim() ? { author: bookAuthor.trim() } : {}),
                        ...(olWorkId?.trim() ? { ol_work_id: olWorkId.trim() } : {}),
                      },
                    },
                  });
                  return {
                    chapters: data?.chapters ?? [],
                    source: data?.source ?? null,
                  };
                }
              : undefined
          }
          canFetchChapters={Boolean(bookTitle?.trim())}
          disabled={saving}
          onChange={(nextRows, nextSource) => {
            setRows(nextRows);
            setTocSource(nextSource);
            setConfirmState(null);
            if (error) setError(null);
          }}
        />

        <div className="flex flex-col-reverse gap-2 border-t border-line/80 pt-4 sm:flex-row sm:justify-end">
          <Button variant="secondary" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button
            variant="primary"
            disabled={saving}
            onClick={() => void submitChapters()}
          >
            {saving ? "Saving chapters..." : "Save chapters"}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
