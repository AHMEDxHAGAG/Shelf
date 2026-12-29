import assert from "node:assert/strict";
import test from "node:test";
import { browserResult, renderBrowser, renderBrowsers, startVite } from "./browser-utils.mjs";

test("reader mobile header stays one row with accessible overflow at 320-480px", { timeout: 180_000 }, async () => {
  const server = await startVite();
  try {
    const widths = [320, 360, 390, 480];
    const pages = await renderBrowsers(widths.map(width => ({
      url: `${server.url}/tests/fixtures/mobile-reader.html?width=${width}`,
      width, height: 800, screenshot: `test-results/reader-mobile-${width}.png`,
    })));
    for (const [index, width] of widths.entries()) {
      const result = browserResult(pages[index]);
      assert.equal(result.error, undefined);
      assert.equal(result.viewport, width);
      assert.equal(result.picked, "next");
      assert.ok(result.preferencesFit, `Angle and paper controls must fit at ${width}px`);
      assert.ok(result.selected && result.focusReturned, "reader settings must toggle and restore focus");
      assert.ok(result.audioFits && result.shelfFits && result.studyFits && result.notesFit, "desk controls must fit the mobile viewport");
      assert.ok(result.rails, "vertical zoom and page controls must be visible on opposite sides");
      assert.ok(result.closedHeight <= 60, `header at ${width}px is ${result.closedHeight}px tall`);
      assert.equal(result.openHeight, result.closedHeight, "overflow must not squeeze the reading viewport");
      assert.deepEqual(result.closed.map((item) => item.label).sort(), ["Start study timer", "Study timer, goals and leaderboard", "Switch book", "Search in book", "Switch to 2D PDF", "More reader controls", "Room audio", "Close reader"].sort());
      for (const control of result.closed) assert.ok(control.width >= 44 && control.height >= 44, `${control.label} is too small`);
      for (const control of result.overflow) assert.ok(control.visible, `${control.label} is missing from overflow`);
      assert.equal(result.scrollWidth, width, "header must not create horizontal scrolling");
    }
  } finally { await server.stop(); }
});

test("portrait Folio pinch pans without turning, releases context and reopens", { timeout: 90_000 }, async () => {
  const server = await startVite();
  try {
    const result = browserResult(await renderBrowser({
      url: server.url + "/tests/fixtures/folio-touch.html", width: 360, height: 740,
    }));
    assert.equal(result.error, undefined);
    assert.equal(result.zoom, 1.5);
    assert.equal(result.panning, true);
    assert.deepEqual(result.gestureTurns, []);
    assert.deepEqual(result.turns, [2, 4]);
    assert.equal(result.reversed, true);
    assert.equal(result.finalSpread, 2);
    assert.equal(result.zoomNavigation, true);
    assert.deepEqual(result.wheelCrossIn, [1.03]);
    assert.equal(result.wheelCrossTiny.length, 1);
    assert.ok(result.wheelCrossTiny[0] > 1.01, JSON.stringify(result.wheelCrossTiny));
    assert.equal(result.wheelCrossOut.length, 1);
    assert.ok(result.wheelCrossOut[0] <= 1.01, JSON.stringify(result.wheelCrossOut));
    assert.deepEqual(result.wheelThrottled, []);
    assert.deepEqual(result.reversedZoomTurn, { s: 1, panMatches: true });
    assert.equal(result.zoomedDeskStripMode, "pan");
    assert.equal(result.lost, 1);
    assert.equal(result.cleaned, true);
  } finally { await server.stop(); }
});

test("private PDF ranges render without native Map upserts in the browser or worker", { timeout: 90_000 }, async () => {
  const server = await startVite();
  try {
    const result = browserResult(await renderBrowser({
      url: server.url + "/tests/fixtures/pdf-compat.html", width: 800, height: 600,
    }));
    assert.equal(result.error, undefined);
    assert.ok(result.requests > 1, "the reader must exercise multiple range requests");
    assert.equal(result.pages, 172);
    assert.equal(result.rendered, 172);
  } finally { await server.stop(); }
});

test("2D PDF and saved ink remain aligned at page fit and 2× zoom", { timeout: 90_000 }, async () => {
  const server = await startVite();
  try {
    const result = browserResult(await renderBrowser({
      url: server.url + "/tests/fixtures/flat-reader.html", width: 360, height: 740,
    }));
    assert.equal(result.error, undefined);
    for (const zoom of [1, 2]) {
      assert.deepEqual(result[zoom].page, [255, 0, 0, 255]);
      assert.deepEqual(result[zoom].ink, [0, 0, 255, 255]);
      assert.ok(result.taps[1] > result.taps[0]);
      assert.ok(result.samples >= 4, "preserve touch samples between frames");
      assert.equal(result[zoom].width, result[zoom].inkWidth);
    }
    assert.deepEqual(result.steps, [1, -1, -1]);
    assert.equal(result.doubleTap, 2);
    assert.ok(result.pan > 0);
    assert.equal(result.pinch, 2);
    assert.ok(Math.abs(result.center - 180) < 2, JSON.stringify(result));
    assert.ok(result.wheel > 2);
    assert.equal(result.stray, undefined);
    assert.ok(result[1].width > 0 && result[1].width <= 360);
    assert.equal(result[2].width, 2 * result[1].width);
    assert.equal(result.markers.length, 6);
    for (const { sparse, dense, print } of result.markers) {
      assert.deepEqual(sparse, dense);
      assert.ok(Math.min(...dense) < 240 && Math.min(...dense) > 140);
      assert.deepEqual(print, [0, 0, 0, 255]);
    }
  } finally { await server.stop(); }
});

test("Drive bytes survive PDF.js worker transfer and annotated export", { timeout: 90_000 }, async () => {
  const server = await startVite();
  try {
    const result = browserResult(await renderBrowser({
      url: server.url + "/tests/fixtures/drive-reader.html", width: 360, height: 740,
    }));
    assert.equal(result.error, undefined);
    assert.equal(result.width, 650);
    assert.equal(result.name, "lecture-annotated.pdf");
    assert.equal(result.pages, 1);
  } finally { await server.stop(); }
});

test("IndexedDB restores pending ink after reload and flushes only the edited page", { timeout: 90_000 }, async () => {
  const server = await startVite();
  try {
    const result = browserResult(await renderBrowser({
      url: server.url + "/tests/fixtures/reader-recovery.html", width: 360, height: 740,
    }));
    assert.deepEqual(result, { pages: ["2", "5"], sent: ["5"], version: "1", pending: 0 });
  } finally { await server.stop(); }
});

test("space cards and seated book selection fit phone, tablet and desktop", {timeout:120000}, async()=>{
  const server=await startVite();
  try {
    const docs=await renderBrowsers([[320,780],[360,800],[390,844],[844,390],[768,1024],[1024,768],[1280,780]].map(([width,height])=>({
      url:server.url+"/tests/fixtures/catalog-mobile.html",width,height,
      screenshot:"test-results/catalog-desk-"+width+".png",
    })));
    for(const doc of docs) assert.deepEqual(browserResult(doc),{
      catalogAudit:[],dialogAudit:[],cards:3,study:true,fits:true,targets:true,names:true,lazy:true,focus:true,selected:"room1",
      search:true,popupFits:true,locked:true,switched:"room0",
    });
  } finally {await server.stop();}
});

test("sign-in action fits short screens and only visible shelves mount", { timeout: 120_000 }, async () => {
  const server = await startVite();
  try {
    const views = [[320,568], [390,844], [844,390], [768,1024], [1280,780]];
    const docs = await renderBrowsers(views.map(([width,height]) => ({
      url: server.url + "/tests/fixtures/login-layout.html", width, height,
      screenshot: "test-results/login-" + width + ".png",
    })));
    for (const [i, doc] of docs.entries()) {
      const [width, height] = views[i];
      const result = browserResult(doc);
      assert.ok(width > 960 || result.nodes < 80, "keep unshown decorative rows out of the mobile DOM");
      assert.equal(result.width, width);
      assert.equal(result.publicLink, "/library");
      assert.ok(result.bottom <= height, `Sign-in button ends at ${result.bottom}px in ${height}px viewport`);
      assert.equal(result.rows, width <= 960 ? 1 : 3);
    }
  } finally { await server.stop(); }
});

test("login and account settings fit touch screens and restore keyboard focus", { timeout: 120_000 }, async () => {
  const server = await startVite();
  try {
    const views = [[360,800], [390,844], [844,390], [768,1024], [1024,768]];
    const docs = await renderBrowsers(views.map(([width,height]) => ({
      url: server.url + "/tests/fixtures/account-mobile.html", width, height,
      screenshot: "test-results/account-" + width + ".png",
    })));
    for (const doc of docs) assert.deepEqual(browserResult(doc), {
      login: true, loginAudit: [], settings: true, settingsAudit: [], trapped: true,
    });
  } finally { await server.stop(); }
});
