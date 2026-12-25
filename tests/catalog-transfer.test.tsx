import "./setup-jest-dom";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CatalogTransferDialog,
  MAX_IMPORT_BATCH_SIZE,
  escapeCsvCell,
  neutralizeCsvFormula,
  parseCsv,
  parseExportFilename,
  parseImportInput,
  serializeCsv,
  type ImportBooksResponse,
} from "../src/features/catalogTransfer";
import { ToastProvider } from "../src/ui";

const apiPostMock = vi.fn();
const apiGetMock = vi.fn();

vi.mock("../src/api/client", async () => {
  const actual = await vi.importActual<typeof import("../src/api/client")>("../src/api/client");
  return {
    ...actual,
    api: {
      GET: (...args: unknown[]) => apiGetMock(...args),
      POST: (...args: unknown[]) => apiPostMock(...args),
    },
  };
});

beforeEach(() => {
  apiGetMock.mockReset();
  apiPostMock.mockReset();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("CSV parser and spreadsheet safety", () => {
  it("parses RFC-4180 CSV with BOM, CRLF, quoted commas, newlines, and escaped quotes", () => {
    const csv = [
      "\uFEFFTitle,Author,Notes",
      '"Dune, Part ""One""",Frank Herbert,"Line 1',
      'Line 2"',
      "Foundation,Isaac Asimov,Classic",
      "",
    ].join("\r\n");

    const rows = parseCsv(csv);
    expect(rows).toEqual([
      ["Title", "Author", "Notes"],
      ['Dune, Part "One"', "Frank Herbert", "Line 1\r\nLine 2"],
      ["Foundation", "Isaac Asimov", "Classic"],
    ]);
  });

  it("throws on unclosed quotes", () => {
    expect(() => parseCsv('Title,Author\n"Dune,Frank Herbert')).toThrow(/unclosed quoted field/i);
  });

  it("neutralizes spreadsheet formula injection and escapes special cells", () => {
    expect(neutralizeCsvFormula("=SUM(A1:A2)")).toBe("'=SUM(A1:A2)");
    expect(neutralizeCsvFormula("+cmd|' /C calc'!A0")).toBe("'+cmd|' /C calc'!A0");
    expect(neutralizeCsvFormula("-2+3")).toBe("'-2+3");
    expect(neutralizeCsvFormula("@IMPORTXML()")).toBe("'@IMPORTXML()");
    expect(neutralizeCsvFormula("  =HYPERLINK()")).toBe("'  =HYPERLINK()");
    expect(neutralizeCsvFormula("Normal Title")).toBe("Normal Title");

    expect(escapeCsvCell('=1+1, "evil"')).toBe('"\'=1+1, ""evil"""');
    expect(serializeCsv([["Title", "Pages"], ["=Bad", 320]])).toBe("Title,Pages\r\n'=Bad,320");
  });

  it("extracts safe download filename from Content-Disposition", () => {
    expect(parseExportFilename('attachment; filename="book-club-catalog.csv"', "fallback.csv")).toBe(
      "book-club-catalog.csv",
    );
    expect(parseExportFilename(null, "fallback.json")).toBe("fallback.json");
  });
});

describe("parseImportInput schema detection and mapping", () => {
  it("maps Goodreads CSV including Excel-wrapped ISBNs and reading statuses", () => {
    const goodreadsCsv = [
      "Book Id,Title,Author,ISBN,ISBN13,Number of Pages,Exclusive Shelf,Binding",
      '1,Dune,Frank Herbert,"=""0441172717""","=""9780441172719""",688,read,Paperback',
      '2,Foundation,Isaac Asimov,"=""0553293354""","=""""",255,currently-reading,Mass Market',
      '3,Hyperion,Dan Simmons,"=""""","=""""",482,to-read,Hardcover',
    ].join("\n");

    const parsed = parseImportInput(goodreadsCsv, "goodreads_library_export.csv");
    expect(parsed.format).toBe("goodreads");
    expect(parsed.exceedsBatchLimit).toBe(false);
    expect(parsed.books).toEqual([
      {
        title: "Dune",
        author: "Frank Herbert",
        isbn13: "9780441172719",
        pages: 688,
        label: "Paperback",
        description: null,
        ol_work_id: null,
        ol_edition_id: null,
        status: "finished",
      },
      {
        title: "Foundation",
        author: "Isaac Asimov",
        isbn13: "9780553293357",
        pages: 255,
        label: "Mass Market",
        description: null,
        ol_work_id: null,
        ol_edition_id: null,
        status: "reading",
      },
      {
        title: "Hyperion",
        author: "Dan Simmons",
        isbn13: null,
        pages: 482,
        label: "Hardcover",
        description: null,
        ol_work_id: null,
        ol_edition_id: null,
        status: "want_to_read",
      },
    ]);
  });

  it("maps StoryGraph CSV and ignores non-ISBN UIDs with a warning", () => {
    const storygraphCsv = [
      "Title,Authors,Format,Read Status,ISBN/UID,Star Rating,Pages",
      "The Left Hand of Darkness,Ursula K. Le Guin,paperback,read,9780441478125,5,304",
      "Project Hail Mary,Andy Weir,ebook,did-not-finish,B08FHBV4ZX,,496",
      "Piranesi,Susanna Clarke,hardcover,paused,9781635575637,4.5,272",
    ].join("\n");

    const parsed = parseImportInput(storygraphCsv, "storygraph_export.csv");
    expect(parsed.format).toBe("storygraph");
    expect(parsed.warnings).toHaveLength(1);
    expect(parsed.warnings[0]).toMatch(/non-ISBN/i);
    expect(parsed.books[0]).toMatchObject({
      title: "The Left Hand of Darkness",
      author: "Ursula K. Le Guin",
      isbn13: "9780441478125",
      pages: 304,
      label: "paperback",
      status: "finished",
    });
    expect(parsed.books[1]).toMatchObject({
      title: "Project Hail Mary",
      author: "Andy Weir",
      isbn13: null,
      status: "dnf",
    });
    expect(parsed.books[2]).toMatchObject({
      title: "Piranesi",
      status: "paused",
    });
  });

  it("supports Shelf catalog export JSON round-trip and generic JSON arrays", () => {
    const shelfExport = JSON.stringify({
      space_id: "space-1",
      space_name: "Favorites",
      revision: "5",
      exported_at: "2026-12-25T00:00:00Z",
      books: [
        {
          id: "book-1",
          title: "Solaris",
          author: "Stanislaw Lem",
          description: "A living ocean.",
          ol_work_id: "OL123W",
          editions: [
            {
              id: "ed-1",
              label: "First",
              isbn13: "9780156027601",
              ol_edition_id: "OL456M",
              pages: 204,
              toc_source: "manual",
              chapter_count: 14,
            },
          ],
          readers: [],
        },
      ],
    });
    const parsedShelf = parseImportInput(shelfExport, "favorites-catalog.json");
    expect(parsedShelf.format).toBe("shelf_json");
    expect(parsedShelf.books[0]).toMatchObject({
      title: "Solaris",
      author: "Stanislaw Lem",
      isbn13: "9780156027601",
      pages: 204,
      label: "First",
      description: "A living ocean.",
      ol_work_id: "OL123W",
      ol_edition_id: "OL456M",
    });

    const generic = parseImportInput(
      JSON.stringify([{ title: "Neuromancer", author: "William Gibson", pages: 271, status: "reading" }]),
      "books.json",
    );
    expect(generic.format).toBe("generic_json");
    expect(generic.books[0]).toMatchObject({
      title: "Neuromancer",
      author: "William Gibson",
      pages: 271,
      status: "reading",
    });
  });

  it("flags imports exceeding the 100-row batch limit", () => {
    const rows = Array.from({ length: MAX_IMPORT_BATCH_SIZE + 5 }, (_, i) => ({
      title: `Book ${i + 1}`,
      author: `Author ${i + 1}`,
    }));
    const parsed = parseImportInput(JSON.stringify(rows), "many.json");
    expect(parsed.totalRows).toBe(105);
    expect(parsed.exceedsBatchLimit).toBe(true);
  });
});

describe("CatalogTransferDialog", () => {
  function renderDialog(overrides: Partial<Parameters<typeof CatalogTransferDialog>[0]> = {}) {
    const onImported = vi.fn();
    const onClose = vi.fn();
    render(
      <ToastProvider>
        <CatalogTransferDialog
          open
          spaceId="space-1"
          spaceName="Book Club"
          canImport
          canExport
          canTrackProgress
          onClose={onClose}
          onImported={onImported}
          {...overrides}
        />
      </ToastProvider>,
    );
    return { onImported, onClose };
  }

  it("previews duplicates and commits import with per-row outcomes", async () => {
    const previewResp: ImportBooksResponse = {
      dry_run: true,
      total: 3,
      added: 1,
      skipped: 1,
      failed: 1,
      revision: "4",
      results: [
        { index: 0, title: "Dune", author: "Frank Herbert", outcome: "would_add" },
        {
          index: 1,
          title: "Foundation",
          author: "Isaac Asimov",
          outcome: "skipped_duplicate",
          matched_by: "isbn13",
          existing_title: "Foundation",
          message: "Matches an existing book on the shelf.",
        },
        {
          index: 2,
          title: "",
          author: "Unknown",
          outcome: "failed",
          code: "invalid_input",
          message: "Title is required and must be 300 characters or fewer.",
        },
      ],
    };
    const commitResp: ImportBooksResponse = {
      ...previewResp,
      dry_run: false,
      revision: "5",
      results: [
        { index: 0, title: "Dune", author: "Frank Herbert", outcome: "added", book_id: "new-1" },
        previewResp.results[1]!,
        previewResp.results[2]!,
      ],
    };

    apiPostMock
      .mockResolvedValueOnce({ data: previewResp })
      .mockResolvedValueOnce({ data: commitResp });

    const { onImported } = renderDialog();
    const csv = [
      "Title,Author,ISBN13,Number of Pages,Exclusive Shelf",
      'Dune,Frank Herbert,"=""9780441172719""",688,read',
      'Foundation,Isaac Asimov,"=""9780553293357""",255,to-read',
      ",Unknown,,,",
    ].join("\n");

    fireEvent.change(screen.getByLabelText(/paste csv/i), { target: { value: csv } });
    fireEvent.click(screen.getByRole("button", { name: "Preview import" }));

    expect(await screen.findByText(/1 ready to add/i)).toBeInTheDocument();
    expect(screen.getByText(/Goodreads CSV/)).toBeInTheDocument();
    expect(screen.getByText("Ready")).toBeInTheDocument();
    expect(screen.getByText("Duplicate")).toBeInTheDocument();
    expect(screen.getByText("Failed")).toBeInTheDocument();
    expect(screen.getByText(/ISBN-13: Matches an existing book/i)).toBeInTheDocument();

    expect(apiPostMock).toHaveBeenCalledWith(
      "/spaces/{spaceId}/books/import",
      expect.objectContaining({
        body: expect.objectContaining({ dry_run: true }),
      }),
    );

    fireEvent.click(screen.getByRole("button", { name: "Import 1 book" }));
    expect(await screen.findByText("Import complete")).toBeInTheDocument();
    expect(screen.getByText(/1 added · 1 skipped duplicate · 1 failed/i)).toBeInTheDocument();
    expect(onImported).toHaveBeenCalledTimes(1);
    expect(apiPostMock).toHaveBeenLastCalledWith(
      "/spaces/{spaceId}/books/import",
      expect.objectContaining({
        body: expect.objectContaining({ dry_run: false }),
      }),
    );
  });

  it("enforces batch size cap in the UI and lets users slice to first 100 rows", async () => {
    const previewResp: ImportBooksResponse = {
      dry_run: true,
      total: 100,
      added: 100,
      skipped: 0,
      failed: 0,
      revision: "4",
      results: [{ index: 0, title: "Book 1", author: "Author 1", outcome: "would_add" }],
    };
    apiPostMock.mockResolvedValueOnce({ data: previewResp });

    renderDialog();
    const books = Array.from({ length: 102 }, (_, i) => ({
      title: `Book ${i + 1}`,
      author: `Author ${i + 1}`,
    }));
    fireEvent.change(screen.getByLabelText(/paste csv/i), {
      target: { value: JSON.stringify(books) },
    });
    fireEvent.click(screen.getByRole("button", { name: "Preview import" }));

    expect(await screen.findByText(/maximum per batch is/i)).toBeInTheDocument();
    expect(apiPostMock).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Preview first 100 rows" }));
    await waitFor(() => expect(apiPostMock).toHaveBeenCalledTimes(1));
    const callBody = apiPostMock.mock.calls[0]![1].body as { books: unknown[] };
    expect(callBody.books).toHaveLength(100);
  });

  it("respects import-only and export-only permissions", () => {
    renderDialog({ canImport: true, canExport: false });
    expect(screen.getByRole("heading", { name: "Import books" })).toBeInTheDocument();
    expect(screen.queryByRole("tab", { name: "Export catalog" })).not.toBeInTheDocument();
    cleanup();

    renderDialog({ canImport: false, canExport: true });
    expect(screen.getByRole("heading", { name: "Export catalog" })).toBeInTheDocument();
    expect(screen.queryByRole("tab", { name: "Import books" })).not.toBeInTheDocument();
  });

  it("exports catalog as JSON and CSV", async () => {
    const createObjectURL = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:test-url");
    const revokeObjectURL = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});

    apiGetMock
      .mockResolvedValueOnce({
        data: new Blob(['{"books":[]}'], { type: "application/json" }),
        response: new Response(null, {
          headers: { "Content-Disposition": 'attachment; filename="book-club-catalog.json"' },
        }),
      })
      .mockResolvedValueOnce({
        data: new Blob(["book_id,title\n"], { type: "text/csv" }),
        response: new Response(null, {
          headers: { "Content-Disposition": 'attachment; filename="book-club-catalog.csv"' },
        }),
      });

    renderDialog({ initialTab: "export" });

    fireEvent.click(screen.getByRole("button", { name: "Export JSON" }));
    expect(await screen.findByText("Downloaded book-club-catalog.json")).toBeInTheDocument();
    expect(apiGetMock).toHaveBeenCalledWith(
      "/spaces/{spaceId}/export",
      expect.objectContaining({
        params: { path: { spaceId: "space-1" }, query: { format: "json" } },
        parseAs: "blob",
      }),
    );

    fireEvent.click(screen.getByRole("button", { name: "Export CSV" }));
    expect(await screen.findByText("Downloaded book-club-catalog.csv")).toBeInTheDocument();
    expect(apiGetMock).toHaveBeenLastCalledWith(
      "/spaces/{spaceId}/export",
      expect.objectContaining({
        params: { path: { spaceId: "space-1" }, query: { format: "csv" } },
        parseAs: "blob",
      }),
    );

    expect(createObjectURL).toHaveBeenCalledTimes(2);
    expect(revokeObjectURL).toHaveBeenCalledTimes(2);
    expect(clickSpy).toHaveBeenCalledTimes(2);
  });
});
