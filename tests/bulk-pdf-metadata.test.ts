import { describe, expect, it } from "vitest";
import {
  buildProviderLookupQuery,
  cleanMetadataAuthor,
  cleanMetadataTitle,
  cleanTitleFromFilename,
  computeBatchLocalDuplicates,
  detectLocalMetadata,
  detectValidatedIsbns,
  extractAuthorFromTextItems,
  extractTitleFromTextItems,
  normalizeOutlineChapters,
  validateBulkItem,
  type BulkPdfItem,
} from "../src/features/bulkPdfImport";

function makeItem(overrides: Partial<BulkPdfItem> = {}): BulkPdfItem {
  const file = new File(["%PDF-1.7 test"], overrides.filename ?? "book.pdf", {
    type: "application/pdf",
  });
  return {
    id: overrides.id ?? "i1",
    file,
    filename: overrides.filename ?? "book.pdf",
    byteSize: file.size,
    sha256: "a".repeat(64),
    pageCount: 250,
    isLandscape: false,
    warnings: [],
    title: "Dune",
    titleSource: "pdf_metadata",
    author: "Frank Herbert",
    authorSource: "pdf_metadata",
    description: "",
    isbn13: "9780441172719",
    isbnSource: "front_matter",
    isbnCandidates: [],
    olWorkId: "",
    olEditionId: "",
    editionLabel: "PDF Edition",
    pdfCover: null,
    providerCover: null,
    coverChoice: "text",
    rawOutline: [],
    includeChapters: false,
    includeSubheadings: false,
    chapterSource: "none",
    chapters: [],
    lookup: {
      status: "idle",
      query: "",
      mode: "title",
      hits: [],
      searched: false,
      error: null,
      appliedProvider: null,
      loadingHitKey: null,
      providerChapters: [],
      providerTocSource: null,
    },
    selected: true,
    expanded: false,
    duplicate: null,
    status: "ready",
    failureStage: null,
    error: null,
    pdfUploadSubstage: null,
    retryWaitSeconds: null,
    stagedCoverId: null,
    skipCoverOnRetry: false,
    createdBookId: null,
    createdEditionId: null,
    createdBookTitle: null,
    attachedExisting: false,
    conflict: null,
    pendingAction: { mode: "create_book" },
    validationErrors: [],
    ...overrides,
  };
}

describe("detectValidatedIsbns", () => {
  it("extracts and canonicalizes labeled ISBN-10 (with X) and ISBN-13 with unicode dashes", () => {
    const result = detectValidatedIsbns([
      {
        source: "front_matter",
        text: "Copyright 2024\nISBN\u201313: 978\u20100\u2010441\u201017271\u20109 (pbk.)\nISBN-10: 0-8044-2957-X 2024",
      },
    ]);
    expect(result.primary).toEqual({
      isbn13: "9780441172719",
      source: "front_matter",
      labeled: true,
      rawFormat: "isbn13",
    });
    expect(result.candidates.map((c) => c.isbn13)).toEqual([
      "9780441172719",
      "9780804429573",
    ]);
  });

  it("rejects invalid checksums, overlong runs, and unlabeled 10-digit numbers", () => {
    const result = detectValidatedIsbns([
      {
        source: "front_matter",
        text: "ISBN: 978-0-441-17271-0 ISBN: 0-441-17271-9 97804411727194 Call 0441172717 today",
      },
    ]);
    expect(result.primary).toBeNull();
    expect(result.candidates).toEqual([]);
  });

  it("ranks labeled metadata ahead of front matter, back cover, and filename", () => {
    const result = detectValidatedIsbns([
      { source: "filename", text: "9780553293357-foundation.pdf" },
      { source: "back_cover", text: "ISBN 978-0-441-17271-9" },
      { source: "metadata", text: "ISBN-13: 9780441478125" },
    ]);
    expect(result.primary?.isbn13).toBe("9780441478125");
    expect(result.primary?.source).toBe("metadata");
    expect(result.candidates).toHaveLength(3);
  });
});

describe("local title and author detection", () => {
  it("filters junk metadata titles and authors", () => {
    expect(cleanMetadataTitle("Microsoft Word - chapter1.docx")).toBeNull();
    expect(cleanMetadataTitle("Untitled 2")).toBeNull();
    expect(cleanMetadataTitle("scan0004")).toBeNull();
    expect(cleanMetadataTitle("9780441172719")).toBeNull();
    expect(cleanMetadataTitle("The Left Hand of Darkness")).toBe("The Left Hand of Darkness");

    expect(cleanMetadataAuthor("Calibre")).toBeNull();
    expect(cleanMetadataAuthor("editor@example.com")).toBeNull();
    expect(cleanMetadataAuthor("Ursula K. Le Guin")).toBe("Ursula K. Le Guin");
  });

  it("cleans filename titles while preserving readable words", () => {
    expect(cleanTitleFromFilename("9780441172719_The_Left_Hand_of_Darkness (1).pdf")).toBe(
      "The Left Hand of Darkness",
    );
    expect(cleanTitleFromFilename("9780441172719.pdf")).toBe("9780441172719");
  });

  it("extracts prominent title from page 1 font heights and skips boilerplate", () => {
    const title = extractTitleFromTextItems([
      { str: "First Edition", transform: [10, 0, 0, 10, 50, 760] },
      { str: "ISBN 9780441172719", transform: [12, 0, 0, 12, 50, 740] },
      { str: "Designing Data-Intensive", transform: [28, 0, 0, 28, 50, 620] },
      { str: "Applications", transform: [28, 0, 0, 28, 50, 588] },
      { str: "by Martin Kleppmann", transform: [14, 0, 0, 14, 50, 500] },
    ]);
    expect(title).toBe("Designing Data-Intensive Applications");

    const author = extractAuthorFromTextItems([
      { str: "Designing Data-Intensive Applications", hasEOL: true },
      { str: "by Martin Kleppmann", hasEOL: true },
    ]);
    expect(author).toBe("Martin Kleppmann");
  });

  it("prefers PDF metadata title over page text and filename fallback", () => {
    const meta = detectLocalMetadata({
      filename: "scan_01.pdf",
      infoTitle: "Foundation",
      infoAuthor: "Isaac Asimov",
      frontMatterItemsByPage: [[{ str: "Cover Banner", transform: [30, 0, 0, 30, 10, 700] }]],
      frontMatterText: "ISBN-10: 0-553-29335-4",
    });
    expect(meta.title).toBe("Foundation");
    expect(meta.titleSource).toBe("pdf_metadata");
    expect(meta.author).toBe("Isaac Asimov");
    expect(meta.isbn13).toBe("9780553293357");
    expect(meta.isbnSource).toBe("front_matter");
  });
});

describe("provider lookup query privacy and helpers", () => {
  it("builds ISBN-only queries when a validated ISBN is present and strips .pdf for title lookup", () => {
    expect(
      buildProviderLookupQuery({ title: "secret-scan.pdf", author: "Frank Herbert", isbn13: "0-441-17271-7" }),
    ).toEqual({ mode: "isbn", query: "isbn:9780441172719" });

    expect(
      buildProviderLookupQuery({ title: "Dune.pdf", author: "Frank Herbert", isbn13: "9780441172719" }, "title"),
    ).toEqual({ mode: "title", query: "Dune Frank Herbert" });
  });

  it("normalizes outline chapters respecting depth and page bounds", () => {
    const entries = [
      { id: "o1", title: "Part I", startPage: 1, endPage: 100, depth: 0 },
      { id: "o2", title: "Chapter 1", startPage: 5, endPage: 20, depth: 1 },
      { id: "o3", title: "Part II", startPage: 101, endPage: 999, depth: 0 },
    ];
    expect(normalizeOutlineChapters(entries, 150, false)).toHaveLength(2);
    expect(normalizeOutlineChapters(entries, 150, false)[1]?.endPage).toBe(150);
    expect(normalizeOutlineChapters(entries, 150, true)).toHaveLength(3);
  });

  it("validates required author, ISBN checksum, and chapter page bounds", () => {
    const errors = validateBulkItem(
      makeItem({
        author: "",
        isbn13: "9780441172710",
        includeChapters: true,
        chapters: [{ id: "c1", title: "Ch 1", startPage: 300, endPage: 310, depth: 0, selected: true }],
      }),
    );
    expect(errors.some((e) => /author/i.test(e))).toBe(true);
    expect(errors.some((e) => /isbn/i.test(e))).toBe(true);
    expect(errors.some((e) => /start page/i.test(e))).toBe(true);
  });

  it("detects intra-batch duplicates by SHA-256, canonical ISBN, and normalized title/author", () => {
    const items = [
      makeItem({ id: "1", filename: "a.pdf", sha256: "1".repeat(64), isbn13: "0-441-17271-7" }),
      makeItem({ id: "2", filename: "a-copy.pdf", sha256: "1".repeat(64), isbn13: "", title: "Other", author: "Other" }),
      makeItem({ id: "3", filename: "b.pdf", sha256: "2".repeat(64), isbn13: "9780441172719", title: "Dune Edition", author: "Someone" }),
      makeItem({ id: "4", filename: "c.pdf", sha256: "3".repeat(64), isbn13: "", title: "dune!", author: "frank  herbert" }),
    ];
    const dups = computeBatchLocalDuplicates(items);
    expect(dups.get("1")).toBeUndefined();
    expect(dups.get("2")?.matchedBy).toBe("sha256");
    expect(dups.get("3")?.matchedBy).toBe("isbn13");
    expect(dups.get("4")?.matchedBy).toBe("title_author");
  });
});
