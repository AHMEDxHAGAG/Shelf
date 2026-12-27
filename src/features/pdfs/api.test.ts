import { describe, expect, it, vi } from "vitest";
import { MAX_PDF_BYTES, inspectPdfPageCount, validatePdfFile } from "./api";

const pdfInspectMocks = vi.hoisted(() => ({
  destroy: vi.fn(async () => {}),
}));

vi.mock("pdfjs-dist/legacy/build/pdf.worker.min.mjs?url", () => ({
  default: "/pdf.worker.min.mjs",
}));

vi.mock("pdfjs-dist/legacy/build/pdf.mjs", () => ({
  GlobalWorkerOptions: { workerSrc: "" },
  getDocument: vi.fn(() => ({
    promise: Promise.reject(new Error("corrupt pdf")),
    destroy: pdfInspectMocks.destroy,
  })),
}));

function makePdfFile(name: string, content: string): File {
  return new File([content], name, { type: "application/pdf" });
}

describe("validatePdfFile", () => {
  it("accepts a valid PDF and computes lowercase SHA-256 hex", async () => {
    const file = makePdfFile("manual.pdf", "%PDF-1.7\nhello");
    const result = await validatePdfFile(file);
    expect(result.originalFilename).toBe("manual.pdf");
    expect(result.byteSize).toBe(14);
    expect(result.sha256).toMatch(/^[0-9a-f]{64}$/);
  });

  it("rejects non-pdf extensions and path separators", async () => {
    await expect(validatePdfFile(makePdfFile("notes.txt", "%PDF-1.7"))).rejects.toThrow(/\.pdf/i);
    await expect(validatePdfFile(makePdfFile("../bad.pdf", "%PDF-1.7"))).rejects.toThrow(/\.pdf/i);
  });

  it("rejects files missing the %PDF- magic prefix", async () => {
    await expect(validatePdfFile(makePdfFile("fake.pdf", "<html>not pdf</html>"))).rejects.toThrow(/%PDF-/);
  });

  it("rejects files larger than 50 MiB", async () => {
    const huge = makePdfFile("huge.pdf", "%PDF-1.7");
    Object.defineProperty(huge, "size", { value: MAX_PDF_BYTES + 1 });
    await expect(validatePdfFile(huge)).rejects.toThrow(/50 MiB/);
  });
});

describe("inspectPdfPageCount", () => {
  it("destroys the PDF.js loading task in finally when parsing fails", async () => {
    pdfInspectMocks.destroy.mockClear();
    const pages = await inspectPdfPageCount(makePdfFile("corrupt.pdf", "%PDF-1.7 corrupt"));
    expect(pages).toBeNull();
    expect(pdfInspectMocks.destroy).toHaveBeenCalledTimes(1);
  });
});
