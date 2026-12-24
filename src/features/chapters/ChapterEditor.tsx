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
  startPage?: string;
  endPage?: string;
  hadStartPage?: boolean;
  hadEndPage?: boolean;
}

export interface ChapterEditorProps {
  rows: readonly ChapterEditorRow[];
  tocSource: TocSource;
  onChange: (rows: ChapterEditorRow[], tocSource: TocSource) => void;
  olEntries?: readonly OpenLibraryTocEntry[];
  onFetchChapters?: () => Promise<{ chapters: readonly { title: string }[]; source: "ol" | "catalog" | null }>;
  canFetchChapters?: boolean;
  maxPage?: number | null;
  disabled?: boolean;
  className?: string;
}

type EditorTab = "manual" | "paste" | "ol";

let localRowCounter = 0;

export function createChapterRow(
  title = "",
  id?: string,
  startPage?: number | null,
  endPage?: number | null,
): ChapterEditorRow {
  localRowCounter += 1;
  return {
    key: `chapter-row-${localRowCounter}`,
    ...(id !== undefined ? { id } : {}),
    title,
    ...(startPage != null ? { startPage: String(startPage), hadStartPage: true } : {}),
    ...(endPage != null ? { endPage: String(endPage), hadEndPage: true } : {}),
  };
}

export function chaptersToRows(chapters: readonly ChapterInput[]): ChapterEditorRow[] {
  return chapters.map((chapter) =>
    createChapterRow(chapter.title, chapter.id, chapter.start_page, chapter.end_page),
  );
}

function parseOptionalPage(raw: string | undefined): number | null {
  const trimmed = raw?.trim() ?? "";
  if (!trimmed) return null;
  if (!/^\d+$/.test(trimmed)) return NaN;
  return Number(trimmed);
}

export function validateChapterPageRanges(
  rows: readonly ChapterEditorRow[],
  maxPage?: number | null,
): string | null {
  const limit = maxPage != null && maxPage > 0 ? maxPage : 100_000;
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i]!;
    if (!row.title.trim()) continue;
    const start = parseOptionalPage(row.startPage);
    const end = parseOptionalPage(row.endPage);
    if (Number.isNaN(start) || (start !== null && (!Number.isInteger(start) || start < 1 || start > limit))) {
      return `Chapter ${i + 1} start page must be a whole number between 1 and ${limit.toLocaleString()}.`;
    }
    if (Number.isNaN(end) || (end !== null && (!Number.isInteger(end) || end < 1 || end > limit))) {
      return `Chapter ${i + 1} end page must be a whole number between 1 and ${limit.toLocaleString()}.`;
    }
    if (start !== null && end !== null && end < start) {
      return `Chapter ${i + 1} end page must be greater than or equal to its start page.`;
    }
  }
  return null;
}

export function rowsToChapterInputs(rows: readonly ChapterEditorRow[]): ChapterInput[] {
  return rows
    .map((row) => ({
      id: row.id,
      title: row.title.trim(),
      startRaw: row.startPage,
      endRaw: row.endPage,
      hadStartPage: Boolean(row.hadStartPage),
      hadEndPage: Boolean(row.hadEndPage),
    }))
    .filter((chapter) => chapter.title.length > 0)
    .map((chapter) => {
      const start = parseOptionalPage(chapter.startRaw);
      const end = parseOptionalPage(chapter.endRaw);
      const start_page = start !== null && !Number.isNaN(start) ? start : null;
      const end_page = end !== null && !Number.isNaN(end) ? end : null;
      return {
        ...(chapter.id ? { id: chapter.id } : {}),
        title: chapter.title,
        ...(start_page !== null || (chapter.id && chapter.hadStartPage) ? { start_page } : {}),
        ...(end_page !== null || (chapter.id && chapter.hadEndPage) ? { end_page } : {}),
      };
    });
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

function normalizeChapterTitleForMatch(title: string): string {
  return title.trim().replace(/\s+/g, " ").toLowerCase();
}

export function buildReplacedChapterRows(
  existingRows: readonly ChapterEditorRow[],
  incomingTitles: readonly string[],
): {
  rows: ChapterEditorRow[];
  preservedCount: number;
  removedIdCount: number;
  truncatedCount: number;
} {
  const availableByTitle = new Map<string, ChapterEditorRow[]>();
  let totalExistingIds = 0;
  for (const row of existingRows) {
    if (!row.id) continue;
    totalExistingIds += 1;
    const key = normalizeChapterTitleForMatch(row.title);
    if (!key) continue;
    const bucket = availableByTitle.get(key);
    if (bucket) bucket.push(row);
    else availableByTitle.set(key, [row]);
  }

  const truncatedCount = Math.max(0, incomingTitles.length - MAX_CHAPTERS);
  const capped = incomingTitles.slice(0, MAX_CHAPTERS);
  let preservedCount = 0;
  const rows = capped.map((rawTitle) => {
    const trimmed = rawTitle.trim();
    const key = normalizeChapterTitleForMatch(trimmed);
    const bucket = key ? availableByTitle.get(key) : undefined;
    const matched = bucket?.shift();
    if (matched?.id) {
      preservedCount += 1;
      const start = parseOptionalPage(matched.startPage);
      const end = parseOptionalPage(matched.endPage);
      return createChapterRow(
        trimmed,
        matched.id,
        start !== null && !Number.isNaN(start) ? start : null,
        end !== null && !Number.isNaN(end) ? end : null,
      );
    }
    return createChapterRow(trimmed);
  });

  return {
    rows,
    preservedCount,
    removedIdCount: Math.max(0, totalExistingIds - preservedCount),
    truncatedCount,
  };
}

interface PendingReplaceState {
  source: TocSource;
  sourceLabel: string;
  rows: ChapterEditorRow[];
  preservedCount: number;
  removedIdCount: number;
  truncatedCount: number;
  statusMessage: string | null;
}

export function ChapterEditor({
  rows,
  tocSource,
  onChange,
  olEntries,
  onFetchChapters,
  canFetchChapters = true,
  maxPage = null,
  disabled = false,
  className,
}: ChapterEditorProps) {
  const hasOlEntries = Boolean(olEntries && olEntries.length > 0);
  const [activeTab, setActiveTab] = useState<EditorTab>("manual");
  const [pasteText, setPasteText] = useState("");
  const [showAllOlSubheadings, setShowAllOlSubheadings] = useState(false);
  const [isFetchingChapters, setIsFetchingChapters] = useState(false);
  const [fetchStatus, setFetchStatus] = useState<{ message: string; isWarning: boolean } | null>(null);
  const [pendingReplace, setPendingReplace] = useState<PendingReplaceState | null>(null);

  const chapterInputRefs = useRef<Map<string, HTMLInputElement>>(new Map());
  const addButtonRef = useRef<HTMLButtonElement>(null);
  const hintsId = useId();
  const pasteId = useId();

  useEffect(() => {
    if (activeTab === "ol" && !hasOlEntries) {
      setActiveTab("manual");
    }
  }, [activeTab, hasOlEntries]);

  const effectiveTab: EditorTab = activeTab === "ol" && !hasOlEntries ? "manual" : activeTab;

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
    setPendingReplace(null);
    const nextRow = createChapterRow();
    onChange([...rows, nextRow], tocSource);
    focusKey(nextRow.key);
  }

  function handleRenameRow(key: string, nextTitle: string) {
    setPendingReplace(null);
    onChange(
      rows.map((row) => (row.key === key ? { ...row, title: nextTitle } : row)),
      tocSource,
    );
  }

  function handleUpdateRowPage(key: string, field: "startPage" | "endPage", value: string) {
    setPendingReplace(null);
    onChange(
      rows.map((row) => (row.key === key ? { ...row, [field]: value } : row)),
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
    setPendingReplace(null);
    next[index] = target;
    next[targetIndex] = current;
    onChange(next, tocSource);
    focusKey(current.key);
  }

  function handleRemoveRow(key: string) {
    const index = rows.findIndex((row) => row.key === key);
    const nextFocus = rows[index + 1]?.key ?? rows[index - 1]?.key ?? null;
    chapterInputRefs.current.delete(key);
    setPendingReplace(null);
    onChange(
      rows.filter((row) => row.key !== key),
      tocSource,
    );
    if (nextFocus) focusKey(nextFocus);
    else addButtonRef.current?.focus();
  }

  function formatStatusMessage(
    baseMessage: string | null,
    preservedCount: number,
    truncatedCount: number,
  ): { message: string; isWarning: boolean } | null {
    const parts: string[] = [];
    if (baseMessage) parts.push(baseMessage);
    if (preservedCount > 0) {
      parts.push(
        `Preserved ${preservedCount} existing saved chapter ${preservedCount === 1 ? "ID" : "IDs"}.`,
      );
    }
    if (truncatedCount > 0) {
      parts.push(
        `Only the first ${MAX_CHAPTERS.toLocaleString()} chapters were kept (${truncatedCount.toLocaleString()} over the limit omitted).`,
      );
    }
    if (parts.length === 0) return null;
    return { message: parts.join(" "), isWarning: truncatedCount > 0 };
  }

  function applyIncomingChapters(
    incomingTitles: readonly string[],
    nextSource: TocSource,
    sourceLabel: string,
    baseStatus: string | null,
  ) {
    const replaced = buildReplacedChapterRows(rows, incomingTitles);
    if (replaced.removedIdCount > 0) {
      setPendingReplace({
        source: nextSource,
        sourceLabel,
        rows: replaced.rows,
        preservedCount: replaced.preservedCount,
        removedIdCount: replaced.removedIdCount,
        truncatedCount: replaced.truncatedCount,
        statusMessage: baseStatus,
      });
      return;
    }
    setPendingReplace(null);
    onChange(replaced.rows, nextSource);
    setActiveTab("manual");
    setFetchStatus(formatStatusMessage(baseStatus, replaced.preservedCount, replaced.truncatedCount));
  }

  function confirmPendingReplace() {
    if (!pendingReplace || disabled) return;
    const pending = pendingReplace;
    setPendingReplace(null);
    onChange(pending.rows, pending.source);
    setActiveTab("manual");
    setFetchStatus(
      formatStatusMessage(pending.statusMessage, pending.preservedCount, pending.truncatedCount),
    );
  }

  function handleApplyPaste() {
    if (parsedPaste.chapters.length === 0) return;
    applyIncomingChapters(
      parsedPaste.chapters.map((chapter) => chapter.title),
      "paste",
      "Paste TOC",
      null,
    );
  }

  function handleApplyOl() {
    if (visibleOlEntries.length === 0) return;
    applyIncomingChapters(
      visibleOlEntries.map((entry) => entry.display),
      "ol",
      "Open Library chapters",
      null,
    );
  }

  async function handleFetchChapters() {
    if (!onFetchChapters || isFetchingChapters || disabled) return;
    setIsFetchingChapters(true);
    setFetchStatus(null);
    setPendingReplace(null);
    try {
      const result = await onFetchChapters();
      if (result.chapters.length > 0) {
        const isCatalog = result.source === "catalog";
        const nextSource: TocSource = result.source === "ol" ? "ol" : "manual";
        const sourceLabel = isCatalog ? "audiobook catalog suggestions" : "Open Library chapters";
        const cappedCount = Math.min(result.chapters.length, MAX_CHAPTERS);
        const baseStatus = isCatalog
          ? "Suggested from audiobook catalog — review before saving."
          : `Found ${cappedCount} ${cappedCount === 1 ? "chapter" : "chapters"}. Review or edit below.`;
        applyIncomingChapters(
          result.chapters.map((chapter) => chapter.title),
          nextSource,
          sourceLabel,
          baseStatus,
        );
      } else {
        setFetchStatus({
          message: "No chapter list found in catalogs. Paste a table of contents or add chapters manually.",
          isWarning: false,
        });
      }
    } catch {
      setFetchStatus({
        message: "Could not fetch chapters right now. Paste a table of contents or add them manually.",
        isWarning: true,
      });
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
              const selected = effectiveTab === tab.id;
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
        <p
          role={fetchStatus.isWarning ? "alert" : "status"}
          className={cx(
            "rounded-lg border px-3 py-2 text-xs",
            fetchStatus.isWarning
              ? "border-[#8a4b14]/40 bg-[#8a4b14]/10 text-[#8a4b14]"
              : "border-line bg-canvas/70 text-muted",
          )}
        >
          {fetchStatus.message}
        </p>
      ) : null}

      {pendingReplace ? (
        <div
          role="alert"
          aria-label="Confirm replacing chapters"
          className="space-y-2.5 rounded-lg border border-accent/40 bg-accent/10 p-3.5 text-sm text-ink"
        >
          <p>
            Applying {pendingReplace.sourceLabel} will replace your current chapter list and remove{" "}
            <strong className="font-semibold tabular-nums">{pendingReplace.removedIdCount}</strong>{" "}
            existing tracked {pendingReplace.removedIdCount === 1 ? "chapter" : "chapters"}
            {pendingReplace.preservedCount > 0
              ? ` (${pendingReplace.preservedCount} matching ${pendingReplace.preservedCount === 1 ? "chapter" : "chapters"} will keep ${pendingReplace.preservedCount === 1 ? "its" : "their"} saved ID and progress).`
              : "."}
          </p>
          {pendingReplace.statusMessage ? (
            <p className="text-xs text-muted">{pendingReplace.statusMessage}</p>
          ) : null}
          {pendingReplace.truncatedCount > 0 ? (
            <p className="text-xs font-medium text-[#8a4b14]">
              Only the first {MAX_CHAPTERS.toLocaleString()} chapters were kept (
              {pendingReplace.truncatedCount.toLocaleString()} over the limit omitted).
            </p>
          ) : null}
          <div className="flex flex-wrap gap-2">
            <Button
              variant="primary"
              size="sm"
              disabled={disabled}
              onClick={confirmPendingReplace}
            >
              Replace chapters
            </Button>
            <Button
              variant="secondary"
              size="sm"
              disabled={disabled}
              onClick={() => setPendingReplace(null)}
            >
              Cancel
            </Button>
          </div>
        </div>
      ) : null}

      {effectiveTab === "ol" && hasOlEntries ? (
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

      {effectiveTab === "paste" ? (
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
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#8a4b14]" aria-hidden="true" />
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

      {effectiveTab === "manual" ? (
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
                  <div className="hidden shrink-0 items-center gap-1 sm:flex">
                    <input
                      type="text"
                      inputMode="numeric"
                      maxLength={6}
                      aria-label={`Chapter ${index + 1} start page`}
                      disabled={disabled}
                      value={row.startPage ?? ""}
                      onChange={(event) => handleUpdateRowPage(row.key, "startPage", event.target.value)}
                      placeholder="p."
                      title={maxPage ? `Start page (1–${maxPage.toLocaleString()})` : "Optional start page"}
                      className="min-h-11 w-14 rounded-lg border border-line bg-canvas/50 px-2 py-2 text-center text-xs text-ink tabular-nums placeholder:text-muted/70 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent"
                    />
                    <span aria-hidden="true" className="text-xs text-muted">–</span>
                    <input
                      type="text"
                      inputMode="numeric"
                      maxLength={6}
                      aria-label={`Chapter ${index + 1} end page`}
                      disabled={disabled}
                      value={row.endPage ?? ""}
                      onChange={(event) => handleUpdateRowPage(row.key, "endPage", event.target.value)}
                      placeholder="end"
                      title={maxPage ? `End page (1–${maxPage.toLocaleString()})` : "Optional end page"}
                      className="min-h-11 w-14 rounded-lg border border-line bg-canvas/50 px-2 py-2 text-center text-xs text-ink tabular-nums placeholder:text-muted/70 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent"
                    />
                  </div>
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

  const wasOpenRef = useRef(false);
  const initializedEditionIdRef = useRef<string | null>(null);

  useEffect(() => {
    if (!open) {
      wasOpenRef.current = false;
      initializedEditionIdRef.current = null;
      return;
    }
    if (!wasOpenRef.current || initializedEditionIdRef.current !== edition.id) {
      wasOpenRef.current = true;
      initializedEditionIdRef.current = edition.id;
      setRows(chaptersToRows([...edition.chapters].sort((a, b) => a.position - b.position)));
      setTocSource(edition.toc_source);
      setSaving(false);
      setError(null);
      setConfirmState(null);
    }
  }, [open, edition]);

  async function submitChapters(confirmRemovalDigest?: string) {
    const pageError = validateChapterPageRanges(rows, edition.pages);
    if (pageError) {
      setError(pageError);
      return;
    }
    const chapters = rowsToChapterInputs(rows);
    if (chapters.length > MAX_CHAPTERS) {
      setError(`An edition can have at most ${MAX_CHAPTERS.toLocaleString()} chapters.`);
      return;
    }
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
          maxPage={edition.pages}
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
