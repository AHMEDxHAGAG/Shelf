import assert from "node:assert/strict";
import test from "node:test";
import { browserResult, renderBrowsers, startVite } from "./browser-utils.mjs";

test("anonymous classics use only reviewed sources and no member seats", { timeout: 120_000 }, async () => {
  const server = await startVite();
  try {
    const responses = await Promise.all(Array.from({ length: 40 }, async () => {
      const res = await fetch(server.url + "/classics.html");
      assert.equal(res.status, 200);
      return res.text();
    }));
    assert.equal(new Set(responses).size, 1);
    const html = responses[0];
    assert.doesNotMatch(html, /<script|<form|\/api\/|\/spaces\//i);
    for (const key of ["og:title", "og:description", "og:image", "twitter:card"]) {
      assert.ok(html.includes(key), key);
    }
    const pages = await renderBrowsers([360, 768, 1280].map(width => ({
      url: server.url + "/tests/fixtures/classics.html", width, height: 840,
      screenshot: "test-results/classics-" + width + ".png",
    })));
    for (const page of pages) assert.deepEqual(browserResult(page), {
      titles: 3, fits: true, targets: true, privateRequests: 0,
      links: [11, 84, 1661].flatMap(id => [
        "https://www.gutenberg.org/cache/epub/" + id + "/pg" + id + "-images.html",
        "https://www.gutenberg.org/ebooks/" + id,
      ]),
    });
  } finally { await server.stop(); }
});
