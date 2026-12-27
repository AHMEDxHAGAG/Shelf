import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CanvasTexture } from "three";
import { FolioBookView } from "./FolioBookView";
import type { PDFAnnotationStroke } from "./api";

const stroke: PDFAnnotationStroke = { id: "ink-1", tool: "pen", color: "#1d4ed8", width: 0.0035, opacity: 0.95, points: [[0.1, 0.2], [0.6, 0.7]] };
type Harness = {
  d: { from: number; pages: number; Wp: number; Hp: number }; s: number;
  annotations: Record<string, PDFAnnotationStroke[]>; app: { maxAniso: number }; maxCanvasDim: number;
  flights: unknown[]; lifted: unknown; fan: unknown;
  liveStroke: { page: number; stroke: PDFAnnotationStroke } | null;
  inkLayers: Map<number, { canvas: HTMLCanvasElement; tex: CanvasTexture }>;
  leafOf: Map<number, { k: number; setInk: ReturnType<typeof vi.fn> }>;
  markInkDirty(page: number): void;
  inkTexture(page: number): CanvasTexture;
  evictInkLayers(): void; flushInkLayers(): void;
};
let ctx: CanvasRenderingContext2D;
beforeEach(() => {
  ctx = { drawImage: vi.fn(), clearRect: vi.fn(), save: vi.fn(), restore: vi.fn(), beginPath: vi.fn(), moveTo: vi.fn(), lineTo: vi.fn(), stroke: vi.fn(), setLineDash: vi.fn() } as unknown as CanvasRenderingContext2D;
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(ctx);
});
afterEach(() => vi.restoreAllMocks());
function reader(): Harness {
  return Object.assign(Object.create(FolioBookView.prototype), {
    d: { from: 1, pages: 500, Wp: 14, Hp: 20 }, s: 0, annotations: { "1": [stroke] },
    app: { maxAniso: 4 }, maxCanvasDim: 2048, flights: [], lifted: null, fan: null, liveStroke: null, erasedStrokes: new Map(),
    invalidate: vi.fn(), inkLayers: new Map(), leafOf: new Map(),
  }) as Harness;
}

describe("Folio ink texture cache", () => {
  it("reuses the saved ink snapshot while a stroke moves and releases it on cancel", () => {
    const view = reader();
    view.annotations["1"] = Array.from({ length: 50 }, (_, i) => ({ ...stroke, id: String(i) }));
    view.liveStroke = { page: 1, stroke };
    view.inkTexture(1);
    for (let frame = 0; frame < 10; frame++) {
      view.markInkDirty(1);
      view.flushInkLayers();
    }
    expect(ctx.stroke).toHaveBeenCalledTimes(50 + 10);
    expect(view.inkLayers.get(1)!.tex.generateMipmaps).toBe(false);
    view.liveStroke = null;
    view.markInkDirty(1);
    view.flushInkLayers();
    expect(ctx.stroke).toHaveBeenCalledTimes(50 + 10 + 50);
    expect(view.inkLayers.get(1)!.tex.generateMipmaps).toBe(true);
  });

  it("disposes offscreen GPU/canvas storage and recreates saved ink when revisiting the page", () => {
    const view = reader();
    const original = view.inkTexture(1);
    const dispose = vi.spyOn(original, "dispose");
    const oldCanvas = view.inkLayers.get(1)!.canvas;
    view.flushInkLayers();
    expect(ctx.stroke).toHaveBeenCalledOnce();
    view.s = 25;
    const leaf = { k: 0, setInk: vi.fn() };
    view.leafOf.set(0, leaf);
    view.evictInkLayers();
    expect(dispose).toHaveBeenCalledOnce();
    expect(oldCanvas.width * oldCanvas.height).toBe(1);
    expect(view.inkLayers.has(1)).toBe(false);
    expect(leaf.setInk).toHaveBeenCalledWith(null, null);
    expect(view.annotations["1"]).toEqual([stroke]);
    view.s = 0;
    expect(view.inkTexture(1)).not.toBe(original);
    view.flushInkLayers();
    expect(ctx.stroke).toHaveBeenCalledTimes(2);
  });

  it("keeps the exact visible +/-2-page window and never evicts a live stroke", () => {
    const view = reader(); view.s = 25; // spread 50-51
    for (const page of [1, 47, 48, 49, 50, 51, 52, 53, 54]) {
      view.annotations[String(page)] = [stroke]; view.inkTexture(page);
    }
    view.liveStroke = { page: 1, stroke };
    view.evictInkLayers();
    expect([...view.inkLayers.keys()]).toEqual([1, 48, 49, 50, 51, 52, 53]);
    view.liveStroke = null; view.evictInkLayers();
    expect([...view.inkLayers.keys()]).toEqual([48, 49, 50, 51, 52, 53]);
  });

  it.each(["flights", "lifted", "fan"] as const)("retains airborne ink until %s settles", (field) => {
    const view = reader(); view.inkTexture(1); view.s = 25;
    if (field === "flights") view.flights = [{}]; else view[field] = {};
    view.evictInkLayers(); expect(view.inkLayers.has(1)).toBe(true);
    if (field === "flights") view.flights = []; else view[field] = null;
    view.evictInkLayers(); expect(view.inkLayers.size).toBe(0);
  });
});
