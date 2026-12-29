import "fake-indexeddb/auto";
import { describe, expect, it, vi, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { bookId, validateCatalog } from "./libraryCatalog";
import { libraryRequest } from "./adapter";

const seed = validateCatalog(
  JSON.parse(readFileSync("public/midnight-shelf.json", "utf8")),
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
  it("loads the reviewed manifest and rejects duplicate sources", () => {
    expect(seed.length).toBeGreaterThan(200);
    expect(new Set(seed.map(bookId)).size).toBe(seed.length);
    expect(() => validateCatalog([seed[0]!, seed[0]!])).toThrow();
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
