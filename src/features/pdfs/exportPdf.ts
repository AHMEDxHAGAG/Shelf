import { drawLabel, labelLayout } from "./textLabel";
import { fetchPrivatePdfRange } from "@/api/client";
import { strokePaths } from "./annotations";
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
  sheetAspect?: number,
): Promise<Uint8Array> {
  if (signal?.aborted) {
    throw new DOMException("Export cancelled", "AbortError");
  }
  const { PDFDocument, degrees, LineCapStyle, LineJoinStyle, BlendMode, pushGraphicsState, popGraphicsState, setLineJoin, rgb } = await import("pdf-lib");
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
    // Invert the centered fit used by both readers. The sheet may include
    // padding around a page whose aspect differs from the book's median.
    const sideways = rotation % 180 !== 0;
    const width = sideways ? box.height : box.width;
    const height = sideways ? box.width : box.height;
    const aspect = sheetAspect ?? width / height;
    const sheetHeight = Math.max(height, width / aspect);
    const sheetWidth = sheetHeight * aspect;
    const sx = sheetWidth / width, sy = sheetHeight / height;
    const toPage = ([u, v]: number[]) => [0.5 + (u! - 0.5) * sx, 0.5 + (v! - 0.5) * sy];

    for (const stroke of strokes) {
      if (stroke.points.length < 2) continue;
      const { r, g, b } = parseHexRgb(stroke.color);
      let scaleRef = Math.max(sheetWidth, sheetHeight);
      if (stroke.label) {
        // Embed only the transparent label crop to preserve browser font
        // shaping and non-Latin text without rasterizing the PDF page.
        const sheet = labelLayout(stroke, aspect);
        let edge = scaleRef;
        let rect = {
          ...sheet,
          x: sheet.x - (sheetWidth - width) / (2 * edge),
          y: sheet.y - (sheetHeight - height) / (2 * edge),
        };
        if (rect.x < 0 || rect.y < 0 || (rect.x + rect.width) * edge > width || (rect.y + rect.height) * edge > height) {
          // Reflow a label in the sheet padding onto the nearest page edge.
          const anchor = toPage(stroke.points[0]!);
          rect = labelLayout({ ...stroke, points: [anchor, anchor] }, width / height);
          edge = Math.max(width, height);
        }
        const canvas = document.createElement("canvas");
        const scale = Math.min(64 / rect.size, 2048 / Math.max(rect.width, rect.height));
        canvas.width = Math.ceil(rect.width * scale);
        canvas.height = Math.ceil(rect.height * scale);
        const ctx = canvas.getContext("2d");
        if (!ctx) throw new Error("Cannot render the PDF text label.");
        drawLabel(ctx, stroke, { ...rect, x: 0, y: 0 }, scale);
        const png = await pdfDoc.embedPng(canvas.toDataURL("image/png"));
        const origin = mapNormalizedToPdfPoint(rect.x * edge / width, (rect.y + rect.height) * edge / height, box, rotation);
        pdfPage.drawImage(png, { ...origin, width: rect.width * edge, height: rect.height * edge, rotate: degrees(rotation) });
        continue;
      }
      let paths = strokePaths(stroke, aspect);
      if (sx !== 1 || sy !== 1) {
        paths = paths.map(path => path.map(toPage));
        // A note in a blank strip of the reader has no matching spot on
        // this PDF page. Reflow it at that edge instead of flattening it.
        if (stroke.note && paths.some(path => path.some(point => point.some(n => n < 0 || n > 1)))) {
          const anchor = toPage(stroke.points[0]!);
          paths = strokePaths({ ...stroke, points: [anchor, anchor] }, width / height);
          scaleRef = Math.max(width, height);
        }
      }
      // Stroke the entire path once. Painting translucent segments separately
      // compounds their opacity wherever the pointer samples overlap.
      const path = paths.flatMap(points => points.map(([x, y], index) => {
        const point = mapNormalizedToPdfPoint(x!, y!, box, rotation);
        // drawSvgPath inverts the SVG y axis.
        return `${index ? "L" : "M"} ${point.x} ${-point.y}`;
      })).join(" ");
      if (!path) continue;
      const marker = stroke.tool === "highlighter";
      pdfPage.pushOperators(pushGraphicsState(), setLineJoin(LineJoinStyle.Round));
      pdfPage.drawSvgPath(path, {
        x: 0, y: 0,
        borderWidth: stroke.width * scaleRef,
        borderColor: rgb(r, g, b),
        borderOpacity: Math.max(0.05, Math.min(1, stroke.opacity)),
        borderLineCap: marker ? (stroke.group ? LineCapStyle.Butt : LineCapStyle.Projecting) : LineCapStyle.Round,
        blendMode: marker ? BlendMode.Multiply : BlendMode.Normal,
      });
      pdfPage.pushOperators(popGraphicsState());
    }
  }

  return pdfDoc.save();
}

export async function exportAnnotatedPrivatePdf(params: {
  source?: Uint8Array;
  sheetAspect?: number;
  spaceId: string;
  bookId: string;
  editionId: string;
  pdf: EditionPDF;
  pages: Readonly<Record<string, readonly PDFAnnotationStroke[]>>;
  signal: AbortSignal;
  onProgress?: (stage: string) => void;
}): Promise<Uint8Array> {
  if (!params.source) params.onProgress?.("Downloading private PDF…");
  const sourceBytes = params.source ?? await downloadPrivatePdfBytes({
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
  const annotated = await buildAnnotatedPdfBytes(sourceBytes, params.pages, params.signal, params.sheetAspect);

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
