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
  } finally { await server.stop(); }
});
