import type { PDFPageProxy } from "pdfjs-dist";

export const MAX_CANVAS_DIM = 2048;
export const MAX_CANVAS_PIXELS = 4_000_000;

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

// Both readers center each PDF page in the same normalized book rectangle.
// Limit the full canvas (including blank margins), even for landscape books.
export function renderPageCanvas(
  page: PDFPageProxy, aspect: number, height: number,
  maxDim = MAX_CANVAS_DIM, maxPixels = MAX_CANVAS_PIXELS,
) {
  const sheetHeight = computeCappedScale(aspect, 1, height, maxDim, maxPixels);
  if (!sheetHeight) throw new Error("Invalid sheet dimensions.");
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(sheetHeight * aspect));
  canvas.height = Math.max(1, Math.round(sheetHeight));
  const { width: w, height: h } = page.getViewport({ scale: 1 });
  const scale = computeCappedScale(w, h, Math.min(canvas.width / w, canvas.height / h), maxDim, maxPixels);
  if (!scale) throw new Error("This PDF page has invalid dimensions and cannot be rendered.");
  const viewport = page.getViewport({ scale });
  const canvasContext = canvas.getContext("2d");
  if (!canvasContext) throw new Error("Cannot display this PDF page.");
  const task = page.render({
    canvas, canvasContext, viewport,
    transform: [1, 0, 0, 1, (canvas.width - viewport.width) / 2, (canvas.height - viewport.height) / 2],
  });
  return { canvas, task };
}
