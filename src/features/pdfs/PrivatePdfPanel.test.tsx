import "../../../tests/setup-jest-dom";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { EditionPDF } from "./api";

const panelApiMocks = vi.hoisted(() => ({
  getEditionPdf: vi.fn(),
  savePdfPosition: vi.fn(),
  inspectPdfPageCount: vi.fn(),
  uploadEditionPdf: vi.fn(),
  deleteEditionPdf: vi.fn(),
  compressPdfFile: vi.fn(),
}));

vi.mock("./pdfCompress", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./pdfCompress")>();
  return {
    ...actual,
    compressPdfFile: panelApiMocks.compressPdfFile,
  };
});

vi.mock("./api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./api")>();
  return {
    ...actual,
    savePdfPosition: panelApiMocks.savePdfPosition,
    getEditionPdf: panelApiMocks.getEditionPdf,
    inspectPdfPageCount: panelApiMocks.inspectPdfPageCount,
    uploadEditionPdf: panelApiMocks.uploadEditionPdf,
    deleteEditionPdf: panelApiMocks.deleteEditionPdf,
  };
});

import { MAX_PDF_BYTES } from "./api";
import { ReaderDeskContext, type ReaderDesk } from "../library/deskTransition";
import { PrivatePdfPanel } from "./PrivatePdfPanel";
import { pdfUploadManager } from "./uploadManager";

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

vi.mock("./PrivatePdfReaderModal", () => ({
  default: ({ bookTitle, initialPage, lastPdfPage, onSavePosition, onClose }: {
    bookTitle: string; initialPage: number; lastPdfPage?: number; onSavePosition: (page: number) => Promise<void>; onClose: () => void;
  }) => <div role="dialog">{bookTitle} at {lastPdfPage ?? initialPage}
    <button onClick={async () => { await onSavePosition(1); onClose(); }}>Close at first page</button>
  </div>,
}));

describe("PrivatePdfPanel", () => {
  it("shows named peers and resumes my exact page even when I move backwards", async () => {
    const desk = { members: { peer: { profile: { display_name: "Mira" } } } } as unknown as ReaderDesk;
    panelApiMocks.getEditionPdf.mockResolvedValueOnce({ ...samplePdf, positions: [
      { user_id: "peer", page: 18 }, { user_id: "u1", page: 6 },
    ] });
    render(<ReaderDeskContext.Provider value={desk}>
      <PrivatePdfPanel spaceId="s1" bookId="b1" editionId="e1" bookTitle="Dune"
        initialPage={15} currentUserId="u1" canUpload={false} canManageAnyPdf={false} />
    </ReaderDeskContext.Provider>);
    expect(await screen.findByText("Mira")).toBeVisible();
    expect(screen.getByText("Page 18")).toBeVisible();
    fireEvent.click(screen.getByText("Continue reading · p. 6"));
    expect(await screen.findByRole("dialog")).toHaveTextContent("Dune at 6");
    fireEvent.click(screen.getByText("Close at first page"));
    fireEvent.click(await screen.findByText("Continue reading · p. 1"));
    expect(panelApiMocks.savePdfPosition).toHaveBeenCalledWith("s1", "b1", "e1", samplePdf.id, 1);
    expect(await screen.findByRole("dialog")).toHaveTextContent("Dune at 1");
    expect(screen.getByText("Page 18")).toBeInTheDocument();
  });

  it("opens a switched PDF at its saved page and stays at book details if no PDF exists", async () => {
    const desk = { opening: true, finishSwitch: vi.fn() } as unknown as ReaderDesk;
    const switched = (id: string) => <ReaderDeskContext.Provider value={desk}>
      <PrivatePdfPanel key={id} spaceId="s1" bookId={id} editionId="e1" bookTitle={id}
        initialPage={15} currentUserId="u1" canUpload={false} canManageAnyPdf={false} />
    </ReaderDeskContext.Provider>;
    panelApiMocks.getEditionPdf.mockResolvedValueOnce(samplePdf).mockResolvedValueOnce(null);
    const view = render(switched("Dune"));
    expect(await screen.findByRole("dialog")).toHaveTextContent("Dune at 15");
    view.rerender(switched("Foundation"));
    await waitFor(() => expect(desk.finishSwitch).toHaveBeenCalledOnce());
    expect(screen.queryByRole("dialog")).toBeNull();
  });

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

  it("uploads the locally compressed PDF when compression is enabled and respects the 50 MiB limit", async () => {
    panelApiMocks.getEditionPdf.mockResolvedValue(null);
    panelApiMocks.inspectPdfPageCount.mockResolvedValue(12);
    const oversized = new File(["%PDF-1.7 big"], "atlas.pdf", { type: "application/pdf" });
    Object.defineProperty(oversized, "size", { value: MAX_PDF_BYTES + 8 * 1024 * 1024 });
    const compressed = new File(["%PDF-1.7 small"], "atlas.pdf", { type: "application/pdf" });
    Object.defineProperty(compressed, "size", { value: 20 * 1024 * 1024 });

    panelApiMocks.compressPdfFile.mockResolvedValueOnce({
      file: compressed,
      originalBytes: oversized.size,
      finalBytes: compressed.size,
      savedBytes: oversized.size - compressed.size,
      savedPercent: 66,
      preset: "balanced",
      imagesOptimized: 6,
      imagesSkipped: 0,
      streamsCompressed: 1,
      usedOriginal: false,
      message: "Compressed locally: 58.0 MiB → 20.0 MiB (−66%).",
      exceedsLimit: false,
    });

    const startSpy = vi.spyOn(pdfUploadManager, "startUpload").mockResolvedValue(null);
    try {
      render(
        <PrivatePdfPanel
          spaceId="s1"
          bookId="b1"
          editionId="e1"
          bookTitle="Atlas"
          currentUserId="u1"
          canUpload
          canManageAnyPdf
        />,
      );

      fireEvent.click(await screen.findByRole("button", { name: /attach pdf/i }));
      fireEvent.change(screen.getByLabelText(/choose pdf file/i), { target: { files: [oversized] } });
      fireEvent.click(screen.getByRole("checkbox"));

      const submitBtn = screen.getByRole("button", { name: /upload private pdf/i });
      expect(submitBtn).toBeDisabled();
      expect(screen.getByRole("alert")).toHaveTextContent(/50 MiB/i);

      fireEvent.click(screen.getByRole("switch", { name: /compress pdf locally/i }));
      await waitFor(() => expect(submitBtn).not.toBeDisabled());
      expect(screen.getByText(/58\.0 MiB → 20\.0 MiB/)).toBeInTheDocument();

      fireEvent.click(submitBtn);
      await waitFor(() => {
        expect(startSpy).toHaveBeenCalledWith(
          expect.objectContaining({
            file: compressed,
            legalAttestation: true,
            pageCount: 12,
          }),
        );
      });
    } finally {
      startSpy.mockRestore();
    }
  });
});
