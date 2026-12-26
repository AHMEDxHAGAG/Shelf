import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, api, clearAccessToken, confirmSession, fetchPrivatePdfRange, getShelfSnapshot, onSessionInvalidated, setAccessToken } from "../src/api/client";

function token(sub: string, seconds: number, serial = "initial") {
  return `header.${btoa(JSON.stringify({ sub, serial, exp: Date.now() / 1000 + seconds })).replace(/=+$/, "")}.signature`;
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
  it("keeps a presence release alive through authenticated request reconstruction", async () => {
    confirmSession("reader", setAccessToken(token("reader", 600), "reader"));
    const fetch = vi.fn(async (request: Request) => {
      expect(request.keepalive).toBe(true);
      return new Response(null, { status: 204 });
    });
    vi.stubGlobal("fetch", fetch);
    await api.DELETE("/spaces/{spaceId}/presence/{sessionId}", {
      params: { path: { spaceId: "s1", sessionId: "tab" } }, keepalive: true,
    });
    expect(fetch).toHaveBeenCalledOnce();
  });

  const pdfRangeParams = { spaceId: "s1", bookId: "b1", editionId: "e1", pdfId: "pdf1", start: 0, end: 3, expectedTotalSize: 4 };
  const pdfResponse = () => new Response(new Uint8Array([1, 2, 3, 4]), { status: 206, headers: { "Content-Range": "bytes 0-3/4", "X-Shelf-Pdf-Id": "pdf1" } });

  it("keeps in-flight private PDF reads alive when the same user's token rotates", async () => {
    const generation = setAccessToken(token("reader", 600), "reader");
    confirmSession("reader", generation);
    const pending = pendingResponse();
    vi.stubGlobal("fetch", vi.fn(() => pending.promise));
    const invalidated = vi.fn();
    const unsubscribe = onSessionInvalidated(invalidated);
    try {
      const request = fetchPrivatePdfRange(pdfRangeParams);
      expect(setAccessToken(token("reader", 600, "rotated"), "reader")).toBe(generation);
      pending.resolve(pdfResponse());
      await expect(request).resolves.toMatchObject({ data: new Uint8Array([1, 2, 3, 4]) });
      expect(invalidated).not.toHaveBeenCalled();
    } finally { unsubscribe(); }
  });

  it("silently refreshes a stale private PDF token once and preserves the reader session", async () => {
    confirmSession("reader", setAccessToken(token("reader", 600), "reader"));
    const fresh = token("reader", 600, "fresh");
    const invalidated = vi.fn();
    const unsubscribe = onSessionInvalidated(invalidated);
    const transport = vi.fn(async (request: Request) => {
      if (request.url.endsWith("/auth/token")) return Response.json({ token: fresh });
      return request.headers.get("Authorization") === `Bearer ${fresh}` ? pdfResponse() : unauthenticated();
    });
    vi.stubGlobal("fetch", transport);
    try {
      await expect(fetchPrivatePdfRange(pdfRangeParams)).resolves.toMatchObject({ start: 0, end: 3 });
      expect(transport).toHaveBeenCalledTimes(3);
      expect(invalidated).not.toHaveBeenCalled();
    } finally { unsubscribe(); }
  });

  it("aborts private PDF reads and invalidates the reader for an actual account switch", async () => {
    confirmSession("reader", setAccessToken(token("reader", 600), "reader"));
    const pending = pendingResponse();
    vi.stubGlobal("fetch", () => pending.promise);
    const invalidated = vi.fn();
    const unsubscribe = onSessionInvalidated(invalidated);
    try {
      const request = fetchPrivatePdfRange(pdfRangeParams);
      setAccessToken(token("other", 600), "other");
      pending.resolve(pdfResponse());
      await expect(request).rejects.toMatchObject({ name: "AbortError" });
      expect(invalidated).toHaveBeenCalledExactlyOnceWith("subject_changed");
    } finally { unsubscribe(); }
  });
  it("shares refresh before expiry and lets one request cancel its wait", async () => {
    confirmSession("reader", setAccessToken(token("reader", 5), "reader"));
    const fresh = token("reader", 600, "refreshed");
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
    const old = token("reader", 600);
    const fresh = token("reader", 600, "refreshed");
    confirmSession("reader", setAccessToken(old, "reader"));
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
    const settled = await Promise.allSettled([first, second]);
    expect(settled).toEqual(expect.arrayContaining([
      { status: "rejected", reason: expect.objectContaining({ name: "ApiError", status: 401, requestId: "req-1" }) },
      { status: "rejected", reason: expect.objectContaining({ name: "AbortError" }) },
    ]));

    expect(refresh).toHaveBeenCalledTimes(1);
    expect(mutationBodies).toHaveLength(4);
    expect(mutationBodies.filter((body) => (body as { name: string }).name === "Books"))
      .toHaveLength(2);
    expect(mutationBodies.filter((body) => (body as { name: string }).name === "Comics"))
      .toHaveLength(2);
  });

  it("invalidates a proactive refresh with a different subject before any shelf dispatch", async () => {
    confirmSession("reader", setAccessToken(token("reader", 5), "reader"));
    const onInvalidation = vi.fn();
    const unsubscribe = onSessionInvalidated(onInvalidation);
    const transport = vi.fn(async (request: Request) => {
      expect(new URL(request.url).pathname).toBe("/api/auth/token");
      return Response.json({ token: token("another-reader", 600) });
    });
    vi.stubGlobal("fetch", transport);
    try {
      await expect(api.GET("/spaces")).rejects.toMatchObject({ name: "AbortError" });
      expect(transport).toHaveBeenCalledOnce();
      expect(onInvalidation).toHaveBeenCalledExactlyOnceWith("subject_changed");
    } finally {
      unsubscribe();
    }
  });

  it("discards an in-flight refresh if the session is cleared", async () => {
    confirmSession("reader", setAccessToken(token("reader", 5), "reader"));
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
    confirmSession("reader", setAccessToken(token("reader", 600), "reader"));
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

  it("follows next_cursor across shelf snapshot pages, retries on revision change, and rejects repeated cursors", async () => {
    confirmSession("reader", setAccessToken(token("reader", 600), "reader"));
    const etag = 'W/"shelf-10"';
    const book1 = { id: "b1", title: "First", author: "A", cover: null, version: "1", readers: [] };
    const book2 = { id: "b2", title: "Second", author: "B", cover: null, version: "1", readers: [] };
    const book3 = { id: "b3", title: "Third", author: "C", cover: null, version: "1", readers: [] };

    const matchingTransport = vi.fn(async (request: Request) => {
      const url = new URL(request.url);
      if (!url.searchParams.has("cursor")) {
        return Response.json({ books: [book1], revision: "10", next_cursor: "c1" }, { headers: { ETag: etag } });
      }
      expect(url.searchParams.get("cursor")).toBe("c1");
      return Response.json({ books: [book2], revision: "10" }, { headers: { ETag: 'W/"shelf-10-p2"' } });
    });
    vi.stubGlobal("fetch", matchingTransport);

    await expect(getShelfSnapshot("space-1")).resolves.toEqual({
      status: 200,
      etag,
      snapshot: { revision: "10", books: [book1, book2] },
    });
    expect(matchingTransport).toHaveBeenCalledTimes(2);

    // Revision changes mid-pagination: must NOT combine mixed revisions; retries cleanly from page 1.
    let attempt = 0;
    const retriedTransport = vi.fn(async (request: Request) => {
      const url = new URL(request.url);
      if (!url.searchParams.has("cursor")) {
        attempt += 1;
        if (attempt === 1) {
          return Response.json({ books: [book1], revision: "10", next_cursor: "c1" }, { headers: { ETag: etag } });
        }
        return Response.json({ books: [book1, book3], revision: "11" }, { headers: { ETag: 'W/"shelf-11"' } });
      }
      return Response.json({ books: [book2], revision: "11" }, { headers: { ETag: 'W/"shelf-11-p2"' } });
    });
    vi.stubGlobal("fetch", retriedTransport);

    await expect(getShelfSnapshot("space-1")).resolves.toEqual({
      status: 200,
      etag: 'W/"shelf-11"',
      snapshot: { revision: "11", books: [book1, book3] },
    });
    expect(retriedTransport).toHaveBeenCalledTimes(3);

    // Repeated cursor is detected and rejected cleanly.
    const loopTransport = vi.fn(async () =>
      Response.json({ books: [book1], revision: "12", next_cursor: "loop-c" }, { headers: { ETag: 'W/"shelf-12"' } }),
    );
    vi.stubGlobal("fetch", loopTransport);
    await expect(getShelfSnapshot("space-1")).rejects.toMatchObject({ code: "unexpected_response" });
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

  it("preserves query_too_short code and server message on 400 search errors", async () => {
    confirmSession("reader", setAccessToken(token("reader", 600), "reader"));
    const message = "Search queries need at least 3 characters. Try a longer title, author, or ISBN.";
    const transport = vi.fn(async (request: Request) => {
      expect(request.url).toMatch(/\/api\/v1\/spaces\/space-1\/search\?q=ab$/);
      return Response.json(
        { error: { code: "query_too_short", message, request_id: "req-short" } },
        { status: 400 },
      );
    });
    vi.stubGlobal("fetch", transport);

    const request = api.GET("/spaces/{spaceId}/search", {
      params: { path: { spaceId: "space-1" }, query: { q: "ab" } },
    });
    await expect(request).rejects.toBeInstanceOf(ApiError);
    await expect(request).rejects.toMatchObject({
      status: 400,
      code: "query_too_short",
      message,
      requestId: "req-short",
    });
    expect(transport).toHaveBeenCalledTimes(1);
  });
});
