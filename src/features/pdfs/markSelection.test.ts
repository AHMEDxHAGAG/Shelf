import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CanvasTexture } from "three";
import type { PDFAnnotationStroke } from "./api";
import { FolioBookView } from "./FolioBookView";
import {
  clampMoveDelta,
  expandHighlightGroup,
  hitTestBox,
  moveStrokesInPages,
  pointInRect,
  pruneSelection,
  sameSelection,
  segmentIntersectsRect,
  selectionVisualBounds,
} from "./markSelection";

const penStroke: PDFAnnotationStroke = {
  id: "p1",
  tool: "pen",
  color: "#1d4ed8",
  width: 0.004,
  opacity: 0.95,
  points: [[0.1, 0.2], [0.3, 0.2]],
};

const diagStroke: PDFAnnotationStroke = {
  id: "d1",
  tool: "pencil",
  color: "#334155",
  width: 0.003,
  opacity: 0.7,
  points: [[0.4, 0.1], [0.7, 0.4]],
};

const highlightA: PDFAnnotationStroke = {
  id: "h1",
  group: "hl-group",
  tool: "highlighter",
  color: "#fde047",
  width: 0.03,
  opacity: 0.36,
  points: [[0.1, 0.5], [0.5, 0.5]],
};

const highlightB: PDFAnnotationStroke = {
  id: "h2",
  group: "hl-group",
  tool: "highlighter",
  color: "#fde047",
  width: 0.03,
  opacity: 0.36,
  points: [[0.1, 0.56], [0.4, 0.56]],
};

const labelStroke: PDFAnnotationStroke = {
  id: "t1",
  tool: "pen",
  color: "#1e293b",
  width: 0.022,
  opacity: 1,
  label: { font: "sans", align: "left" },
  note: "Hello",
  points: [[0.6, 0.7], [0.6, 0.7]],
};

const dotStroke: PDFAnnotationStroke = {
  id: "dot1",
  tool: "pen",
  color: "#000000",
  width: 0.004,
  opacity: 1,
  points: [[0.85, 0.85]],
};

describe("markSelection geometry", () => {
  it("detects segments crossing a rectangle even when endpoints lie outside", () => {
    expect(segmentIntersectsRect(0, 0, 1, 1, 0.4, 0.4, 0.6, 0.6)).toBe(true);
    expect(segmentIntersectsRect(0, 0.8, 0.8, 0, 0.1, 0.1, 0.2, 0.2)).toBe(false);
    expect(segmentIntersectsRect(0.5, 0.5, 0.5, 0.5, 0.4, 0.4, 0.6, 0.6)).toBe(true);
    expect(segmentIntersectsRect(0.2, 0.5, 0.2, 0.9, 0.1, 0.1, 0.3, 0.3)).toBe(false);
  });

  it("hit-tests pen, diagonal pencil, highlighter, label, and dot inside marquee box", () => {
    const strokes = [penStroke, diagStroke, highlightA, highlightB, labelStroke, dotStroke];
    // Diagonal crossing corner without either endpoint inside
    expect(hitTestBox(strokes, 0.48, 0.18, 0.55, 0.25, 1)).toEqual(new Set(["d1"]));
    // Box around both highlight lines only
    expect(hitTestBox(strokes, 0.05, 0.48, 0.55, 0.58, 1)).toEqual(new Set(["h1", "h2"]));
    // Box overlapping the text label
    expect(hitTestBox(strokes, 0.59, 0.69, 0.62, 0.72, 1)).toEqual(new Set(["t1"]));
    // Single dot
    expect(hitTestBox(strokes, 0.84, 0.84, 0.86, 0.86, 1)).toEqual(new Set(["dot1"]));
    // Empty space
    expect(hitTestBox(strokes, 0.9, 0.05, 0.95, 0.1, 1)).toEqual(new Set());
  });

  it("respects stroke width on rectangular pages during marquee selection", () => {
    const wide: PDFAnnotationStroke = {
      id: "wide",
      tool: "highlighter",
      color: "#86efac",
      width: 0.06,
      opacity: 0.36,
      points: [[0.5, 0.1], [0.5, 0.9]],
    };
    // On aspect 0.5, width 0.06 spans +/- 0.06 in u.
    expect(hitTestBox([wide], 0.54, 0.4, 0.6, 0.6, 0.5)).toEqual(new Set(["wide"]));
    // On aspect 1.0, width 0.06 spans +/- 0.03 in u.
    expect(hitTestBox([wide], 0.54, 0.4, 0.6, 0.6, 1)).toEqual(new Set());
  });

  it("expands grouped highlight strokes on the same page", () => {
    const strokes = [penStroke, highlightA, highlightB];
    expect(expandHighlightGroup(strokes, "h1")).toEqual(new Set(["h1", "h2"]));
    expect(expandHighlightGroup(strokes, "p1")).toEqual(new Set(["p1"]));
  });

  it("clamps multi-stroke move deltas rigidly so drawings do not crush at edges", () => {
    const strokes = [penStroke, diagStroke]; // minU=0.1, maxU=0.7, minV=0.1, maxV=0.4
    expect(clampMoveDelta(strokes, -0.5, -0.5, 1)).toEqual({ du: -0.1, dv: -0.1 });
    const clampedMax = clampMoveDelta(strokes, 0.6, 0.9, 1);
    expect(clampedMax.du).toBeCloseTo(0.3, 10);
    expect(clampedMax.dv).toBeCloseTo(0.6, 10);
    const next = moveStrokesInPages({ "2": strokes }, 2, new Set(["p1", "d1"]), 0.6, 0.2, 1);
    expect(next["2"]![0]!.points).toEqual([[0.4, 0.4], [0.6, 0.4]]);
    expect(next["2"]![1]!.points).toEqual([[0.7, 0.3], [1, 0.6]]);
    // Original snapshot stays immutable
    expect(strokes[0]!.points).toEqual([[0.1, 0.2], [0.3, 0.2]]);
  });

  it("moves only selected elements and leaves unselected elements untouched", () => {
    const pages = { "1": [penStroke, diagStroke, labelStroke] };
    const next = moveStrokesInPages(pages, 1, new Set(["p1", "t1"]), 0.05, 0.04, 1);
    expect(next["1"]![0]!.points).toEqual([[0.15, 0.24], [0.35, 0.24]]);
    expect(next["1"]![1]).toBe(diagStroke);
    expect(next["1"]![2]!.points[0]![0]).toBeCloseTo(0.65, 4);
    expect(next["1"]![2]!.points[0]![1]).toBeCloseTo(0.74, 4);
  });

  it("computes visual bounds, point inclusion, pruning, and equality", () => {
    const box = selectionVisualBounds([penStroke], 1)!;
    expect(pointInRect(0.2, 0.2, box)).toBe(true);
    expect(pointInRect(0.5, 0.5, box)).toBe(false);

    const sel = { page: 1, ids: new Set(["p1", "missing"]) };
    expect(pruneSelection(sel, { "1": [penStroke] })).toEqual({ page: 1, ids: new Set(["p1"]) });
    expect(pruneSelection(sel, { "1": [diagStroke] })).toBeNull();
    expect(sameSelection({ page: 1, ids: new Set(["a", "b"]) }, { page: 1, ids: new Set(["b", "a"]) })).toBe(true);
    expect(sameSelection({ page: 1, ids: new Set(["a"]) }, { page: 2, ids: new Set(["a"]) })).toBe(false);
  });
});

describe("3D FolioBookView selection overlay preview", () => {
  let ctx: CanvasRenderingContext2D;
  beforeEach(() => {
    ctx = {
      clearRect: vi.fn(),
      save: vi.fn(),
      restore: vi.fn(),
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      stroke: vi.fn(),
      strokeRect: vi.fn(),
      fillRect: vi.fn(),
      arc: vi.fn(),
      fill: vi.fn(),
      setLineDash: vi.fn(),
    } as unknown as CanvasRenderingContext2D;
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(ctx);
  });
  afterEach(() => vi.restoreAllMocks());

  it("renders selection box and marquee box without mutating saved annotations", () => {
    const view = Object.assign(Object.create(FolioBookView.prototype), {
      d: { from: 1, Wp: 14, Hp: 20 },
      annotations: { "1": [penStroke, diagStroke] },
      app: { maxAniso: 4 },
      maxCanvasDim: 2048,
      tool: "select",
      liveStroke: null,
      inkLayers: new Map(),
      leafOf: new Map(),
      erasedStrokes: new Map(),
      selection: { page: 1, ids: new Set(["p1"]) },
      selectBox: { page: 1, startU: 0.1, startV: 0.1, curU: 0.4, curV: 0.4 },
      selectDrag: null,
      invalidate: vi.fn(),
    }) as {
      inkTexture(page: number): CanvasTexture;
      flushInkLayers(): void;
      annotations: Record<string, PDFAnnotationStroke[]>;
    };

    view.inkTexture(1);
    view.flushInkLayers();
    expect(ctx.strokeRect).toHaveBeenCalledTimes(2);
    expect(ctx.arc).toHaveBeenCalledTimes(4);
    expect(view.annotations["1"]).toEqual([penStroke, diagStroke]);
  });
});
