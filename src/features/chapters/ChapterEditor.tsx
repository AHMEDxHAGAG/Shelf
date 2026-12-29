import { Textarea } from "@/ui/Fields";
import { handleTabKeys } from "@/ui/tabKeys";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  GripVertical,
  Hash,
  ListPlus,
  Loader2,
  Plus,
  Sparkles,
  Trash2,
  Undo2,
} from "lucide-react";
import type { components } from "@/api/generated/schema";
import { ApiError, api } from "@/api/client";
import { parseToc, stripLeadingChapterNumber, type OpenLibraryTocEntry } from "@/lib/toc";
import { Button, Dialog, ErrorBanner, cx } from "@/ui";
import {
  formatMatchLevelLabel,
  formatTocSourceLabel,
  mapSuggestionToTocSource,
  type ChapterSuggestionSource,
} from "./tocAttribution";

export type TocImportMode = "replace" | "append";

export interface ChapterFetchResult {
  chapters: readonly { title: string; start_page?: number | null; end_page?: number | null }[];
  source: ChapterSuggestionSource;
  match_level?: string | null;
  source_label?: string | null;
}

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
  onFetchChapters?: (signal: AbortSignal) => Promise<ChapterFetchResult>;
  lookupKey?: string;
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

export interface IncomingChapterItem {
  title: string;
  start_page?: number | null;
  end_page?: number | null;
}

function toIncomingChapters(
  items: readonly (string | IncomingChapterItem)[],
  maxPage?: number | null,
): IncomingChapterItem[] {
  const limit = maxPage != null && maxPage > 0 ? maxPage : 100_000;
  return items.map((item) => {
    if (typeof item === "string") return { title: item };
    const sp =
      typeof item.start_page === "number" &&
      Number.isInteger(item.start_page) &&
      item.start_page >= 1 &&
      item.start_page <= limit
        ? item.start_page
        : null;
    const ep =
      typeof item.end_page === "number" &&
      Number.isInteger(item.end_page) &&
      item.end_page >= 1 &&
      item.end_page <= limit &&
      (sp === null || item.end_page >= sp)
        ? item.end_page
        : null;
    return { title: item.title, start_page: sp, end_page: ep };
  });
}

export function buildReplacedChapterRows(
  existingRows: readonly ChapterEditorRow[],
  incomingTitles: readonly (string | IncomingChapterItem)[],
  maxPage?: number | null,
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

  const normalizedIncoming = toIncomingChapters(incomingTitles, maxPage);
  const truncatedCount = Math.max(0, normalizedIncoming.length - MAX_CHAPTERS);
  const capped = normalizedIncoming.slice(0, MAX_CHAPTERS);
  let preservedCount = 0;
  const rows = capped.map((incoming) => {
    const trimmed = incoming.title.trim();
    const key = normalizeChapterTitleForMatch(trimmed);
    const bucket = key ? availableByTitle.get(key) : undefined;
    const matched = bucket?.shift();
    if (matched?.id) {
      preservedCount += 1;
      const start = parseOptionalPage(matched.startPage);
      const end = parseOptionalPage(matched.endPage);
      const resolvedStart = start !== null && !Number.isNaN(start) ? start : incoming.start_page ?? null;
      const resolvedEnd = end !== null && !Number.isNaN(end) ? end : incoming.end_page ?? null;
      const preserved = createChapterRow(trimmed, matched.id, resolvedStart, resolvedEnd);
      if (matched.hadStartPage) preserved.hadStartPage = true;
      if (matched.hadEndPage) preserved.hadEndPage = true;
      return preserved;
    }
    return createChapterRow(trimmed, undefined, incoming.start_page, incoming.end_page);
  });

  return {
    rows,
    preservedCount,
    removedIdCount: Math.max(0, totalExistingIds - preservedCount),
    truncatedCount,
  };
}

export function buildAppendedChapterRows(
  existingRows: readonly ChapterEditorRow[],
  incomingTitles: readonly (string | IncomingChapterItem)[],
  maxPage?: number | null,
): {
  rows: ChapterEditorRow[];
  appendedCount: number;
  preservedCount: number;
  truncatedCount: number;
} {
  // Drop unsaved blank placeholder rows so appending into a fresh editor starts cleanly at row 1.
  const baseRows = existingRows.filter((row) => Boolean(row.id) || row.title.trim().length > 0);
  const preservedCount = baseRows.filter((row) => Boolean(row.id)).length;
  const remaining = Math.max(0, MAX_CHAPTERS - baseRows.length);
  const normalizedIncoming = toIncomingChapters(incomingTitles, maxPage);
  const truncatedCount = Math.max(0, normalizedIncoming.length - remaining);
  const appended = normalizedIncoming
    .slice(0, remaining)
    .map((incoming) =>
      createChapterRow(incoming.title.trim(), undefined, incoming.start_page, incoming.end_page),
    );
  return {
    rows: [...baseRows, ...appended],
    appendedCount: appended.length,
    preservedCount,
    truncatedCount,
  };
}

export function reorderChapterRows(
  rows: readonly ChapterEditorRow[],
  fromIndex: number,
  toIndex: number,
): ChapterEditorRow[] {
  if (
    fromIndex === toIndex ||
    fromIndex < 0 ||
    fromIndex >= rows.length ||
    toIndex < 0 ||
    toIndex >= rows.length
  ) {
    return [...rows];
  }
  const next = [...rows];
  const [moved] = next.splice(fromIndex, 1);
  if (!moved) return [...rows];
  next.splice(toIndex, 0, moved);
  return next;
}

export function autoNumberChapterRows(
  rows: readonly ChapterEditorRow[],
): {
  rows: ChapterEditorRow[];
  numberedCount: number;
  changed: boolean;
} {
  let num = 0;
  let changed = false;
  const next = rows.map((row) => {
    const trimmed = row.title.trim();
    if (!trimmed) return row;
    num += 1;
    const base = stripLeadingChapterNumber(trimmed);
    const nextTitle = `Chapter ${num}: ${base}`;
    if (nextTitle !== row.title) changed = true;
    return { ...row, title: nextTitle };
  });
  return { rows: next, numberedCount: num, changed };
}

interface UndoSnapshot {
  rows: ChapterEditorRow[];
  tocSource: TocSource;
  message: string;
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
  lookupKey,
  canFetchChapters = true,
  maxPage = null,
  disabled = false,
  className,
}: ChapterEditorProps) {
  const hasOlEntries = Boolean(olEntries && olEntries.length > 0);
  const [activeTab, setActiveTab] = useState<EditorTab>("manual");
  const [importMode, setImportMode] = useState<TocImportMode>("replace");
  const [pasteText, setPasteText] = useState("");
  const [showAllOlSubheadings, setShowAllOlSubheadings] = useState(false);
  const [isFetchingChapters, setIsFetchingChapters] = useState(false);
  const [fetchStatus, setFetchStatus] = useState<{ message: string; isWarning: boolean } | null>(null);
  const [pendingReplace, setPendingReplace] = useState<PendingReplaceState | null>(null);
  // A slow provider must never replace edits made while it was searching,
  // or apply the previous book's table of contents to a different draft.
  const lookup = useRef<AbortController | null>(null);
  useEffect(() => {
    setIsFetchingChapters(false);
    setPendingReplace(null);
    return () => {
      lookup.current?.abort();
      lookup.current = null;
    };
  }, [lookupKey, rows, maxPage, importMode, disabled]);
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(() => new Set());
  const [undoSnapshot, setUndoSnapshot] = useState<UndoSnapshot | null>(null);
  const [showInsertAt, setShowInsertAt] = useState(false);
  const [insertPosition, setInsertPosition] = useState("1");
  const [draggedKey, setDraggedKey] = useState<string | null>(null);
  const [dragOverIndex, setDragOverIndex] = useState<number | null>(null);
  const [grabbedKey, setGrabbedKey] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState("");

  const chapterInputRefs = useRef<Map<string, HTMLInputElement>>(new Map());
  const dragHandleRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
  const selectAllRef = useRef<HTMLInputElement>(null);
  const draggedKeyRef = useRef<string | null>(null);
  const grabOriginRowsRef = useRef<ChapterEditorRow[] | null>(null);
  const addButtonRef = useRef<HTMLButtonElement>(null);
  const insertPosInputRef = useRef<HTMLInputElement>(null);
  const hintsId = useId();
  const pasteId = useId();
  const insertPosId = useId();

  useEffect(() => {
    if (activeTab === "ol" && !hasOlEntries) {
      setActiveTab("manual");
    }
  }, [activeTab, hasOlEntries]);

  useEffect(() => {
    const validKeys = new Set(rows.map((row) => row.key));
    setSelectedKeys((current) => {
      let changed = false;
      const next = new Set<string>();
      for (const key of current) {
        if (validKeys.has(key)) next.add(key);
        else changed = true;
      }
      return changed ? next : current;
    });
    if (grabbedKey && !validKeys.has(grabbedKey)) {
      setGrabbedKey(null);
      grabOriginRowsRef.current = null;
    }
  }, [rows, grabbedKey]);

  const selectedCount = selectedKeys.size;
  const allSelected = rows.length > 0 && selectedCount === rows.length;
  const partiallySelected = selectedCount > 0 && selectedCount < rows.length;

  useEffect(() => {
    if (selectAllRef.current) {
      selectAllRef.current.indeterminate = partiallySelected;
    }
  }, [partiallySelected]);

  useEffect(() => {
    if (showInsertAt) {
      requestAnimationFrame(() => insertPosInputRef.current?.focus());
    }
  }, [showInsertAt]);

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
  const hasExistingContent = rows.some((row) => Boolean(row.id) || row.title.trim().length > 0);

  function announce(message: string) {
    setAnnouncement(message);
  }

  function rowLabel(row: ChapterEditorRow): string {
    const trimmed = row.title.trim();
    return trimmed ? `"${trimmed}"` : `blank chapter`;
  }

  function focusKey(key: string) {
    requestAnimationFrame(() => {
      chapterInputRefs.current.get(key)?.focus();
    });
  }

  function focusHandleKey(key: string) {
    requestAnimationFrame(() => {
      dragHandleRefs.current.get(key)?.focus();
    });
  }

  function handleAddRow() {
    if (rows.length >= MAX_CHAPTERS) return;
    setPendingReplace(null);
    setUndoSnapshot(null);
    const nextRow = createChapterRow();
    onChange([...rows, nextRow], tocSource);
    focusKey(nextRow.key);
    announce(`Added chapter at position ${rows.length + 1} of ${rows.length + 1}.`);
  }

  function handleOpenInsertAt() {
    setInsertPosition(String(Math.min(Math.max(1, rows.length + 1), MAX_CHAPTERS)));
    setShowInsertAt((current) => !current);
  }

  function handleConfirmInsertAt() {
    if (disabled || rows.length >= MAX_CHAPTERS) return;
    const raw = insertPosition.trim();
    const parsed = /^\d+$/.test(raw) ? Number(raw) : 1;
    const clampedPos = Math.min(Math.max(1, parsed), rows.length + 1);
    const targetIndex = clampedPos - 1;
    const nextRow = createChapterRow();
    const next = [...rows];
    next.splice(targetIndex, 0, nextRow);
    setPendingReplace(null);
    setUndoSnapshot(null);
    setShowInsertAt(false);
    onChange(next, tocSource);
    focusKey(nextRow.key);
    announce(`Inserted blank chapter at position ${clampedPos} of ${next.length}.`);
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

  function moveRowToIndex(fromIndex: number, toIndex: number, focusTarget: "input" | "handle" = "input") {
    if (disabled || fromIndex === toIndex || toIndex < 0 || toIndex >= rows.length) return;
    const current = rows[fromIndex];
    if (!current) return;
    setPendingReplace(null);
    const next = reorderChapterRows(rows, fromIndex, toIndex);
    onChange(next, tocSource);
    if (focusTarget === "handle") focusHandleKey(current.key);
    else focusKey(current.key);
    announce(`Moved ${rowLabel(current)} to position ${toIndex + 1} of ${next.length}.`);
  }

  function handleMoveRow(index: number, direction: -1 | 1, focusTarget: "input" | "handle" = "input") {
    moveRowToIndex(index, index + direction, focusTarget);
  }

  function handleRemoveRow(key: string) {
    const index = rows.findIndex((row) => row.key === key);
    const nextFocus = rows[index + 1]?.key ?? rows[index - 1]?.key ?? null;
    chapterInputRefs.current.delete(key);
    dragHandleRefs.current.delete(key);
    setPendingReplace(null);
    setSelectedKeys((current) => {
      if (!current.has(key)) return current;
      const next = new Set(current);
      next.delete(key);
      return next;
    });
    onChange(
      rows.filter((row) => row.key !== key),
      tocSource,
    );
    if (nextFocus) focusKey(nextFocus);
    else addButtonRef.current?.focus();
    if (index >= 0) {
      announce(`Removed chapter ${index + 1}.`);
    }
  }

  function handleToggleSelect(key: string) {
    setSelectedKeys((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  function handleToggleSelectAll() {
    if (allSelected) {
      setSelectedKeys(new Set());
      announce("Cleared chapter selection.");
    } else {
      setSelectedKeys(new Set(rows.map((row) => row.key)));
      announce(`Selected all ${rows.length} ${rows.length === 1 ? "chapter" : "chapters"}.`);
    }
  }

  function handleBulkDelete() {
    if (disabled || selectedKeys.size === 0) return;
    const count = selectedKeys.size;
    const snapshotRows = rows.map((row) => ({ ...row }));
    const next = rows.filter((row) => !selectedKeys.has(row.key));
    for (const key of selectedKeys) {
      chapterInputRefs.current.delete(key);
      dragHandleRefs.current.delete(key);
    }
    setPendingReplace(null);
    setSelectedKeys(new Set());
    const message = `Removed ${count} ${count === 1 ? "chapter" : "chapters"}.`;
    setUndoSnapshot({ rows: snapshotRows, tocSource, message });
    onChange(next, tocSource);
    addButtonRef.current?.focus();
    announce(`${message} Undo available.`);
  }

  function handleAutoNumber() {
    if (disabled || nonEmptyCount === 0) return;
    const snapshotRows = rows.map((row) => ({ ...row }));
    const result = autoNumberChapterRows(rows);
    if (!result.changed) {
      announce("Chapters are already numbered.");
      return;
    }
    const message = `Auto-numbered ${result.numberedCount} ${result.numberedCount === 1 ? "chapter" : "chapters"}.`;
    setPendingReplace(null);
    setUndoSnapshot({ rows: snapshotRows, tocSource, message });
    onChange(result.rows, tocSource);
    announce(`${message} Undo available.`);
  }

  function handleUndo() {
    if (disabled || !undoSnapshot) return;
    const snap = undoSnapshot;
    setUndoSnapshot(null);
    setPendingReplace(null);
    onChange(snap.rows, snap.tocSource);
    announce(`Undid action: ${snap.message}`);
  }

  function handleHandleKeyDown(event: React.KeyboardEvent<HTMLButtonElement>, row: ChapterEditorRow, index: number) {
    if (disabled) return;
    if (event.key === " " || event.key === "Enter") {
      event.preventDefault();
      if (grabbedKey === row.key) {
        setGrabbedKey(null);
        grabOriginRowsRef.current = null;
        announce(`Dropped ${rowLabel(row)} at position ${index + 1} of ${rows.length}.`);
      } else {
        setGrabbedKey(row.key);
        grabOriginRowsRef.current = rows.map((item) => ({ ...item }));
        announce(
          `Picked up ${rowLabel(row)} at position ${index + 1} of ${rows.length}. Use Arrow Up or Down to move, Space or Enter to drop, Escape to cancel.`,
        );
      }
      return;
    }
    if (grabbedKey === row.key) {
      if (event.key === "ArrowUp") {
        event.preventDefault();
        if (index > 0) handleMoveRow(index, -1, "handle");
        return;
      }
      if (event.key === "ArrowDown") {
        event.preventDefault();
        if (index < rows.length - 1) handleMoveRow(index, 1, "handle");
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        const origin = grabOriginRowsRef.current;
        setGrabbedKey(null);
        grabOriginRowsRef.current = null;
        if (origin) {
          onChange(origin, tocSource);
          focusHandleKey(row.key);
        }
        announce(`Cancelled reordering ${rowLabel(row)}.`);
      }
    }
  }

  function handleRowKeyDown(event: React.KeyboardEvent<HTMLLIElement>, index: number) {
    if (disabled || !event.altKey) return;
    if (event.key === "ArrowUp") {
      event.preventDefault();
      const target = event.target instanceof HTMLButtonElement && dragHandleRefs.current.get(rows[index]?.key ?? "") === event.target
        ? "handle"
        : "input";
      handleMoveRow(index, -1, target);
    } else if (event.key === "ArrowDown") {
      event.preventDefault();
      const target = event.target instanceof HTMLButtonElement && dragHandleRefs.current.get(rows[index]?.key ?? "") === event.target
        ? "handle"
        : "input";
      handleMoveRow(index, 1, target);
    }
  }

  function handleDragStart(event: React.DragEvent<HTMLLIElement>, key: string) {
    if (disabled || event.target instanceof HTMLInputElement) {
      event.preventDefault();
      return;
    }
    draggedKeyRef.current = key;
    setDraggedKey(key);
    setGrabbedKey(null);
    if (event.dataTransfer) {
      event.dataTransfer.effectAllowed = "move";
      event.dataTransfer.setData("text/plain", key);
    }
  }

  function handleDragOver(event: React.DragEvent<HTMLLIElement>, index: number) {
    if (disabled || !draggedKeyRef.current) return;
    event.preventDefault();
    if (event.dataTransfer) {
      event.dataTransfer.dropEffect = "move";
    }
    if (dragOverIndex !== index) {
      setDragOverIndex(index);
    }
  }

  function handleDrop(event: React.DragEvent<HTMLLIElement>, targetIndex: number) {
    event.preventDefault();
    const activeKey = draggedKeyRef.current || event.dataTransfer?.getData("text/plain") || null;
    draggedKeyRef.current = null;
    setDraggedKey(null);
    setDragOverIndex(null);
    if (disabled || !activeKey) return;
    const fromIndex = rows.findIndex((row) => row.key === activeKey);
    if (fromIndex < 0 || fromIndex === targetIndex) return;
    moveRowToIndex(fromIndex, targetIndex, "handle");
  }

  function handleDragEnd() {
    draggedKeyRef.current = null;
    setDraggedKey(null);
    setDragOverIndex(null);
  }

  function formatStatusMessage(
    baseMessage: string | null,
    preservedCount: number,
    truncatedCount: number,
    appendedCount?: number,
  ): { message: string; isWarning: boolean } | null {
    const parts: string[] = [];
    if (baseMessage) parts.push(baseMessage);
    if (appendedCount !== undefined && appendedCount > 0) {
      parts.push(
        `Appended ${appendedCount} ${appendedCount === 1 ? "chapter" : "chapters"}.`,
      );
    }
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
    incomingTitles: readonly (string | IncomingChapterItem)[],
    nextSource: TocSource,
    sourceLabel: string,
    baseStatus: string | null,
    mode: TocImportMode = importMode,
  ) {
    if (mode === "append") {
      const appended = buildAppendedChapterRows(rows, incomingTitles, maxPage);
      setPendingReplace(null);
      setUndoSnapshot(null);
      const effectiveSource =
        hasExistingContent && nextSource === "manual" ? tocSource : nextSource;
      onChange(appended.rows, effectiveSource);
      setActiveTab("manual");
      const status = formatStatusMessage(
        baseStatus,
        appended.preservedCount,
        appended.truncatedCount,
        appended.appendedCount,
      );
      setFetchStatus(status);
      if (!status) announce(`Appended ${appended.appendedCount} chapters.`);
      return;
    }

    const replaced = buildReplacedChapterRows(rows, incomingTitles, maxPage);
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
    setUndoSnapshot(null);
    onChange(replaced.rows, nextSource);
    setActiveTab("manual");
    const status = formatStatusMessage(baseStatus, replaced.preservedCount, replaced.truncatedCount);
    setFetchStatus(status);
    if (!status) announce(`Applied ${replaced.rows.length} chapters.`);
  }

  function confirmPendingReplace() {
    if (!pendingReplace || disabled) return;
    const pending = pendingReplace;
    setPendingReplace(null);
    setUndoSnapshot(null);
    onChange(pending.rows, pending.source);
    setActiveTab("manual");
    const status = formatStatusMessage(
      pending.statusMessage,
      pending.preservedCount,
      pending.truncatedCount,
    );
    setFetchStatus(status);
    if (!status) announce(`Replaced chapter list with ${pending.rows.length} chapters.`);
  }

  function handleApplyPaste() {
    if (parsedPaste.chapters.length === 0) return;
    applyIncomingChapters(
      parsedPaste.chapters.map((chapter) => chapter.title),
      "paste",
      "Paste TOC",
      null,
      importMode,
    );
  }

  function handleApplyOl() {
    if (visibleOlEntries.length === 0) return;
    applyIncomingChapters(
      visibleOlEntries.map((entry) => entry.display),
      "ol",
      "Open Library chapters",
      null,
      importMode,
    );
  }

  async function handleFetchChapters() {
    if (!onFetchChapters || isFetchingChapters || disabled) return;
    const controller = new AbortController();
    lookup.current = controller;
    setIsFetchingChapters(true);
    setFetchStatus(null);
    setPendingReplace(null);
    try {
      const result = await onFetchChapters(controller.signal);
      if (controller.signal.aborted) return;
      if (result.chapters.length > 0) {
        const isCatalog = result.source === "catalog";
        const nextSource: TocSource = mapSuggestionToTocSource(result.source);
        const providerName = formatTocSourceLabel(result.source, result.source_label);
        const matchLabel = formatMatchLevelLabel(result.match_level);
        const sourceLabel = isCatalog
          ? "audiobook catalog suggestions"
          : `${providerName} chapters`;
        const cappedCount = Math.min(result.chapters.length, MAX_CHAPTERS);
        const baseStatus = isCatalog
          ? "Suggested from audiobook catalog — review before saving."
          : `Found ${cappedCount} ${cappedCount === 1 ? "chapter" : "chapters"} from ${providerName}${matchLabel ? ` (${matchLabel})` : ""}. Review or edit below.`;
        applyIncomingChapters(
          result.chapters,
          nextSource,
          sourceLabel,
          baseStatus,
        );
      } else {
        setFetchStatus({
          message: "No verified chapter list found in public catalogs. Paste a table of contents or add chapters manually.",
          isWarning: false,
        });
      }
    } catch {
      if (controller.signal.aborted) return;
      setFetchStatus({
        message: "Could not fetch chapters right now. Paste a table of contents or add them manually.",
        isWarning: true,
      });
    } finally {
      if (lookup.current === controller) {
        lookup.current = null;
        setIsFetchingChapters(false);
      }
    }
  }

  const tabs: { id: EditorTab; label: string }[] = [
    ...(hasOlEntries ? [{ id: "ol" as const, label: "Open Library" }] : []),
    { id: "paste", label: "Paste TOC" },
    { id: "manual", label: "Manual" },
  ];

  const showImportModeToggle =
    hasExistingContent && (effectiveTab !== "manual" || Boolean(onFetchChapters));

  return (
    <fieldset aria-describedby={hintsId} className={cx("space-y-3", className)}>
      <div role="status" aria-live="polite" aria-atomic="true" className="sr-only">
        {announcement}
      </div>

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

      {showImportModeToggle ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line/80 bg-canvas/50 px-3 py-2">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-medium text-ink">Import mode:</span>
            <div role="radiogroup" aria-label="Import mode" className="inline-flex rounded-md border border-line bg-surface p-0.5">
              {(["replace", "append"] as const).map((mode) => {
                const selected = importMode === mode;
                return (
                  <button
                    key={mode}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    disabled={disabled}
                    onClick={() => {
                      setImportMode(mode);
                      setPendingReplace(null);
                    }}
                    className={cx(
                      "rounded px-2.5 py-1 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent",
                      selected
                        ? "bg-accent text-surface"
                        : "text-muted hover:text-ink",
                    )}
                  >
                    {mode === "replace" ? "Replace" : "Append"}
                  </button>
                );
              })}
            </div>
          </div>
          <p className="text-xs text-muted">
            {importMode === "replace"
              ? "Matching chapter titles keep their saved IDs and page ranges."
              : "Keeps all existing chapters, IDs, and page ranges."}
          </p>
        </div>
      ) : null}

      {fetchStatus ? (
        <p
          role={fetchStatus.isWarning ? "alert" : "status"}
          className={cx(
            "rounded-lg border px-3 py-2 text-xs",
            fetchStatus.isWarning
              ? "border-warning-border bg-warning-soft text-warning-text"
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
            <p className="text-xs font-medium text-warning-text">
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
            {importMode === "append" ? "Append Open Library chapters" : "Use Open Library chapters"}
          </Button>
        </div>
      ) : null}

      {effectiveTab === "paste" ? (
        <div role="tabpanel" aria-label="Paste table of contents" className="space-y-3 rounded-lg border border-line bg-canvas/40 p-4">
          <div>
            <label htmlFor={pasteId} className="block text-sm font-medium text-ink">
              Paste table of contents
            </label>
            <Textarea
              id={pasteId}
              rows={5}
              disabled={disabled}
              value={pasteText}
              onChange={(event) => setPasteText(event.target.value)}
              placeholder={"Chapter 1 ... 1\nChapter 2 … 17\n00:10:24 Introduction"}
              className="mt-1.5 w-full bg-surface"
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
            <ul className="space-y-1.5 rounded-lg border border-warning-border bg-warning-soft px-3 py-2.5 text-xs text-ink">
              {parsedPaste.warnings.map((warning) => (
                <li key={warning} className="flex items-start gap-2">
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warning-text" aria-hidden="true" />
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
              {importMode === "append" ? "Append parsed chapters" : "Use parsed chapters"}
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
          {undoSnapshot ? (
            <div
              role="status"
              aria-label="Undo last bulk chapter action"
              className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line bg-canvas/70 px-3 py-2 text-xs text-ink"
            >
              <span>{undoSnapshot.message}</span>
              <div className="flex items-center gap-1.5">
                <Button variant="secondary" size="sm" disabled={disabled} onClick={handleUndo}>
                  <Undo2 className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Undo</span>
                </Button>
                <Button variant="ghost" size="sm" disabled={disabled} onClick={() => setUndoSnapshot(null)}>
                  Dismiss
                </Button>
              </div>
            </div>
          ) : null}

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              {rows.length > 0 ? (
                <label className="inline-flex min-h-9 cursor-pointer items-center gap-2 rounded-md px-1.5 text-xs text-muted hover:text-ink">
                  <input
                    ref={selectAllRef}
                    type="checkbox"
                    aria-label="Select all chapters"
                    disabled={disabled}
                    checked={allSelected}
                    onChange={handleToggleSelectAll}
                    className="h-4 w-4 rounded border-line accent-accent focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent"
                  />
                  <span>{selectedCount > 0 ? `${selectedCount} selected` : "Select all"}</span>
                </label>
              ) : null}
              {selectedCount > 0 ? (
                <>
                  <Button
                    variant="danger"
                    size="sm"
                    aria-label="Delete selected chapters"
                    disabled={disabled}
                    onClick={handleBulkDelete}
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Delete selected ({selectedCount})</span>
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={disabled}
                    onClick={() => setSelectedKeys(new Set())}
                  >
                    Clear
                  </Button>
                </>
              ) : null}
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              {rows.length > 0 ? (
                <Button
                  variant="secondary"
                  size="sm"
                  aria-label="Auto-number chapters"
                  disabled={disabled || nonEmptyCount === 0}
                  onClick={handleAutoNumber}
                >
                  <Hash className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Auto-number</span>
                </Button>
              ) : null}
              <Button
                variant="secondary"
                size="sm"
                aria-expanded={showInsertAt}
                disabled={disabled || rows.length >= MAX_CHAPTERS}
                onClick={handleOpenInsertAt}
              >
                <ListPlus className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Insert at...</span>
              </Button>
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
          </div>

          {showInsertAt ? (
            <div className="flex flex-wrap items-center gap-2 rounded-lg border border-line bg-canvas/50 px-3 py-2 text-xs">
              <label htmlFor={insertPosId} className="font-medium text-ink">
                Insert at position (1–{rows.length + 1}):
              </label>
              <input
                ref={insertPosInputRef}
                id={insertPosId}
                type="text"
                inputMode="numeric"
                maxLength={4}
                disabled={disabled}
                value={insertPosition}
                onChange={(event) => setInsertPosition(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    handleConfirmInsertAt();
                  } else if (event.key === "Escape") {
                    event.preventDefault();
                    event.stopPropagation();
                    setShowInsertAt(false);
                  }
                }}
                className="min-h-8 w-16 rounded-md border border-line bg-surface px-2 py-1 text-center text-xs text-ink tabular-nums focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent"
              />
              <Button
                variant="primary"
                size="sm"
                disabled={disabled || rows.length >= MAX_CHAPTERS}
                onClick={handleConfirmInsertAt}
              >
                Insert
              </Button>
              <Button variant="ghost" size="sm" disabled={disabled} onClick={() => setShowInsertAt(false)}>
                Cancel
              </Button>
            </div>
          ) : null}

          {rows.length > 0 ? (
            <ol className="space-y-2">
              {rows.map((row, index) => {
                const isSelected = selectedKeys.has(row.key);
                const isDragged = draggedKey === row.key;
                const isGrabbed = grabbedKey === row.key;
                const isDropTarget = dragOverIndex === index && draggedKey !== null && draggedKey !== row.key;
                return (
                  <li
                    key={row.key}
                    data-chapter-row-index={index}
                    draggable={!disabled}
                    onDragStart={(event) => handleDragStart(event, row.key)}
                    onDragOver={(event) => handleDragOver(event, index)}
                    onDrop={(event) => handleDrop(event, index)}
                    onDragEnd={handleDragEnd}
                    onKeyDown={(event) => handleRowKeyDown(event, index)}
                    className={cx(
                      "flex items-center gap-1 rounded-lg px-1 transition-opacity sm:gap-1.5",
                      isDragged && "opacity-40",
                      isGrabbed && "bg-accent/10 ring-2 ring-accent/50",
                      isDropTarget && "border-t-2 border-accent",
                      isSelected && !isGrabbed && "bg-canvas/70",
                    )}
                  >
                    <input
                      type="checkbox"
                      aria-label={`Select chapter ${index + 1}`}
                      disabled={disabled}
                      checked={isSelected}
                      onChange={() => handleToggleSelect(row.key)}
                      className="h-4 w-4 shrink-0 rounded border-line accent-accent focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent"
                    />
                    <button
                      ref={(element) => {
                        if (element) dragHandleRefs.current.set(row.key, element);
                        else dragHandleRefs.current.delete(row.key);
                      }}
                      type="button"
                      aria-label={`Drag to reorder chapter ${index + 1}`}
                      aria-pressed={isGrabbed}
                      disabled={disabled}
                      title="Drag to reorder (Space to grab, or Alt+Up/Alt+Down)"
                      onKeyDown={(event) => handleHandleKeyDown(event, row, index)}
                      className="flex h-11 w-7 shrink-0 cursor-grab items-center justify-center rounded-md text-muted hover:text-ink active:cursor-grabbing focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      <GripVertical className="h-4 w-4" aria-hidden="true" />
                    </button>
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
                );
              })}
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
  edition: initial,
  bookTitle,
  bookAuthor,
  olWorkId,
  olEntries,
  onSaved,
}: EditChaptersDialogProps) {
  const [edition, setBaseline] = useState(initial);
  const [conflict, setConflict] = useState(false);
  const [backup, setBackup] = useState<{ rows: ChapterEditorRow[]; source: TocSource }>();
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
    if (!wasOpenRef.current || initializedEditionIdRef.current !== initial.id) {
      wasOpenRef.current = true;
      setBaseline(initial);
      setConflict(false);
      setBackup(undefined);
      initializedEditionIdRef.current = initial.id;
      setRows(chaptersToRows([...initial.chapters].sort((a, b) => a.position - b.position)));
      setTocSource(initial.toc_source);
      setSaving(false);
      setError(null);
      setConfirmState(null);
    }
  }, [open, initial]);

  async function reloadLatest() {
    setSaving(true);
    try {
      const { data } = await api.GET("/spaces/{spaceId}/books/{bookId}/editions/{editionId}", {
        params: { path: { spaceId, bookId, editionId: edition.id } }, cache: "no-store",
      });
      if (!data) throw new Error();
      setBackup({rows, source: tocSource});
      setRows(chaptersToRows([...data.chapters].sort((a, b) => a.position - b.position)));
      setTocSource(data.toc_source);
      setConfirmState(null);
      setBaseline(data);
      setConflict(false);
      setError(null);
    } catch {
      setError("Could not load the latest version. Your draft is still here.");
    } finally {
      setSaving(false);
    }
  }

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
        setConflict(true);
        setError("This edition changed elsewhere. Reload the latest version to review changes before saving.");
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
        {conflict && (
          <Button type="button" variant="secondary" size="sm" disabled={saving} onClick={() => void reloadLatest()}>
            Reload latest and keep a draft copy
          </Button>
        )}
        {backup && (
          <aside className="rounded-lg border border-line p-3 text-sm">
            The latest list is shown. Restoring your draft replaces this list in the editor.
            <details className="my-2">
              <summary>Review my previous draft</summary>
              <ol>{backup.rows.map(row => <li key={row.key}>{row.title} {row.startPage} {row.endPage}</li>)}</ol>
            </details>
            <Button size="sm" variant="secondary" disabled={saving} onClick={() => {
              const active = new Set(edition.chapters.map(ch => ch.id));
              setRows(backup.rows.map(row => row.id && !active.has(row.id) ? { ...row, id: undefined } : row));
              setTocSource(backup.source);
              setBackup(undefined);
              setConfirmState(null);
            }}>Restore draft</Button>
          </aside>
        )}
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
          lookupKey={JSON.stringify([spaceId, edition.id, edition.version, bookTitle, bookAuthor, olWorkId])}
          onFetchChapters={
            bookTitle?.trim()
              ? async (signal) => {
                  const { data } = await api.GET("/spaces/{spaceId}/chapters/suggest", {
                    signal,
                    params: {
                      path: { spaceId },
                      query: {
                        title: bookTitle.trim(),
                        ...(bookAuthor?.trim() ? { author: bookAuthor.trim() } : {}),
                        ...(olWorkId?.trim() ? { ol_work_id: olWorkId.trim() } : {}),
                        ...(edition.ol_edition_id?.trim() ? { ol_edition_id: edition.ol_edition_id.trim() } : {}),
                        ...(edition.isbn13?.trim() ? { isbn13: edition.isbn13.trim() } : {}),
                      },
                    },
                  });
                  return {
                    chapters: data?.chapters ?? [],
                    source: data?.source ?? null,
                    match_level: data?.match_level ?? null,
                    source_label: data?.source_label ?? null,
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
