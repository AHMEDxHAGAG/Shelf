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
