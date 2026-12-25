import { fetchPrivatePdfRange } from "@/api/client";
import type { EditionPDF, PDFAnnotationStroke } from "./api";

export interface PdfBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Maps a normalized [0, 1] top-left visual coordinate to PDF user-space
 * coordinates accounting for CropBox/MediaBox origin and page rotation
 * (0, 90, 180, 270 degrees clockwise per ISO 32000-1).
 */
export function mapNormalizedToPdfPoint(
  nx: number,
  ny: number,
  box: PdfBox,
  rotationDegrees: number,
): { x: number; y: number } {
  const cx = Math.max(0, Math.min(1, nx));
  const cy = Math.max(0, Math.min(1, ny));
  const rot = ((Math.round(rotationDegrees) % 360) + 360) % 360;

  switch (rot) {
    case 90:
      return {
        x: box.x + cy * box.width,
        y: box.y + cx * box.height,
      };
    case 180:
      return {
        x: box.x + (1 - cx) * box.width,
        y: box.y + cy * box.height,
      };
    case 270:
      return {
        x: box.x + (1 - cy) * box.width,
        y: box.y + (1 - cx) * box.height,
      };
    default:
      return {
        x: box.x + cx * box.width,
        y: box.y + (1 - cy) * box.height,
      };
  }
}

function parseHexRgb(hex: string): { r: number; g: number; b: number } {
  const clean = hex.replace(/^#/, "");
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) {
    return { r: 0.12, g: 0.25, b: 0.69 };
  }
  return {
    r: Number.parseInt(clean.slice(0, 2), 16) / 255,
    g: Number.parseInt(clean.slice(2, 4), 16) / 255,
    b: Number.parseInt(clean.slice(4, 6), 16) / 255,
  };
}

/**
 * Downloads the member-authorized private PDF in bounded chunks pinned to
 * pdf.id (never via a public URL) so it can be annotated locally.
 */
export async function downloadPrivatePdfBytes(params: {
  spaceId: string;
  bookId: string;
  editionId: string;
  pdf: EditionPDF;
  signal: AbortSignal;
  onProgress?: (loadedBytes: number, totalBytes: number) => void;
}): Promise<Uint8Array> {
  const { spaceId, bookId, editionId, pdf, signal, onProgress } = params;
  const total = pdf.byte_size;
  const chunkLimit = Math.max(64 * 1024, Math.min(1024 * 1024, pdf.max_chunk_bytes));
  const out = new Uint8Array(total);
  let cursor = 0;

  while (cursor < total) {
    if (signal.aborted) {
      throw new DOMException("Export cancelled", "AbortError");
    }
    const end = Math.min(total - 1, cursor + chunkLimit - 1);
    const chunk = await fetchPrivatePdfRange({
      spaceId,
      bookId,
      editionId,
      pdfId: pdf.id,
      start: cursor,
      end,
      expectedTotalSize: total,
      signal,
    });
    if (
      chunk.start !== cursor ||
      chunk.end < chunk.start ||
      chunk.end > end ||
      chunk.data.byteLength !== chunk.end - chunk.start + 1
    ) {
      throw new Error("Received an invalid byte range while exporting the private PDF.");
    }
    out.set(chunk.data, cursor);
    cursor = chunk.end + 1;
    onProgress?.(cursor, total);
  }

  return out;
}

/**
 * Lazily loads pdf-lib and renders ONLY the current user's personal strokes
 * onto a copy of the PDF bytes, preserving CropBox/MediaBox and page rotation.
 */
export async function buildAnnotatedPdfBytes(
  sourceBytes: Uint8Array,
  pages: Readonly<Record<string, readonly PDFAnnotationStroke[]>>,
  signal?: AbortSignal,
): Promise<Uint8Array> {
  if (signal?.aborted) {
    throw new DOMException("Export cancelled", "AbortError");
  }
  const { PDFDocument, LineCapStyle, rgb } = await import("pdf-lib");
  if (signal?.aborted) {
    throw new DOMException("Export cancelled", "AbortError");
  }

  const pdfDoc = await PDFDocument.load(sourceBytes, { updateMetadata: false });
  const pdfPages = pdfDoc.getPages();

  for (const [pageKey, strokes] of Object.entries(pages)) {
    if (signal?.aborted) {
      throw new DOMException("Export cancelled", "AbortError");
    }
    if (!strokes || strokes.length === 0) continue;
    const pageNumber = Number.parseInt(pageKey, 10);
    if (!Number.isInteger(pageNumber) || pageNumber < 1 || pageNumber > pdfPages.length) {
      continue;
    }

    const pdfPage = pdfPages[pageNumber - 1]!;
    const box = pdfPage.getCropBox() ?? pdfPage.getMediaBox();
    const rotation = pdfPage.getRotation().angle;
    const scaleRef = Math.max(box.width, box.height);

    for (const stroke of strokes) {
      if (stroke.points.length < 2) continue;
      const { r, g, b } = parseHexRgb(stroke.color);
      const color = rgb(r, g, b);
      const thickness = Math.max(0.5, stroke.width * scaleRef);
      const opacity = Math.max(0.05, Math.min(1, stroke.opacity));
      const lineCap =
        stroke.tool === "highlighter" ? LineCapStyle.Projecting : LineCapStyle.Round;

      for (let i = 1; i < stroke.points.length; i += 1) {
        const p0 = stroke.points[i - 1]!;
        const p1 = stroke.points[i]!;
        const start = mapNormalizedToPdfPoint(p0[0]!, p0[1]!, box, rotation);
        const end = mapNormalizedToPdfPoint(p1[0]!, p1[1]!, box, rotation);
        pdfPage.drawLine({
          start,
          end,
          thickness,
          color,
          opacity,
          lineCap,
        });
      }
    }
  }

  return pdfDoc.save();
}

export async function exportAnnotatedPrivatePdf(params: {
  spaceId: string;
  bookId: string;
  editionId: string;
  pdf: EditionPDF;
  pages: Readonly<Record<string, readonly PDFAnnotationStroke[]>>;
  signal: AbortSignal;
  onProgress?: (stage: string) => void;
}): Promise<Uint8Array> {
  params.onProgress?.("Downloading private PDF…");
  const sourceBytes = await downloadPrivatePdfBytes({
    spaceId: params.spaceId,
    bookId: params.bookId,
    editionId: params.editionId,
    pdf: params.pdf,
    signal: params.signal,
    onProgress: (loaded, total) => {
      const pct = Math.round((loaded / Math.max(1, total)) * 100);
      params.onProgress?.(`Downloading private PDF (${pct}%)…`);
    },
  });

  params.onProgress?.("Applying your personal annotations…");
  const annotated = await buildAnnotatedPdfBytes(sourceBytes, params.pages, params.signal);

  const baseName = params.pdf.original_filename.replace(/\.pdf$/i, "") || "annotated";
  const filename = `${baseName}-annotated.pdf`;
  const blob = new Blob([annotated.slice()], { type: "application/pdf" });
  const objectUrl = URL.createObjectURL(blob);
  try {
    const link = document.createElement("a");
    link.href = objectUrl;
    link.download = filename;
    link.rel = "noopener";
    document.body.appendChild(link);
    link.click();
    link.remove();
  } finally {
    window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
  }
  return annotated;
}
