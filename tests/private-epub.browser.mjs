import assert from "node:assert/strict";
import test from "node:test";
import { browserResult, renderBrowser, startVite } from "./browser-utils.mjs";

test(
  "member EPUB opens in Folio, navigates by chapter, saves progress and switches to flat mode",
  { timeout: 90_000 },
  async () => {
    const server = await startVite();
    try {
      const result = browserResult(
        await renderBrowser({
          url: server.url + "/tests/fixtures/private-epub.html",
          width: 1280,
          height: 780,
          screenshot: "test-results/private-epub.png",
        }),
      );
      assert.equal(result.error, undefined);
      assert.ok(result.chunks > 1);
      assert.equal(result.synced, 2);
      assert.ok(result.flat);
    } finally {
      await server.stop();
    }
  },
);
