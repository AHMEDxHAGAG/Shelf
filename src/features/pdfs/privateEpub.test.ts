import { afterEach, describe, expect, it, vi } from "vitest";
import { strToU8, unzipSync, zipSync } from "fflate";
import { epubBytes } from "../../../tests/fixtures/epub-data";
import { openPrivateEpub, parsePrivateEpub } from "./privateEpub";
import { extractPdfOutline } from "./searchAndOutline";
import { uploadEditionPdf } from "./api";

const post = vi.hoisted(() => vi.fn());
vi.mock("@/api/client", () => ({ api: { POST: post } }));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  post.mockReset();
});

describe("private EPUB", () => {
  it("extracts metadata, nav fragments and NCX chapter boundaries", () => {
    const book = parsePrivateEpub(epubBytes());
    expect([book.title, book.author]).toEqual(["Garden", "Sam"]);
    expect(book.chapters).toEqual([
      { title: "Opening passage", start_page: 2, end_page: 2 },
      { title: "Closing passage", start_page: 3, end_page: 3 },
    ]);
    expect(
      parsePrivateEpub(epubBytes(undefined, true)).chapters.map((c) => c.title),
    ).toEqual(["First part", "Last part"]);
  });
  it("keeps chapter offsets stable across font, margins and direction", async () => {
    const bytes = epubBytes(
      '<p id="intro">' +
        "A morning in the garden. ".repeat(140) +
        '</p><p id="end">A quiet evening.</p>',
    );
    const signal = new AbortController().signal;
    const first = await openPrivateEpub(
      bytes,
      { margin: 48, size: 18, rtl: false, sans: false },
      signal,
    );
    const second = await openPrivateEpub(
      bytes,
      { margin: 74, size: 25, rtl: true, sans: true },
      signal,
    );
    expect(first.doc.numPages).toBeGreaterThan(4);
    expect(await extractPdfOutline(first.doc)).toEqual(
      await extractPdfOutline(second.doc),
    );
    expect(first.doc.numPages).toEqual(second.doc.numPages);
    first.destroy();
    second.destroy();
  });
  it("ignores trackers, CSS, active markup and remote images", () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const book = parsePrivateEpub(
      epubBytes(
        '<style>url(https://example.invalid)</style><img src="https://example.invalid/track"/><iframe>hidden</iframe><p onclick="bad()">Visible.</p>',
      ),
    );
    expect(book.sections[0]?.text).toEqual("Visible.");
    expect(fetch).not.toHaveBeenCalled();
  });
  it("rejects invalid packages, over-limit members, scripts, entities and nonlocal spine items", () => {
    for (const content of [
      "<p>broken",
      "<script>bad()</script>",
      "<!ENTITY entity SYSTEM 'file:///text'>",
      "<p>" + "x".repeat(4 * 1024 * 1024) + "</p>",
    ]) {
      expect(() => parsePrivateEpub(epubBytes(content))).toThrow();
    }
    const raw = unzipSync(epubBytes());
    expect(() =>
      parsePrivateEpub(zipSync({ ...raw, "../alias": strToU8("bad") })),
    ).toThrow();
    raw["OPS/book.opf"] = strToU8(
      '<package><manifest><item id="s" href="https://example.invalid/1.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="s"/></spine></package>',
    );
    expect(() => parsePrivateEpub(zipSync(raw))).toThrow();
  });
  it("uses the private upload intent, EPUB MIME and measured page count", async () => {
    const file = new File([epubBytes().slice()], "book.epub", {
      type: "application/epub+zip",
    });
    post
      .mockResolvedValueOnce({
        data: {
          upload: { url: "https://private.example", required_headers: {} },
          attempt_id: "attempt",
        },
      })
      .mockResolvedValueOnce({ data: { id: "file" } });
    const put = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal("fetch", put);
    await uploadEditionPdf({
      spaceId: "s",
      bookId: "b",
      editionId: "e",
      file,
      legalAttestation: true,
      pageCount: 1,
    });
    expect(post.mock.calls[0]![1].body.original_filename).toBe("book.epub");
    expect(put.mock.calls[0]![1].headers.get("Content-Type")).toBe(
      "application/epub+zip",
    );
    expect(post.mock.calls[1]![1].body.page_count).toBe(3);
  });
});
