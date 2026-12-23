import "./setup-jest-dom";
import { StrictMode } from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { clearAccessToken } from "../src/api/client";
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
});
