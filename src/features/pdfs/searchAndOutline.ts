import type { PDFDocumentProxy } from "pdfjs-dist";
import type { Chapter } from "./api";

export interface PdfSearchMatch {
  page: number;
  matchIndex: number;
  snippet: string;
}

export interface PdfOutlineEntry {
  id: string;
  title: string;
  startPage: number;
  endPage: number;
  depth: number;
}

export const MAX_TEXT_CACHE_PAGES = 300;
export const MAX_SEARCH_MATCHES = 500;

/** Outline order is meaningful; a parent toggle includes its contiguous descendants. */
export function selectOutlineBranch<T extends { id: string; depth: number; selected: boolean }>(
  entries: readonly T[], id: string, selected: boolean,
): T[] {
  const index = entries.findIndex((entry) => entry.id === id);
  if (index < 0) return [...entries];
  let end = index + 1;
  while (end < entries.length && entries[end]!.depth > entries[index]!.depth) end += 1;
  return entries.map((entry, i) => i >= index && i < end ? { ...entry, selected } : entry);
}

export function outlinePageWarning(pages: readonly number[]): string | null {
  const duplicate = new Set(pages).size !== pages.length;
  const unordered = pages.some((page, index) => index > 0 && page < pages[index - 1]!);
  if (!duplicate && !unordered) return null;
  return `Selected chapters have ${[duplicate && "duplicate", unordered && "out-of-order"].filter(Boolean).join(" and ")} page numbers. Review the selection or sort by page and remove duplicates before importing.`;
}

function yieldToMain(): Promise<void> {
  return new Promise((resolve) => {
    window.setTimeout(resolve, 0);
  });
}

function buildSnippet(text: string, index: number, queryLen: number): string {
  const start = Math.max(0, index - 36);
  const end = Math.min(text.length, index + queryLen + 48);
  const prefix = start > 0 ? "…" : "";
  const suffix = end < text.length ? "…" : "";
  return `${prefix}${text.slice(start, end).replace(/\s+/g, " ").trim()}${suffix}`;
}

/**
 * Lazily extracts text page-by-page with bounded cache, cleanup(), and
 * AbortSignal cancellation.
 */
export async function searchPdfDocument(params: {
  doc: PDFDocumentProxy;
  query: string;
  textCache: Map<number, string>;
  signal: AbortSignal;
  onProgress?: (scannedPages: number, totalPages: number) => void;
}): Promise<PdfSearchMatch[]> {
  const { doc, textCache, signal, onProgress } = params;
  const normalizedQuery = params.query.trim().toLowerCase();
  if (!normalizedQuery || signal.aborted) {
    return [];
  }

  const matches: PdfSearchMatch[] = [];
  const totalPages = doc.numPages;

  for (let pageNum = 1; pageNum <= totalPages; pageNum += 1) {
    if (signal.aborted) return [];

    let pageText = textCache.get(pageNum);
    if (pageText === undefined) {
      const pdfPage = await doc.getPage(pageNum);
      try {
        if (signal.aborted) return [];
        const content = await pdfPage.getTextContent();
        if (signal.aborted) return [];
        pageText = content.items
          .map((item) => ("str" in item && typeof item.str === "string" ? item.str : ""))
          .join(" ")
          .replace(/\s+/g, " ")
          .trim();
      } finally {
        pdfPage.cleanup();
      }

      if (textCache.size >= MAX_TEXT_CACHE_PAGES) {
        const oldestKey = textCache.keys().next().value;
        if (oldestKey !== undefined) {
          textCache.delete(oldestKey);
        }
      }
      textCache.set(pageNum, pageText);
    }

    const lower = pageText.toLowerCase();
    let offset = 0;
    let matchIndex = 0;
    while (offset < lower.length && matches.length < MAX_SEARCH_MATCHES) {
      const found = lower.indexOf(normalizedQuery, offset);
      if (found < 0) break;
      matches.push({
        page: pageNum,
        matchIndex,
        snippet: buildSnippet(pageText, found, normalizedQuery.length),
      });
      matchIndex += 1;
      offset = found + Math.max(1, normalizedQuery.length);
    }

    onProgress?.(pageNum, totalPages);
    if (matches.length >= MAX_SEARCH_MATCHES) {
      break;
    }
    if (pageNum % 4 === 0) {
      await yieldToMain();
    }
  }

  return signal.aborted ? [] : matches;
}

interface RawOutlineNode {
  title: string;
  dest: string | unknown[] | null;
  items?: RawOutlineNode[];
}

/**
 * Extracts a flat list of PDF outline entries with resolved 1-based start/end
 * page boundaries.
 */
export async function extractPdfOutline(
  doc: PDFDocumentProxy,
  signal?: AbortSignal,
): Promise<PdfOutlineEntry[]> {
  if (signal?.aborted) return [];
  const raw = (await doc.getOutline()) as RawOutlineNode[] | null;
  if (!raw || raw.length === 0 || signal?.aborted) return [];

  const flat: Array<{ title: string; dest: string | unknown[] | null; depth: number }> = [];
  // Iterative traversal also bounds malformed outlines containing untitled/cyclic nodes.
  const stack = raw.slice(0, 1000).reverse().map((node) => ({ node, depth: 0 }));
  const visited = new Set<RawOutlineNode>();
  while (stack.length && flat.length < 1000 && visited.size < 5000) {
    const { node, depth } = stack.pop()!;
    if (!node || typeof node !== "object" || visited.has(node)) continue;
    visited.add(node);
    const title = (typeof node.title === "string" ? node.title : "").replace(/\s+/g, " ").trim();
    if (title) flat.push({ title, dest: node.dest, depth });
    if (Array.isArray(node.items)) {
      const capacity = Math.max(0, 5000 - visited.size - stack.length);
      for (let i = Math.min(node.items.length, capacity, 1000) - 1; i >= 0; i -= 1) stack.push({ node: node.items[i]!, depth: depth + 1 });
    }
  }

  const resolved: Array<{ title: string; startPage: number; depth: number }> = [];
  for (const item of flat) {
    if (signal?.aborted) return [];
    try {
      let dest = item.dest;
      if (typeof dest === "string") {
        dest = (await doc.getDestination(dest)) as unknown[] | null;
      }
      if (Array.isArray(dest) && dest.length > 0 && dest[0] !== null && dest[0] !== undefined) {
        const ref = dest[0];
        let pageIndex: number | null = null;
        if (typeof ref === "number" && Number.isInteger(ref)) {
          pageIndex = ref;
        } else if (typeof ref === "object") {
          pageIndex = await doc.getPageIndex(ref as Parameters<PDFDocumentProxy["getPageIndex"]>[0]);
        }
        if (pageIndex !== null && pageIndex >= 0 && pageIndex < doc.numPages) {
          resolved.push({
            title: item.title.slice(0, 500),
            startPage: pageIndex + 1,
            depth: item.depth,
          });
        }
      }
    } catch {
      // Ignore malformed or external outline destinations.
    }
  }

  return resolved.map((entry, idx) => {
    const next = resolved[idx + 1];
    const endPage = next && next.startPage > entry.startPage ? next.startPage - 1 : doc.numPages;
    return {
      id: `outline-${idx}-${entry.startPage}`,
      title: entry.title,
      startPage: entry.startPage,
      endPage: Math.max(entry.startPage, Math.min(doc.numPages, endPage)),
      depth: entry.depth,
    };
  });
}

/**
 * Selects top-level chapter entries from a PDF outline.
 * Unwraps a single root container node (e.g. a book-title node at depth 0 whose
 * children at depth 1 are the actual chapters) so top-level extraction does not
 * collapse the entire book into one item.
 */
export function selectTopLevelOutlineEntries(
  entries: readonly PdfOutlineEntry[],
): PdfOutlineEntry[] {
  if (entries.length === 0) return [];
  const minDepth = Math.min(...entries.map((entry) => entry.depth));
  const atMin = entries.filter((entry) => entry.depth === minDepth);
  const children = entries.filter((entry) => entry.depth === minDepth + 1);
  const depth = atMin.length === 1 && children.length >= 2 ? minDepth + 1 : minDepth;
  // Once subheadings are omitted, their pages belong to the retained parent.
  // Keep full-outline navigation and all-entry imports unchanged.
  const top: PdfOutlineEntry[] = [];
  let parent: PdfOutlineEntry | undefined;
  for (const entry of entries) {
    if (entry.depth === depth) {
      parent = { ...entry };
      top.push(parent);
    } else if (parent && entry.depth > parent.depth) {
      parent.endPage = Math.max(parent.endPage, entry.endPage);
    }
  }
  return top.map((entry, i) => {
    const next = top[i + 1];
    if (next && next.startPage > entry.startPage) entry.endPage = next.startPage - 1;
    return entry;
  });
}

/**
 * Finds the edition chapter matching logicalPage based on chapter start_page
 * boundaries (sorted by position). Returns null if no chapter has start_page.
 */
export function findChapterForPage(
  chapters: readonly Chapter[] | undefined,
  logicalPage: number,
): Chapter | null {
  if (!chapters || chapters.length === 0 || logicalPage < 1) return null;
  const bounded = chapters
    .filter((ch): ch is Chapter & { start_page: number } => typeof ch.start_page === "number" && ch.start_page >= 1)
    .sort((a, b) => a.start_page - b.start_page || a.position - b.position);
  if (bounded.length === 0) return null;

  let match: Chapter | null = null;
  for (const ch of bounded) {
    if (ch.start_page <= logicalPage) {
      match = ch;
    } else {
      break;
    }
  }
  return match;
}
