import { expect, it, vi } from "vitest";
import { inspectPdfLocalSummary, inspectPdfPageCount, MAX_PDF_BYTES } from "@/features/pdfs/api";

const getDocument = vi.hoisted(() => vi.fn());
vi.mock("@/features/pdfs/pdfRuntime", () => ({ pdfjsLib: { getDocument } }));

it("reuses the page count after preview and skips outlines for count-only uploads", async () => {
  const getOutline = vi.fn(async () => [null, { title: 12 }, { title: "One", dest: [0] }]);
  const destroy = vi.fn(async () => {});
  getDocument.mockReturnValue({ promise: Promise.resolve({ numPages: 7, getOutline }), destroy });
  const file = new File(["%PDF-"], "book.pdf");
  const preview = await inspectPdfLocalSummary(file);
  expect(preview?.outline).toEqual([expect.objectContaining({ title: "One", endPage: 7 })]);
  expect(await inspectPdfPageCount(file)).toBe(7);
  expect(getDocument).toHaveBeenCalledTimes(1);
  expect(destroy).toHaveBeenCalledTimes(1);
  expect(await inspectPdfPageCount(new File(["%PDF-"], "other.pdf"))).toBe(7);
  expect(getOutline).toHaveBeenCalledTimes(1);
  expect(destroy).toHaveBeenCalledTimes(2);
});

it("rejects oversized files before loading their bytes", async () => {
  const file = new File([], "large.pdf");
  Object.defineProperty(file, "size", { value: MAX_PDF_BYTES + 1 });
  const read = vi.spyOn(file, "arrayBuffer");
  expect(await inspectPdfLocalSummary(file)).toBeNull();
  expect(read).not.toHaveBeenCalled();
});
