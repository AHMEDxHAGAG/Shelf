import "./setup-jest-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { clearAccessToken, confirmSession, setAccessToken } from "../src/api/client";
import type { components } from "../src/api/generated/schema";
import {
  EditChaptersDialog,
  MissingTocActions,
  PdfOutlineBanner,
  PostImportTocFill,
} from "../src/features/chapters";
import { selectTopLevelOutlineEntries, type PdfOutlineEntry } from "../src/features/pdfs/searchAndOutline";
import { normalizeOutlineChapters } from "../src/features/bulkPdfImport/metadata";

const pdfApiMock = vi.hoisted(() => ({
  inspectPdfLocalSummary: vi.fn(),
}));

vi.mock("../src/features/pdfs/api", async (importOriginal) => {
  const orig = await importOriginal<typeof import("../src/features/pdfs/api")>();
  return {
    ...orig,
    inspectPdfLocalSummary: (...args: unknown[]) => pdfApiMock.inspectPdfLocalSummary(...args),
  };
});

type Edition = components["schemas"]["Edition"];

function makeToken(sub: string): string {
  const payload = btoa(
    JSON.stringify({ sub, exp: Math.floor(Date.now() / 1000) + 3600 }),
  )
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
  return `h.${payload}.s`;
}

const emptyEdition: Edition = {
  id: "ed-1",
  label: "Paperback",
  isbn13: "9780262033848",
  ol_edition_id: "OL23170657M",
  pages: 1292,
  toc_source: "manual",
  version: "1",
  total: 0,
  chapters: [],
};

beforeEach(() => {
  confirmSession("u1", setAccessToken(makeToken("u1"), "u1"));
  pdfApiMock.inspectPdfLocalSummary.mockReset();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  clearAccessToken();
});

describe("PDF outline single-root unwrapping", () => {
  it("unwraps a single depth-0 container node to depth-1 chapters", () => {
    const entries: PdfOutlineEntry[] = [
      { id: "o-0", title: "My Complete Book", startPage: 1, endPage: 10, depth: 0 },
      { id: "o-1", title: "Chapter 1: Foundations", startPage: 11, endPage: 40, depth: 1 },
      { id: "o-2", title: "1.1 Details", startPage: 15, endPage: 25, depth: 2 },
      { id: "o-3", title: "Chapter 2: Algorithms", startPage: 41, endPage: 90, depth: 1 },
      { id: "o-4", title: "Chapter 3: Graphs", startPage: 91, endPage: 140, depth: 1 },
    ];
    const top = selectTopLevelOutlineEntries(entries);
    expect(top.map((e) => e.title)).toEqual([
      "Chapter 1: Foundations",
      "Chapter 2: Algorithms",
      "Chapter 3: Graphs",
    ]);

    const normalized = normalizeOutlineChapters(entries, 140, false);
    expect(normalized.map((c) => c.title)).toEqual([
      "Chapter 1: Foundations",
      "Chapter 2: Algorithms",
      "Chapter 3: Graphs",
    ]);
  });

  it("includes skipped subheadings in parent ranges without changing the full outline", () => {
    const entries = [
      { id: "a", title: "Part I", startPage: 1, endPage: 2, depth: 0 },
      { id: "b", title: "A", startPage: 3, endPage: 12, depth: 1 },
      { id: "c", title: "Part II", startPage: 13, endPage: 14, depth: 0 },
      { id: "d", title: "B", startPage: 15, endPage: 20, depth: 1 },
    ];
    expect(selectTopLevelOutlineEntries(entries).map(e => e.endPage)).toEqual([12, 20]);
    expect(entries.map(e => e.endPage)).toEqual([2, 12, 14, 20]);
  });

  it("keeps depth-0 entries when multiple root chapters exist", () => {
    const entries: PdfOutlineEntry[] = [
      { id: "o-0", title: "Part I", startPage: 1, endPage: 50, depth: 0 },
      { id: "o-1", title: "Chapter 1", startPage: 2, endPage: 25, depth: 1 },
      { id: "o-2", title: "Part II", startPage: 51, endPage: 100, depth: 0 },
    ];
    expect(selectTopLevelOutlineEntries(entries).map((e) => e.title)).toEqual(["Part I", "Part II"]);
  });
});

describe("MissingTocActions", () => {
  it("fetches with ISBN and OL edition ID, shows source provenance, and saves sanitized page ranges", async () => {
    const requestedUrls: string[] = [];
    let savedBody: unknown = null;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const req = input instanceof Request ? input : new Request(input, init);
        requestedUrls.push(req.url);
        if (req.method === "GET" && req.url.includes("/chapters/suggest")) {
          return Response.json({
            source: "harvard",
            match_level: "isbn",
            source_label: "Harvard LibraryCloud",
            chapters: [
              { title: "The role of algorithms in computing", start_page: 5, end_page: 14 },
              { title: "Getting started", start_page: 16, end_page: 42 },
              { title: "Appendix Overflow", start_page: 9999 },
            ],
          });
        }
        if (req.method === "PUT" && req.url.includes("/editions/ed-1/chapters")) {
          savedBody = await req.json();
          return Response.json({
            ...emptyEdition,
            version: "2",
            toc_source: "ol",
            total: 3,
            chapters: [
              { id: "c1", title: "The role of algorithms in computing", position: 0, start_page: 5, end_page: 14 },
              { id: "c2", title: "Getting started", position: 1, start_page: 16, end_page: 42 },
              { id: "c3", title: "Appendix Overflow", position: 2 },
            ],
          });
        }
        return new Response("Not found", { status: 404 });
      }),
    );

    const onUpdated = vi.fn();
    render(
      <MissingTocActions
        spaceId="s1"
        bookId="b1"
        bookTitle="Introduction to Algorithms"
        bookAuthor="Thomas H. Cormen"
        olWorkId="OL4781294W"
        edition={emptyEdition}
        hasStandalonePageBookmark
        onEditionUpdated={onUpdated}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /fetch chapters/i }));
    await screen.findByText(/found 3 chapters from harvard librarycloud \(isbn match\)/i);
    expect(screen.getByRole("note")).toHaveTextContent(/standalone page tracking/i);

    const suggestUrl = new URL(requestedUrls[0]!);
    expect(suggestUrl.searchParams.get("isbn13")).toBe("9780262033848");
    expect(suggestUrl.searchParams.get("ol_edition_id")).toBe("OL23170657M");
    expect(suggestUrl.searchParams.get("ol_work_id")).toBe("OL4781294W");

    fireEvent.click(screen.getByRole("button", { name: /save 3 chapters/i }));
    await waitFor(() => expect(onUpdated).toHaveBeenCalledTimes(1));
    expect(savedBody).toEqual({
      version: "1",
      toc_source: "ol",
      chapters: [
        { title: "The role of algorithms in computing", start_page: 5, end_page: 14 },
        { title: "Getting started", start_page: 16, end_page: 42 },
        { title: "Appendix Overflow" },
      ],
    });
  });

  it("shows graceful no-data message when public catalogs return no chapters", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ source: null, chapters: [] })),
    );

    render(
      <MissingTocActions
        spaceId="s1"
        bookId="b1"
        bookTitle="Private Zine"
        bookAuthor="Anon"
        edition={emptyEdition}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /fetch chapters/i }));
    await screen.findByRole("status");
    expect(screen.getByRole("status")).toHaveTextContent(/no verified table of contents found/i);
  });
});

describe("PdfOutlineBanner", () => {
  it("extracts local PDF outline without network requests and lets user apply chapters", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    pdfApiMock.inspectPdfLocalSummary.mockResolvedValue({
      pageCount: 250,
      outline: [
        { id: "o-0", title: "Book Root", startPage: 1, endPage: 10, depth: 0 },
        { id: "o-1", title: "Chapter 1", startPage: 11, endPage: 120, depth: 1 },
        { id: "o-2", title: "Chapter 2", startPage: 121, endPage: 250, depth: 1 },
      ],
    });

    const onPages = vi.fn();
    const onApply = vi.fn();
    const file = new File(["%PDF-1.7"], "book.pdf", { type: "application/pdf" });

    render(
      <PdfOutlineBanner
        file={file}
        hasExistingChapters={false}
        onDetectedPageCount={onPages}
        onApplyOutline={onApply}
      />,
    );

    await screen.findByText(/found 2 chapters in local pdf outline/i);
    expect(onPages).toHaveBeenCalledWith(250);
    expect(fetchSpy).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: /use pdf chapters/i }));
    expect(onApply).toHaveBeenCalledWith([
      { id: "o-1", title: "Chapter 1", startPage: 11, endPage: 120, depth: 1 },
      { id: "o-2", title: "Chapter 2", startPage: 121, endPage: 250, depth: 1 },
    ]);
  });
});

describe("EditChaptersDialog edition/ISBN query forwarding", () => {
  it("forwards edition isbn13 and ol_edition_id to chapters/suggest and populates page ranges", async () => {
    let suggestUrl = "";
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const req = input instanceof Request ? input : new Request(input, init);
        if (req.url.includes("/chapters/suggest")) {
          suggestUrl = req.url;
          return Response.json({
            source: "loc",
            match_level: "lccn",
            source_label: "Library of Congress",
            chapters: [
              { title: "Chapter 1: Abstractions", start_page: 1, end_page: 78 },
              { title: "Chapter 2: Data", start_page: 79, end_page: 216 },
            ],
          });
        }
        return new Response("Not found", { status: 404 });
      }),
    );

    render(
      <EditChaptersDialog
        open
        onClose={vi.fn()}
        spaceId="s1"
        bookId="b1"
        edition={emptyEdition}
        bookTitle="SICP"
        bookAuthor="Harold Abelson"
        olWorkId="OL3267304W"
        onSaved={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /fetch chapters/i }));
    await screen.findByText(/found 2 chapters from library of congress \(lccn match\)/i);

    const parsed = new URL(suggestUrl);
    expect(parsed.searchParams.get("isbn13")).toBe("9780262033848");
    expect(parsed.searchParams.get("ol_edition_id")).toBe("OL23170657M");
    expect(screen.getByLabelText("Chapter 1 start page")).toHaveValue("1");
    expect(screen.getByLabelText("Chapter 1 end page")).toHaveValue("78");
  });
});

describe("PostImportTocFill", () => {
  it("fills missing chapters for newly imported books while skipping books that already have chapters", async () => {
    const putCalls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const req = input instanceof Request ? input : new Request(input, init);
        const url = new URL(req.url);
        if (req.method === "GET" && url.pathname === "/api/v1/spaces/s1/books/b1") {
          return Response.json({
            id: "b1",
            title: "Atomic Habits",
            author: "James Clear",
            ol_work_id: null,
            editions: [{ ...emptyEdition, id: "e1", isbn13: "9780735211292", total: 0 }],
          });
        }
        if (req.method === "GET" && url.pathname === "/api/v1/spaces/s1/books/b2") {
          return Response.json({
            id: "b2",
            title: "Already Populated",
            author: "Author",
            ol_work_id: null,
            editions: [{ ...emptyEdition, id: "e2", total: 5 }],
          });
        }
        if (req.method === "GET" && url.pathname === "/api/v1/spaces/s1/books/b3") {
          return Response.json({
            id: "b3",
            title: "Missing Book",
            author: "Unknown",
            ol_work_id: null,
            editions: [{ ...emptyEdition, id: "e3", isbn13: null, total: 0 }],
          });
        }
        if (req.method === "GET" && url.pathname === "/api/v1/spaces/s1/chapters/suggest") {
          if (url.searchParams.get("isbn13") === "9780735211292") {
            return Response.json({
              source: "harvard",
              match_level: "isbn",
              chapters: [{ title: "Introduction" }, { title: "Fundamentals" }],
            });
          }
          return Response.json({ source: null, chapters: [] });
        }
        if (req.method === "PUT" && url.pathname.endsWith("/chapters")) {
          putCalls.push(url.pathname);
          return Response.json({ ...emptyEdition, id: "e1", version: "2", total: 2, chapters: [] });
        }
        return new Response("Not found", { status: 404 });
      }),
    );

    const onCompleted = vi.fn();
    render(
      <PostImportTocFill
        spaceId="s1"
        books={[
          { bookId: "b1", title: "Atomic Habits", author: "James Clear", isbn13: "9780735211292" },
          { bookId: "b2", title: "Already Populated", author: "Author" },
          { bookId: "b3", title: "Missing Book", author: "Unknown" },
        ]}
        onCompleted={onCompleted}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /fetch missing chapters/i }));
    await screen.findByText(/filled 1 of 3 · 1 no public toc · 1 already had chapters/i);
    expect(putCalls).toEqual(["/api/v1/spaces/s1/books/b1/editions/e1/chapters"]);
    expect(onCompleted).toHaveBeenCalledTimes(1);
  });
});
