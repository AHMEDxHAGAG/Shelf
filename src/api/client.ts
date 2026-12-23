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
  unauthenticated: true,
  forbidden: true,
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

type AccessToken = { value: string; expiresAt: number };
const refreshLeadTime = 30_000;
const origin = globalThis.location?.origin ?? "";
let accessToken: AccessToken | null = null;
let refreshFlight: Promise<AccessToken | null> | undefined;
let sessionVersion = 0;
const unauthorized = new EventTarget();

export function onUnauthorized(listener: () => void) {
  unauthorized.addEventListener("unauthorized", listener);
  return () => unauthorized.removeEventListener("unauthorized", listener);
}

function readAccessToken(value: string): AccessToken {
  // The server verifies JWTs. The client reads expiry to schedule refresh.
  const payload = value.split(".")[1];
  if (payload) {
    try {
      const claims: unknown = JSON.parse(atob(payload.replace(/-/g, "+").replace(/_/g, "/")));
      if (isRecord(claims) && typeof claims.exp === "number" && Number.isFinite(claims.exp * 1000)) {
        return { value, expiresAt: claims.exp * 1000 };
      }
    } catch (error) {
      if (!(error instanceof SyntaxError || error instanceof DOMException)) throw error;
    }
  }
  throw new Error("Access token is missing a valid expiry");
}

export function setAccessToken(value: string) {
  accessToken = readAccessToken(value);
  refreshFlight = undefined;
  sessionVersion += 1;
}

export function clearAccessToken() {
  accessToken = null;
  refreshFlight = undefined;
  sessionVersion += 1;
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

function refreshAccessToken(): Promise<AccessToken | null> {
  if (!refreshFlight) {
    const version = sessionVersion;
    refreshFlight = authApi.GET("/auth/token", { signal: AbortSignal.timeout(10_000) })
      .then(({ data, response }) => {
        if (version !== sessionVersion) return null;
        if (!data?.token) throw new Error(`Auth token response is missing a token (HTTP ${response.status})`);
        accessToken = readAccessToken(data.token);
        return accessToken;
      })
      .catch((error: unknown) => {
        if (version !== sessionVersion) return null;
        if (error instanceof ApiError && error.status === 401) {
          accessToken = null;
          return null;
        }
        throw error;
      })
      .finally(() => {
        if (version === sessionVersion) refreshFlight = undefined;
      });
  }
  return refreshFlight;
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

function assertCurrentSession(version: number, signal: AbortSignal) {
  signal.throwIfAborted();
  if (version !== sessionVersion) {
    throw new DOMException("The Shelf session changed", "AbortError");
  }
}

async function fetchShelf(request: Request): Promise<Response> {
  const url = new URL(request.url);
  if (url.origin !== origin || !url.pathname.startsWith("/api/v1/")) {
    throw new Error("Shelf API requests must use the same-origin API");
  }
  if (url.pathname === "/api/v1/health") {
    return checkedResponse(await fetch(request));
  }

  const version = sessionVersion;
  const { signal } = request;
  signal.throwIfAborted();
  let token = accessToken;
  if (!token || token.expiresAt - Date.now() <= refreshLeadTime) {
    token = await waitForToken(refreshAccessToken(), signal);
  }
  assertCurrentSession(version, signal);
  request.headers.delete("Authorization");
  if (token) request.headers.set("Authorization", `Bearer ${token.value}`);

  // Copy the request before fetching so JSON and binary mutations can be retried.
  const retry = request.clone();
  try {
    let response = await fetch(request);
    assertCurrentSession(version, signal);
    if (response.status === 401 && token) {
      const replacement = accessToken !== token
        ? accessToken
        : await waitForToken(refreshAccessToken(), signal);
      assertCurrentSession(version, signal);
      if (replacement) {
        void response.body?.cancel().catch(() => {});
        retry.headers.set("Authorization", `Bearer ${replacement.value}`);
        response = await fetch(retry);
        signal.throwIfAborted();
        if (response.status !== 401) assertCurrentSession(version, signal);
      }
    }
    if (response.status === 401) {
      if (version === sessionVersion) {
        clearAccessToken();
        unauthorized.dispatchEvent(new Event("unauthorized"));
      }
      throw await ApiError.fromResponse(response);
    }
    return checkedResponse(response);
  } finally {
    if (!retry.bodyUsed) void retry.body?.cancel().catch(() => {});
  }
}

export const api = createClient<ShelfPaths>({
  baseUrl: `${origin}/api/v1`,
  credentials: "same-origin",
  cache: "no-store",
  redirect: "error",
  fetch: fetchShelf,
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
