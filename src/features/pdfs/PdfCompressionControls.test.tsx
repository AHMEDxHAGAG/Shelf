import "../../../tests/setup-jest-dom";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MAX_PDF_BYTES } from "./api";
import type { PdfCompressionOptions, PdfCompressionResult } from "./pdfCompress";

const compressMock = vi.hoisted(() => ({
  compressPdfFile: vi.fn(),
}));

vi.mock("./pdfCompress", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./pdfCompress")>();
  return {
    ...actual,
    compressPdfFile: compressMock.compressPdfFile,
  };
});

import { PdfCompressionControls } from "./PdfCompressionControls";

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function makeSizedFile(name: string, size: number): File {
  const file = new File(["%PDF-1.7"], name, { type: "application/pdf" });
  Object.defineProperty(file, "size", { value: size });
  return file;
}

describe("PdfCompressionControls", () => {
  it("keeps compression optional and off by default while showing file size", () => {
    const file = makeSizedFile("book.pdf", 4 * 1024 * 1024);
    render(
      <PdfCompressionControls
        file={file}
        onEffectiveFileChange={vi.fn()}
        onBusyChange={vi.fn()}
      />,
    );

    const toggle = screen.getByRole("switch", { name: /compress pdf locally/i });
    expect(toggle).toHaveAttribute("aria-checked", "false");
    expect(screen.getByText("4.0 MiB")).toBeInTheDocument();
    expect(compressMock.compressPdfFile).not.toHaveBeenCalled();
  });

  it("compresses on toggle, supports presets, shows before/after sizes, and updates effective file", async () => {
    const original = makeSizedFile("scan.pdf", 12 * 1024 * 1024);
    const smaller = makeSizedFile("scan.pdf", 4 * 1024 * 1024);
    const compact = makeSizedFile("scan.pdf", 2 * 1024 * 1024);

    compressMock.compressPdfFile.mockImplementation(
      async (_file: File, options?: PdfCompressionOptions): Promise<PdfCompressionResult> => {
        const out = options?.preset === "compact" ? compact : smaller;
        const saved = original.size - out.size;
        return {
          file: out,
          originalBytes: original.size,
          finalBytes: out.size,
          savedBytes: saved,
          savedPercent: Math.round((saved / original.size) * 100),
          preset: options?.preset ?? "balanced",
          imagesOptimized: 5,
          imagesSkipped: 0,
          streamsCompressed: 2,
          usedOriginal: false,
          message: `Compressed locally: ${out === compact ? "12.0 MiB → 2.0 MiB (−83%)" : "12.0 MiB → 4.0 MiB (−67%)"}.`,
          exceedsLimit: false,
        };
      },
    );

    const onEffectiveFileChange = vi.fn();
    const onBusyChange = vi.fn();
    render(
      <PdfCompressionControls
        file={original}
        onEffectiveFileChange={onEffectiveFileChange}
        onBusyChange={onBusyChange}
      />,
    );

    fireEvent.click(screen.getByRole("switch", { name: /compress pdf locally/i }));
    await waitFor(() => {
      expect(onEffectiveFileChange).toHaveBeenCalledWith(smaller);
    });
    expect(screen.getByText(/12\.0 MiB → 4\.0 MiB \(−67%\)/)).toBeInTheDocument();
    expect(compressMock.compressPdfFile).toHaveBeenCalledWith(
      original,
      expect.objectContaining({ preset: "balanced" }),
    );

    fireEvent.click(screen.getByRole("button", { name: "Smaller" }));
    await waitFor(() => {
      expect(onEffectiveFileChange).toHaveBeenCalledWith(compact);
    });
    expect(screen.getByText(/12\.0 MiB → 2\.0 MiB \(−83%\)/)).toBeInTheDocument();
    expect(onBusyChange).toHaveBeenLastCalledWith(false);
  });

  it("allows cancelling in-flight compression and falls back to the original file", async () => {
    const original = makeSizedFile("long.pdf", 10 * 1024 * 1024);
    let capturedSignal: AbortSignal | undefined;
    let resolveCompress: ((res: PdfCompressionResult) => void) | undefined;

    compressMock.compressPdfFile.mockImplementation(
      (_file: File, options?: PdfCompressionOptions) => {
        capturedSignal = options?.signal;
        return new Promise<PdfCompressionResult>((resolve) => {
          resolveCompress = resolve;
        });
      },
    );

    const onEffectiveFileChange = vi.fn();
    const onBusyChange = vi.fn();
    render(
      <PdfCompressionControls
        file={original}
        onEffectiveFileChange={onEffectiveFileChange}
        onBusyChange={onBusyChange}
      />,
    );

    fireEvent.click(screen.getByRole("switch", { name: /compress pdf locally/i }));
    expect(onBusyChange).toHaveBeenCalledWith(true);

    const cancelBtn = await screen.findByRole("button", { name: /cancel compression/i });
    fireEvent.click(cancelBtn);

    expect(capturedSignal?.aborted).toBe(true);
    expect(onBusyChange).toHaveBeenLastCalledWith(false);
    expect(onEffectiveFileChange).toHaveBeenLastCalledWith(original);
    expect(screen.getByText(/compression cancelled/i)).toBeInTheDocument();

    // Late resolution must be ignored.
    await act(async () => {
      resolveCompress?.({
        file: makeSizedFile("long.pdf", 1024),
        originalBytes: original.size,
        finalBytes: 1024,
        savedBytes: original.size - 1024,
        savedPercent: 99,
        preset: "balanced",
        imagesOptimized: 1,
        imagesSkipped: 0,
        streamsCompressed: 0,
        usedOriginal: false,
        message: "late",
        exceedsLimit: false,
      });
    });
    expect(onEffectiveFileChange).toHaveBeenLastCalledWith(original);
  });

  it("warns when over 50 MiB and clears the alert after compressing under the limit", async () => {
    const oversized = makeSizedFile("atlas.pdf", MAX_PDF_BYTES + 10 * 1024 * 1024);
    const fits = makeSizedFile("atlas.pdf", 30 * 1024 * 1024);

    compressMock.compressPdfFile.mockResolvedValueOnce({
      file: fits,
      originalBytes: oversized.size,
      finalBytes: fits.size,
      savedBytes: oversized.size - fits.size,
      savedPercent: 50,
      preset: "balanced",
      imagesOptimized: 10,
      imagesSkipped: 0,
      streamsCompressed: 1,
      usedOriginal: false,
      message: "Compressed locally: 60.0 MiB → 30.0 MiB (−50%).",
      exceedsLimit: false,
    });

    render(
      <PdfCompressionControls
        file={oversized}
        onEffectiveFileChange={vi.fn()}
        onBusyChange={vi.fn()}
      />,
    );

    expect(screen.getByRole("alert")).toHaveTextContent(/50 MiB/i);
    fireEvent.click(screen.getByRole("switch", { name: /compress pdf locally/i }));

    await waitFor(() => {
      expect(screen.queryByRole("alert")).toBeNull();
    });
    expect(screen.getByText(/60\.0 MiB → 30\.0 MiB/)).toBeInTheDocument();
  });

  it("displays safe fallback notice when compression keeps the original file", async () => {
    const original = makeSizedFile("already-small.pdf", 2 * 1024 * 1024);
    compressMock.compressPdfFile.mockResolvedValueOnce({
      file: original,
      originalBytes: original.size,
      finalBytes: original.size,
      savedBytes: 0,
      savedPercent: 0,
      preset: "balanced",
      imagesOptimized: 0,
      imagesSkipped: 0,
      streamsCompressed: 0,
      usedOriginal: true,
      fallbackReason: "not_smaller",
      message: "Already compact — keeping original (2.0 MiB).",
      exceedsLimit: false,
    });

    const onEffectiveFileChange = vi.fn();
    render(
      <PdfCompressionControls
        file={original}
        onEffectiveFileChange={onEffectiveFileChange}
      />,
    );

    fireEvent.click(screen.getByRole("switch", { name: /compress pdf locally/i }));
    expect(await screen.findByText(/already compact/i)).toBeInTheDocument();
    expect(onEffectiveFileChange).toHaveBeenCalledWith(original);
  });
});
