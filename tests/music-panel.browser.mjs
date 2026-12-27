import assert from "node:assert/strict";
import test from "node:test";
import { browserResult, renderBrowsers, startVite } from "./browser-utils.mjs";

test("music panel stays responsive with explicit attribution, links and zero horizontal overflow", { timeout: 120_000 }, async () => {
  const server = await startVite();
  try {
    const viewports = [
      { name: "desktop", width: 1280, height: 800 },
      { name: "mobile-390", width: 390, height: 844 },
      { name: "mobile-360", width: 360, height: 740 },
    ];
    const pages = await renderBrowsers(
      viewports.map(({ name, width, height }) => ({
        url: `${server.url}/tests/fixtures/music-panel.html`,
        width,
        height,
        screenshot: `test-results/music-panel-${name}.png`,
      })),
    );
    for (const [idx, vp] of viewports.entries()) {
      const result = browserResult(pages[idx]);
      assert.equal(result.error, undefined, `${vp.name}: ${result.error}`);
      assert.equal(result.scrollWidth, vp.width, `${vp.name} horizontal overflow: ${result.scrollWidth} > ${vp.width}`);
      assert.ok(result.sheetLeft >= -1 && result.sheetRight <= vp.width + 1, `${vp.name} sheet horizontally clipped`);
      assert.ok(result.sheetTop >= -1 && result.sheetBottom <= vp.height + 1, `${vp.name} sheet vertically clipped`);
      assert.equal(result.trackCount, 2, `${vp.name} should display results`);
      assert.ok(result.resultsBottom <= result.externalTop + 1, `${vp.name} results overlap external card: ${result.resultsBottom} > ${result.externalTop}`);
      assert.ok(result.playButtonMinSide >= 36, `${vp.name} play button too small: ${result.playButtonMinSide}`);
      assert.ok(result.searchInputWidth >= 100, `${vp.name} search input collapsed: ${result.searchInputWidth}`);
      assert.equal(result.hasSourceLink, true);
      assert.equal(result.hasLicenseLink, true);
      assert.equal(result.hasYoutubeLink, true);
      assert.equal(result.externalTarget, "_blank");
      assert.equal(result.externalRel, "noopener noreferrer");
      assert.equal(result.autoplayFired, false, "search must never autoplay");
    }
  } finally {
    await server.stop();
  }
});
