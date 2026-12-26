import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CanvasTexture } from "three";
import { FolioBookView } from "./FolioBookView";
import type { PDFAnnotationStroke } from "./api";

const strokes: PDFAnnotationStroke[] = [
  { id: "a", tool: "pen", color: "#1d4ed8", width: 0.0035, opacity: 0.95, points: [[0.1, 0.2], [0.3, 0.2]] },
  { id: "b", tool: "pencil", color: "#334155", width: 0.0028, opacity: 0.68, points: [[0.6, 0.7], [0.8, 0.7]] },
];
type Harness = {
  annotations: Record<string, PDFAnnotationStroke[]>;
  erasedStrokes: Map<number, Set<string>>; onEraseStrokes: ReturnType<typeof vi.fn>;
  inkTexture(page: number): CanvasTexture; tryEraseAt(page: number, u: number, v: number): void;
  flushInkLayers(): void; finishEraseGesture(cancelled: boolean): void;
};
let ctx: CanvasRenderingContext2D;
beforeEach(() => {
  ctx = { clearRect: vi.fn(), save: vi.fn(), restore: vi.fn(), beginPath: vi.fn(), moveTo: vi.fn(), lineTo: vi.fn(), stroke: vi.fn(), setLineDash: vi.fn() } as unknown as CanvasRenderingContext2D;
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(ctx);
});
afterEach(() => vi.restoreAllMocks());
function reader(): Harness {
  return Object.assign(Object.create(FolioBookView.prototype), {
    d: { from: 1, Wp: 14, Hp: 20 }, annotations: { "1": strokes },
    app: { maxAniso: 4 }, maxCanvasDim: 2048, liveStroke: null, inkLayers: new Map(), leafOf: new Map(),
    erasedStrokes: new Map(), lastErasedId: null, onEraseStrokes: vi.fn(), invalidate: vi.fn(),
  }) as Harness;
}

describe("3D eraser gestures", () => {
  it("removes strokes visually during a drag and commits one deduplicated batch on release", () => {
    const view = reader();
    view.inkTexture(1); view.flushInkLayers(); expect(ctx.stroke).toHaveBeenCalledTimes(2);
    vi.mocked(ctx.stroke).mockClear();
    view.tryEraseAt(1, 0.2, 0.2); view.flushInkLayers(); expect(ctx.stroke).toHaveBeenCalledTimes(1);
    view.tryEraseAt(1, 0.2, 0.2); // The same stroke is not queued twice.
    view.tryEraseAt(1, 0.7, 0.7);
    expect(view.onEraseStrokes).not.toHaveBeenCalled();
    expect(view.annotations["1"]).toBe(strokes);
    view.finishEraseGesture(false);
    expect(view.onEraseStrokes).toHaveBeenCalledExactlyOnceWith(new Map([[1, new Set(["a", "b"])]]));
    expect(view.annotations).toEqual({});
    expect(strokes).toHaveLength(2); // The source React/server snapshot is immutable.
    view.finishEraseGesture(false);
    expect(view.onEraseStrokes).toHaveBeenCalledOnce();
  });

  it("restores previewed ink on pointer cancellation without saving", () => {
    const view = reader();
    view.inkTexture(1); view.flushInkLayers(); vi.mocked(ctx.stroke).mockClear();
    view.tryEraseAt(1, 0.2, 0.2); view.flushInkLayers(); vi.mocked(ctx.stroke).mockClear();
    view.finishEraseGesture(true); view.flushInkLayers();
    expect(ctx.stroke).toHaveBeenCalledTimes(2);
    expect(view.annotations["1"]).toBe(strokes);
    expect(view.erasedStrokes.size).toBe(0);
    expect(view.onEraseStrokes).not.toHaveBeenCalled();
  });
});
