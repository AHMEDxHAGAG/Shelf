import { describe, expect, it } from "vitest";
import { parseToc } from "../src/lib/toc";

describe("parseToc", () => {
  it("handles golden cases from PLAN.md", () => {
    const result = parseToc(
      [
        "Chapter 2 … 17",
        "1984",
        "00:10:24 Introduction",
      ].join("\n"),
    );

    expect(result.chapters).toEqual([
      { title: "Chapter 2" },
      { title: "1984" },
      { title: "Introduction" },
    ]);
    expect(result.excludedCount).toBe(0);
    expect(result.warnings.some((w) => w.includes("1984"))).toBe(true);
  });

  it("normalizes CRLF, BOM, control chars, Unicode spaces, and drops blank lines", () => {
    const result = parseToc(
      "\uFEFF\r\n  Chapter\u00A01\u2003\u0007Beginning  \r\n\r\n   \r\nChapter\u30002   Middle\r",
    );

    expect(result.chapters).toEqual([
      { title: "Chapter 1 Beginning" },
      { title: "Chapter 2 Middle" },
    ]);
    expect(result.excludedCount).toBe(0);
    expect(result.warnings).toEqual([]);
  });

  it("strips leading bullets and dot/tab leaders with Arabic or Roman page numbers", () => {
    const result = parseToc(
      [
        "• Preface .... iv",
        "- Chapter 1 . . . 1",
        "* Chapter 2 ... 17",
        "Chapter 3\t42",
        "Appendix A\t\tXII",
        "Chapter 4 ... p. 99",
      ].join("\n"),
    );

    expect(result.chapters).toEqual([
      { title: "Preface" },
      { title: "Chapter 1" },
      { title: "Chapter 2" },
      { title: "Chapter 3" },
      { title: "Appendix A" },
      { title: "Chapter 4" },
    ]);
    expect(result.excludedCount).toBe(0);
  });

  it("preserves plain trailing numbers and chapter numbers without leaders", () => {
    const result = parseToc(
      [
        "1. The Beginning",
        "Chapter 2",
        "Fahrenheit 451",
        "Windows 11",
        "Part 3",
      ].join("\n"),
    );

    expect(result.chapters).toEqual([
      { title: "1. The Beginning" },
      { title: "Chapter 2" },
      { title: "Fahrenheit 451" },
      { title: "Windows 11" },
      { title: "Part 3" },
    ]);
    expect(result.excludedCount).toBe(0);
  });

  it("strips timestamp prefixes and excludes standalone timestamps and explicit page lines", () => {
    const result = parseToc(
      [
        "00:00:00 Prologue",
        "1:05:30 - The Journey",
        "[04:12] Interlude",
        "00:10:24",
        "Page 12",
        "p. 14",
        "pp. 20-24",
        "page xiv",
        "•",
        "• Page 3",
      ].join("\n"),
    );

    expect(result.chapters).toEqual([
      { title: "Prologue" },
      { title: "The Journey" },
      { title: "Interlude" },
    ]);
    expect(result.excludedCount).toBe(7);
  });

  it("preserves legitimate repeated titles while flagging duplicate warnings", () => {
    const result = parseToc(
      [
        "Interlude",
        "Chapter 1",
        "Interlude",
      ].join("\n"),
    );

    expect(result.chapters).toEqual([
      { title: "Interlude" },
      { title: "Chapter 1" },
      { title: "Interlude" },
    ]);
    expect(result.warnings.some((w) => /repeated/i.test(w))).toBe(true);
  });

  it("does not strip empty leader when no page number follows", () => {
    const result = parseToc("Wait for it...");
    expect(result.chapters).toEqual([{ title: "Wait for it..." }]);
  });

  it("flags possible wrapped lines and unusually long lists (> 100)", () => {
    const lines = [
      "A Very Long Chapter About Something",
      "that continues on the next line",
      ...Array.from({ length: 100 }, (_, i) => `Section ${i + 1}`),
    ];
    const result = parseToc(lines.join("\n"));

    expect(result.chapters).toHaveLength(102);
    expect(result.warnings.some((w) => /wrapped/i.test(w))).toBe(true);
    expect(result.warnings.some((w) => /over 100/i.test(w))).toBe(true);
  });
});
