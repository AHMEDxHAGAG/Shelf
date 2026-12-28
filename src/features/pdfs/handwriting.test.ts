import { describe, expect, it, vi } from "vitest";
import { PDFDocument, PDFPage, degrees } from "pdf-lib";
import { hitTestStroke, renderStrokesOnCanvas, strokePaths } from "./annotations";
import { buildAnnotatedPdfBytes } from "./exportPdf";
import { makeNoteStroke, MAX_NOTE_LENGTH, supportsNoteText } from "./handwriting";

const note = makeNoteStroke({
  tool: "pencil", color: "#15803d", text: "Revisit\nἈθήνα", u: 0.975, v: 0.975,
});

describe("Folio typed handwriting", () => {
  it("checks nonblank text and the API's Unicode length budget", () => {
    expect(supportsNoteText("😀".repeat(MAX_NOTE_LENGTH))).toBe(true);
    expect(supportsNoteText("β".repeat(MAX_NOTE_LENGTH + 1))).toBe(false);
    expect(supportsNoteText("  \n")).toBe(false);
    expect(supportsNoteText("a\0b")).toBe(false);
  });

  it.each([0.42, 0.72, 1, 2.2])("fits the page and targets actual letters at aspect %s", aspect => {
    const paths = strokePaths(note, aspect);
    expect(note.points).toHaveLength(2);
    expect(paths.length).toBeGreaterThan(3);
    expect(paths.flat(2).every(n => n > 0 && n < 1)).toBe(true);
    const [x, y] = paths[0]![0]!;
    expect(hitTestStroke([note], x!, y!, 0, undefined, aspect)).toBe(note.id);
    expect(hitTestStroke([note], 0.2, 0.2, 0, undefined, aspect)).toBeNull();
    expect(strokePaths(structuredClone(note), aspect)).toEqual(paths);
  });

  it("shapes whole RTL phrases for the browser instead of reversing their word order", () => {
    const ctx = {
      canvas: { width: 0, height: 0 }, direction: "ltr",
      measureText: (text: string) => ({ width: text.length * 20 }),
      fillText: vi.fn(), getImageData: () => ({ data: new Uint8ClampedArray() }),
    };
    const spy = vi.spyOn(HTMLCanvasElement.prototype, "getContext")
      .mockReturnValue(ctx as unknown as CanvasRenderingContext2D);
    try {
      const text = "نص عربي جميل";
      const mark = makeNoteStroke({ tool: "pen", color: "#000000", text, u: 0.2, v: 0.2 });
      strokePaths(mark, 0.72);
      expect(ctx.direction).toBe("rtl");
      expect(ctx.fillText).toHaveBeenCalledOnce();
      expect(ctx.fillText.mock.calls[0]![0]).toBe(text);
    } finally {
      spy.mockRestore();
    }
  });

  it("keeps the saved note compact while rendering separate pen paths", () => {
    const ctx = {
      save: vi.fn(), restore: vi.fn(), beginPath: vi.fn(), moveTo: vi.fn(),
      lineTo: vi.fn(), stroke: vi.fn(), setLineDash: vi.fn(),
    };
    renderStrokesOnCanvas(ctx as unknown as CanvasRenderingContext2D, 720, 1000, [note]);
    expect(ctx.moveTo).toHaveBeenCalledTimes(strokePaths(note, 0.72).length);
    expect(ctx.stroke).toHaveBeenCalledOnce();
    expect(ctx.lineTo.mock.calls.length).toBeGreaterThan(100);
    expect(note.points).toHaveLength(2);
  });

  it("exports the lettering as ink paths on rotated, centered pages", async () => {
    const src = await PDFDocument.create();
    src.addPage([500, 400]).setRotation(degrees(90));
    const spy = vi.spyOn(PDFPage.prototype, "drawSvgPath");
    try {
      const middle = { ...note, points: [[0.25, 0.4], [0.25, 0.4]] };
      const bytes = await buildAnnotatedPdfBytes(await src.save(), { 1: [middle, note] }, undefined, 0.72);
      const path = spy.mock.calls[0]![0];
      const paths = strokePaths(middle, 0.72);
      expect(path.match(/M /g)).toHaveLength(paths.length);
      const [x, y] = paths[0]![0]!;
      const [start, px, py] = path.split(" ");
      expect(start).toBe("M");
      expect(Number(px)).toBeCloseTo(250 + (y! - 0.5) * 400 / 0.72);
      expect(Number(py)).toBeCloseTo(-x! * 400);
      // The other note was on the bottom padding. It stays legible on export.
      const xs = spy.mock.calls[1]![0].split(" ").filter((_, i) => i % 3 === 1).map(Number);
      expect(Math.max(...xs)).toBeLessThan(500);
      expect(Math.max(...xs) - Math.min(...xs)).toBeGreaterThan(10);
      expect((await PDFDocument.load(bytes)).getPage(0).getRotation().angle).toBe(90);
    } finally {
      spy.mockRestore();
    }
  });
});
