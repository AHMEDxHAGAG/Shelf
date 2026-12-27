import type { PDFAnnotationBookmark, PDFAnnotationStroke } from "./api";

export type AnnotationTool = "read" | "pen" | "pencil" | "highlighter" | "eraser";
export type DrawingTool = "pen" | "pencil" | "highlighter";

export interface AnnotationDocumentState {
  bookmarks: PDFAnnotationBookmark[];
  pages: Record<string, PDFAnnotationStroke[]>;
}

export interface AnnotationHistory {
  past: AnnotationDocumentState[];
  present: AnnotationDocumentState;
  future: AnnotationDocumentState[];
}

export const MAX_HISTORY_ENTRIES = 50;

// Matches internal/pdfs.MaxPointsPerStroke. Bound ink before persistence rather
// than raising the API limit: coalesced stylus events can generate thousands of
// samples during a single 3D stroke.
export const MAX_STROKE_POINTS = 500;

export function boundStrokePoints(points: PDFAnnotationStroke["points"]): PDFAnnotationStroke["points"] {
  if (points.length <= MAX_STROKE_POINTS) return points;
  // Keep samples in drawing order, including both endpoints. Even sampling
  // retains the whole gesture instead of truncating its tail at the limit.
  return Array.from({ length: MAX_STROKE_POINTS }, (_, i) =>
    points[Math.round(i * (points.length - 1) / (MAX_STROKE_POINTS - 1))]!,
  );
}

export function eraseStrokesFromPages(
  pages: Record<string, PDFAnnotationStroke[]>,
  erased: ReadonlyMap<number, ReadonlySet<string>>,
): Record<string, PDFAnnotationStroke[]> {
  let next = pages;
  for (const [page, ids] of erased) {
    const key = String(page);
    const list = pages[key];
    if (!list) continue;
    const kept = list.filter((stroke) => !ids.has(stroke.id));
    if (kept.length === list.length) continue;
    if (next === pages) next = { ...pages };
    if (kept.length > 0) next[key] = kept;
    else delete next[key];
  }
  return next;
}

export const TOOL_DEFAULTS: Record<DrawingTool, { color: string; width: number; opacity: number }> = {
  pen: { color: "#1d4ed8", width: 0.0035, opacity: 0.95 },
  pencil: { color: "#334155", width: 0.0028, opacity: 0.68 },
  highlighter: { color: "#fde047", width: 0.028, opacity: 0.36 },
};

export const INK_COLORS = [
  { label: "Blue", value: "#1d4ed8" },
  { label: "Ink", value: "#1e293b" },
  { label: "Crimson", value: "#dc2626" },
  { label: "Forest", value: "#15803d" },
  { label: "Yellow", value: "#fde047" },
  { label: "Mint", value: "#86efac" },
] as const;

export function createEmptyAnnotationState(): AnnotationDocumentState {
  return { bookmarks: [], pages: {} };
}

export function createAnnotationHistory(initial?: AnnotationDocumentState): AnnotationHistory {
  return {
    past: [],
    present: initial ?? createEmptyAnnotationState(),
    future: [],
  };
}

export function pushAnnotationHistory(
  history: AnnotationHistory,
  next: AnnotationDocumentState,
): AnnotationHistory {
  const past = [...history.past, history.present];
  if (past.length > MAX_HISTORY_ENTRIES) {
    past.splice(0, past.length - MAX_HISTORY_ENTRIES);
  }
  return {
    past,
    present: next,
    future: [],
  };
}

export function undoAnnotationHistory(history: AnnotationHistory): AnnotationHistory {
  if (history.past.length === 0) return history;
  const previous = history.past[history.past.length - 1]!;
  return {
    past: history.past.slice(0, -1),
    present: previous,
    future: [history.present, ...history.future].slice(0, MAX_HISTORY_ENTRIES),
  };
}

export function redoAnnotationHistory(history: AnnotationHistory): AnnotationHistory {
  if (history.future.length === 0) return history;
  const next = history.future[0]!;
  return {
    past: [...history.past, history.present].slice(-MAX_HISTORY_ENTRIES),
    present: next,
    future: history.future.slice(1),
  };
}

export function generateStrokeId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `st-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function clampNorm(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

export function distancePointToSegment(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): number {
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= 1e-12) {
    return Math.hypot(px - ax, py - ay);
  }
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

/**
 * Returns the ID of the topmost stroke intersecting (normX, normY), or null.
 */
export function hitTestStroke(
  strokes: readonly PDFAnnotationStroke[],
  normX: number,
  normY: number,
  baseTolerance = 0.018,
  excluded?: ReadonlySet<string>,
): string | null {
  for (let i = strokes.length - 1; i >= 0; i -= 1) {
    const stroke = strokes[i]!;
    if (excluded?.has(stroke.id)) continue;
    const threshold = Math.max(baseTolerance, stroke.width * 0.75);
    const pts = stroke.points;
    for (let j = 1; j < pts.length; j += 1) {
      const a = pts[j - 1]!;
      const b = pts[j]!;
      // Reject distant segments before computing the nearest point.
      if (normX < Math.min(a[0]!, b[0]!) - threshold || normX > Math.max(a[0]!, b[0]!) + threshold ||
          normY < Math.min(a[1]!, b[1]!) - threshold || normY > Math.max(a[1]!, b[1]!) + threshold) continue;
      if (distancePointToSegment(normX, normY, a[0]!, a[1]!, b[0]!, b[1]!) <= threshold) {
        return stroke.id;
      }
    }
  }
  return null;
}

/**
 * Renders normalized [0, 1] strokes onto a 2D canvas context.
 */
export function renderStrokesOnCanvas(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  strokes: readonly PDFAnnotationStroke[] | undefined,
): void {
  if (!strokes || strokes.length === 0 || width <= 0 || height <= 0) return;
  const scaleRef = Math.max(width, height);

  for (const stroke of strokes) {
    if (stroke.points.length < 2) continue;
    ctx.save();
    ctx.lineCap = stroke.tool === "highlighter" ? "square" : "round";
    ctx.lineJoin = "round";
    ctx.strokeStyle = stroke.color;
    ctx.globalAlpha = Math.max(0.05, Math.min(1, stroke.opacity));
    ctx.lineWidth = Math.max(1, stroke.width * scaleRef);
    if (stroke.tool === "highlighter") {
      ctx.globalCompositeOperation = "multiply";
    } else if (stroke.tool === "pencil") {
      ctx.setLineDash([Math.max(1.5, stroke.width * scaleRef * 1.1), Math.max(0.6, stroke.width * scaleRef * 0.25)]);
    }

    ctx.beginPath();
    const first = stroke.points[0]!;
    ctx.moveTo(first[0]! * width, first[1]! * height);
    for (let i = 1; i < stroke.points.length; i += 1) {
      const pt = stroke.points[i]!;
      ctx.lineTo(pt[0]! * width, pt[1]! * height);
    }
    ctx.stroke();
    ctx.restore();
  }
}
