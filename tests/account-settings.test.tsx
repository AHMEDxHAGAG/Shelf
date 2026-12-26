import "./setup-jest-dom";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ApiError,
  clearAccessToken,
  confirmSession,
  setAccessToken,
} from "../src/api/client";
import type { components } from "../src/api/generated/schema";
import { AuthProvider, useAuth } from "../src/auth";
import { AccountSettingsDialog, PortfolioPage } from "../src/features/portfolio";

type Portfolio = components["schemas"]["Portfolio"];

function makeToken(sub = "reader-1", seconds = 600) {
  return `header.${btoa(JSON.stringify({ sub, exp: Date.now() / 1000 + seconds })).replace(/=+$/, "")}.signature`;
}

function authenticate(sub = "reader-1") {
  confirmSession(sub, setAccessToken(makeToken(sub), sub));
}

function makePortfolio(overrides: Partial<Portfolio> = {}): Portfolio {
  return {
    display_name: "Ada Reader",
    avatar_url: null,
    handle: "ada-reader",
    bio: "Speculative fiction enthusiast.",
    portfolio_public: false,
    stats: {
      books_finished: 0,
      currently_reading: 0,
      chapters_read: 0,
      pages_read: 0,
    },
    finished_books: [],
    currently_reading: [],
    ...overrides,
  };
}

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

afterEach(() => {
  cleanup();
  clearAccessToken();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});

describe("AccountSettingsDialog", () => {
  it("shows connected Google account details, session status, and sign-out action", async () => {
    const onSignOut = vi.fn().mockResolvedValue(undefined);
    const onClose = vi.fn();

    render(
      <AccountSettingsDialog
        open
        portfolio={makePortfolio()}
        accountInfo={{
          email: "ada@example.com",
          emailVerified: true,
          sessionCreatedAt: "2026-12-01T10:00:00Z",
          sessionExpiresAt: "2026-12-31T10:00:00Z",
        }}
        onClose={onClose}
        onSignOut={onSignOut}
      />,
    );

    const dialog = screen.getByRole("dialog", { name: "Account settings" });
    expect(within(dialog).getByText("ada@example.com")).toBeInTheDocument();
    expect(within(dialog).getByText("Verified")).toBeInTheDocument();
    expect(within(dialog).getByText("Active session")).toBeInTheDocument();
    expect(within(dialog).getByText("Google")).toBeInTheDocument();
    expect(within(dialog).getByText("Dec 1, 2026")).toBeInTheDocument();
    expect(within(dialog).getByText("Dec 31, 2026")).toBeInTheDocument();

    fireEvent.click(within(dialog).getByRole("button", { name: "Sign out" }));
    await waitFor(() => {
      expect(onClose).toHaveBeenCalledTimes(1);
      expect(onSignOut).toHaveBeenCalledTimes(1);
    });
  });

  it("requires typing DELETE exactly before invoking account deletion", async () => {
    const onDeleteAccount = vi.fn().mockResolvedValue(undefined);
    const onAccountDeleted = vi.fn();
    const onClose = vi.fn();

    render(
      <AccountSettingsDialog
        open
        portfolio={makePortfolio()}
        onClose={onClose}
        onAccountDeleted={onAccountDeleted}
        onDeleteAccount={onDeleteAccount}
      />,
    );

    const dialog = screen.getByRole("dialog", { name: "Account settings" });
    expect(within(dialog).getByText("Google account")).toBeInTheDocument();

    fireEvent.click(within(dialog).getByRole("button", { name: "Delete account" }));

    const input = within(dialog).getByRole("textbox", { name: /Type DELETE to confirm/i });
    const submit = within(dialog).getByRole("button", { name: "Permanently delete account" });
    expect(submit).toBeDisabled();

    fireEvent.change(input, { target: { value: "delete" } });
    expect(submit).toBeDisabled();
    expect(onDeleteAccount).not.toHaveBeenCalled();

    fireEvent.change(input, { target: { value: "DELETE" } });
    expect(submit).toBeEnabled();

    fireEvent.click(submit);
    await waitFor(() => {
      expect(onDeleteAccount).toHaveBeenCalledTimes(1);
      expect(onClose).toHaveBeenCalledTimes(1);
      expect(onAccountDeleted).toHaveBeenCalledTimes(1);
    });
  });

  it("renders actionable 409 last_owner blocker spaces with links to open them", async () => {
    const spaceId = "11111111-1111-4111-8111-111111111111";
    const onOpenSpace = vi.fn();
    const onClose = vi.fn();
    const onAccountDeleted = vi.fn();
    const onDeleteAccount = vi.fn().mockRejectedValue(
      new ApiError(jsonResponse({}, 409), {
        code: "last_owner",
        message: "Transfer ownership or delete the spaces you solely own before deleting your account.",
        request_id: "req-1",
        details: {
          spaces: [{ id: spaceId, name: "Weekend Book Club" }],
        },
      }),
    );

    render(
      <AccountSettingsDialog
        open
        portfolio={makePortfolio()}
        onClose={onClose}
        onOpenSpace={onOpenSpace}
        onAccountDeleted={onAccountDeleted}
        onDeleteAccount={onDeleteAccount}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Delete account" }));
    fireEvent.change(screen.getByRole("textbox", { name: /Type DELETE to confirm/i }), {
      target: { value: "DELETE" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Permanently delete account" }));

    const alert = await screen.findByRole("alert");
    expect(within(alert).getByText("Transfer or delete owned spaces first")).toBeInTheDocument();
    expect(within(alert).getByText("Weekend Book Club")).toBeInTheDocument();
    expect(onAccountDeleted).not.toHaveBeenCalled();

    fireEvent.click(within(alert).getByRole("button", { name: "Open space" }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onOpenSpace).toHaveBeenCalledWith(spaceId);
  });

  it("shows fallback guidance when 409 last_owner has no space details", async () => {
    const onDeleteAccount = vi.fn().mockRejectedValue(
      new ApiError(jsonResponse({}, 409), {
        code: "last_owner",
        message: "Transfer or delete your owned spaces first.",
        request_id: "req-2",
      }),
    );

    render(
      <AccountSettingsDialog
        open
        portfolio={makePortfolio()}
        onClose={vi.fn()}
        onDeleteAccount={onDeleteAccount}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Delete account" }));
    fireEvent.change(screen.getByRole("textbox", { name: /Type DELETE to confirm/i }), {
      target: { value: "DELETE" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Permanently delete account" }));

    const alert = await screen.findByRole("alert");
    expect(within(alert).getByText("Transfer or delete owned spaces first")).toBeInTheDocument();
    expect(
      within(alert).getByText(/Open each space you own to transfer ownership/i),
    ).toBeInTheDocument();
  });

  it("calls DELETE /api/v1/me through the API client and clears auth state in AuthProvider", async () => {
    const calls: Array<{ url: string; method: string }> = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const request =
        input instanceof Request
          ? input
          : new Request(new URL(String(input), window.location.origin), init);
      const url = new URL(request.url);
      calls.push({ url: url.pathname, method: request.method });

      if (url.pathname === "/api/auth/get-session") {
        return jsonResponse({
          session: {
            id: "sess-1",
            userId: "reader-1",
            token: "tok",
            createdAt: "2026-12-01T10:00:00Z",
            updatedAt: "2026-12-01T10:00:00Z",
            expiresAt: "2026-12-31T10:00:00Z",
          },
          user: {
            id: "reader-1",
            name: "Ada Reader",
            email: "ada@example.com",
            emailVerified: true,
            image: null,
            createdAt: "2026-12-01T10:00:00Z",
            updatedAt: "2026-12-01T10:00:00Z",
          },
        });
      }
      if (url.pathname === "/api/auth/token") {
        return jsonResponse({ token: makeToken("reader-1") });
      }
      if (url.pathname === "/api/v1/me/sync") {
        return jsonResponse({ id: "reader-1", display_name: "Ada Reader", avatar_url: null });
      }
      if (url.pathname === "/api/v1/me/portfolio") {
        return jsonResponse(makePortfolio());
      }
      if (url.pathname === "/api/v1/me" && request.method === "DELETE") {
        return new Response(null, { status: 204 });
      }
      throw new Error(`Unexpected fetch: ${request.method} ${url.pathname}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    function Harness() {
      const { status, accountInfo, completeAccountDeletion } = useAuth();
      if (status === "loading") return <p>Loading</p>;
      if (status === "unauthenticated") return <p>Signed out</p>;
      return (
        <PortfolioPage
          mode="self"
          isAuthenticated
          accountInfo={accountInfo}
          onAccountDeleted={() => completeAccountDeletion?.()}
        />
      );
    }

    render(
      <AuthProvider>
        <Harness />
      </AuthProvider>,
    );

    const moreBtn = await screen.findByRole("button", { name: "Portfolio options" });
    fireEvent.click(moreBtn);
    const openBtn = await screen.findByRole("menuitem", { name: "Account settings" });
    fireEvent.click(openBtn);

    const dialog = screen.getByRole("dialog", { name: "Account settings" });
    expect(within(dialog).getByText("ada@example.com")).toBeInTheDocument();

    fireEvent.click(within(dialog).getByRole("button", { name: "Delete account" }));
    fireEvent.change(within(dialog).getByRole("textbox", { name: /Type DELETE to confirm/i }), {
      target: { value: "DELETE" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Permanently delete account" }));

    expect(await screen.findByText("Signed out")).toBeInTheDocument();
    expect(calls).toContainEqual({ url: "/api/v1/me", method: "DELETE" });
  });

  it("hides Account settings button on public portfolio pages", async () => {
    authenticate("reader-1");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => jsonResponse(makePortfolio({ portfolio_public: true }))),
    );

    render(<PortfolioPage mode="public" handle="ada-reader" isAuthenticated />);
    await screen.findByRole("heading", { name: "Ada Reader" });
    expect(screen.queryByRole("button", { name: "Account settings" })).not.toBeInTheDocument();
  });
});
