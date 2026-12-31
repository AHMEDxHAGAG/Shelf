import { IDBFactory } from "fake-indexeddb";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { expect, it, vi } from "vitest";

const source = readFileSync("scripts/offline-worker.js", "utf8");
function setup() {
  const events: Record<string, (event: unknown) => void> = {};
  const origin = "https://shelf.test";
  const match = vi.fn(async (path: string) => path);
  const fetch = vi.fn(async () => {
    throw new Error("network unreachable");
  });
  runInNewContext(source, {
    CACHE: "shelf-test",
    SHELL: ["/index.html", "/assets/app.js"],
    URL,
    fetch,
    caches: { open: async () => ({ match }) },
    self: {
      location: { origin },
      addEventListener: (name: string, handler: (event: unknown) => void) => (events[name] = handler),
    },
  });
  const request = (path: string, init: RequestInit = {}, mode = "cors") => {
    const r = new Request(new URL(path, origin), init);
    const respondWith = vi.fn();
    events.fetch!({ request: { method: r.method, url: r.url, mode, headers: r.headers }, respondWith });
    return respondWith.mock.calls[0]?.[0];
  };
  return { request, fetch, match };
}
it("never intercepts APIs, private bytes, signed URLs or cross-origin requests", () => {
  const { request, fetch, match } = setup();
  expect(request("/api/auth/get-session")).toBeUndefined();
  expect(request("/api/v1/spaces/1/books/2", {}, "navigate")).toBeUndefined();
  expect(request("/assets/app.js?token=private")).toBeUndefined();
  expect(request("/assets/app.js", { headers: { Authorization: "Bearer private" } })).toBeUndefined();
  expect(request("/assets/app.js", { headers: { Range: "bytes=0-4" } })).toBeUndefined();
  expect(request("/assets/app.js", { method: "POST" })).toBeUndefined();
  expect(request("https://thirdparty.test/assets/app.js")).toBeUndefined();
  expect(fetch).not.toHaveBeenCalled();
  expect(match).not.toHaveBeenCalled();
});
it("serves the prebuilt shell offline without storing navigation URLs", async () => {
  const { request, fetch, match } = setup();
  expect(await request("/assets/app.js")).toBe("/assets/app.js");
  expect(fetch).not.toHaveBeenCalled();
  expect(await request("/spaces/secret?book=private", {}, "navigate")).toBe("/index.html");
  expect(fetch).toHaveBeenCalledOnce();
  expect(match.mock.calls).toEqual([["/assets/app.js"], ["/index.html"]]);
});

it("installs just the shell and acknowledges the reader only after a successful, retryable download", async () => {
  const events: Record<string, (event: unknown) => void> = {};
  const core = ["/index.html", "/assets/app.js"];
  const extra = ["/assets/reader.js", "/assets/board.css"];
  const saved = new Set<string>();
  const addAll = vi.fn(async (requests: Request[]) => {
    for (const req of requests) saved.add(req.url);
  });
  const origin = "https://shelf.test";
  runInNewContext(source, {
    CACHE: "shelf-test", CORE: core, SHELL: [...core, ...extra], URL,
    Request: class extends Request {
      constructor(path: string, init: RequestInit) { super(new URL(path, origin), init); }
    },
    caches: { open: async () => ({ addAll, keys: async () => [...saved].map(url => ({ url })) }) },
    self: {
      registration: { active: null },
      addEventListener: (name: string, handler: (event: unknown) => void) => (events[name] = handler),
    },
  });
  const postMessage = vi.fn();
  const send = (name: string) => new Promise(resolve => {
    events[name]!({ waitUntil: resolve, data: "prepare-reader", ports: [{ postMessage }] });
  });
  await send("install");
  expect([...saved]).toEqual(core.map(path => origin + path));
  addAll.mockRejectedValueOnce(new Error("offline"));
  await send("message");
  expect(postMessage).toHaveBeenLastCalledWith(false);
  await Promise.all([send("message"), send("message")]);
  expect(addAll).toHaveBeenCalledTimes(3);
  expect(postMessage).toHaveBeenLastCalledWith(true);
  expect([...saved]).toEqual([...core, ...extra].map(path => origin + path));
  await send("message");
  expect(addAll).toHaveBeenCalledTimes(3);
});


it.each([false, true])("checks existing downloads on worker upgrades (saved=%s)", async saved => {
  const indexedDB = new IDBFactory();
  if (saved) {
    await new Promise<void>((resolve, reject) => {
      const db = indexedDB.open("shelf-downloads", 1);
      db.onupgradeneeded = () => db.result.createObjectStore("books").put("private", "book");
      db.onerror = () => reject(db.error);
      db.onsuccess = () => { db.result.close(); resolve(); };
    });
  }
  const events: Record<string, (event: unknown) => void> = {};
  const addAll = vi.fn();
  runInNewContext(source, {
    CACHE: "shelf-upgrade", CORE: ["/index.html"], SHELL: ["/index.html", "/reader.js"],
    indexedDB, URL,
    Request: class extends Request {
      constructor(path: string, init: RequestInit) { super(new URL(path, "https://shelf.test"), init); }
    },
    caches: { open: async () => ({ addAll, keys: async () => [] }) },
    self: {
      registration: { active: {} },
      addEventListener: (name: string, handler: (event: unknown) => void) => (events[name] = handler),
    },
  });
  await new Promise(resolve => events.install!({ waitUntil: resolve }));
  const cached = addAll.mock.calls[0]![0].map((r: Request) => new URL(r.url).pathname);
  expect(cached).toEqual(saved ? ["/index.html", "/reader.js"] : ["/index.html"]);
  expect(await indexedDB.databases()).toHaveLength(saved ? 1 : 0);
});
