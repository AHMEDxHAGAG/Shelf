import assert from "node:assert/strict";
import test from "node:test";
import { browserResult, renderBrowsers, startVite } from "./browser-utils.mjs";

test("the exported room keeps its triangles intact, aisles open and sofa usable", { timeout: 180_000 }, async () => {
  const server = await startVite();
  try {
    const views = [[390,844,"sofa"], [844,390,"aisle"], [768,1024,"sofa"], [1280,720,"aisle"], [1280,720,"sofa"]];
    const docs = await renderBrowsers(views.map(([width,height,view]) => ({
      url: server.url + "/tests/fixtures/room-aisles.html?" + view, width, height, maxPolls: 300,
      screenshot: "test-results/room-" + view + "-" + width + ".png",
    })));
    for (const [i, doc] of docs.entries()) {
      const result = browserResult(doc);
      assert.equal(result.error, undefined, result.stack);
      assert.equal(result.split, 0);
      assert.deepEqual(result.crossed, [13,2,6.6]);
      assert.equal(result.seat, views[i][2] === "sofa" ? 37 : undefined);
      assert.equal(result.standing, true);
    }
  } finally { await server.stop(); }
});
