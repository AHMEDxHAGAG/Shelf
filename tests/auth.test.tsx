import "./setup-jest-dom";
import { StrictMode } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api, clearAccessToken } from "../src/api/client";
import App from "../src/App";
import { AuthProvider, SignInScreen, useAuth } from "../src/auth";

function makeJwt(sub: string, seconds = 600) {
  const payload = btoa(JSON.stringify({ sub, exp: Math.floor(Date.now() / 1000) + seconds })).replace(
    /=+$/,
    "",
  );
  return `header.${payload}.signature`;
}

function AuthConsumer() {
  const { status, profile, signOut } = useAuth();
  if (status === "loading") return <p>Checking session...</p>;
  if (status === "unauthenticated") return <SignInScreen callbackURL="/spaces" />;
  return (
    <div>
      <p>Signed in as {profile?.display_name}</p>
      {profile?.avatar_url ? (
        <img src={profile.avatar_url} alt="avatar" referrerPolicy="no-referrer" />
      ) : null}
      <button type="button" onClick={() => void signOut()}>
        Log out
      </button>
    </div>
  );
}

afterEach(() => {
  cleanup();
  clearAccessToken();
  vi.unstubAllGlobals();
  localStorage.clear();
  window.history.replaceState(null, "", "/");
});

describe("AuthProvider and SignInScreen", () => {
  it("exchanges neon_auth_session_verifier, strips it, fetches token, and syncs profile", async () => {
    window.history.replaceState(null, "", "/shelf?neon_auth_session_verifier=ver_123&tab=list");
    const replaceStateSpy = vi.spyOn(window.history, "replaceState");
    const jwt = makeJwt("user_1");
    let syncAuthHeader: string | null = null;
    let sessionRequestURL = "";
    let sessionCredentials: RequestCredentials | undefined;
    let sessionRequests = 0;
    let referrerPolicy: ReferrerPolicy | undefined;

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = input instanceof Request ? input.url : String(input);
        if (url.includes("/api/auth/get-session")) {
          sessionRequests += 1;
          sessionRequestURL = url;
          sessionCredentials = input instanceof Request ? input.credentials : init?.credentials;
          referrerPolicy = input instanceof Request ? input.referrerPolicy : init?.referrerPolicy;
          return Response.json({
            session: {
              id: "sess_1",
              userId: "user_1",
              token: "cookie_tok",
              expiresAt: "2030-01-01T00:00:00Z",
              createdAt: "2026-01-01T00:00:00Z",
              updatedAt: "2026-01-01T00:00:00Z",
            },
            user: {
              id: "user_1",
              name: "Ada Lovelace",
              email: "ada@example.com",
              emailVerified: true,
              createdAt: "2026-01-01T00:00:00Z",
              updatedAt: "2026-01-01T00:00:00Z",
            },
          });
        }
        if (url.includes("/api/auth/token")) {
          return Response.json({ token: jwt });
        }
        if (url.includes("/api/v1/me/sync")) {
          syncAuthHeader =
            input instanceof Request
              ? input.headers.get("Authorization")
              : new Headers(init?.headers).get("Authorization");
          return Response.json({
            id: "user_1",
            display_name: "Ada Lovelace",
            avatar_url: "https://lh3.googleusercontent.com/ada.png",
          });
        }
        throw new Error(`Unexpected fetch: ${url}`);
      }),
    );

    render(
      <StrictMode>
        <AuthProvider>
          <AuthConsumer />
        </AuthProvider>
      </StrictMode>,
    );

    await screen.findByText("Signed in as Ada Lovelace");
    expect(sessionRequestURL).toContain("neon_auth_session_verifier=ver_123");
    expect(sessionCredentials).toBe("include");
    expect(referrerPolicy).toBe("no-referrer");
    expect(sessionRequests).toBe(1);
    expect(syncAuthHeader).toBe(`Bearer ${jwt}`);
    expect(window.location.search).toBe("?tab=list");
    expect(replaceStateSpy).toHaveBeenCalled();
  });

  it("renders Google-only SignInScreen when signed out and starts social sign-in", async () => {
    const navigate = vi.fn();
    let capturedBody: unknown = null;

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = input instanceof Request ? input.url : String(input);
        if (url.includes("/api/auth/get-session")) {
          return Response.json(null);
        }
        if (url.includes("/api/auth/sign-in/social")) {
          capturedBody = JSON.parse(String(init?.body ?? "{}"));
          return Response.json({
            url: "https://accounts.google.com/o/oauth2/v2/auth?state=abc",
            redirect: true,
          });
        }
        throw new Error(`Unexpected fetch: ${url}`);
      }),
    );

    render(
      <AuthProvider onNavigate={navigate}>
        <AuthConsumer />
      </AuthProvider>,
    );

    const button = await screen.findByRole("button", { name: /continue with google/i });
    expect(document.querySelector('input[type="password"]')).toBeNull();

    fireEvent.click(button);

    await waitFor(() => {
      expect(navigate).toHaveBeenCalledWith(
        "https://accounts.google.com/o/oauth2/v2/auth?state=abc",
      );
    });
    expect(capturedBody).toEqual({
      provider: "google",
      callbackURL: "/spaces",
      disableRedirect: true,
    });
  });

  it("drops an old tab's 401 mutation and late responses when both accounts share the space", async () => {
    const ada = { id: "ada", display_name: "Ada", avatar_url: null };
    const grace = { id: "grace", display_name: "Grace", avatar_url: null };
    const tokens = { ada: makeJwt("ada"), grace: makeJwt("grace") };
    let currentAccount = ada;
    let releaseProgress!: (response: Response) => void;
    let lateSignal: AbortSignal | undefined;
    const progressResponse = new Promise<Response>((resolve) => { releaseProgress = resolve; });
    let finishSync!: (response: Response) => void;
    const graceSync = new Promise<Response>((resolve) => { finishSync = resolve; });
    const writes: string[] = [];
    const syncs: string[] = [];
    const shelfReads: Array<{ subject: string; etag: string | null }> = [];
    const params = { path: { spaceId: "shared", bookId: "shared-book" } };
    const membership = (profile: typeof ada) => ({
      profile, is_owner: false, version: "1", joined_at: "2026-12-01T00:00:00Z",
      flags: {
        can_add_books: false, can_edit_books: false, can_delete_books: false,
        can_invite: false, can_track_progress: true,
      },
    });

    localStorage.setItem("shelf.view", "list");
    window.history.replaceState(null, "", "/spaces/shared");
    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
      const path = input instanceof Request ? new URL(input.url).pathname : String(input);
      if (path === "/api/auth/get-session") {
        return Response.json({ user: currentAccount, session: { userId: currentAccount.id } });
      }
      if (path === "/api/auth/token") {
        return Response.json({ token: currentAccount.id === ada.id ? tokens.ada : tokens.grace });
      }
      if (!(input instanceof Request)) throw new Error("Unexpected request");
      const profile = input.headers.get("Authorization") === `Bearer ${tokens.ada}` ? ada : grace;
      switch (`${input.method} ${path}`) {
        case "POST /api/v1/me/sync":
          syncs.push(profile.id);
          return profile === grace ? graceSync : Response.json(profile);
        case "GET /api/v1/spaces":
          return Response.json([{ id: "shared", name: "Shared space", revision: "1", my_membership: membership(profile) }]);
        case "GET /api/v1/spaces/shared/members":
          return Response.json([membership(ada), membership(grace)]);
        case "GET /api/v1/spaces/shared/shelf":
          shelfReads.push({ subject: profile.id, etag: input.headers.get("If-None-Match") });
          return Response.json({ revision: "1", books: [{
            id: "shared-book", title: "Walden", author: "Thoreau", cover: null, version: "1",
            readers: profile === ada
              ? [{ user_id: "ada", edition_id: "e1", done: 1, total: 2, percent: 50 }]
              : [],
          }] }, { headers: { ETag: `W/"${profile.id}-1"` } });
        case "GET /api/v1/spaces/shared/books/shared-book/progress":
          lateSignal = input.signal;
          return progressResponse;
        case "PUT /api/v1/spaces/shared/books/shared-book/progress/me":
          writes.push(profile.id);
          return profile === grace
            ? Response.json({ mine: null, readers: [] })
            : Response.json({ error: { code: "unauthenticated", message: "Expired", request_id: "req" } }, { status: 401 });
        default:
          throw new Error(`Unexpected request ${path}`);
      }
    });

    render(<AuthProvider><App /></AuthProvider>);
    const bookButton = await screen.findByRole("button", { name: /Walden/ });
    expect(bookButton).toHaveAccessibleDescription(/50%/);
    const late = api.GET("/spaces/{spaceId}/books/{bookId}/progress", { params });
    const lateRejected = expect(late).rejects.toMatchObject({ name: "AbortError" });

    currentAccount = grace;
    await act(async () => {
      const edit = api.PUT("/spaces/{spaceId}/books/{bookId}/progress/me", {
        params, body: { edition_id: "e1", version: "0" },
      });
      await expect(edit).rejects.toMatchObject({ name: "AbortError" });
    });
    expect(lateSignal?.aborted).toBe(true);
    expect(writes).toEqual(["ada"]);
    expect(screen.queryByRole("button", { name: /Walden/ })).toBeNull();
    expect(syncs).toEqual(["ada", "grace"]);
    await expect(api.GET("/spaces")).rejects.toMatchObject({ name: "AbortError" });

    await act(async () => {
      finishSync(Response.json(grace));
      releaseProgress(Response.json({ mine: { user_id: "ada" }, readers: [] }));
      await lateRejected;
    });
    const rehydratedBook = await screen.findByRole("button", { name: /Walden/ });
    expect(rehydratedBook).not.toHaveAccessibleDescription();
    expect(shelfReads).toEqual([{ subject: "ada", etag: null }, { subject: "grace", etag: null }]);
    expect(writes).toEqual(["ada"]);
  });

  it("signs out, clears caches, and returns to SignInScreen", async () => {
    const onSignOut = vi.fn();
    const jwt = makeJwt("user_2");
    const calls: string[] = [];

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = input instanceof Request ? input.url : String(input);
        calls.push(url);
        if (url.includes("/api/auth/get-session")) {
          return Response.json({
            session: {
              id: "sess_2",
              userId: "user_2",
              token: "cookie_tok",
              expiresAt: "2030-01-01T00:00:00Z",
              createdAt: "2026-01-01T00:00:00Z",
              updatedAt: "2026-01-01T00:00:00Z",
            },
            user: {
              id: "user_2",
              name: "Grace Hopper",
              email: "grace@example.com",
              emailVerified: true,
              createdAt: "2026-01-01T00:00:00Z",
              updatedAt: "2026-01-01T00:00:00Z",
            },
          });
        }
        if (url.includes("/api/auth/token")) {
          return Response.json({ token: jwt });
        }
        if (url.includes("/api/v1/me/sync")) {
          return Response.json({
            id: "user_2",
            display_name: "Grace Hopper",
            avatar_url: null,
          });
        }
        if (url.includes("/api/auth/sign-out")) {
          return Response.json({ success: true });
        }
        throw new Error(`Unexpected fetch: ${url}`);
      }),
    );

    render(
      <AuthProvider onSignOut={onSignOut}>
        <AuthConsumer />
      </AuthProvider>,
    );

    await screen.findByText("Signed in as Grace Hopper");
    fireEvent.click(screen.getByRole("button", { name: /log out/i }));

    await screen.findByRole("button", { name: /continue with google/i });
    expect(onSignOut).toHaveBeenCalledTimes(1);
    expect(calls.some((url) => url.includes("/api/auth/sign-out"))).toBe(true);
  });

  it.each([
    { name: "implicit /profile", location: "/profile", callbackURL: undefined, expected: "/profile" },
    { name: "trailing slash /profile/", location: "/profile/", callbackURL: undefined, expected: "/profile" },
    { name: "implicit /u/{handle}", location: "/u/Ada_1", callbackURL: undefined, expected: "/u/ada_1" },
    { name: "trailing slash /u/{handle}/", location: "/u/Ada_1/", callbackURL: undefined, expected: "/u/ada_1" },
    {
      name: "deep link /spaces/{id}/?book=123",
      location: "/spaces/abc/?book=123",
      callbackURL: undefined,
      expected: "/spaces/abc?book=123",
    },
    {
      name: "deep link strips verifier",
      location: "/spaces/AbC/?book=123&neon_auth_session_verifier=ver_old",
      callbackURL: undefined,
      expected: "/spaces/AbC?book=123",
    },
    { name: "explicit /u/{handle}/", location: "/", callbackURL: "/u/Ada-2/", expected: "/u/ada-2" },
    {
      name: "explicit same-origin absolute",
      location: "/",
      callbackURL: `${window.location.origin}/spaces/abc/?book=123`,
      expected: "/spaces/abc?book=123",
    },
    { name: "rejects cross-origin", location: "/profile", callbackURL: "https://evil.example/profile", expected: "/" },
    { name: "rejects scheme-relative", location: "/profile", callbackURL: "//evil.example/profile", expected: "/" },
    { name: "rejects backslash", location: "/profile", callbackURL: "/\\evil.example", expected: "/" },
    { name: "rejects fragment", location: "/profile", callbackURL: "/profile#top", expected: "/" },
    { name: "rejects empty fragment", location: "/profile", callbackURL: "/profile#", expected: "/" },
    {
      name: "rejects userinfo",
      location: "/profile",
      callbackURL: `${window.location.protocol}//user:pass@${window.location.host}/profile`,
      expected: "/",
    },
    { name: "rejects dot-segment traversal", location: "/profile", callbackURL: "/spaces/abc/../profile", expected: "/" },
    { name: "rejects double trailing slash", location: "/profile", callbackURL: "/spaces/abc//", expected: "/" },
    { name: "rejects missing handle", location: "/profile", callbackURL: "/u/", expected: "/" },
    { name: "rejects invalid handle char", location: "/profile", callbackURL: "/u/ada.lovelace", expected: "/" },
    { name: "rejects encoded slash", location: "/profile", callbackURL: "/spaces/a%2fb", expected: "/" },
    { name: "rejects double slash origin path", location: "/profile", callbackURL: `${window.location.origin}//`, expected: "/" },
    { name: "rejects opaque scheme", location: "/profile", callbackURL: "javascript:alert(1)", expected: "/" },
    { name: "rejects non-root relative", location: "/profile", callbackURL: "profile", expected: "/" },
  ])("normalizes and validates callbackURL ($name)", async ({ location, callbackURL, expected }) => {
    window.history.replaceState(null, "", location);
    const navigate = vi.fn();
    let capturedBody: unknown = null;

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = input instanceof Request ? input.url : String(input);
        if (url.includes("/api/auth/get-session")) {
          return Response.json(null);
        }
        if (url.includes("/api/auth/sign-in/social")) {
          capturedBody = JSON.parse(String(init?.body ?? "{}"));
          return Response.json({
            url: "https://accounts.google.com/o/oauth2/v2/auth?state=xyz",
            redirect: true,
          });
        }
        throw new Error(`Unexpected fetch: ${url}`);
      }),
    );

    render(
      <AuthProvider onNavigate={navigate}>
        <SignInScreen callbackURL={callbackURL} />
      </AuthProvider>,
    );

    fireEvent.click(await screen.findByRole("button", { name: /continue with google/i }));

    await waitFor(() => {
      expect(navigate).toHaveBeenCalledWith(
        "https://accounts.google.com/o/oauth2/v2/auth?state=xyz",
      );
    });
    expect(capturedBody).toEqual({
      provider: "google",
      callbackURL: expected,
      disableRedirect: true,
    });
  });
});
