import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";

function chromeExecutable() {
  if (process.env.CHROME_BIN) return process.env.CHROME_BIN;
  const cache = join(homedir(), "AppData", "Local", "ms-playwright");
  const windows = existsSync(cache) ? readdirSync(cache).filter((name) => /^chromium-\d+$/.test(name)).sort().reverse().flatMap((name) => [join(cache, name, "chrome-win64", "chrome.exe"), join(cache, name, "chrome-win", "chrome.exe")]) : [];
  const executable = [...windows, "/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser"].find(existsSync);
  if (!executable) throw new Error("A Chromium browser is required. Set CHROME_BIN to its executable.");
  return executable;
}

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function renderBrowser(options) {
  const [dom] = await renderBrowsers([options]);
  return dom;
}

export async function renderBrowsers(fixtures) {
  const directory = mkdtempSync(join(tmpdir(), "shelf-browser-test-"));
  let child, socket;
  try {
    let stderr = "";
    const profile = join(directory, "profile");
    child = spawn(chromeExecutable(), [
      "--headless", "--no-sandbox", "--disable-dev-shm-usage", "--no-first-run", "--no-default-browser-check",
      "--disable-background-networking", "--disable-component-update", "--disable-sync",
      ...(fixtures.some(f=>f.audio) ? ["--autoplay-policy=no-user-gesture-required"] : []),
      "--enable-unsafe-swiftshader", "--use-angle=swiftshader", "--hide-scrollbars", "--force-device-scale-factor=1",
      `--user-data-dir=${profile}`, "--remote-debugging-port=0", "about:blank",
    ], { windowsHide: true, stdio: ["ignore", "ignore", "pipe"] });
    child.stderr.on("data", (data) => { stderr = (stderr + data).slice(-3000); });
    let spawnError;
    child.on("error", (error) => { spawnError = error; });
    const portFile = join(profile, "DevToolsActivePort");
    let port, endpoint;
    for (let attempt = 0; attempt < 300; attempt += 1) {
      if (spawnError) throw spawnError;
      if (child.exitCode !== null) throw new Error(`Chromium did not start: ${stderr}`);
      const listening = stderr.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)(\/devtools\/browser\/[\w-]+)/);
      if (listening) {
        [, port, endpoint] = listening;
        break;
      }
      try {
        const lines = readFileSync(portFile, "utf8").trim().split(/\r?\n/);
        if (/^\d+$/.test(lines[0]) && lines[1]?.startsWith("/devtools/browser/")) { [port, endpoint] = lines; break; }
      } catch (error) {
        if (!["ENOENT", "EBUSY", "EPERM", "EACCES"].includes(error.code)) throw error;
      }
      await pause(100);
    }
    if (!port || !endpoint) throw new Error(`Chromium did not publish a debug endpoint: ${stderr}`);
    socket = new WebSocket(`ws://127.0.0.1:${port}${endpoint}`);
    await new Promise((resolve, reject) => {
      socket.addEventListener("open", resolve, { once: true });
      socket.addEventListener("error", reject, { once: true });
    });
    let serial = 0;
    const pending = new Map();
    const diagnostics = [];
    const disconnected = () => {
      for (const call of pending.values()) {
        clearTimeout(call.timer);
        call.reject(new Error(`Chromium disconnected: ${stderr}`));
      }
      pending.clear();
    };
    socket.addEventListener("close", disconnected);
    socket.addEventListener("error", disconnected);
    socket.addEventListener("message", (event) => {
      const message = JSON.parse(String(event.data));
      if (message.method === "Runtime.exceptionThrown") diagnostics.push(message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text);
      if (message.method === "Network.requestWillBeSent" && /FolioBookView|reader-chrome-engine/.test(message.params.request.url)) diagnostics.push(message.params.request.url);
      const call = pending.get(message.id);
      if (!call) return;
      pending.delete(message.id); clearTimeout(call.timer);
      if (message.error) call.reject(new Error(message.error.message)); else call.resolve(message.result);
    });
    const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
      if (socket.readyState !== WebSocket.OPEN) return reject(new Error(`Chromium unavailable: ${stderr}`));
      const id = ++serial;
      const timer = setTimeout(() => { pending.delete(id); reject(new Error(`Chromium timed out: ${method}\n${diagnostics.slice(-6).join("\n")}\n${stderr}`)); }, 30_000);
      pending.set(id, { resolve, reject, timer }); socket.send(JSON.stringify({ id, method, params, sessionId }));
    });
    const results = [];
    for (let { url, html, width = 760, height = 500, maxPolls = 150, screenshot, onNavigate } of fixtures) {
      if (html !== undefined) {
        const file = join(directory, "fixture.html");
        writeFileSync(file, html);
        url = pathToFileURL(file).href;
      }
      if (screenshot) mkdirSync(dirname(screenshot), { recursive: true });
      const { targetId } = await send("Target.createTarget", { url: "about:blank" });
      const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
      await send("Runtime.enable", {}, sessionId);
      await send("Network.enable", {}, sessionId);
      await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false }, sessionId);
      await send("Page.navigate", { url }, sessionId);
      if (onNavigate) await onNavigate((method, params) => send(method, params, sessionId));
      let finished = false;
      for (let attempt = 0; attempt < maxPolls; attempt += 1) {
        const result = await send("Runtime.evaluate", { expression: "Boolean(document.getElementById('browser-result'))", returnByValue: true, timeout: 5000 }, sessionId);
        if (result.result.value) { finished = true; break; }
        await pause(200);
      }
      const dom = await send("Runtime.evaluate", { expression: "document.documentElement.outerHTML", returnByValue: true }, sessionId);
      if (!finished) throw new Error(`Browser fixture did not finish: ${dom.result.value.slice(-2000)}\n${stderr}`);
      if (screenshot) {
        const capture = await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false }, sessionId);
        writeFileSync(screenshot, Buffer.from(capture.data, "base64"));
      }
      results.push(dom.result.value);
      await send("Target.closeTarget", { targetId });
    }
    return results;
  } finally {
    if (socket?.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify({ id: 1_000_000, method: "Browser.close" }));
    }
    socket?.close();
    if (child?.pid) {
      for (let attempt = 0; child.exitCode === null && attempt < 20; attempt += 1) await pause(50);
      if (child.exitCode === null) {
        // Terminate only this spawned browser tree if graceful shutdown stalled.
        if (process.platform === "win32") {
          try { execFileSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore", timeout: 5000 }); } catch {}
        } else child.kill("SIGKILL");
      }
    }
    const target = resolve(directory);
    if (!target.startsWith(`${resolve(tmpdir())}${sep}`)) throw new Error("Unexpected browser test directory");
    // Async retries let process/antivirus handles close on Windows between attempts.
    await rm(target, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 });
  }
}

export function browserResult(dom) {
  const match = /<pre id="browser-result">([^<]+)<\/pre>/.exec(dom);
  if (!match) throw new Error(`Browser fixture did not finish: ${dom.slice(-1500)}`);
  return JSON.parse(match[1].replaceAll("&amp;", "&").replaceAll("&gt;", ">").replaceAll("&lt;", "<"));
}

export async function startVite() {
  const { createServer } = await import("vite");
  const server = await createServer({ server: { host: "127.0.0.1", port: 0, open: false } });
  try {
    await server.listen();
    const { port } = server.httpServer.address();
    return { url: `http://127.0.0.1:${port}`, stop: () => server.close() };
  } catch (error) {
    await server.close();
    throw error;
  }
}
