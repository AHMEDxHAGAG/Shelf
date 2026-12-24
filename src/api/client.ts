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
  not_found: true,
  unavailable: true,
  invite_unavailable: true,
  duplicate_book: true,
  possible_duplicate: true,
  identity_conflict: true,
  deleted_match: true,
  restore_conflict: true,
  confirmation_required: true,
  last_owner: true,
  stale_version: true,
  handle_taken: true,
  too_large: true,
  unsupported_media: true,
  invalid_input: true,
  rate_limited: true,
  provider_failure: true,
  temporarily_unavailable: true,
  internal_error: true,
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
  clearAccessToken();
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

async function fetchShelf(request: Request): Promise<Response> {
  const url = new URL(request.url);
  if (url.origin !== origin || !url.pathname.startsWith("/api/v1/")) {
    throw new Error("Shelf API requests must use the same-origin API");
  }
  if (url.pathname === "/api/v1/health") {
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
  request = new Request(request, { signal });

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
      try {
        const result: unknown = await Reflect.apply(call, client, args);
        if (path !== "/health") expected.controller.signal.throwIfAborted();
        return result;
      } catch (error) {
        if (path !== "/health" && !(error instanceof ApiError && error.status === 401)) {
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

export async function getShelfSnapshot(
  spaceId: string,
  { etag, signal }: { etag?: string; signal?: AbortSignal } = {},
): Promise<ShelfSnapshotResult> {
  const { data, response } = await api.GET("/spaces/{spaceId}/shelf", {
    params: {
      path: { spaceId },
      header: etag ? { "If-None-Match": etag } : undefined,
    },
    cache: "no-store",
    signal,
  });
  if (response.status === 304) {
    return { status: 304, etag: response.headers.get("ETag") ?? etag ?? null };
  }
  if (response.status !== 200 || !data) {
    throw new ApiError(response, { code: "unexpected_response", message: "Missing shelf snapshot" });
  }
  return { status: 200, etag: response.headers.get("ETag"), snapshot: data };
}
