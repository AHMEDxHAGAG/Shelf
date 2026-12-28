import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PDFDocument, PDFPage, degrees } from "pdf-lib";
import { hitTestStroke, renderStrokesOnCanvas } from "./annotations";
import { buildAnnotatedPdfBytes } from "./exportPdf";
import { labelLayout } from "./textLabel";
import type { PDFAnnotationStroke } from "./api";

const label: PDFAnnotationStroke = {
  id: "label", note: "Hello\nمرحبا", tool: "pen", label: { align: "center", font: "mono" },
  color: "#112233", width: 0.03, opacity: 0.6, points: [[0.5, 0.5], [0.5, 0.5]],
};

describe("text labels", () => {
  const ctx = {
    save: vi.fn(), restore: vi.fn(), fillText: vi.fn(),
    measureText: (s: string) => ({ width: s.length * 60 }),
  } as unknown as CanvasRenderingContext2D;
  beforeEach(() => {
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(ctx);
  });
  afterEach(() => vi.restoreAllMocks());

  it("renders a centered multiline label with the stored font, direction and opacity", () => {
    renderStrokesOnCanvas(ctx, 720, 1000, [label]);
    expect(ctx.fillText).toHaveBeenNthCalledWith(1, "Hello", 360, expect.any(Number));
    expect(ctx.fillText).toHaveBeenNthCalledWith(2, "مرحبا", 360, expect.any(Number));
    expect(ctx).toMatchObject({ font: "30px monospace", direction: "rtl", globalAlpha: 0.6, textAlign: "center" });
    expect(hitTestStroke([label], 0.46, 0.57, 0, undefined, 0.72)).toBe(label.id);
    expect(hitTestStroke([label], 0.1, 0.57, 0, undefined, 0.72)).toBeNull();
  });

  it.each([0.5, 1.8])("wraps and keeps long labels inside a sheet of aspect %s", aspect => {
    const box = labelLayout({ ...label, note: "x".repeat(256), points: [[1, 1], [1, 1]] }, aspect);
    expect(box.lines.length).toBeGreaterThan(1);
    expect(box.lines.join("")).toHaveLength(256);
    expect(box.x + box.width).toBeLessThan(Math.min(1, aspect));
    expect(box.y + box.height).toBeLessThan(Math.min(1, 1 / aspect));
  });

  it("embeds a transparent image at the rotated PDF anchor", async () => {
    const source = await PDFDocument.create();
    source.addPage([500, 400]).setRotation(degrees(90));
    vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockReturnValue(
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=");
    const draw = vi.spyOn(PDFPage.prototype, "drawImage");
    const bytes = await buildAnnotatedPdfBytes(await source.save(), { 1: [label] });
    const opts = draw.mock.calls[0]![1]!;
    expect(opts.rotate).toEqual(degrees(90));
    expect(opts.x! - opts.height!).toBeCloseTo(250);
    expect(opts.y! + opts.width! / 2).toBeCloseTo(200);
    expect((await PDFDocument.load(bytes)).getPageCount()).toBe(1);
  });
});
