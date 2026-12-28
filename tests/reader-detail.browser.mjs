import assert from "node:assert/strict";
import test from "node:test";
import { browserResult, renderBrowser, startVite } from "./browser-utils.mjs";

test("PDF.js paints a crop on its worker and the 3D page releases it after zooming out", { timeout: 90_000 }, async () => {
  const server = await startVite();
  try {
    const result = browserResult(await renderBrowser({
      url: server.url + "/tests/fixtures/folio-detail.html", width: 500, height: 340,
    }));
    assert.deepEqual(result.errors, []);
    assert.equal(result.worker, true);
    assert.deepEqual(result.pixel, [255, 0, 0, 255]);
    assert.equal(result.ready, true);
    assert.equal(result.attached, true);
    assert.equal(result.released, true);
    assert.equal(result.labelPage, 3);
    assert.equal(result.notePage, 2);
    assert.equal(result.text, "First second");
    assert.equal(result.grouped, true);
  } finally {
    await server.stop();
  }
});
