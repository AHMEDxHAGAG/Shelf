// Run against a local Vite server; no account, backend, or remote data needed.
// PLAYWRIGHT_MODULE may point at an existing local playwright-core/index.mjs.
import { writeFileSync } from 'node:fs';
import { cpus, totalmem } from 'node:os';
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const origin = process.env.BENCHMARK_ORIGIN || 'http://127.0.0.1:5179';
if (!['localhost', '127.0.0.1', '[::1]'].includes(new URL(origin).hostname)) throw new Error('Use a local server');
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_PATH,
  headless: true,
  args: ['--enable-unsafe-swiftshader', '--use-angle=swiftshader'],
});
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 });
  await page.route(`${origin}/__library_benchmark`, (route) => route.fulfill({ contentType: 'text/html', body: '<html><body style="margin:0"><div id="scene" style="width:1280px;height:720px"></div></body></html>' }));
  await page.goto(`${origin}/__library_benchmark`);
  page.on('pageerror', (error) => console.error(error.message));
  page.on('console', (message) => { if (message.text().startsWith('Benchmark:')) console.error(message.text()); });
  const results = await page.evaluate(async () => {
    const RefreshRuntime = (await import('/@react-refresh')).default;
    RefreshRuntime.injectIntoGlobalHook(window);
    window.$RefreshReg$ = () => {};
    window.$RefreshSig$ = () => (type) => type;
    window.__vite_plugin_react_preamble_installed__ = true;
    const { LibrarySceneController } = await import('/src/features/library/sceneController.ts');
    const { buildLibraryCatalogLayout } = await import('/src/features/library/layout.ts');
    const manifest = await (await fetch('/library/manifest.json')).json();
    let ready, fail;
    const loaded = new Promise((resolve, reject) => { ready = resolve; fail = reject; });
    const noop = () => {};
    const controller = new LibrarySceneController(document.querySelector('#scene'), manifest, {
      onReady: ready, onError: fail, onSelectBay: noop, onHoverBook: noop,
      onSelectBook: noop, onSelectReader: noop, onInteractiveAction: noop, onContextLost: noop,
    });
    await loaded;
    controller.setPaused(true);
    const cards = Array.from({ length: 1780 }, (_, i) => ({ id: `book-${i}`, title: `Volume ${i}`, author: 'Benchmark', cover: null, version: '1', readers: [] }));
    controller.updateCatalog(buildLibraryCatalogLayout(cards, manifest), 0, null);
    const roster = Array.from({ length: 20 }, (_, slot) => ({ user_id: `member-${slot}`, slot, state: slot < 10 ? 'reading' : 'browsing' }));
    const manager = controller.readerManager;
    const renderer = controller.renderer;
    const gl = renderer.getContext();
    const debug = gl.getExtension('WEBGL_debug_renderer_info');
    const hardware = {
      renderer: debug ? gl.getParameter(debug.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER),
      vendor: debug ? gl.getParameter(debug.UNMASKED_VENDOR_WEBGL) : gl.getParameter(gl.VENDOR),
      userAgent: navigator.userAgent, concurrency: navigator.hardwareConcurrency,
      viewport: [1280, 720], pixelRatio: renderer.getPixelRatio(),
    };
    const percentile = (values, p) => values.slice().sort((a,b) => a-b)[Math.floor((values.length-1)*p)];
    const samples = [];
    for (const config of [
      { name: 'empty-home', count: 0, lod: false },
      { name: '20-home-full-detail', count: 20, lod: false },
      { name: '20-home-distance-detail', count: 20, lod: true },
      { name: '20-portrait-distance-detail', count: 20, lod: true, portrait: true },
    ]) {
      console.info(`Benchmark: ${config.name}`);
      controller.updatePresence('benchmark', roster.slice(0, config.count), {});
      if (config.portrait) {
        controller.focusReader('member-0');
        controller.finishCameraGoal();
      }
      const camera = controller.activeCamera;
      if (config.lod) manager.setView(camera);
      const submitMs = [], completedMs = [], rafMs = [];
      let previous;
      for (let i = -5; i < 30; i++) {
        await new Promise(requestAnimationFrame);
        const frameStart = performance.now();
        if (i >= 0 && previous !== undefined) rafMs.push(frameStart - previous);
        previous = frameStart;
        if (config.lod) manager.setView(camera);
        manager.update(1/60);
        const start = performance.now();
        renderer.render(controller.scene, camera);
        const submitted = performance.now();
        gl.finish();
        if (i >= 0) { submitMs.push(submitted - start); completedMs.push(performance.now() - start); }
      }
      let visibleReaderMeshes = 0;
      manager.group.traverseVisible((node) => { if (node.isMesh) visibleReaderMeshes++; });
      let dirtyFrames = 0;
      for (let i=0;i<900;i++) if (manager.update(1/60)) dirtyFrames++;
      samples.push({ ...config, drawCalls: renderer.info.render.calls, triangles: renderer.info.render.triangles,
        visibleReaderMeshes, geometryCount: renderer.info.memory.geometries, textureCount: renderer.info.memory.textures,
        medianSubmitMs: percentile(submitMs, .5), p95SubmitMs: percentile(submitMs, .95),
        medianSubmitAndFinishMs: percentile(completedMs, .5), p95SubmitAndFinishMs: percentile(completedMs, .95),
        medianFrameIntervalMs: percentile(rafMs, .5), p95FrameIntervalMs: percentile(rafMs, .95),
        dirtyFramesOver15SimulatedSeconds: dirtyFrames,
      });
    }
    controller.dispose();
    return { hardware, sampleFrames: 30, warmupFrames: 5, bookCount: 1780, samples };
  });
  const report = { measuredAt: new Date().toISOString(), cpu: cpus()[0]?.model, memoryGiB: totalmem() / 1024 ** 3, ...results };
  const json = JSON.stringify(report, null, 2);
  if (process.argv[2]) writeFileSync(process.argv[2], json + '\n');
  console.log(json);
} finally { await browser.close(); }
