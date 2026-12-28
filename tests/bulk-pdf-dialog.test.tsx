import "./setup-jest-dom";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, clearAccessToken, confirmSession, setAccessToken } from "../src/api/client";
import type { components } from "../src/api/generated/schema";
import { AddBookDialog } from "../src/features/bookForm";
import { ToastProvider } from "../src/ui";

const mocks = vi.hoisted(() => ({
  inspectPdfLocally: vi.fn(),
  runBulkQueue: vi.fn(),
  checkServerDuplicates: vi.fn(),
  searchProviderMetadata: vi.fn(),
  fetchProviderPrefill: vi.fn(),
}));

vi.mock("../src/features/bulkPdfImport/inspectPdf", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/features/bulkPdfImport/inspectPdf")>();
  return {
    ...actual,
    inspectPdfLocally: (...args: unknown[]) => mocks.inspectPdfLocally(...args),
  };
});

vi.mock("../src/features/bulkPdfImport/importRunner", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/features/bulkPdfImport/importRunner")>();
  return {
    ...actual,
    runBulkQueue: (...args: unknown[]) => mocks.runBulkQueue(...args),
    checkServerDuplicates: (...args: unknown[]) => mocks.checkServerDuplicates(...args),
    searchProviderMetadata: (...args: unknown[]) => mocks.searchProviderMetadata(...args),
    fetchProviderPrefill: (...args: unknown[]) => mocks.fetchProviderPrefill(...args),
  };
});

import { BulkPdfImportDialog, type BulkPdfItem } from "../src/features/bulkPdfImport";

type Prefill = components["schemas"]["Prefill"];

const validToken = `hdr.${btoa(JSON.stringify({ sub: "u1", exp: Math.floor(Date.now() / 1000) + 600 })).replace(/=+$/, "")}.sig`;
const spaceId = "11111111-1111-4111-8111-111111111111";

beforeEach(() => {
  confirmSession("u1", setAccessToken(validToken, "u1"));
  vi.clearAllMocks();
  mocks.checkServerDuplicates.mockResolvedValue(new Map());
});

afterEach(() => {
  cleanup();
  clearAccessToken();
  vi.restoreAllMocks();
});

describe("BulkPdfImportDialog", () => {
  it("stages a specific edition for an unmatched scan and waits for explicit import", async () => {
    const book = { id: "book", title: "Collected works", author: "Author" };
    vi.spyOn(api, "GET").mockResolvedValueOnce({
      data: { ...book, editions: [{ id: "first", label: "A" }, { id: "second", label: "B" }] },
      response: new Response(),
    } as never);
    mocks.inspectPdfLocally.mockImplementationOnce(async (item: BulkPdfItem) => ({
      ...item, status: "ready", sha256: "b".repeat(64), pageCount: 10, selected: true,
      validationErrors: ["Author is required."],
    }));
    mocks.runBulkQueue.mockResolvedValueOnce({ mutatedShelf: false, aborted: false });
    render(<ToastProvider><BulkPdfImportDialog open spaceId={spaceId} spaceName="Library"
      books={[book]} currentUserId="u1" onClose={vi.fn()} onImported={vi.fn()} /></ToastProvider>);
    fireEvent.change(screen.getByLabelText("Choose PDF files"), {
      target: { files: [new File(["%PDF-1.7"], "scan.pdf", { type: "application/pdf" })] },
    });
    fireEvent.click(await screen.findByRole("button", { name: /Review details for scan/i }));
    fireEvent.click(screen.getByRole("checkbox", { name: /legal right/i }));
    fireEvent.change(screen.getByLabelText("PDF destination"), { target: { value: "book" } });
    const edition = await screen.findByLabelText("Destination edition");
    const submit = screen.getByRole("button", { name: /^Import 1 PDF$/i });
    expect(submit).toBeDisabled();
    fireEvent.change(edition, { target: { value: "second" } });
    expect(screen.getByText(/Link to Collected works/)).toBeVisible();
    expect(mocks.runBulkQueue).not.toHaveBeenCalled();
    fireEvent.click(submit);
    await waitFor(() => expect(mocks.runBulkQueue).toHaveBeenCalledTimes(1));
    const { getItem, itemIds } = mocks.runBulkQueue.mock.calls[0]![0];
    expect(getItem(itemIds[0]).pendingAction).toMatchObject({
      mode: "attach_existing", targetBookId: "book", targetEditionId: "second",
    });
  });

  it("reviews extracted metadata, performs query-only provider lookup preserving PDF cover, and retries failed files", async () => {
    const fileA = new File(["%PDF-1.7 dune"], "dune.pdf", { type: "application/pdf" });
    const fileB = new File(["%PDF-1.7 broken"], "broken.pdf", { type: "application/pdf" });

    mocks.inspectPdfLocally.mockImplementation(async (placeholder: BulkPdfItem) => {
      if (placeholder.filename === "broken.pdf") {
        return {
          ...placeholder,
          status: "invalid",
          failureStage: "inspect",
          selected: false,
          error: "This PDF is password-protected. Unlock it before importing.",
        };
      }
      return {
        ...placeholder,
        sha256: "a".repeat(64),
        pageCount: 412,
        title: "Dune",
        titleSource: "first_page",
        author: "",
        isbn13: "9780441172719",
        isbnSource: "front_matter",
        isbnCandidates: [
          { isbn13: "9780441172719", source: "front_matter", labeled: true, rawFormat: "isbn13" },
        ],
        pdfCover: {
          blob: new Blob(["img"], { type: "image/webp" }),
          mime: "image/webp",
          width: 600,
          height: 900,
          bytes: 3,
          previewUrl: null,
        },
        coverChoice: "pdf",
        rawOutline: [{ id: "o1", title: "Book One", startPage: 1, endPage: 200, depth: 0 }],
        chapters: [{ id: "o1", title: "Book One", startPage: 1, endPage: 200, depth: 0, selected: true }],
        includeChapters: true,
        chapterSource: "pdf_outline",
        lookup: { ...placeholder.lookup, query: "isbn:9780441172719", mode: "isbn" },
        status: "ready",
        selected: true,
        validationErrors: ["Author is required."],
      };
    });

    mocks.searchProviderMetadata.mockResolvedValue({
      mode: "isbn",
      query: "isbn:9780441172719",
      items: [
        {
          provider: "ol",
          provider_id: "OL893415W",
          title: "Dune",
          author: "Frank Herbert",
          ol_work_id: "OL893415W",
          isbn13: "9780441172719",
          cover_ref: "12345",
          pages: 412,
        },
      ],
    });

    const prefill: Prefill = {
      provider: "ol",
      provider_id: "OL893415W",
      title: "Dune",
      author: "Frank Herbert",
      ol_work_id: "OL893415W",
      isbn13: "9780441172719",
      cover_ref: "12345",
      pages: 412,
      description: "Arrakis.",
      editions: [
        {
          label: "Hardcover",
          isbn13: "9780441172719",
          ol_edition_id: "OL123M",
          pages: 412,
          toc_source: "ol",
          chapters: [{ title: "Provider Ch 1" }],
        },
      ],
      warnings: [],
    };
    mocks.fetchProviderPrefill.mockResolvedValue(prefill);

    mocks.runBulkQueue
      .mockImplementationOnce(async ({ itemIds, context }) => {
        context.updateItem(itemIds[0]!, {
          status: "error",
          failureStage: "pdf",
          createdBookId: "b1",
          createdEditionId: "e1",
          error: "Network dropped",
        });
        return { mutatedShelf: true, aborted: false };
      })
      .mockImplementationOnce(async ({ itemIds, context }) => {
        context.updateItem(itemIds[0]!, { status: "imported", error: null, failureStage: null });
        return { mutatedShelf: true, aborted: false };
      });

    const onImported = vi.fn();
    render(
      <ToastProvider>
        <BulkPdfImportDialog
          open
          spaceId={spaceId}
          spaceName="Library"
          currentUserId="u1"
          canAddBooks
          onClose={() => {}}
          onImported={onImported}
        />
      </ToastProvider>,
    );

    expect(screen.getByText(/never the PDF file/i)).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Choose PDF files"), {
      target: { files: [fileA, fileB] },
    });

    expect(await screen.findByText(/password-protected/i)).toBeInTheDocument();
    expect(screen.getByText(/Needs author/i)).toBeInTheDocument();

    const importBtn = screen.getByRole("button", { name: /^Import 1 PDF$/i });
    expect(importBtn).toBeDisabled();

    // Expand dune.pdf and perform an explicit ISBN lookup.
    fireEvent.click(screen.getByRole("button", { name: /Review details for dune\.pdf/i }));
    fireEvent.click(screen.getByRole("button", { name: /Lookup ISBN/i }));

    await waitFor(() => {
      expect(mocks.searchProviderMetadata).toHaveBeenCalledWith(
        spaceId,
        expect.objectContaining({ isbn13: "9780441172719", mode: "isbn" }),
        expect.any(AbortSignal),
      );
    });
    // Ensure PDF File object was never passed to provider lookup helper.
    expect(mocks.searchProviderMetadata.mock.calls[0]![1]).not.toHaveProperty("file");

    fireEvent.click(await screen.findByRole("button", { name: /Apply/i }));
    expect(await screen.findByText(/Applied metadata from Open Library/i)).toBeInTheDocument();

    // Keeps PDF page-1 cover selected by default instead of overwriting with provider cover.
    expect(screen.getByRole("button", { name: "PDF page 1" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "Open Library cover" })).toHaveAttribute("aria-pressed", "false");

    // Attest and run import -> first run fails at PDF stage.
    fireEvent.click(screen.getByRole("checkbox", { name: /legal right/i }));
    expect(importBtn).toBeEnabled();
    fireEvent.click(importBtn);

    expect(await screen.findByText(/Book saved · PDF failed/i)).toBeInTheDocument();
    expect(onImported).toHaveBeenCalledTimes(1);

    // Retry only the failed item -> succeeds!
    fireEvent.click(screen.getByRole("button", { name: /^Retry$/i }));
    expect(await screen.findByText("Imported")).toBeInTheDocument();
    expect(onImported).toHaveBeenCalledTimes(2);
  });

  it("preserves single-book AddBookDialog and only shows bulk link when wired", () => {
    const onOpenBulk = vi.fn();
    const { rerender } = render(
      <AddBookDialog open currentUserId="u1" spaceId={spaceId} onClose={() => {}} />,
    );
    expect(screen.queryByRole("button", { name: /Bulk import PDFs/i })).not.toBeInTheDocument();

    rerender(
      <AddBookDialog
        open
        currentUserId="u1"
        spaceId={spaceId}
        onClose={() => {}}
        onOpenBulkPdfImport={onOpenBulk}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /Bulk import PDFs/i }));
    expect(onOpenBulk).toHaveBeenCalledTimes(1);
  });
});
