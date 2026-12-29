import createClient from "openapi-fetch";
import type { components, paths } from "./generated/schema";

type AuthPath = Extract<keyof paths, `/auth/${string}`>;
type ShelfPaths = Omit<paths, AuthPath>;
type ShelfError = components["schemas"]["ErrorResponse"]["error"];
type ErrorPayload =
  | ShelfError
  | { code: "auth_error"; message: string; upstreamCode?: string }
  | { code: "unexpected_response"; message: string };

const shelfErrorCodes = {
  malformed: true,
  query_too_short: true,
  unauthenticated: true,
  forbidden: true,
  room_permission_denied: true,
  not_found: true,
  unavailable: true,
  invite_unavailable: true,
  space_full: true,
  duplicate_book: true,
  duplicate_collection: true,
  possible_duplicate: true,
  identity_conflict: true,
  deleted_match: true,
  restore_conflict: true,
  confirmation_required: true,
  last_owner: true,
  last_edition: true,
  stale_version: true,
  active_session_exists: true,
  handle_taken: true,
  too_large: true,
  unsupported_media: true,
  invalid_input: true,
  rate_limited: true,
  provider_failure: true,
  temporarily_unavailable: true,
  internal_error: true,
  last_admin: true,
  account_suspended: true,
  signups_disabled: true,
  invites_disabled: true,
} satisfies Record<ShelfError["code"], true>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

export class ApiError extends Error {
  constructor(
    public readonly response: Response,
    public readonly payload: ErrorPayload,
  ) {
    super(payload.message);
    this.name = "ApiError";
  }

  get status() {
    return this.response.status;
  }

  get code() {
    return this.payload.code;
  }

  get requestId() {
    return "request_id" in this.payload ? this.payload.request_id : undefined;
  }

  static async fromResponse(response: Response): Promise<ApiError> {
    let body: unknown;
    try {
      body = await response.json();
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
    }

    if (isRecord(body)) {
      const { error } = body;
      if (
        isRecord(error) &&
        typeof error.code === "string" &&
        Object.hasOwn(shelfErrorCodes, error.code) &&
        typeof error.message === "string" &&
        typeof error.request_id === "string"
      ) {
        return new ApiError(response, error as ShelfError);
      }
      if (typeof body.message === "string") {
        const upstreamCode = typeof body.code === "string" ? body.code : undefined;
        return new ApiError(response, { code: "auth_error", message: body.message, upstreamCode });
      }
    }

    return new ApiError(response, {
      code: "unexpected_response",
      message: `Request failed (HTTP ${response.status})`,
    });
  }
}

type AccessToken = { value: string; subject: string; expiresAt: number };
type Session = {
  generation: number;
  controller: AbortController;
  subject: string | null;
  synchronized: boolean;
  token: AccessToken | null;
  refresh?: Promise<AccessToken | null>;
};

const refreshLeadTime = 30_000;
const origin = globalThis.location?.origin ?? "";
let session: Session = {
  generation: 0, controller: new AbortController(), subject: null, synchronized: false, token: null,
};
const sessionEvents = new EventTarget();

// Rotated on sign-out or account change, stable across access-token refreshes.
export function sessionSignal() {
  return session.controller.signal;
}

export function isCurrentSubject(subject: string, boardSpace?: string) {
  if (boardSpace === "midnight-shelf" && subject === "library-guest") return session.subject === null;
  return session.synchronized && session.subject === subject;
}

export function onSessionInvalidated(listener: (reason: "unauthorized" | "subject_changed") => void) {
  const handle = (event: Event) => listener(event.type === "subject_changed" ? "subject_changed" : "unauthorized");
  sessionEvents.addEventListener("unauthorized", handle);
  sessionEvents.addEventListener("subject_changed", handle);
  return () => {
    sessionEvents.removeEventListener("unauthorized", handle);
    sessionEvents.removeEventListener("subject_changed", handle);
  };
}

function readAccessToken(value: string): AccessToken {
  // The server verifies JWT signatures. These claims bind client state and schedule refresh.
  const parts = value.split(".");
  if (parts.length === 3 && /^[A-Za-z0-9_-]+$/.test(parts[1] ?? "")) {
    try {
      const bytes = Uint8Array.from(atob(parts[1]!.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
      const claims: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
      if (isRecord(claims) && typeof claims.sub === "string" && claims.sub.trim() &&
        typeof claims.exp === "number" && Number.isFinite(claims.exp * 1000)) {
        return { value, subject: claims.sub, expiresAt: claims.exp * 1000 };
      }
    } catch {
      // Reject malformed base64url, UTF-8 and JSON alike.
    }
  }
  throw new Error("Access token is missing a valid subject or expiry");
}

function sessionChanged() {
  return new DOMException("The Shelf session changed", "AbortError");
}

export function clearAccessToken() {
  const previous = session;
  session = {
    generation: previous.generation + 1,
    controller: new AbortController(),
    subject: null,
    synchronized: false,
    token: null,
  };
  previous.token = null;
  previous.controller.abort(sessionChanged());
  return session.generation;
}

function invalidateSession(reason: "unauthorized" | "subject_changed") {
  clearAccessToken();
  sessionEvents.dispatchEvent(new Event(reason));
}

export function setAccessToken(value: string, expectedSubject: string, rehydrateOnMismatch = true) {
  const token = readAccessToken(value);
  if (token.subject !== expectedSubject) {
    if (rehydrateOnMismatch) invalidateSession("subject_changed");
    else clearAccessToken();
    throw sessionChanged();
  }
  // Refreshing the same identity must keep requests and private reader drafts alive.
  // A different identity still aborts every request bound to the previous account.
  if (session.subject === token.subject) {
    session.token = token;
    return session.generation;
  }
  if (session.subject !== null) invalidateSession("subject_changed");
  else clearAccessToken();
  session.subject = token.subject;
  session.token = token;
  return session.generation;
}

export function confirmSession(subject: string, generation: number, rehydrateOnMismatch = true) {
  if (session.generation !== generation) throw sessionChanged();
  if (session.subject !== subject) {
    if (rehydrateOnMismatch) invalidateSession("subject_changed");
    else clearAccessToken();
    throw sessionChanged();
  }
  session.synchronized = true;
}

async function checkedResponse(response: Response): Promise<Response> {
  if (response.ok || response.status === 304) return response;
  throw await ApiError.fromResponse(response);
}

export const authApi = createClient<Pick<paths, AuthPath>>({
  baseUrl: `${origin}/api`,
  credentials: "same-origin",
  cache: "no-store",
  referrerPolicy: "no-referrer",
  fetch: async (request) => checkedResponse(await fetch(request)),
});

function refreshAccessToken(expected: Session): Promise<AccessToken | null> {
  if (!expected.refresh) {
    expected.refresh = authApi.GET("/auth/token", {
      signal: AbortSignal.any([expected.controller.signal, AbortSignal.timeout(10_000)]),
    }).then(({ data, response }) => {
      expected.controller.signal.throwIfAborted();
      if (!data?.token) throw new Error(`Auth token response is missing a token (HTTP ${response.status})`);
      const replacement = readAccessToken(data.token);
      if (replacement.subject !== expected.subject) {
        invalidateSession("subject_changed");
        throw sessionChanged();
      }
      expected.token = replacement;
      return replacement;
    }).catch((error: unknown) => {
      expected.controller.signal.throwIfAborted();
      if (error instanceof ApiError && error.status === 401) {
        expected.token = null;
        return null;
      }
      throw error;
    }).finally(() => {
      expected.refresh = undefined;
    });
  }
  return expected.refresh;
}

function waitForToken(promise: Promise<AccessToken | null>, signal: AbortSignal) {
  // A caller can cancel its wait while other callers share the refresh.
  return new Promise<AccessToken | null>((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
    if (signal.aborted) abort();
  });
}

export async function fetchShelf(request: Request): Promise<Response> {
  const url = new URL(request.url);
  if (url.origin !== origin || !url.pathname.startsWith("/api/v1/")) {
    throw new Error("Shelf API requests must use the same-origin API");
  }
  if (url.pathname.startsWith("/api/v1/spaces/midnight-shelf/") || url.pathname.startsWith("/api/v1/library-study/")) {
    const expected = session;
    const { libraryRequest } = await import("@/features/publicLibrary/adapter");
    expected.controller.signal.throwIfAborted();
    if (expected.subject && !expected.synchronized) throw sessionChanged();
    return checkedResponse(await libraryRequest(request, expected.subject, expected.controller.signal));
  }
  if (url.pathname === "/api/v1/discover" || url.pathname.startsWith("/api/v1/discover/") || url.pathname === "/api/v1/health" || url.pathname === "/api/v1/invites/preview") {
    return checkedResponse(await fetch(request));
  }

  const expected = session;
  const signal = AbortSignal.any([expected.controller.signal, request.signal]);
  signal.throwIfAborted();
  if (!expected.subject || (!expected.synchronized && url.pathname !== "/api/v1/me/sync")) {
    throw sessionChanged();
  }
  let token = expected.token;
  if (!token || (expected.synchronized && token.expiresAt - Date.now() <= refreshLeadTime)) {
    token = await waitForToken(refreshAccessToken(expected), signal);
  }
  signal.throwIfAborted();
  if (!token) {
    invalidateSession("unauthorized");
    throw sessionChanged();
  }
  request.headers.set("Authorization", `Bearer ${token.value}`);
  request = new Request(request, { signal, keepalive: request.keepalive });

  // Copy the request before fetching so JSON and binary mutations can be retried.
  const retry = request.clone();
  try {
    let response = await fetch(request);
    signal.throwIfAborted();
    if (response.status === 401 && expected.synchronized) {
      const replacement = expected.token !== token
        ? expected.token
        : await waitForToken(refreshAccessToken(expected), signal);
      signal.throwIfAborted();
      if (replacement) {
        void response.body?.cancel().catch(() => {});
        retry.headers.set("Authorization", `Bearer ${replacement.value}`);
        response = await fetch(retry);
        signal.throwIfAborted();
      }
    }
    if (response.status === 401) {
      const error = await ApiError.fromResponse(response);
      signal.throwIfAborted();
      invalidateSession("unauthorized");
      throw error;
    }
    return await checkedResponse(response);
  } finally {
    if (!retry.bodyUsed) void retry.body?.cancel().catch(() => {});
  }
}

export const libraryStudyApi = createClient<ShelfPaths>({
 baseUrl: origin+"/api/v1",fetch:request=>fetchShelf(new Request(request.url.replace("/api/v1/study/","/api/v1/library-study/"),request))
});
const shelfClient = createClient<ShelfPaths>({
  baseUrl: `${origin}/api/v1`,
  credentials: "same-origin",
  cache: "no-store",
  redirect: "error",
  fetch: fetchShelf,
});

// Guard the parsed result as well as the transport. An account change can
// happen after fetch resolves its headers, while the client is reading JSON.
export const api = new Proxy(shelfClient, {
  get(client, method, receiver) {
    const call = Reflect.get(client, method, receiver);
    if (typeof method !== "string" || !/^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS|TRACE|request)$/.test(method)) {
      return call;
    }
    return async (...args: unknown[]) => {
      const expected = session;
      const path = args[method === "request" ? 1 : 0];
      const anonymous = path === "/health" || path === "/invites/preview" || path === "/discover" || path === "/discover/{slug}";
      try {
        const result: unknown = await Reflect.apply(call, client, args);
        if (!anonymous) expected.controller.signal.throwIfAborted();
        return result;
      } catch (error) {
        if (!anonymous && !(error instanceof ApiError && error.status === 401)) {
          expected.controller.signal.throwIfAborted();
        }
        throw error;
      }
    };
  },
});

type ShelfSnapshotResult =
  | { status: 200; etag: string | null; snapshot: components["schemas"]["Snapshot"] }
  | { status: 304; etag: string | null };

const maxShelfSnapshotPages = 40;
const maxShelfRevisionRetries = 3;

export async function getShelfSnapshot(
  spaceId: string,
  { etag, signal }: { etag?: string; signal?: AbortSignal } = {},
): Promise<ShelfSnapshotResult> {
  let attemptEtag = etag;
  for (let attempt = 0; attempt < maxShelfRevisionRetries; attempt += 1) {
    const { data, response } = await api.GET("/spaces/{spaceId}/shelf", {
      params: {
        path: { spaceId },
        header: attemptEtag ? { "If-None-Match": attemptEtag } : undefined,
      },
      cache: "no-store",
      signal,
    });
    if (response.status === 304) {
      return { status: 304, etag: response.headers.get("ETag") ?? attemptEtag ?? null };
    }
    if (response.status !== 200 || !data) {
      throw new ApiError(response, { code: "unexpected_response", message: "Missing shelf snapshot" });
    }
    const firstEtag = response.headers.get("ETag");
    let nextCursor: string | null = data.next_cursor ?? null;
    if (!nextCursor) {
      return { status: 200, etag: firstEtag, snapshot: data };
    }

    const books = [...data.books];
    const seenCursors = new Set<string>();
    let pagesFetched = 1;
    let revisionChanged = false;

    while (nextCursor) {
      if (seenCursors.has(nextCursor)) {
        throw new ApiError(response, {
          code: "unexpected_response",
          message: "Could not load a coherent shelf snapshot (repeated cursor).",
        });
      }
      if (pagesFetched >= maxShelfSnapshotPages) {
        throw new ApiError(response, {
          code: "unexpected_response",
          message: "Could not load the complete shelf snapshot (page limit reached).",
        });
      }
      seenCursors.add(nextCursor);
      const cursor: string = nextCursor;
      const page: { data?: components["schemas"]["Snapshot"]; response: Response } =
        await api.GET("/spaces/{spaceId}/shelf", {
          params: {
            path: { spaceId },
            query: { cursor },
          },
          cache: "no-store",
          signal,
        });
      if (page.response.status !== 200 || !page.data) {
        throw new ApiError(page.response, { code: "unexpected_response", message: "Missing shelf snapshot page" });
      }
      if (page.data.revision !== data.revision) {
        revisionChanged = true;
        break;
      }
      books.push(...page.data.books);
      nextCursor = page.data.next_cursor ?? null;
      pagesFetched += 1;
    }

    if (!revisionChanged) {
      return {
        status: 200,
        etag: firstEtag,
        snapshot: { revision: data.revision, books },
      };
    }
    // Revision changed mid-pagination: restart cleanly from page 1 without stale ETag.
    attemptEtag = undefined;
  }

  throw new ApiError(new Response(null, { status: 409 }), {
    code: "unexpected_response",
    message: "The shelf changed repeatedly while loading. Please retry.",
  });
}

export interface PdfRangeChunk {
  start: number;
  end: number;
  data: Uint8Array;
}

export async function fetchPrivatePdfRange(params: {
  spaceId: string;
  bookId: string;
  editionId: string;
  pdfId: string;
  start: number;
  end: number;
  expectedTotalSize: number;
  signal?: AbortSignal;
}): Promise<PdfRangeChunk> {
  const { spaceId, bookId, editionId, pdfId, start, end, expectedTotalSize, signal } = params;
  const path =
    `/api/v1/spaces/${encodeURIComponent(spaceId)}/books/${encodeURIComponent(bookId)}` +
    `/editions/${encodeURIComponent(editionId)}/pdf/content?pdf_id=${encodeURIComponent(pdfId)}`;
  const request = new Request(`${origin}${path}`, {
    method: "GET",
    headers: {
      Range: `bytes=${start}-${end}`,
    },
    credentials: "same-origin",
    cache: "no-store",
    redirect: "error",
    referrerPolicy: "no-referrer",
    signal,
  });
  const response = await fetchShelf(request);

  const servedPdfId = response.headers.get("X-Shelf-Pdf-Id");
  if (servedPdfId !== pdfId) {
    throw new Error("Private PDF identity changed while reading. Reopen the reader.");
  }

  const data = new Uint8Array(await response.arrayBuffer());

  if (response.status === 206) {
    const contentRange = response.headers.get("Content-Range") ?? "";
    const match = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(contentRange.trim());
    if (!match) {
      throw new Error("Malformed Content-Range header on private PDF response.");
    }
    const rangeStart = Number(match[1]);
    const rangeEnd = Number(match[2]);
    const total = Number(match[3]);
    const expectedLen = rangeEnd - rangeStart + 1;
    if (
      rangeStart !== start ||
      rangeEnd < rangeStart ||
      rangeEnd > end ||
      total !== expectedTotalSize ||
      data.byteLength !== expectedLen
    ) {
      throw new Error("Truncated or mismatched byte range returned for private PDF.");
    }
    return { start: rangeStart, end: rangeEnd, data };
  }

  if (response.status === 200) {
    if (start !== 0 || data.byteLength !== expectedTotalSize) {
      throw new Error("Unexpected full-body response length for private PDF.");
    }
    return { start: 0, end: expectedTotalSize - 1, data };
  }

  throw new Error(`Unexpected private PDF response status (HTTP ${response.status}).`);
}
