import assert from "node:assert/strict";
import test from "node:test";
import { browserResult, renderBrowser, startVite } from "./browser-utils.mjs";

test("shared radio plays for a distant listener with both mics muted, respects local mute and stops", async () => {
  const server = await startVite();
  try {
    for (const suffix of ["", "?late"]) {
      const result = browserResult(await renderBrowser({
        url: server.url + "/tests/fixtures/room-stream.html" + suffix,
        width: 500, height: 340, audio: true,
      }));
      assert.deepEqual(result, { ok: true, mic: false });
    }
  } finally { await server.stop(); }
});
