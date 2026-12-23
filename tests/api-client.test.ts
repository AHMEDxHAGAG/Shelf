import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, api, clearAccessToken, getShelfSnapshot, setAccessToken } from "../src/api/client";

function token(id: string, seconds: number) {
  return `header.${btoa(JSON.stringify({ id, exp: Date.now() / 1000 + seconds })).replace(/=+$/, "")}.signature`;
}

const unauthenticated = () =>
  Response.json(
    { error: { code: "unauthenticated", message: "Sign in again", request_id: "req-1" } },
    { status: 401 },
  );

function pendingResponse() {
  let resolve!: (response: Response) => void;
  const promise = new Promise<Response>((finish) => { resolve = finish; });
  return { promise, resolve };
}

afterEach(() => {
  clearAccessToken();
  vi.unstubAllGlobals();
});

describe("Shelf API client", () => {
  it("shares refresh before expiry and lets one request cancel its wait", async () => {
    setAccessToken(token("old", 5));
    const fresh = token("new", 600);
    const pending = pendingResponse();
    const transport = vi.fn(async (request: Request) => {
      if (request.url.endsWith("/auth/token")) return pending.promise;
      expect(request.headers.get("Authorization")).toBe(`Bearer ${fresh}`);
      return Response.json([]);
    });
    vi.stubGlobal("fetch", transport);

    const controller = new AbortController();
    const cancelled = api.GET("/spaces", { signal: controller.signal });
    const remaining = api.GET("/spaces");
    expect(transport).toHaveBeenCalledTimes(1);
    controller.abort();
    await expect(cancelled).rejects.toMatchObject({ name: "AbortError" });

    pending.resolve(Response.json({ token: fresh }));
    await expect(remaining).resolves.toMatchObject({ data: [] });
    expect(transport).toHaveBeenCalledTimes(2);
  });

  it("shares a refresh on concurrent 401s and replays each mutation only once", async () => {
    const old = token("old", 600);
    const fresh = token("new", 600);
    setAccessToken(old);
    const mutationBodies: unknown[] = [];
    const refresh = vi.fn(() => Response.json({ token: fresh }));
    vi.stubGlobal("fetch", async (request: Request) => {
      if (request.url.endsWith("/auth/token")) return refresh();
      mutationBodies.push(await request.json());
      const auth = request.headers.get("Authorization");
      expect([old, fresh].map((value) => `Bearer ${value}`)).toContain(auth);
      return unauthenticated();
    });

    const first = api.POST("/spaces", { body: { name: "Books" } });
    const second = api.POST("/spaces", { body: { name: "Comics" } });
    await Promise.all([first, second].map((result) =>
      expect(result).rejects.toMatchObject({
        name: "ApiError",
        code: "unauthenticated",
        status: 401,
        requestId: "req-1",
      }),
    ));

    expect(refresh).toHaveBeenCalledTimes(1);
    expect(mutationBodies).toHaveLength(4);
    expect(mutationBodies.filter((body) => (body as { name: string }).name === "Books"))
      .toHaveLength(2);
    expect(mutationBodies.filter((body) => (body as { name: string }).name === "Comics"))
      .toHaveLength(2);
  });

  it("discards an in-flight refresh if the session is cleared", async () => {
    setAccessToken(token("old", 5));
    const pending = pendingResponse();
    const transport = vi.fn(() => pending.promise);
    vi.stubGlobal("fetch", transport);

    const request = api.GET("/spaces");
    clearAccessToken();
    pending.resolve(Response.json({ token: token("signed-out", 600) }));

    await expect(request).rejects.toMatchObject({ name: "AbortError" });
    expect(transport).toHaveBeenCalledTimes(1);
  });

  it("passes ETags through and returns an explicit 304 result", async () => {
    setAccessToken(token("reader", 600));
    const etag = 'W/"shelf-42"';
    const transport = vi.fn(async (request: Request) => {
      expect(request.url).toMatch(/\/api\/v1\/spaces\/space-1\/shelf$/);
      if (request.headers.has("If-None-Match")) {
        expect(request.headers.get("If-None-Match")).toBe(etag);
        return new Response(null, { status: 304, headers: { ETag: etag } });
      }
      return Response.json({ books: [], revision: "42" }, { headers: { ETag: etag } });
    });
    vi.stubGlobal("fetch", transport);

    await expect(getShelfSnapshot("space-1"))
      .resolves.toEqual({ status: 200, etag, snapshot: { books: [], revision: "42" } });
    await expect(getShelfSnapshot("space-1", { etag }))
      .resolves.toEqual({ status: 304, etag });
    expect(transport).toHaveBeenCalledTimes(2);
  });

  it("wraps non-JSON errors on the public health route without refreshing", async () => {
    const transport = vi.fn(async (request: Request) => {
      expect(request.url).toMatch(/\/api\/v1\/health$/);
      expect(request.headers.has("Authorization")).toBe(false);
      return new Response("<h1>Bad gateway</h1>", { status: 502 });
    });
    vi.stubGlobal("fetch", transport);

    const request = api.GET("/health");
    await expect(request).rejects.toBeInstanceOf(ApiError);
    await expect(request).rejects.toMatchObject({ status: 502, code: "unexpected_response" });
    expect(transport).toHaveBeenCalledTimes(1);
  });
});
