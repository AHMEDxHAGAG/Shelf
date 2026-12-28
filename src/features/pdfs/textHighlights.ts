import type { PDFDocumentProxy } from "pdfjs-dist";
import type { PDFAnnotationStroke } from "./api";
import { TOOL_DEFAULTS, compactInk, generateStrokeId } from "./annotations";
import { sampleBookMetrics } from "./folioAnalysis";
import { bodyOf, boxes, letterAt, pageWords, plain, wordAt, wordsUnder, type PageWords } from "./folio/text.js";

export type PagePoint = { page: number; u: number; v: number };
type Style = Pick<PDFAnnotationStroke, "color" | "width" | "opacity">;
type Marks = Record<string, PDFAnnotationStroke[]>;
type Entry = { words?: PageWords | null; ready: Promise<void> };

// Private text stays in memory for up to two spreads per open document.
// Share a pending read between the gesture preview and its final commit.
const documents = new WeakMap<PDFDocumentProxy, Map<number, Entry>>();

async function extract(doc: PDFDocumentProxy, pageNumber: number) {
  const { aspect } = await sampleBookMetrics(doc);
  const page = await doc.getPage(pageNumber);
  try {
    const content = await page.getTextContent();
    return pageWords(content, page.getViewport({ scale: 1 }), aspect);
  } finally {
    page.cleanup();
  }
}

export function prepareHighlightPage(doc: PDFDocumentProxy, page: number): Promise<void> {
  if (!Number.isInteger(page) || page < 1 || page > doc.numPages) return Promise.resolve();
  let cache = documents.get(doc);
  if (!cache) documents.set(doc, cache = new Map());
  const hit = cache.get(page);
  if (hit) {
    cache.delete(page);
    cache.set(page, hit);
    return hit.ready;
  }
  if (cache.size >= 4) cache.delete(cache.keys().next().value!);
  const entry: Entry = {
    ready: extract(doc, page).then(words => { entry.words = words; }).catch(() => {
      // An inaccessible text layer must leave the freehand highlighter usable.
      if (cache.get(page) === entry) cache.delete(page);
    }),
  };
  cache.set(page, entry);
  return entry.ready;
}

// Adapted from Folio's words.js. Widths in Shelf use the longer sheet edge.
function lines(t: PageWords, from: number, to: number, style: Style, group: string): PDFAnnotationStroke[] {
  const size = Math.max(0.4, Math.min(1.25, style.width / TOOL_DEFAULTS.highlighter.width));
  const result: PDFAnnotationStroke[] = [];
  for (const { line, x0, x1, y0, y1 } of boxes(t, from, to)) {
    if (line.turned || x1 <= 0 || x0 >= 1 || y1 <= 0 || y0 >= 1) continue;
    const thickness = Math.min(1.24 * line.h, 0.985 * line.pitch) * size / Math.max(1, t.place);
    const x = (x0 + x1) / 2;
    const y = line.base - 0.29 * line.h;
    const points = line.down ? [[x, y0], [x, y1]] : [[x0, y], [x1, y]];
    if (!Number.isFinite(thickness) || !points.every(pt => pt.every(Number.isFinite))) continue;
    result.push(compactInk({
      id: generateStrokeId(), group, tool: "highlighter", color: style.color, opacity: style.opacity,
      width: Math.min(0.08, Math.max(0.0005, thickness)), points,
    }));
  }
  return result;
}

/** Immediate preview. A null result means to keep drawing freehand. */
export function cachedHighlightRange(
  doc: PDFDocumentProxy, start: PagePoint, end: PagePoint, style: Style,
): Marks | null {
  if (Math.abs(start.page - end.page) > 1) return null;
  const cache = documents.get(doc);
  const first = cache?.get(start.page)?.words;
  const last = cache?.get(end.page)?.words;
  if (!first || !last) return null;
  const anchor = letterAt(first, start.u, start.v, 0.3);
  const focus = letterAt(last, end.u, end.v);
  if (!anchor || !focus) return null;
  const [a, b] = wordAt(first, anchor.i) ?? [anchor.i, anchor.i + 1];
  const [c, d] = wordAt(last, focus.i) ?? [focus.i, focus.i + 1];
  const group = generateStrokeId();
  if (start.page === end.page) {
    let from = Math.min(a, c);
    let to = Math.max(b, d);
    // A tap selects a whole word. Allow an explicit drag across part of a long word.
    if (a === c && b === d) {
      const span = Math.abs(anchor.i - focus.i) + 1;
      const distance = anchor.line.down ? Math.abs(end.v - start.v) : Math.abs(end.u - start.u) * first.place;
      if (distance > 0.5 * anchor.line.h && span >= 2 && span < 0.6 * (b - a)) {
        from = Math.min(anchor.i, focus.i);
        to = from + span;
      }
    }
    const strokes = lines(first, from, to, style, group);
    return strokes.length ? { [start.page]: strokes } : null;
  }

  // Shelf mirrors physical placement for RTL books, keeping PDF numbers logical.
  const forward = start.page < end.page;
  const [begin, finish] = bodyOf(first);
  const [otherBegin, otherFinish] = bodyOf(last);
  const here = lines(first, forward ? a : Math.min(begin, a), forward ? Math.max(b, finish) : b, style, group);
  const there = lines(last, forward ? Math.min(otherBegin, c) : c, forward ? d : Math.max(d, otherFinish), style, group);
  return here.length && there.length ? { [start.page]: here, [end.page]: there } : null;
}

export async function highlightRange(
  doc: PDFDocumentProxy, start: PagePoint, end: PagePoint, style: Style,
): Promise<Marks | null> {
  await Promise.all([prepareHighlightPage(doc, start.page), prepareHighlightPage(doc, end.page)]);
  return cachedHighlightRange(doc, start, end, style);
}

/** Reconstruct the selection from the PDF, including older freehand highlights.
 * Only the ink geometry and group id need to be saved with the private marks. */
export async function highlightText(doc: PDFDocumentProxy, marks: Marks): Promise<string> {
  const result: string[] = [];
  for (const [page, strokes] of Object.entries(marks)) {
    await prepareHighlightPage(doc, Number(page));
    const words = documents.get(doc)?.get(Number(page))?.words;
    if (!words) continue;
    for (const stroke of strokes) {
      if (stroke.tool !== "highlighter") continue;
      const text = wordsUnder(words, { pts: stroke.points.flat() });
      if (text) result.push(text);
    }
  }
  return plain(result.join("\n"));
}
