import assert from "node:assert/strict";
import test from "node:test";
import { browserResult, renderBrowser, startVite } from "./browser-utils.mjs";

// Real first-time graphics dialog in Chromium, isolated per renderBrowser
// call (fresh profile): alice chooses High in the dialog, changes to Medium
// via the selector, reloads; bob on the same device/profile is asked again
// and chooses Low; alice's stored choice is untouched; a guest without a
// provider is never blocked by the dialog and gets the device-suggested tier.
test("first-time graphics choice applies, persists across reload, and stays per-account", { timeout: 300_000 }, async () => {
  const server = await startVite();
  try {
    for (const width of [1280, 390]) {
      const dom = await renderBrowser({
        url: `${server.url}/tests/fixtures/graphics-choice.html?user=alice`,
        width,
        height: 840,
        maxPolls: 900,
        screenshot: `test-results/graphics-choice-${width}.png`,
      });
      const result = browserResult(dom);
      assert.equal(result.error, undefined, JSON.stringify(result));

      assert.equal(result.aliceDialogFirst, true);
      assert.equal(result.aliceStoredBefore, null);
      assert.equal(result.aliceStoredAfterDialog, "high");
      assert.equal(result.aliceTierAfterDialog, "high");
      assert.equal(result.aliceStoredAfterSelector, "medium");

      assert.equal(result.aliceDialogAfterReload, false);
      assert.equal(result.aliceTierAfterReload, "medium");
      assert.equal(result.aliceStoredAfterReload, "medium");

      assert.equal(result.bobDialogFirst, true);
      assert.equal(result.bobStoredBefore, null);
      assert.equal(result.aliceStoredForBob, "medium");
      assert.equal(result.bobStoredAfterDialog, "low");
      assert.equal(result.aliceStoredAfterBob, "medium");

      assert.equal(result.bobDialogAfterReload, false);
      assert.equal(result.bobTierAfterReload, "low");

      assert.equal(result.guestDialogPresent, false);
      assert.equal(result.guestConfigured, "false");
      assert.equal(result.guestStored, null);
      assert.equal(result.guestTier, result.guestExpectedTier);
    }
  } finally {
    await server.stop();
  }
});
