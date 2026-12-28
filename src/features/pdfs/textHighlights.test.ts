// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { PDFDocument, PDFName, PDFNumber, StandardFonts } from "pdf-lib";
import { getDocument, type PDFDocumentProxy } from "pdfjs-dist/legacy/build/pdf.mjs";
import { TOOL_DEFAULTS } from "./annotations";
import {
  cachedHighlightRange, highlightRange, highlightText, prepareHighlightPage, type PagePoint,
} from "./textHighlights";

const style = TOOL_DEFAULTS.highlighter;
const spot = (page: number, u = .12, v = .24): PagePoint => ({ page, u, v });

describe("PDF text highlighting", () => {
  it("tracks the printed words across a spread, even when dragged backwards, and copies in reading order", async () => {
    const pdf = await PDFDocument.create();
    const font = await pdf.embedFont(StandardFonts.Courier);
    pdf.addPage([300, 400]);
    for (const [first, second] of [["First words", "follow-"], ["ing this", "final line"]] as const) {
      const page = pdf.addPage([300, 400]);
      // /UserUnit scales the viewport but not the advances returned by getTextContent.
      if (first === "First words") page.node.set(PDFName.of("UserUnit"), PDFNumber.of(2));
      page.drawText(first, { x: 30, y: 300, size: 20, font });
      page.drawText(second, { x: 30, y: 270, size: 20, font });
    }
    const task = getDocument({ data: await pdf.save(), useSystemFonts: true });
    try {
      const doc = await task.promise;
      const start = spot(2, .36);
      const end = spot(3, .15, .31);
      expect(cachedHighlightRange(doc, start, end, style)).toBeNull();
      const selection = await highlightRange(doc, start, end, style);
      expect(selection?.[2]?.[0]?.points).toEqual([[.34, .2355], [.54, .2355]]);
      expect(selection?.[3]?.[1]?.points).toEqual([[.1, .3105], [.3, .3105]]);
      const rows = Object.values(selection!).flat();
      expect(rows).toHaveLength(4);
      expect(rows[0]?.group).toBeTruthy();
      expect(new Set(rows.map(row => row.group)).size).toBe(1);
      expect(new Set(rows.map(row => row.id)).size).toBe(4);
      expect(await highlightText(doc, selection!)).toBe("words following this final");
      const reversed = cachedHighlightRange(doc, end, start, style)!;
      expect(await highlightText(doc, reversed)).toBe("words following this final");
      const word = cachedHighlightRange(doc, start, start, style)!;
      expect(await highlightText(doc, word)).toBe("words");
      expect(await highlightRange(doc, spot(1), start, style)).toBeNull();
    } finally {
      await task.destroy();
    }
  });

  it("centers a landscape page in the standard sheet and leaves its margins free for drawing", async () => {
    const { doc } = sample(["Landscape"], { width: 600, height: 300 });
    const point = spot(2, .08, .43);
    const selection = await highlightRange(doc, point, point, style);
    expect(selection?.[2]?.[0]?.points).toEqual([[.05, .43025], [.23, .43025]]);
    expect(cachedHighlightRange(doc, spot(2, .08, .24), point, style)).toBeNull();
    expect(await highlightText(doc, selection!)).toBe("Landscape");
  });

  it("places the first word of RTL lines at the right-hand end and preserves its logical text", async () => {
    const { doc } = sample(["שלום עולם"]);
    const point = spot(1, .44);
    const selection = await highlightRange(doc, point, point, style);
    expect(selection?.[1]?.[0]?.points).toEqual([[.3, .2355], [.46, .2355]]);
    expect(await highlightText(doc, selection!)).toBe("שלום");
  });

  it("copies the deliberately marked part of a long word and recognizes legacy ungrouped freehand ink", async () => {
    const { doc } = sample(["Illustration"]);
    const selected = await highlightRange(doc, spot(1, .2), spot(1, .31), style);
    expect(await highlightText(doc, selected!)).toBe("lust");
    const old = { ...style, id: "legacy", tool: "highlighter" as const, points: [[.1, .24], [.6, .239]] };
    expect(await highlightText(doc, { 1: [old] })).toBe("Illustration");
  });

  it("highlights vertical text along its column", async () => {
    const { doc } = sample(["中文"], { vertical: true });
    const selection = await highlightRange(doc, spot(1, .1, .26), spot(1, .1, .33), style);
    expect(selection?.[1]?.[0]?.points).toEqual([[.1, .25], [.1, .35]]);
    expect(await highlightText(doc, selection!)).toBe("中文");
  });

  it("shares pending text reads, evicts older pages, and discards failed reads for a retry", async () => {
    const { doc, read } = sample(["Printed"]);
    read.mockRejectedValueOnce(new Error("temporary"));
    const first = spot(1);
    expect(await highlightRange(doc, first, first, style)).toBeNull();
    expect(read).toHaveBeenCalledTimes(1);
    await Promise.all([prepareHighlightPage(doc, 1), prepareHighlightPage(doc, 1)]);
    expect(read).toHaveBeenCalledTimes(2);
    expect(cachedHighlightRange(doc, first, first, style)).toBeTruthy();
    for (const page of [2, 3, 4, 5]) await prepareHighlightPage(doc, page);
    expect(cachedHighlightRange(doc, first, first, style)).toBeNull();
    expect(cachedHighlightRange(doc, spot(2), spot(4), style)).toBeNull();
    expect(cachedHighlightRange(sample(["Other"]).doc, spot(5), spot(5), style)).toBeNull();
  });

  it("falls back to freehand on image-only and excessively dense pages", async () => {
    for (const items of [[], ["X".repeat(60001)]]) {
      const { doc } = sample(items);
      expect(await highlightRange(doc, spot(1), spot(1), style)).toBeNull();
    }
  });
});

function sample(strings: string[], options: { width?: number; height?: number; vertical?: boolean } = {}) {
  const read = vi.fn(async () => ({
    styles: { font: { vertical: !!options.vertical } },
    items: strings.map((str, i) => ({
      str, width: 12 * str.length, height: 20 * str.length, fontName: "font",
      transform: [20, 0, 0, 20, 30, (options.height ?? 400) - 100 - 30 * i],
    })),
  }));
  const doc = {
    numPages: 5,
    getPage: async (index: number) => ({
      getViewport: () => {
        const width = index === 2 ? options.width ?? 300 : 300;
        const height = index === 2 ? options.height ?? 400 : 400;
        return { width, height, transform: [1, 0, 0, -1, 0, height] };
      },
      getTextContent: read,
      cleanup() {},
    }),
  } as unknown as PDFDocumentProxy;
  return { doc, read };
}
