import "fake-indexeddb/auto";
import { describe, expect, it, vi, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { buildLibraryCatalogLayout } from "@/features/library/layout";
import { validateRoomManifest } from "@/features/library/manifest";
import { bookId, coverSrc, streamSrc, validateCatalog } from "./libraryCatalog";
import { chapters, libraryRequest } from "./adapter";
import { parseSafeSection } from "./stream";

const seed = validateCatalog(
  JSON.parse(readFileSync("public/midnight-shelf.json", "utf8")),
);
const manifest = validateRoomManifest(
  JSON.parse(readFileSync("public/library/manifest.json", "utf8")),
);
const id = bookId(seed[0]!);
const send = (suffix: string, body?: unknown, method = body ? "PUT" : "GET") =>
  libraryRequest(
    new Request(
      "https://shelf.test/api/v1/spaces/midnight-shelf/books/" + id + suffix,
      { method, body: JSON.stringify(body) },
    ),
    null,
    new AbortController().signal,
  );
afterEach(() => vi.unstubAllGlobals());
describe("public reading", () => {
  it("loads the reviewed 800-book manifest and rejects duplicate sources", () => {
    expect(seed.length).toBe(800);
    expect(new Set(seed.map(bookId)).size).toBe(seed.length);
    expect(seed.filter((b) => b.format === "pdf").length).toBe(551);
    expect(seed.filter((b) => b.format === "xhtml").length).toBe(235);
    expect(seed.filter((b) => b.format === "epub").length).toBe(14);
    expect(seed.filter((b) => b.corsDirect === false).length).toBe(334);
    expect(seed.filter((b) => b.chapters.length > 0).length).toBe(603);
    expect(new Set(seed.map((b) => b.subject)).size).toBe(14);
    expect(seed.filter((b) => b.coverUrl.includes("/rails/active_storage/disk/")).length).toBe(0);
    expect(() => validateCatalog([seed[0]!, seed[0]!])).toThrow();
  });

  it("places all 800 books across 14 unnumbered subject plaques in a single room section", () => {
    const cards = seed.map((b) => {
      const bid = bookId(b);
      return {
        id: bid,
        title: b.title,
        author: b.author,
        tags: [b.subject],
        cover: { id: bid, public_url: coverSrc(b) },
        version: "1",
        readers: [],
        has_chapters: b.chapters.length > 0,
      };
    });
    const layout = buildLibraryCatalogLayout(cards, manifest, undefined, {
      subjects: true,
    });
    expect(layout.totalBooks).toBe(800);
    expect(layout.sectionsCount).toBe(1);
    const subjects = new Set(
      layout.placements
        .filter((p) => p.faceOut)
        .map((p) => p.card.tags?.[0] ?? ""),
    );
    expect(subjects.size).toBe(14);
    for (const s of subjects) {
      expect(s.length).toBeGreaterThan(0);
      expect(s).not.toMatch(/\d+\s*\/\s*\d+/);
    }
    const rowSubjects = new Map<string, Set<string>>();
    for (const p of layout.placements) {
      const set = rowSubjects.get(p.address.rowId) ?? new Set<string>();
      set.add(p.card.tags?.[0] ?? "");
      rowSubjects.set(p.address.rowId, set);
    }
    for (const [, set] of rowSubjects) {
      expect(set.size).toBe(1);
    }
  });

  it("handles null-page and empty chapters cleanly and routes non-CORS streams/covers via proxy", () => {
    const nullPageBook = seed.find(
      (b) => b.chapters.length > 0 && b.chapters.some((c) => c.page === null),
    );
    expect(nullPageBook).toBeDefined();
    const mapped = chapters(nullPageBook!);
    expect(mapped.length).toBe(nullPageBook!.chapters.length);
    expect(mapped.every((c) => c.title.length > 0)).toBe(true);

    const proxied = seed.find((b) => b.corsDirect === false)!;
    expect(streamSrc(proxied)).toBe(
      `/api/v1/public/library/stream/${bookId(proxied)}`,
    );
    const direct = seed.find((b) => b.corsDirect === true)!;
    expect(streamSrc(direct)).toBe(direct.streamUrl);

    const proxiedCover = seed.find((b) => b.coverCorsDirect === false)!;
    expect(coverSrc(proxiedCover)).toBe(
      `/api/v1/public/library/cover/${bookId(proxiedCover)}`,
    );
  });

  it("sanitizes active content and falls back to HTML5 parsing for EPUB entities", () => {
    const parsed = parseSafeSection(
      '<html><body><script>alert(1)</script><iframe src="https://evil.test"></iframe><svg onload="alert(2)"></svg><h1>Chapter 1</h1><p>Hello&nbsp;&mdash; World!</p><img src="https://tracker.test/p.gif"></body></html>',
      "Fallback",
    );
    expect(parsed.title).toBe("Chapter 1");
    expect(parsed.text).toContain("Hello");
    expect(parsed.text).toContain("World!");
    expect(parsed.text).not.toContain("alert(1)");
    expect(parsed.text).not.toContain("alert(2)");
  });

  it("keeps guest chapters, notes and marks locally, rejecting concurrent saves", async () => {
    const fetch = vi.fn(async () =>
      Response.json({ version: 1, catalog: seed }),
    );
    vi.stubGlobal("fetch", fetch);
    const edition = "/editions/" + id;
    const detail = await (await send(edition)).json();
    expect(detail.chapters[0].title).toBeTruthy();
    const first = await (
      await send("/progress/me", { edition_id: id, version: "0" })
    ).json();
    const result = await send(
      edition + "/chapters/" + detail.chapters[0].id + "/check",
      { version: first.version, checked: true },
    );
    expect((await result.json()).done).toBe(1);
    const marks = {
      pdf_id: id,
      version: "0",
      bookmarks: [{ page: 3 }],
      pages: { "3": [{ tool: "pen" }] },
    };
    expect((await send(edition + "/pdf/annotations", marks)).ok).toBe(true);
    expect((await send(edition + "/pdf/annotations", marks)).status).toBe(409);
    expect(
      (await (await send(edition + "/pdf/annotations")).json()).pages,
    ).toEqual(marks.pages);
    const elements = [{ id: "ink", type: "freedraw" }];
    await send("/whiteboard", { revision: "0", elements }, "PATCH");
    expect((await (await send("/whiteboard")).json()).elements).toEqual(
      elements,
    );
    expect((await send(edition + "/pdf/content")).status).toBe(404);
    expect((await send("", { title: "Rename" }, "PATCH")).status).toBe(404);
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
