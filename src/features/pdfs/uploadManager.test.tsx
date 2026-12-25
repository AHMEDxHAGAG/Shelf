import "../../../tests/setup-jest-dom";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { EditionPDF } from "./api";

const mocks = vi.hoisted(() => ({
  getEditionPdf: vi.fn(),
  inspectPdfPageCount: vi.fn(),
  uploadEditionPdf: vi.fn(),
  deleteEditionPdf: vi.fn(),
}));

vi.mock("./api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./api")>();
  return {
    ...actual,
    getEditionPdf: mocks.getEditionPdf,
    inspectPdfPageCount: mocks.inspectPdfPageCount,
    uploadEditionPdf: mocks.uploadEditionPdf,
    deleteEditionPdf: mocks.deleteEditionPdf,
  };
});

import { PdfUploadTray } from "./PdfUploadTray";
import { PrivatePdfPanel } from "./PrivatePdfPanel";
import { pdfUploadKey, pdfUploadManager } from "./uploadManager";

const uploadedPdf: EditionPDF = {
  id: "11111111-1111-1111-1111-111111111111",
  edition_id: "e1",
  original_filename: "dune.pdf",
  byte_size: 4096,
  page_count: 100,
  printed_page_offset: 0,
  sha256: "a".repeat(64),
  uploaded_by: "u1",
  created_at: "2026-12-25T00:00:00Z",
  max_chunk_bytes: 2 * 1024 * 1024,
};

afterEach(() => {
  pdfUploadManager.abortAll();
  cleanup();
  vi.clearAllMocks();
});

describe("persistent PDF upload manager", () => {
  it("keeps an in-flight PDF upload running when PrivatePdfPanel unmounts and reflects completion on return", async () => {
    mocks.getEditionPdf.mockResolvedValue(null);
    mocks.inspectPdfPageCount.mockResolvedValue(100);

    let resolveUpload: ((pdf: EditionPDF) => void) | null = null;
    let uploadSignal: AbortSignal | undefined;
    mocks.uploadEditionPdf.mockImplementation((params: { signal?: AbortSignal }) => {
      uploadSignal = params.signal;
      return new Promise<EditionPDF>((resolve) => {
        resolveUpload = resolve;
      });
    });

    const onOpenBook = vi.fn();
    render(<PdfUploadTray currentUserId="u1" onOpenBook={onOpenBook} />);

    const { unmount } = render(
      <PrivatePdfPanel
        spaceId="s1"
        bookId="b1"
        editionId="e1"
        bookTitle="Dune"
        currentUserId="u1"
        canUpload
        canManageAnyPdf
      />,
    );

    fireEvent.click(await screen.findByRole("button", { name: /attach pdf/i }));
    const file = new File(["%PDF-1.7 dune"], "dune.pdf", { type: "application/pdf" });
    fireEvent.change(screen.getByLabelText(/choose pdf file/i), { target: { files: [file] } });
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(screen.getByRole("button", { name: /upload private pdf/i }));

    // Tray shows active upload and panel is busy.
    await screen.findByText("Uploading dune.pdf");
    expect(uploadSignal?.aborted).toBe(false);

    // Simulate navigating to another page / closing the book dialog.
    unmount();

    // Upload must NOT be aborted on unmount and tray remains visible.
    expect(uploadSignal?.aborted).toBe(false);
    expect(screen.getByText("Uploading dune.pdf")).toBeInTheDocument();

    // Navigate back while still uploading -> panel reflects active background upload.
    const remounted = render(
      <PrivatePdfPanel
        spaceId="s1"
        bookId="b1"
        editionId="e1"
        bookTitle="Dune"
        currentUserId="u1"
        canUpload
        canManageAnyPdf
      />,
    );
    await screen.findByText(/Uploading dune\.pdf in the background/i);

    // Complete upload -> tray and remounted panel update immediately.
    await act(async () => {
      resolveUpload?.(uploadedPdf);
    });
    await waitFor(() => {
      expect(screen.getByText("Uploaded dune.pdf")).toBeInTheDocument();
      expect(screen.getByText("dune.pdf")).toBeInTheDocument();
      expect(screen.getByText(/100 pp/i)).toBeInTheDocument();
    });

    remounted.unmount();
  });

  it("aborts active upload on explicit Cancel and on session teardown (abortAll)", async () => {
    let signal1: AbortSignal | undefined;
    mocks.uploadEditionPdf.mockImplementation((params: { signal?: AbortSignal }) => {
      signal1 = params.signal;
      return new Promise<EditionPDF>(() => {});
    });

    const file = new File(["%PDF-1.7 test"], "book.pdf", { type: "application/pdf" });
    void pdfUploadManager.startUpload({
      userId: "u1",
      spaceId: "s1",
      bookId: "b1",
      editionId: "e1",
      bookTitle: "Book One",
      file,
      legalAttestation: true,
      pageCount: 10,
    });
    expect(pdfUploadManager.hasActiveUploads()).toBe(true);
    pdfUploadManager.cancelUpload(pdfUploadKey("s1", "b1", "e1"));
    expect(signal1?.aborted).toBe(true);
    expect(pdfUploadManager.hasActiveUploads()).toBe(false);

    let signal2: AbortSignal | undefined;
    mocks.uploadEditionPdf.mockImplementation((params: { signal?: AbortSignal }) => {
      signal2 = params.signal;
      return new Promise<EditionPDF>(() => {});
    });
    void pdfUploadManager.startUpload({
      userId: "u1",
      spaceId: "s1",
      bookId: "b2",
      editionId: "e2",
      bookTitle: "Book Two",
      file,
      legalAttestation: true,
      pageCount: 20,
    });
    pdfUploadManager.abortAll();
    expect(signal2?.aborted).toBe(true);
    expect(pdfUploadManager.getSnapshot()).toHaveLength(0);
  });
});
