import assert from "node:assert/strict";
import test from "node:test";
import { browserResult, renderBrowser, startVite } from "./browser-utils.mjs";

test("Folio stops drawing under the settled desk lamp and wakes for a page turn", { timeout: 180_000 }, async () => {
  const server = await startVite();
  try {
    const result = browserResult(await renderBrowser({
      url: server.url + "/tests/fixtures/folio-idle.html", width: 500, height: 340, maxPolls: 650,
    }));
    assert.equal(result.error, undefined);
    assert.ok(result.sleeping);
    assert.equal(result.idleTicks, 0);
    assert.equal(result.idleDraws, 0);
    assert.ok(result.resumed);
    assert.equal(result.turns.length, 1);
    assert.ok(result.minimum < result.rest);
    const high = browserResult(await renderBrowser({
      url: server.url + "/tests/fixtures/folio-idle.html?high", width: 500, height: 340, maxPolls: 650,
    }));
    assert.equal(high.error, undefined);
    assert.equal(high.turns.length, 1);
    assert.ok(high.resumed && high.sleeping);
    assert.equal(high.minimum, high.rest);
  } finally { await server.stop(); }
});

test("landscape pages and endpaper fit the cover on first open", async () => {
  const server = await startVite();
  try {
    const result = browserResult(await renderBrowser({
      url: server.url + "/tests/fixtures/folio-first-spread.html", width: 500, height: 340,
    }));
    assert.equal(result.error, undefined);
    assert.equal(result.aspect, 4 / 3);
    assert.ok(Math.abs(result.page - result.expected) < 0.001, JSON.stringify(result));
    assert.ok(result.endpaper >= result.page && result.endpaper <= result.cover, JSON.stringify(result));
  } finally { await server.stop(); }
});
