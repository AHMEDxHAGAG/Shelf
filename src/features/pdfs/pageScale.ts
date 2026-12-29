import type { PDFPageProxy } from "pdfjs-dist";

export const MAX_CANVAS_DIM = 2048;
export const MAX_CANVAS_PIXELS = 4_000_000;

// Keep explicit allocation bounds even on High, including for malformed PDFs.
export const HIGH_CANVAS_DIM = 4096;
export const HIGH_CANVAS_PIXELS = 16_000_000;

export function computeCappedScale(
  baseWidth: number,
  baseHeight: number,
  desiredScale: number,
  maxDim = MAX_CANVAS_DIM,
  maxPixels = MAX_CANVAS_PIXELS,
): number | null {
  if (
    !Number.isFinite(baseWidth) ||
    !Number.isFinite(baseHeight) ||
    !Number.isFinite(desiredScale) ||
    baseWidth <= 0 ||
    baseHeight <= 0 ||
    desiredScale <= 0
  ) {
    return null;
  }
  const maxDimScale = Math.min(maxDim / baseWidth, maxDim / baseHeight);
  const maxAreaScale = Math.sqrt(maxPixels / (baseWidth * baseHeight));
  const scale = Math.min(desiredScale, maxDimScale, maxAreaScale);
  if (!Number.isFinite(scale) || scale <= 0) {
    return null;
  }
  return scale;
}

export interface PageCrop { x0: number; y0: number; x1: number; y1: number }

// Both readers center a page in the same normalized book rectangle. A close-up
// uses the same transform with a translated origin. Only the crop allocates pixels.
export function renderPageCanvas(
  page: PDFPageProxy, aspect: number, height: number,
  maxDim = MAX_CANVAS_DIM, maxPixels = MAX_CANVAS_PIXELS,
  crop: PageCrop = { x0: 0, y0: 0, x1: 1, y1: 1 },
) {
  const dx = crop.x1 - crop.x0, dy = crop.y1 - crop.y0;
  const sheetHeight = computeCappedScale(aspect * dx, dy, height, maxDim, maxPixels);
  if (!sheetHeight) throw new Error("Invalid sheet dimensions.");
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(sheetHeight * aspect * dx));
  canvas.height = Math.max(1, Math.min(Math.round(sheetHeight * dy), Math.floor(maxPixels / canvas.width)));
  const { width: w, height: h } = page.getViewport({ scale: 1 });
  const fullWidth = canvas.width / dx, fullHeight = canvas.height / dy;
  const scale = Math.min(fullWidth / w, fullHeight / h);
  if (!(w > 0 && h > 0 && Number.isFinite(scale) && scale > 0)) {
    throw new Error("This PDF page has invalid dimensions and cannot be rendered.");
  }
  const viewport = page.getViewport({ scale });
  // Passing a canvasContext opts out of the PDF.js renderer worker. With
  // just the canvas, PDF.js falls back automatically on unsupported clients.
  const task = page.render({
    canvas, viewport,
    transform: [1, 0, 0, 1,
      (fullWidth - viewport.width) / 2 - crop.x0 * fullWidth,
      (fullHeight - viewport.height) / 2 - crop.y0 * fullHeight],
  });
  return { canvas, task };
}
