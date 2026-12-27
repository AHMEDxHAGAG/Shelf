import assert from "node:assert/strict";
import test from "node:test";
import { browserResult, renderBrowsers, startVite } from "./browser-utils.mjs";

test(
  "a pen gesture in the private board saves highlighter ink at both sizes",
  { timeout: 120_000 },
  async () => {
    const server = await startVite();
    try {
      const docs = await renderBrowsers(
        [1280, 360].map((width) => ({
          width,
          height: 780,
          url: server.url + "/tests/fixtures/private-notes.html",
          screenshot: `test-results/private-notes-${width}.png`,
        })),
      );
      for (const doc of docs) {
        const result = browserResult(doc);
        assert.equal(result.error, undefined);
        assert.ok(result.width > 300 && result.height > 300);
        assert.equal(result.tool, "freedraw");
        assert.equal(result.opacity, 35);
        assert.ok(result.points > 1);
      }
    } finally {
      await server.stop();
    }
  },
);
