import { api } from "@/api/client";
import type { components } from "@/api/generated/schema";
import { extractPdfOutline, type PdfOutlineEntry } from "./searchAndOutline";

export type EditionPDF = components["schemas"]["EditionPDF"];
export type PDFAnnotations = components["schemas"]["PDFAnnotations"];
export type PDFAnnotationBookmark = components["schemas"]["PDFAnnotationBookmark"];
export type PDFAnnotationStroke = components["schemas"]["PDFAnnotationStroke"];
export type PutPDFAnnotationsInput = components["schemas"]["PutPDFAnnotationsInput"];
export type Edition = components["schemas"]["Edition"];
export type Chapter = components["schemas"]["Chapter"];

export const MAX_PDF_BYTES = 50 * 1024 * 1024;
const FORBIDDEN_UPLOAD_HEADERS = new Set(["content-length", "host"]);

// Self-hosted PDF.js v6 document options: pdfjs-dist v6 permanently removed eval()
// font/function compilation, so no external CDN/font/WASM fetches are needed.
export const PDFJS_DOCUMENT_OPTIONS = {
  disableWorkerRendering: true,
  cMapUrl: "/pdfjs/cmaps/",
  cMapPacked: true,
  standardFontDataUrl: "/pdfjs/standard_fonts/",
  wasmUrl: "/pdfjs/wasm/",
  enableXfa: false,
  disableAutoFetch: true,
  disableStream: true,
  useSystemFonts: false,
} as const;

export interface ValidatedPdfFile {
  originalFilename: string;
  byteSize: number;
  sha256: string;
}

function bytesToHex(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 1) {
    out += bytes[i]!.toString(16).padStart(2, "0");
  }
  return out;
}

export async function validatePdfFile(file: File): Promise<ValidatedPdfFile> {
  const name = file.name.trim();
  if (!name || name.length > 255 || !/\.(pdf|epub)$/i.test(name) || /[/\\]/.test(name)) {
    throw new Error("Choose a valid .pdf or .epub file.");
  }
  if (file.size < 5 || file.size > MAX_PDF_BYTES) {
    throw new Error("PDF files must be between 5 bytes and 50 MiB.");
  }
  const buffer = await file.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  const header = String.fromCharCode(
    bytes[0] ?? 0,
    bytes[1] ?? 0,
    bytes[2] ?? 0,
    bytes[3] ?? 0,
    bytes[4] ?? 0,
  );
  if (/\.epub$/i.test(name)) {
    const { parsePrivateEpub } = await import("./privateEpub");
    pageCounts.set(file, parsePrivateEpub(bytes).pageCount);
  } else if (header !== "%PDF-") {
    throw new Error("The selected file does not start with a valid %PDF- header.");
  }
  const digest = await crypto.subtle.digest("SHA-256", buffer);
  return {
    originalFilename: name,
    byteSize: file.size,
    sha256: bytesToHex(new Uint8Array(digest)),
  };
}

// Cache only counts, never file bytes or PDF.js handles. A form submission
// can then reuse the inspection performed for its outline preview.
const pageCounts = new WeakMap<File, number>();

export async function inspectPdfLocalSummary(
  file: File,
  signal?: AbortSignal,
  includeOutline = true,
): Promise<{ pageCount: number; outline: PdfOutlineEntry[] } | null> {
  if (signal?.aborted || file.size < 5 || file.size > MAX_PDF_BYTES) return null;
  if (/\.epub$/i.test(file.name)) {
    const { inspectEpub } = await import("./privateEpub");
    try {
      const {pageCount, chapters} = await inspectEpub(file, signal);
      pageCounts.set(file, pageCount);
      return {pageCount, outline: includeOutline ? chapters.map((c,i) => ({
        id: "epub-"+i, depth: 0, title: c.title, startPage: c.start_page, endPage: c.end_page,
      })) : []};
    } catch { return null; }
  }
  let task: { promise: Promise<import("pdfjs-dist").PDFDocumentProxy>; destroy: () => Promise<void> } | null = null;
  let destruction: Promise<void> | undefined;
  const destroy = () => {
    if (task) destruction ??= task.destroy().catch(() => {});
    return destruction;
  };
  const onAbort = () => { void destroy(); };
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    const { pdfjsLib } = await import("./pdfRuntime");
    if (signal?.aborted) return null;
    const data = new Uint8Array(await file.arrayBuffer());
    if (signal?.aborted) return null;
    task = pdfjsLib.getDocument({
      data,
      ...PDFJS_DOCUMENT_OPTIONS,
    });
    const doc = await task.promise;
    if (signal?.aborted || doc.numPages < 1) return null;
    pageCounts.set(file, doc.numPages);
    if (!includeOutline) return { pageCount: doc.numPages, outline: [] };
    let outline: PdfOutlineEntry[] = [];
    try {
      outline = await extractPdfOutline(doc, signal);
    } catch {
      outline = [];
    }
    if (signal?.aborted) return null;
    return { pageCount: doc.numPages, outline };
  } catch {
    return null;
  } finally {
    signal?.removeEventListener("abort", onAbort);
    await destroy();
  }
}

export async function inspectPdfPageCount(
  file: File,
  signal?: AbortSignal,
): Promise<number | null> {
  if (signal?.aborted) return null;
  const known = pageCounts.get(file);
  if (known !== undefined) return known;
  const summary = await inspectPdfLocalSummary(file, signal, false);
  return summary ? summary.pageCount : null;
}

export async function getEditionPdf(
  spaceId: string,
  bookId: string,
  editionId: string,
  signal?: AbortSignal,
): Promise<EditionPDF | null> {
  const { data } = await api.GET(
    "/spaces/{spaceId}/books/{bookId}/editions/{editionId}/pdf",
    { params: { path: { spaceId, bookId, editionId } }, signal },
  );
  return data ?? null;
}

export type PdfUploadStage = "validating" | "initializing" | "uploading" | "finalizing";

export async function uploadEditionPdf(params: {
  spaceId: string;
  bookId: string;
  editionId: string;
  file: File;
  legalAttestation: boolean;
  onlyIfEmpty?: boolean;
  pageCount: number;
  printedPageOffset?: number;
  signal?: AbortSignal;
  onStage?: (stage: PdfUploadStage) => void;
}): Promise<EditionPDF> {
  if (!params.legalAttestation) {
    throw new Error("You must confirm your legal right to upload this PDF.");
  }
  params.onStage?.("validating");
  const validated = await validatePdfFile(params.file);
  params.onStage?.("initializing");
  const { data: intent } = await api.POST(
    "/spaces/{spaceId}/books/{bookId}/editions/{editionId}/pdf/upload-intent",
    {
      params: {
        path: {
          spaceId: params.spaceId,
          bookId: params.bookId,
          editionId: params.editionId,
        },
      },
      body: {
        original_filename: validated.originalFilename,
        byte_size: validated.byteSize,
        sha256: validated.sha256,
        legal_attestation: true,
      },
      signal: params.signal,
    },
  );
  if (!intent) {
    throw new Error("Could not initialize private PDF upload.");
  }

  const headers = new Headers();
  for (const [key, values] of Object.entries(intent.upload.required_headers)) {
    if (FORBIDDEN_UPLOAD_HEADERS.has(key.toLowerCase())) continue;
    for (const value of values) {
      headers.append(key, value);
    }
  }
  if (!headers.has("Content-Type")) {
    headers.set("Content-Type", /\.epub$/i.test(validated.originalFilename) ? "application/epub+zip" : "application/pdf");
  }

  params.onStage?.("uploading");
  const putResponse = await fetch(intent.upload.url, {
    method: "PUT",
    headers,
    body: params.file,
    mode: "cors",
    credentials: "omit",
    cache: "no-store",
    referrerPolicy: "no-referrer",
    signal: params.signal,
  });
  if (!putResponse.ok) {
    throw new Error(`Private storage upload failed (HTTP ${putResponse.status}).`);
  }

  params.onStage?.("finalizing");
  const { data: completed } = await api.POST(
    "/spaces/{spaceId}/books/{bookId}/editions/{editionId}/pdf/complete",
    {
      params: {
        path: {
          spaceId: params.spaceId,
          bookId: params.bookId,
          editionId: params.editionId,
        },
      },
      body: {
        attempt_id: intent.attempt_id,
        ...(params.onlyIfEmpty ? { only_if_empty: true } : {}),
        page_count: /\.epub$/i.test(validated.originalFilename) ? pageCounts.get(params.file)! : Math.max(1, Math.min(100000, Math.round(params.pageCount))),
        printed_page_offset: Math.round(params.printedPageOffset ?? 0),
      },
      signal: params.signal,
    },
  );
  if (!completed) {
    throw new Error("Could not finalize private PDF upload.");
  }
  return completed;
}

export async function deleteEditionPdf(
  spaceId: string,
  bookId: string,
  editionId: string,
  signal?: AbortSignal,
): Promise<void> {
  await api.DELETE(
    "/spaces/{spaceId}/books/{bookId}/editions/{editionId}/pdf",
    {
      params: { path: { spaceId, bookId, editionId } },
      signal,
    },
  );
}

export async function getEditionPdfAnnotations(
  spaceId: string,
  bookId: string,
  editionId: string,
  pdfId: string,
  signal?: AbortSignal,
): Promise<PDFAnnotations> {
  let result: PDFAnnotations | undefined;
  let after = 0;
  // Read bounded groups of complete pages. Never mix two concurrent edits.
  for (;;) {
    const { data } = await api.GET(
      "/spaces/{spaceId}/books/{bookId}/editions/{editionId}/pdf/annotations",
      {
        params: {
          path: { spaceId, bookId, editionId },
          query: { pdf_id: pdfId, after_page: after },
        },
        signal,
      },
    );
    if (!data || data.pdf_id !== pdfId) throw new Error("Could not load personal PDF annotations.");
    if (result && data.version !== result.version) {
      throw new Error("Marks changed while loading. Retry to get the latest version.");
    }
    const { next_page_after: next, ...chunk } = data;
    if (!result) result = chunk;
    else Object.assign(result.pages, data.pages);
    if (next === undefined) return result;
    if (next <= after || !Object.hasOwn(data.pages, String(next))) {
      throw new Error("Could not load the next pages of annotations.");
    }
    after = next;
  }
}

export async function putEditionPdfAnnotations(
  spaceId: string,
  bookId: string,
  editionId: string,
  body: PutPDFAnnotationsInput,
  signal?: AbortSignal,
): Promise<PDFAnnotations> {
  const { data } = await api.PUT(
    "/spaces/{spaceId}/books/{bookId}/editions/{editionId}/pdf/annotations",
    {
      params: { path: { spaceId, bookId, editionId } },
      body,
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15000)]) : AbortSignal.timeout(15000),
    },
  );
  if (!data) {
    throw new Error("Could not save personal PDF annotations.");
  }
  return data;
}

export async function replaceEditionChapters(params: {
  spaceId: string;
  bookId: string;
  editionId: string;
  version: string;
  chapters: Array<{ id?: string; title: string; start_page?: number | null; end_page?: number | null }>;
  confirmRemoval?: string;
  signal?: AbortSignal;
}): Promise<Edition> {
  const { data } = await api.PUT(
    "/spaces/{spaceId}/books/{bookId}/editions/{editionId}/chapters",
    {
      params: {
        path: {
          spaceId: params.spaceId,
          bookId: params.bookId,
          editionId: params.editionId,
        },
      },
      body: {
        version: params.version,
        toc_source: "manual",
        chapters: params.chapters,
        ...(params.confirmRemoval ? { confirm_removal: params.confirmRemoval } : {}),
      },
      signal: params.signal,
    },
  );
  if (!data) {
    throw new Error("Could not save edition chapters.");
  }
  return data;
}

export async function savePdfPosition(
  spaceId: string, bookId: string, editionId: string, pdfId: string, page: number, previousPage?: number,
): Promise<void> {
  await api.PUT("/spaces/{spaceId}/books/{bookId}/editions/{editionId}/pdf/position", {
    params: { path: { spaceId, bookId, editionId } },
    body: { pdf_id: pdfId, page, previous_page: previousPage },
    keepalive: true,
    signal: AbortSignal.timeout(8000),
  });
}
