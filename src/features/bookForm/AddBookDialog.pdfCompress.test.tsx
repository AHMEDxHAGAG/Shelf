import "../../../tests/setup-jest-dom";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearAccessToken, confirmSession, setAccessToken } from "@/api/client";
import type { components } from "@/api/generated/schema";
import { MAX_PDF_BYTES } from "../pdfs/api";
import type { PdfCompressionResult } from "../pdfs/pdfCompress";
import { pdfUploadManager } from "../pdfs/uploadManager";

const mocks = vi.hoisted(() => ({
  compressPdfFile: vi.fn(),
  inspectPdfPageCount: vi.fn(),
}));

vi.mock("../pdfs/pdfCompress", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../pdfs/pdfCompress")>();
  return {
    ...actual,
    compressPdfFile: mocks.compressPdfFile,
  };
});

vi.mock("../pdfs/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../pdfs/api")>();
  return {
    ...actual,
    inspectPdfPageCount: mocks.inspectPdfPageCount,
  };
});

import { AddBookDialog } from "./AddBookDialog";

type Book = components["schemas"]["Book"];

const validToken = `hdr.${btoa(JSON.stringify({ sub: "u1", exp: Math.floor(Date.now() / 1000) + 600 })).replace(/=+$/, "")}.sig`;

const createdBook: Book = {
  id: "b1",
  title: "Atlas",
  author: "Mercator",
  description: null,
  ol_work_id: null,
  cover: null,
  version: "1",
  readers: [],
  editions: [
    {
      id: "e1",
      label: "Default Edition",
      isbn13: null,
      ol_edition_id: null,
      pages: 120,
      toc_source: "manual",
      version: "1",
      total: 0,
    },
  ],
};

function makeSizedPdf(name: string, size: number): File {
  const file = new File(["%PDF-1.7 test"], name, { type: "application/pdf" });
  Object.defineProperty(file, "size", { value: size });
  Object.defineProperty(file, "slice", { value: () => ({ text: async () => "%PDF-" }) });
  return file;
}

beforeEach(() => {
  confirmSession("u1", setAccessToken(validToken, "u1"));
  mocks.inspectPdfPageCount.mockResolvedValue(120);
});

afterEach(() => {
  cleanup();
  clearAccessToken();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe("AddBookDialog local PDF compression", () => {
  it("allows compressing an oversized PDF below 50 MiB and uploads the compressed file", async () => {
    const oversized = makeSizedPdf("atlas.pdf", MAX_PDF_BYTES + 12 * 1024 * 1024);
    const compressed = makeSizedPdf("atlas.pdf", 28 * 1024 * 1024);

    mocks.compressPdfFile.mockResolvedValueOnce({
      file: compressed,
      originalBytes: oversized.size,
      finalBytes: compressed.size,
      savedBytes: oversized.size - compressed.size,
      savedPercent: 55,
      preset: "balanced",
      imagesOptimized: 8,
      imagesSkipped: 0,
      streamsCompressed: 2,
      usedOriginal: false,
      message: "Compressed locally: 62.0 MiB → 28.0 MiB (−55%). Text, links & outlines preserved.",
      exceedsLimit: false,
    } satisfies PdfCompressionResult);

    const uploadSpy = vi.spyOn(pdfUploadManager, "startUpload").mockResolvedValue(null);
    vi.stubGlobal("fetch", vi.fn(async () => Response.json(createdBook, { status: 201 })));

    try {
      render(<AddBookDialog open currentUserId="u1" spaceId="s1" onClose={() => {}} />);

      fireEvent.change(screen.getByLabelText(/^title/i), { target: { value: "Atlas" } });
      fireEvent.change(screen.getByLabelText(/^author/i), { target: { value: "Mercator" } });
      fireEvent.change(screen.getByLabelText("Attach PDF or EPUB"), { target: { files: [oversized] } });
      fireEvent.click(screen.getByLabelText(/legal right/i));

      // Over 50 MiB -> blocked until compressed or replaced.
      const addButton = screen.getByRole("button", { name: /^add book$/i });
      expect(addButton).toBeDisabled();
      expect(screen.getByRole("alert")).toHaveTextContent(/50 MiB/i);

      // Enable optional local compression.
      fireEvent.click(screen.getByRole("switch", { name: /compress pdf locally/i }));
      await waitFor(() => expect(addButton).not.toBeDisabled());
      expect(screen.getByText(/62\.0 MiB → 28\.0 MiB/)).toBeInTheDocument();

      fireEvent.click(addButton);
      await waitFor(() => {
        expect(uploadSpy).toHaveBeenCalledWith(
          expect.objectContaining({
            bookId: "b1",
            editionId: "e1",
            file: compressed,
            legalAttestation: true,
            pageCount: 120,
          }),
        );
      });
    } finally {
      uploadSpy.mockRestore();
    }
  });
});
