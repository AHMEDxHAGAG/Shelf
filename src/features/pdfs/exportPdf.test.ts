import { describe, expect, it, vi } from "vitest";
import { PDFDocument, degrees } from "pdf-lib";
import {
  buildAnnotatedPdfBytes,
  downloadPrivatePdfBytes,
  mapNormalizedToPdfPoint,
} from "./exportPdf";
import type { EditionPDF } from "./api";

vi.mock("@/api/client", () => ({
  fetchPrivatePdfRange: vi.fn(),
}));

import { fetchPrivatePdfRange } from "@/api/client";

describe("mapNormalizedToPdfPoint", () => {
  const box = { x: 36, y: 72, width: 400, height: 600 };

  it("maps 0-degree rotation with non-zero CropBox origin", () => {
    expect(mapNormalizedToPdfPoint(0, 0, box, 0)).toEqual({ x: 36, y: 672 });
    expect(mapNormalizedToPdfPoint(1, 0, box, 0)).toEqual({ x: 436, y: 672 });
    expect(mapNormalizedToPdfPoint(0, 1, box, 0)).toEqual({ x: 36, y: 72 });
    expect(mapNormalizedToPdfPoint(0.5, 0.25, box, 0)).toEqual({ x: 236, y: 522 });
  });

  it("maps 90-degree clockwise rotation accurately", () => {
    expect(mapNormalizedToPdfPoint(0, 0, box, 90)).toEqual({ x: 36, y: 72 });
    expect(mapNormalizedToPdfPoint(1, 0, box, 90)).toEqual({ x: 36, y: 672 });
    expect(mapNormalizedToPdfPoint(0, 1, box, 90)).toEqual({ x: 436, y: 72 });
    expect(mapNormalizedToPdfPoint(1, 1, box, 90)).toEqual({ x: 436, y: 672 });
  });

  it("maps 180-degree rotation accurately", () => {
    expect(mapNormalizedToPdfPoint(0, 0, box, 180)).toEqual({ x: 436, y: 72 });
    expect(mapNormalizedToPdfPoint(1, 1, box, 180)).toEqual({ x: 36, y: 672 });
  });

  it("maps 270-degree clockwise rotation accurately", () => {
    expect(mapNormalizedToPdfPoint(0, 0, box, 270)).toEqual({ x: 436, y: 672 });
    expect(mapNormalizedToPdfPoint(1, 0, box, 270)).toEqual({ x: 436, y: 72 });
    expect(mapNormalizedToPdfPoint(0, 1, box, 270)).toEqual({ x: 36, y: 672 });
    expect(mapNormalizedToPdfPoint(1, 1, box, 270)).toEqual({ x: 36, y: 72 });
  });
});

describe("buildAnnotatedPdfBytes (pdf-lib)", () => {
  it("exports a valid annotated PDF preserving CropBox and rotation", async () => {
    const src = await PDFDocument.create();
    const p1 = src.addPage([612, 792]);
    p1.setCropBox(36, 36, 540, 720);
    const p2 = src.addPage([612, 792]);
    p2.setRotation(degrees(90));
    const srcBytes = await src.save();

    const outBytes = await buildAnnotatedPdfBytes(srcBytes, {
      "1": [
        {
          id: "s1",
          tool: "highlighter",
          color: "#fde047",
          width: 0.025,
          opacity: 0.35,
          points: [
            [0.1, 0.2],
            [0.7, 0.2],
          ],
        },
      ],
      "2": [
        {
          id: "s2",
          tool: "pen",
          color: "#1d4ed8",
          width: 0.004,
          opacity: 0.95,
          points: [
            [0.2, 0.3],
            [0.4, 0.5],
            [0.6, 0.4],
          ],
        },
      ],
    });

    const reloaded = await PDFDocument.load(outBytes);
    expect(reloaded.getPageCount()).toBe(2);
    expect(reloaded.getPages()[0]!.getCropBox()).toEqual({ x: 36, y: 36, width: 540, height: 720 });
    expect(reloaded.getPages()[1]!.getRotation().angle).toBe(90);
    expect(outBytes.byteLength).toBeGreaterThan(srcBytes.byteLength);
  });
});

describe("downloadPrivatePdfBytes", () => {
  it("streams bounded authenticated chunks pinned to pdf.id and honors abort", async () => {
    const payload = new Uint8Array(100_000);
    for (let i = 0; i < payload.length; i += 1) payload[i] = i % 251;

    vi.mocked(fetchPrivatePdfRange).mockImplementation(async ({ start, end }) => {
      const clampedEnd = Math.min(end, start + 65535);
      return {
        start,
        end: clampedEnd,
        totalSize: payload.byteLength,
        data: payload.slice(start, clampedEnd + 1),
      };
    });

    const pdf: EditionPDF = {
      id: "11111111-1111-1111-1111-111111111111",
      edition_id: "22222222-2222-2222-2222-222222222222",
      original_filename: "book.pdf",
      byte_size: payload.byteLength,
      page_count: 2,
      printed_page_offset: 0,
      sha256: "a".repeat(64),
      uploaded_by: "user-1",
      created_at: "2026-12-24T00:00:00Z",
      max_chunk_bytes: 65536,
    };

    const controller = new AbortController();
    const bytes = await downloadPrivatePdfBytes({
      spaceId: "space-1",
      bookId: "book-1",
      editionId: "ed-1",
      pdf,
      signal: controller.signal,
    });
    expect(bytes.byteLength).toBe(payload.byteLength);
    expect(bytes[0]).toBe(payload[0]);
    expect(bytes[99_999]).toBe(payload[99_999]);
    expect(vi.mocked(fetchPrivatePdfRange)).toHaveBeenCalledTimes(2);
    expect(vi.mocked(fetchPrivatePdfRange).mock.calls[0]?.[0].pdfId).toBe(pdf.id);

    const aborted = new AbortController();
    aborted.abort();
    await expect(
      downloadPrivatePdfBytes({
        spaceId: "space-1",
        bookId: "book-1",
        editionId: "ed-1",
        pdf,
        signal: aborted.signal,
      }),
    ).rejects.toThrow();
  });
});
