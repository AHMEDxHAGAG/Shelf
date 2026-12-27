import type { PDFDocumentProxy, PDFPageProxy } from "pdfjs-dist";
import { PDFJS_DOCUMENT_OPTIONS, validatePdfFile } from "@/features/pdfs/api";
import { computeCappedScale } from "@/features/pdfs/pageScale";
import { extractPdfOutline, type PdfOutlineEntry } from "@/features/pdfs/searchAndOutline";
import { MAX_OUTPUT_BYTES, QUALITY_STEPS } from "@/lib/images/resizeCover";
import {
  DEFAULT_EDITION_LABEL,
  MAX_COVER_DIMENSION,
  detectLocalMetadata,
  normalizeOutlineChapters,
  validateBulkItem,
  type TextItemLike,
} from "./metadata";
import type { BulkPdfItem, ExtractedCoverBlob } from "./types";

const MAX_FRONT_MATTER_PAGES = 6;
const MAX_PAGE_TEXT_CHARS = 16_000;

let bulkItemCounter = 0;

function createItemId(): string {
  bulkItemCounter += 1;
  return `bulk-pdf-${Date.now()}-${bulkItemCounter}`;
}

function readInfoString(info: Record<string, unknown>, key: string): string | null {
  const val = info[key];
  return typeof val === "string" && val.trim() ? val.trim() : null;
}

function extractXmpFields(metadata: unknown): {
  title: string | null;
  author: string | null;
  isbns: string[];
} {
  const result = { title: null as string | null, author: null as string | null, isbns: [] as string[] };
  if (!metadata || typeof metadata !== "object") return result;

  const maybeGetAll = (metadata as { getAll?: () => Record<string, unknown> }).getAll;
  const maybeGet = (metadata as { get?: (key: string) => unknown }).get;
  if (typeof maybeGet === "function") {
    const dcTitle = maybeGet.call(metadata, "dc:title");
    if (typeof dcTitle === "string" && dcTitle.trim()) result.title = dcTitle.trim();
    else if (Array.isArray(dcTitle) && typeof dcTitle[0] === "string") result.title = dcTitle[0].trim();

    const dcCreator = maybeGet.call(metadata, "dc:creator");
    if (typeof dcCreator === "string" && dcCreator.trim()) result.author = dcCreator.trim();
    else if (Array.isArray(dcCreator)) {
      const names = dcCreator.filter((item): item is string => typeof item === "string" && item.trim().length > 0);
      if (names.length > 0) result.author = names.join(", ");
    }

    for (const key of ["prism:isbn", "dc:identifier", "pdfx:isbn", "pdf:keywords"]) {
      const val = maybeGet.call(metadata, key);
      if (typeof val === "string" && val.trim()) result.isbns.push(val.trim());
      else if (Array.isArray(val)) {
        for (const entry of val) {
          if (typeof entry === "string" && entry.trim()) result.isbns.push(entry.trim());
        }
      }
    }
  }
  if (typeof maybeGetAll === "function") {
    try {
      const all = maybeGetAll.call(metadata);
      for (const [k, v] of Object.entries(all)) {
        if (!/isbn|identifier/i.test(k)) continue;
        if (typeof v === "string" && v.trim()) result.isbns.push(v.trim());
        else if (Array.isArray(v)) {
          for (const entry of v) {
            if (typeof entry === "string" && entry.trim()) result.isbns.push(entry.trim());
          }
        }
      }
    } catch {
      // Ignore malformed XMP bags.
    }
  }
  return result;
}

function canvasToBlob(
  canvas: HTMLCanvasElement,
  mime: "image/webp" | "image/jpeg",
  quality: number,
): Promise<Blob | null> {
  return new Promise((resolve) => {
    try {
      canvas.toBlob((blob) => resolve(blob), mime, quality);
    } catch {
      resolve(null);
    }
  });
}

async function encodeCoverCanvas(
  canvas: HTMLCanvasElement,
): Promise<ExtractedCoverBlob | null> {
  const mimes: readonly ("image/webp" | "image/jpeg")[] = ["image/webp", "image/jpeg"];
  for (const mime of mimes) {
    for (const quality of QUALITY_STEPS) {
      const blob = await canvasToBlob(canvas, mime, quality);
      if (!blob || blob.type !== mime) break;
      if (blob.size > 0 && blob.size < MAX_OUTPUT_BYTES) {
        const previewUrl =
          typeof URL.createObjectURL === "function" ? URL.createObjectURL(blob) : null;
        return {
          blob,
          mime,
          width: canvas.width,
          height: canvas.height,
          bytes: blob.size,
          previewUrl,
        };
      }
    }
  }
  return null;
}

/**
 * Renders page 1 locally to a bounded offscreen canvas and encodes a WebP/JPEG
 * cover strictly below Shelf's 480 KB upload cap. Never touches the network.
 */
async function extractPageOneCover(
  page: PDFPageProxy,
  signal?: AbortSignal,
): Promise<{ cover: ExtractedCoverBlob | null; isLandscape: boolean; warning: string | null }> {
  if (typeof document === "undefined" || signal?.aborted) {
    return { cover: null, isLandscape: false, warning: null };
  }
  const baseViewport = page.getViewport({ scale: 1 });
  const isLandscape = baseViewport.width > baseViewport.height;
  const scale = computeCappedScale(
    baseViewport.width,
    baseViewport.height,
    MAX_COVER_DIMENSION / Math.max(baseViewport.width, baseViewport.height, 1),
    MAX_COVER_DIMENSION,
    MAX_COVER_DIMENSION * MAX_COVER_DIMENSION,
  );
  if (!scale) {
    return { cover: null, isLandscape, warning: "Could not determine page 1 dimensions for cover." };
  }

  const viewport = page.getViewport({ scale });
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(viewport.width));
  canvas.height = Math.max(1, Math.round(viewport.height));
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    canvas.width = 0;
    canvas.height = 0;
    return { cover: null, isLandscape, warning: "Canvas unavailable — using text cover fallback." };
  }

  let renderTask: { promise: Promise<void>; cancel: () => void } | null = null;
  const onAbort = () => renderTask?.cancel();
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    renderTask = page.render({ canvas, canvasContext: ctx, viewport });
    await renderTask.promise;
    if (signal?.aborted) return { cover: null, isLandscape, warning: null };

    const encoded = await encodeCoverCanvas(canvas);
    if (!encoded) {
      return {
        cover: null,
        isLandscape,
        warning: "Could not compress cover image under 480 KB — using text cover fallback.",
      };
    }
    return { cover: encoded, isLandscape, warning: null };
  } catch {
    if (signal?.aborted) return { cover: null, isLandscape, warning: null };
    return {
      cover: null,
      isLandscape,
      warning: "Could not extract cover from page 1 — using text cover fallback.",
    };
  } finally {
    signal?.removeEventListener("abort", onAbort);
    canvas.width = 0;
    canvas.height = 0;
  }
}

async function readPageText(
  doc: PDFDocumentProxy,
  pageNumber: number,
  signal?: AbortSignal,
): Promise<{ items: TextItemLike[]; text: string }> {
  if (signal?.aborted) return { items: [], text: "" };
  const page = await doc.getPage(pageNumber);
  try {
    if (signal?.aborted) return { items: [], text: "" };
    const content = await page.getTextContent();
    if (signal?.aborted) return { items: [], text: "" };
    const items: TextItemLike[] = [];
    const parts: string[] = [];
    let totalChars = 0;
    for (const raw of content.items) {
      if (!("str" in raw) || typeof raw.str !== "string") continue;
      const item: TextItemLike = {
        str: raw.str,
        transform: "transform" in raw ? (raw.transform as number[]) : undefined,
        height: "height" in raw && typeof raw.height === "number" ? raw.height : undefined,
        width: "width" in raw && typeof raw.width === "number" ? raw.width : undefined,
        hasEOL: "hasEOL" in raw && typeof raw.hasEOL === "boolean" ? raw.hasEOL : undefined,
      };
      items.push(item);
      if (totalChars < MAX_PAGE_TEXT_CHARS) {
        parts.push(raw.str);
        if (item.hasEOL) parts.push("\n");
        totalChars += raw.str.length + 1;
      }
    }
    return { items, text: parts.join(" ").slice(0, MAX_PAGE_TEXT_CHARS) };
  } finally {
    page.cleanup();
  }
}

function emptyLookupState(query = "", mode: "isbn" | "title" = "title") {
  return {
    status: "idle" as const,
    query,
    mode,
    hits: [],
    searched: false,
    error: null,
    appliedProvider: null,
    loadingHitKey: null,
    providerChapters: [],
    providerTocSource: null,
  };
}

export function createPlaceholderBulkItem(file: File): BulkPdfItem {
  return {
    id: createItemId(),
    file,
    filename: file.name.trim() || "document.pdf",
    byteSize: file.size,
    sha256: null,
    pageCount: null,
    isLandscape: false,
    warnings: [],
    title: file.name.replace(/\.pdf$/i, "").trim() || "Untitled PDF",
    titleSource: "filename",
    author: "",
    authorSource: "manual",
    description: "",
    isbn13: "",
    isbnSource: null,
    isbnCandidates: [],
    olWorkId: "",
    olEditionId: "",
    editionLabel: DEFAULT_EDITION_LABEL,
    pdfCover: null,
    providerCover: null,
    coverChoice: "text",
    rawOutline: [],
    includeChapters: false,
    includeSubheadings: false,
    chapterSource: "none",
    chapters: [],
    lookup: emptyLookupState(),
    selected: false,
    expanded: false,
    duplicate: null,
    status: "inspecting",
    failureStage: null,
    error: null,
    pdfUploadSubstage: null,
    retryWaitSeconds: null,
    stagedCoverId: null,
    skipCoverOnRetry: false,
    createdBookId: null,
    createdEditionId: null,
    createdBookTitle: null,
    attachedExisting: false,
    conflict: null,
    pendingAction: { mode: "create_book" },
    validationErrors: [],
  };
}

/**
 * Inspects a single private PDF completely locally in the browser:
 * validates header/size/SHA-256, extracts page count, PDF metadata/XMP,
 * front/back text for validated ISBN & title detection, page-1 cover image,
 * and document outline chapters. Never transmits PDF bytes or text over the network.
 */
export async function inspectPdfLocally(
  existing: BulkPdfItem,
  signal?: AbortSignal,
): Promise<BulkPdfItem> {
  if (signal?.aborted) return existing;

  let validated;
  try {
    validated = await validatePdfFile(existing.file);
  } catch (cause) {
    return {
      ...existing,
      status: "invalid",
      failureStage: "inspect",
      selected: false,
      error: cause instanceof Error ? cause.message : "Invalid PDF file.",
      validationErrors: [cause instanceof Error ? cause.message : "Invalid PDF file."],
    };
  }

  let loadingTask: { promise: Promise<PDFDocumentProxy>; destroy: () => Promise<void> } | null = null;
  const onAbort = () => {
    if (loadingTask) void loadingTask.destroy();
  };
  signal?.addEventListener("abort", onAbort, { once: true });

  const warnings: string[] = [];
  let pageCount = 0;
  let infoTitle: string | null = null;
  let infoAuthor: string | null = null;
  let infoSubject: string | null = null;
  let infoKeywords: string | null = null;
  let xmpTitle: string | null = null;
  let xmpAuthor: string | null = null;
  let xmpIsbns: string[] = [];
  const frontMatterItemsByPage: TextItemLike[][] = [];
  const frontMatterTexts: string[] = [];
  let backCoverText = "";
  let pdfCover: ExtractedCoverBlob | null = null;
  let isLandscape = false;
  let rawOutline: PdfOutlineEntry[] = [];

  try {
    const { pdfjsLib } = await import("@/features/pdfs/pdfRuntime");
    if (signal?.aborted) return existing;
    const data = new Uint8Array(await existing.file.arrayBuffer());
    if (signal?.aborted) return existing;

    loadingTask = pdfjsLib.getDocument({
      data,
      ...PDFJS_DOCUMENT_OPTIONS,
    }) as unknown as { promise: Promise<PDFDocumentProxy>; destroy: () => Promise<void> };

    const doc = await loadingTask.promise;
    if (signal?.aborted) return existing;

    pageCount = doc.numPages;
    if (!Number.isInteger(pageCount) || pageCount < 1) {
      throw new Error("This PDF has no readable pages.");
    }

    // 1. Document info & XMP metadata (local only)
    try {
      const meta = await doc.getMetadata();
      const info = (meta.info ?? {}) as Record<string, unknown>;
      infoTitle = readInfoString(info, "Title");
      infoAuthor = readInfoString(info, "Author");
      infoSubject = readInfoString(info, "Subject");
      infoKeywords = readInfoString(info, "Keywords");
      const xmp = extractXmpFields(meta.metadata);
      xmpTitle = xmp.title;
      xmpAuthor = xmp.author;
      xmpIsbns = xmp.isbns;
    } catch {
      warnings.push("Could not read PDF metadata dictionary.");
    }

    // 2. Render cover from page 1 locally
    if (!signal?.aborted) {
      const page1 = await doc.getPage(1);
      try {
        const rendered = await extractPageOneCover(page1, signal);
        pdfCover = rendered.cover;
        isLandscape = rendered.isLandscape;
        if (rendered.warning) warnings.push(rendered.warning);
      } finally {
        page1.cleanup();
      }
    }

    // 3. Extract front-matter text (pages 1..6) and back cover text (last page if > 6)
    const frontPages = Math.min(pageCount, MAX_FRONT_MATTER_PAGES);
    for (let pageNum = 1; pageNum <= frontPages; pageNum += 1) {
      if (signal?.aborted) return existing;
      try {
        const extracted = await readPageText(doc, pageNum, signal);
        frontMatterItemsByPage.push(extracted.items);
        if (extracted.text.trim()) {
          frontMatterTexts.push(extracted.text);
        }
      } catch {
        // Non-fatal: scanned or complex page.
      }
    }
    if (pageCount > MAX_FRONT_MATTER_PAGES && !signal?.aborted) {
      try {
        const last = await readPageText(doc, pageCount, signal);
        backCoverText = last.text;
      } catch {
        // Non-fatal.
      }
    }

    // 4. Extract document outline chapters locally
    if (!signal?.aborted) {
      try {
        rawOutline = await extractPdfOutline(doc, signal);
      } catch {
        warnings.push("Could not extract PDF outline chapters.");
      }
    }
  } catch (cause) {
    if (signal?.aborted) return existing;
    const message =
      cause instanceof Error && /password/i.test(cause.message)
        ? "This PDF is password-protected. Unlock it before importing."
        : "Couldn't read this PDF locally. Choose an unlocked, valid PDF file.";
    return {
      ...existing,
      filename: validated.originalFilename,
      byteSize: validated.byteSize,
      sha256: validated.sha256,
      status: "invalid",
      failureStage: "inspect",
      selected: false,
      error: message,
      validationErrors: [message],
    };
  } finally {
    signal?.removeEventListener("abort", onAbort);
    if (loadingTask) {
      await loadingTask.destroy().catch(() => {});
    }
  }

  const detected = detectLocalMetadata({
    filename: validated.originalFilename,
    infoTitle,
    infoAuthor,
    infoSubject,
    infoKeywords,
    xmpTitle,
    xmpAuthor,
    xmpIsbns,
    frontMatterItemsByPage,
    frontMatterText: frontMatterTexts.join("\n"),
    backCoverText,
  });

  const chapters = normalizeOutlineChapters(rawOutline, pageCount, false);
  const effectiveChapters =
    chapters.length > 0 ? chapters : normalizeOutlineChapters(rawOutline, pageCount, true);
  const includeSubheadings = chapters.length === 0 && effectiveChapters.length > 0;

  const updated: BulkPdfItem = {
    ...existing,
    filename: validated.originalFilename,
    byteSize: validated.byteSize,
    sha256: validated.sha256,
    pageCount,
    isLandscape,
    warnings,
    title: detected.title,
    titleSource: detected.titleSource,
    author: detected.author,
    authorSource: detected.authorSource,
    isbn13: detected.isbn13,
    isbnSource: detected.isbnSource,
    isbnCandidates: detected.isbnCandidates,
    pdfCover,
    coverChoice: pdfCover ? "pdf" : "text",
    rawOutline,
    includeChapters: effectiveChapters.length > 0,
    includeSubheadings,
    chapterSource: effectiveChapters.length > 0 ? "pdf_outline" : "none",
    chapters: effectiveChapters,
    lookup: emptyLookupState(
      detected.isbn13 ? `isbn:${detected.isbn13}` : detected.title,
      detected.isbn13 ? "isbn" : "title",
    ),
    status: "ready",
    failureStage: null,
    error: null,
    selected: true,
    conflict: null,
    pendingAction: { mode: "create_book" },
    validationErrors: [],
  };

  updated.validationErrors = validateBulkItem(updated);
  return updated;
}
