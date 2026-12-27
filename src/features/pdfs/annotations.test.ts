import { describe, expect, it, vi } from "vitest";
import type { PDFDocumentProxy } from "pdfjs-dist";
import {
  createAnnotationHistory,
  boundStrokePoints,
  MAX_STROKE_POINTS,
  hitTestStroke,
  pushAnnotationHistory,
  redoAnnotationHistory,
  undoAnnotationHistory,
} from "./annotations";
import {
  extractPdfOutline,
  findChapterForPage,
  searchPdfDocument,
  selectOutlineBranch,
  outlinePageWarning,
} from "./searchAndOutline";
import {
  buildReplacedChapterRows,
  chaptersToRows,
  rowsToChapterInputs,
} from "@/features/chapters/ChapterEditor";
import type { Chapter, PDFAnnotationStroke } from "./api";

describe("stroke point budget", () => {
  it("keeps short gestures intact and bounds long gestures without losing their endpoints", () => {
    const short = [[0, 0], [0.5, 1], [1, 0]];
    expect(boundStrokePoints(short)).toBe(short);
    const long = Array.from({ length: 2401 }, (_, i) => [i / 2400, Math.abs(Math.sin(i / 80))]);
    const bounded = boundStrokePoints(long);
    expect(bounded).toHaveLength(MAX_STROKE_POINTS);
    expect(bounded[0]).toEqual(long[0]);
    expect(bounded.at(-1)).toEqual(long.at(-1));
    expect(long).toHaveLength(2401);
    expect(bounded.every((p, i) => i === 0 || p[0]! > bounded[i - 1]![0]!)).toBe(true);
  });
});

describe("annotation history and hit-testing", () => {
  it("combines the eraser radius and visible stroke radius on rectangular pages", () => {
    const strokes: PDFAnnotationStroke[] = [{ id: "wide", color: "#15803d", tool: "highlighter",
      width: 0.04, opacity: 0.36, points: [[0.5, 0.1], [0.5, 0.9]] }];
    expect(hitTestStroke(strokes, 0.56, 0.5, 0.005, undefined, 0.5)).toBeNull();
    expect(hitTestStroke(strokes, 0.56, 0.5, 0.015, undefined, 0.5)).toBe("wide");
    expect(hitTestStroke(strokes, 0.56, 0.5, 0.015, undefined, 1)).toBeNull();
  });

  it("supports push, undo, redo, and clears redo on new branch", () => {
    let h = createAnnotationHistory();
    h = pushAnnotationHistory(h, {
      bookmarks: [{ page: 2, label: "Ch 1", created_at: "2026-12-24T00:00:00Z" }],
      pages: {},
    });
    h = pushAnnotationHistory(h, {
      bookmarks: [
        { page: 2, label: "Ch 1", created_at: "2026-12-24T00:00:00Z" },
        { page: 5, label: "Ch 2", created_at: "2026-12-24T00:00:00Z" },
      ],
      pages: {},
    });
    expect(h.present.bookmarks).toHaveLength(2);

    h = undoAnnotationHistory(h);
    expect(h.present.bookmarks).toHaveLength(1);
    expect(h.future).toHaveLength(1);

    h = redoAnnotationHistory(h);
    expect(h.present.bookmarks).toHaveLength(2);

    h = undoAnnotationHistory(h);
    h = pushAnnotationHistory(h, { bookmarks: [], pages: {} });
    expect(h.future).toHaveLength(0);
    expect(h.present.bookmarks).toHaveLength(0);
  });

  it("hit-tests topmost intersecting stroke for eraser", () => {
    const strokes: PDFAnnotationStroke[] = [
      {
        id: "bottom",
        tool: "pen",
        color: "#1d4ed8",
        width: 0.004,
        opacity: 1,
        points: [
          [0.1, 0.1],
          [0.9, 0.1],
        ],
      },
      {
        id: "top",
        tool: "highlighter",
        color: "#fde047",
        width: 0.03,
        opacity: 0.4,
        points: [
          [0.5, 0.05],
          [0.5, 0.25],
        ],
      },
    ];
    expect(hitTestStroke(strokes, 0.5, 0.1)).toBe("top");
    expect(hitTestStroke(strokes, 0.2, 0.1)).toBe("bottom");
    expect(hitTestStroke(strokes, 0.8, 0.8)).toBeNull();
  });
});

describe("searchPdfDocument, extractPdfOutline, and findChapterForPage", () => {
  it("toggles an outline branch through all descendants without changing its siblings", () => {
    const entries = [0, 1, 2, 3, 1, 0].map((depth, index) => ({ id: String(index), depth, selected: true }));
    const changed = selectOutlineBranch(entries, "1", false);
    expect(changed.map((entry) => entry.selected)).toEqual([true, false, false, false, true, true]);
    expect(entries.every((entry) => entry.selected)).toBe(true);
    expect(outlinePageWarning([1, 2, 3])).toBeNull();
    expect(outlinePageWarning([1, 1, 3])).toMatch(/duplicate/);
    expect(outlinePageWarning([3, 1, 1])).toMatch(/duplicate and out-of-order/);
  });

  it("resolves deeply nested outlines without recursion and bounds cycles", async () => {
    type Node = { title: string; dest: number[] | null; items: Node[] };
    let nested: Node = { title: "Deep chapter", dest: [0], items: [] };
    for (let i = 0; i < 1500; i += 1) nested = { title: "", dest: null, items: [nested] };
    const cycle: Node = { title: "", dest: null, items: [] }; cycle.items.push(cycle);
    const doc = { numPages: 10, getOutline: vi.fn(async () => [nested, cycle]) } as unknown as PDFDocumentProxy;
    expect(await extractPdfOutline(doc)).toEqual([{ id: "outline-0-1", title: "Deep chapter", startPage: 1, endPage: 10, depth: 1500 }]);
  });
  it("extracts text lazily, calls cleanup(), caches, and respects AbortSignal", async () => {
    const cleaned: number[] = [];
    const pageTexts = [
      "Chapter One: The desert planet Arrakis.",
      "Paul Atreides studies the spice melange.",
      "Arrakis is also called Dune.",
    ];
    const mockDoc = {
      numPages: 3,
      getPage: vi.fn(async (num: number) => ({
        getTextContent: vi.fn(async () => ({
          items: [{ str: pageTexts[num - 1] ?? "" }],
        })),
        cleanup: () => cleaned.push(num),
      })),
    } as unknown as PDFDocumentProxy;

    const cache = new Map<number, string>();
    const matches = await searchPdfDocument({
      doc: mockDoc,
      query: "arrakis",
      textCache: cache,
      signal: new AbortController().signal,
    });
    expect(matches.map((m) => m.page)).toEqual([1, 3]);
    expect(cleaned).toEqual([1, 2, 3]);
    expect(cache.size).toBe(3);

    // Second search uses cache without re-fetching pages.
    const matches2 = await searchPdfDocument({
      doc: mockDoc,
      query: "melange",
      textCache: cache,
      signal: new AbortController().signal,
    });
    expect(matches2.map((m) => m.page)).toEqual([2]);
    expect(mockDoc.getPage).toHaveBeenCalledTimes(3);

    // Aborted signal returns immediately with empty matches.
    const aborted = new AbortController();
    aborted.abort();
    const empty = await searchPdfDocument({
      doc: mockDoc,
      query: "arrakis",
      textCache: new Map(),
      signal: aborted.signal,
    });
    expect(empty).toEqual([]);
  });

  it("extracts nested PDF outline with accurate start/end page boundaries", async () => {
    const refA = { num: 1, gen: 0 };
    const refB = { num: 2, gen: 0 };
    const mockDoc = {
      numPages: 30,
      getOutline: vi.fn(async () => [
        {
          title: "Part I",
          dest: "dest-part-1",
          items: [{ title: "Chapter 1", dest: [refA, { name: "Fit" }] }],
        },
        { title: "Part II", dest: [refB, { name: "Fit" }] },
      ]),
      getDestination: vi.fn(async (name: string) =>
        name === "dest-part-1" ? [0] : null,
      ),
      getPageIndex: vi.fn(async (ref: unknown) => (ref === refA ? 2 : 14)),
    } as unknown as PDFDocumentProxy;

    const entries = await extractPdfOutline(mockDoc);
    expect(entries).toEqual([
      { id: "outline-0-1", title: "Part I", startPage: 1, endPage: 2, depth: 0 },
      { id: "outline-1-3", title: "Chapter 1", startPage: 3, endPage: 14, depth: 1 },
      { id: "outline-2-15", title: "Part II", startPage: 15, endPage: 30, depth: 0 },
    ]);
  });

  it("matches current logical page to the right chapter start_page boundary", () => {
    const chapters: Chapter[] = [
      { id: "c1", title: "Intro", position: 0, start_page: 1 },
      { id: "c2", title: "Middle", position: 1, start_page: 12 },
      { id: "c3", title: "Ending", position: 2, start_page: 25 },
    ];
    expect(findChapterForPage(chapters, 1)?.id).toBe("c1");
    expect(findChapterForPage(chapters, 11)?.id).toBe("c1");
    expect(findChapterForPage(chapters, 12)?.id).toBe("c2");
    expect(findChapterForPage(chapters, 30)?.id).toBe("c3");
    expect(findChapterForPage([{ id: "c0", title: "No pages", position: 0 }], 5)).toBeNull();
  });

  it("preserves imported start_page boundaries through ChapterEditor row conversions", () => {
    const initial = [
      { id: "c1", title: "Chapter 1", start_page: 1 },
      { id: "c2", title: "Chapter 2", start_page: 18 },
      { id: "c3", title: "Chapter 3" },
    ];
    const rows = chaptersToRows(initial);
    // Simulate rename and reorder in ChapterEditor.
    const reordered = [
      { ...rows[1]!, title: "Chapter Two" },
      rows[0]!,
      rows[2]!,
    ];
    const inputs = rowsToChapterInputs(reordered);
    expect(inputs).toEqual([
      { id: "c2", title: "Chapter Two", start_page: 18 },
      { id: "c1", title: "Chapter 1", start_page: 1 },
      { id: "c3", title: "Chapter 3" },
    ]);

    const replaced = buildReplacedChapterRows(rows, ["Chapter 1", "New Chapter"]);
    expect(rowsToChapterInputs(replaced.rows)).toEqual([
      { id: "c1", title: "Chapter 1", start_page: 1 },
      { title: "New Chapter" },
    ]);
  });
});
