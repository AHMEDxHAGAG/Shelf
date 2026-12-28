import assert from "node:assert/strict";
import test from "node:test";
import { browserResult, renderBrowsers, startVite } from "./browser-utils.mjs";

test("anonymous public 3D library ignores private identifiers and needs no seats", { timeout: 180_000 }, async () => {
  const server = await startVite();
  try {
    const responses = await Promise.all(Array.from({ length: 40 }, async () => {
      const res = await fetch(server.url + "/classics.html");
      assert.equal(res.status, 200);
      const catalog = await fetch(server.url + "/classics.json");
      assert.equal(catalog.status, 200);
      return [await res.text(), await catalog.text()];
    }));
    assert.equal(new Set(responses.map((pair) => JSON.stringify(pair))).size, 1);
    const [html, catalog] = responses[0];
    assert.match(html, /https:\/\/readonshelf\.vercel\.app\/classics\.png/);
    assert.doesNotMatch(html + catalog, /<form|\/api\/v1\/|\/spaces\/|drive\.google\.com/i);
    for (const key of ["og:title", "og:description", "og:image", "twitter:card"]) {
      assert.ok(html.includes(key), key);
    }
    const books = JSON.parse(catalog);
    assert.ok(books.length >= 200);
    assert.equal(new Set(books.map((b) => b.source)).size, books.length);
    for (const book of books) {
      for (const key of ["title", "author", "subject", "publisher", "license", "source", "evidence"]) {
        assert.ok(book[key]);
      }
      assert.equal(new URL(book.evidence).protocol, "https:");
      if (book.publisher === "Standard Ebooks") {
        assert.match(book.evidence, /^https:\/\/raw\.githubusercontent\.com\/standardebooks\/[\w.-]+\/[a-f0-9]{40}\/src\/epub\/content\.opf$/);
        assert.match(book.license, /US public domain.*CC0/);
        assert.ok(book.chapters.some((name) => new URL("text/" + name + ".xhtml", book.evidence).href === book.source));
      } else {
        assert.match(book.license, /^CC BY/);
        assert.match(book.source, /^https:\/\/[^?#]+\.pdf$/);
      }
    }
    const pages = await renderBrowsers([360, 768, 1280].map((width) => ({
      url: server.url + "/tests/fixtures/classics.html",
      width,
      height: 840,
      maxPolls: 260,
      screenshot: "test-results/classics-" + width + ".png",
    })));
    for (const page of pages) {
      assert.deepEqual(browserResult(page), {
        sceneReady: true,
        hasCanvas: true,
        fits: true,
        folio3d: true,
        safeFetch: true,
        safeText: true,
        returnedToRoom: true,
        detail: "Hamlet",
        privateRequests: 0,
        consoleErrors: 0,
      });
    }
  } finally {
    await server.stop();
  }
});
