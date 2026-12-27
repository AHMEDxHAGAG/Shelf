import "../../../tests/setup-jest-dom";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { EditionPDF } from "./api";

const panelApiMocks = vi.hoisted(() => ({
  getEditionPdf: vi.fn(),
  inspectPdfPageCount: vi.fn(),
  uploadEditionPdf: vi.fn(),
  deleteEditionPdf: vi.fn(),
}));

vi.mock("./api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./api")>();
  return {
    ...actual,
    getEditionPdf: panelApiMocks.getEditionPdf,
    inspectPdfPageCount: panelApiMocks.inspectPdfPageCount,
    uploadEditionPdf: panelApiMocks.uploadEditionPdf,
    deleteEditionPdf: panelApiMocks.deleteEditionPdf,
  };
});

import { PrivatePdfPanel } from "./PrivatePdfPanel";

const samplePdf: EditionPDF = {
  id: "11111111-1111-1111-1111-111111111111",
  edition_id: "e1",
  original_filename: "book.pdf",
  byte_size: 2048,
  page_count: 42,
  printed_page_offset: 0,
  sha256: "b".repeat(64),
  uploaded_by: "u1",
  created_at: "2026-12-24T00:00:00Z",
  max_chunk_bytes: 2 * 1024 * 1024,
};

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("PrivatePdfPanel", () => {
  it("lets a read-only member retry failed metadata without offering an upload", async () => {
    panelApiMocks.getEditionPdf.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(samplePdf);
    render(<PrivatePdfPanel spaceId="s1" bookId="b1" editionId="e2" bookTitle="Dune"
      currentUserId="late-reader" canUpload={false} canManageAnyPdf={false} />);
    fireEvent.click(await screen.findByRole("button", { name: "Retry PDF" }));
    expect(await screen.findByRole("button", { name: "Read PDF" })).toBeInTheDocument();
    expect(screen.queryByText("Replace")).toBeNull();
  });

  it("requires explicit legal attestation before enabling upload and aborts stale inspection on edition switch", async () => {
    panelApiMocks.getEditionPdf.mockResolvedValue(null);

    let resolveInspect: ((pages: number | null) => void) | null = null;
    let capturedSignal: AbortSignal | undefined;
    panelApiMocks.inspectPdfPageCount.mockImplementation((_file: File, signal?: AbortSignal) => {
      capturedSignal = signal;
      return new Promise<number | null>((resolve) => {
        resolveInspect = resolve;
      });
    });

    const { rerender } = render(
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

    const attachBtn = await screen.findByRole("button", { name: /attach pdf/i });
    fireEvent.click(attachBtn);

    const fileInput = screen.getByLabelText(/choose pdf file/i);
    const file = new File(["%PDF-1.7 test"], "dune.pdf", { type: "application/pdf" });
    fireEvent.change(fileInput, { target: { files: [file] } });

    const submitBtn = screen.getByRole("button", { name: /upload private pdf/i });
    expect(submitBtn).toBeDisabled();

    fireEvent.click(screen.getByRole("checkbox"));
    expect(submitBtn).not.toBeDisabled();

    // Switch edition while inspection is still pending -> must abort stale inspection and reset form.
    panelApiMocks.getEditionPdf.mockResolvedValueOnce(samplePdf);
    rerender(
      <PrivatePdfPanel
        spaceId="s1"
        bookId="b1"
        editionId="e2"
        bookTitle="Dune"
        currentUserId="u1"
        canUpload
        canManageAnyPdf
      />,
    );

    expect(capturedSignal?.aborted).toBe(true);
    await act(async () => {
      resolveInspect?.(999);
    });

    await waitFor(() => {
      expect(screen.getByText("book.pdf")).toBeInTheDocument();
      expect(screen.getByText(/42 pp/i)).toBeInTheDocument();
    });
  });
});
