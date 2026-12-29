import "./setup-jest-dom";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { components } from "../src/api/generated/schema";

const mockSounds = vi.hoisted(() => ({
  prepare: vi.fn(),
  tap: vi.fn(),
  pull: vi.fn(),
  push: vi.fn(),
  setEnabled: vi.fn(),
  isEnabled: vi.fn(() => true),
  dispose: vi.fn(),
}));

const createBookSoundsMock = vi.hoisted(() => vi.fn(() => mockSounds));

vi.mock("../src/lib/audio", async () => {
  const actual = await vi.importActual<typeof import("../src/lib/audio")>("../src/lib/audio");
  return {
    ...actual,
    createBookSounds: createBookSoundsMock,
    prefersReducedMotion: () => false,
  };
});

import App from "../src/App";
import { AuthProvider } from "../src/auth";

type Card = components["schemas"]["Card"];
type Member = components["schemas"]["Member"];

function makeJwt(sub: string) {
  return `header.${btoa(JSON.stringify({ sub, exp: Math.floor(Date.now() / 1000) + 3600 })).replace(/=+$/, "")}.sig`;
}

function makeMember(id: string, displayName: string, avatarUrl: string | null = null): Member {
  return {
    profile: { id, display_name: displayName, avatar_url: avatarUrl },
    is_owner: id === "u1",
    version: "1",
    joined_at: "2026-12-01T00:00:00Z",
    flags: {
      can_add_books: id === "u1",
      can_edit_books: id === "u1",
      can_delete_books: id === "u1",
      can_invite: id === "u1",
      can_track_progress: true,
    },
  };
}

const ada = makeMember("u1", "Ada Lovelace", "https://example.com/ada.png");
const omar = makeMember("u2", "Omar Farouk", "https://example.com/omar.png");
const samir = makeMember("u3", "Samir Patel", null);
const grace = makeMember("u4", "Grace Hopper", "https://example.com/grace.png");
const maya = makeMember("u5", "Maya Lin", null);
const lina = makeMember("u6", "Lina Haddad", null);


function mockMatchMedia(reducedMotion = false) {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: vi.fn((query: string) => ({
      matches: query === "(prefers-reduced-motion: reduce)" ? reducedMotion : false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
}

function stubAppFetch(booksBySpace: Record<string, Card[]>) {
  const token = makeJwt("u1");
  const spaces = [
    { id: "s1", name: "First Shelf", revision: "1", my_membership: ada },
    { id: "s2", name: "Second Shelf", revision: "1", my_membership: ada },
  ];

  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const rawUrl = input instanceof Request ? input.url : String(input);
      const method = input instanceof Request ? input.method : "GET";
      const { pathname } = new URL(rawUrl, window.location.origin);

      if (pathname === "/api/auth/get-session") {
        return Response.json({ session: { id: "sess1", userId: "u1" }, user: { id: "u1", name: "Ada Lovelace" } });
      }
      if (pathname === "/api/auth/token") {
        return Response.json({ token });
      }
      if (pathname === "/api/v1/me/sync") {
        return Response.json(ada.profile);
      }
      if (pathname === "/api/v1/me/portfolio") {
        return Response.json({
          display_name: "Ada Lovelace",
          avatar_url: ada.profile.avatar_url,
          handle: "ada",
          bio: "",
          portfolio_public: false,
          stats: {
            books_finished: 0,
            currently_reading: 0,
            chapters_read: 0,
            pages_read: 0,
          },
          finished_books: [],
          currently_reading: [],
        });
      }
      if (pathname === "/library/manifest.json") {
        return new Response(null, { status: 404 });
      }
      if (/^\/api\/v1\/spaces\/[^/]+\/presence(\/[^/]+)?$/.test(pathname)) {
        if (method === "DELETE") return new Response(null, { status: 204 });
        return Response.json({ server_time: "2026-12-26T00:00:00Z", lease_ttl_seconds: 45, members: [] });
      }
      if (pathname === "/api/v1/spaces") {
        return Response.json(spaces);
      }
      const membersMatch = pathname.match(/^\/api\/v1\/spaces\/([^/]+)\/members$/);
      if (membersMatch) {
        return Response.json([ada, omar, samir]);
      }
      const shelfMatch = pathname.match(/^\/api\/v1\/spaces\/([^/]+)\/shelf$/);
      if (shelfMatch) {
        const spaceId = shelfMatch[1]!;
        return Response.json(
          { revision: "1", books: booksBySpace[spaceId] ?? [] },
          { headers: { ETag: `W/"${spaceId}-1"` } },
        );
      }
      const bookMatch = pathname.match(/^\/api\/v1\/spaces\/([^/]+)\/books\/([^/]+)$/);
      if (bookMatch) {
        const spaceId = bookMatch[1]!;
        const bookId = bookMatch[2]!;
        const card = (booksBySpace[spaceId] ?? []).find((item) => item.id === bookId);
        if (!card) return new Response(null, { status: 404 });
        return Response.json({
          ...card,
          description: null,
          ol_work_id: null,
          editions: [],
        });
      }
      const progressMatch = pathname.match(/^\/api\/v1\/spaces\/([^/]+)\/books\/([^/]+)\/progress$/);
      if (progressMatch) {
        return Response.json({ mine: null, readers: [] });
      }
      throw new Error(`Unexpected fetch: ${method} ${pathname}`);
    }),
  );
}

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem("shelf.graphics.u1", "low");
  window.history.replaceState(null, "", "/");
  mockMatchMedia(false);
  vi.clearAllMocks();
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  window.history.replaceState(null, "", "/");
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("Library navigation", () => {
  const sharedBooks: Record<string, Card[]> = {
    s1: [
      {
        id: "b1",
        title: "Walden",
        author: "Thoreau",
        cover: null,
        version: "1",
        readers: [{ user_id: "u2", edition_id: "e1", status: "reading", done: 1, total: 2, percent: 50 }],
      },
    ],
    s2: [
      {
        id: "b2",
        title: "Ficciones",
        author: "Borges",
        cover: null,
        version: "1",
        readers: [{ user_id: "u3", edition_id: "e2", status: "finished", done: 1, total: 1, percent: 100 }],
      },
    ],
  };

  it.each(["list", "index"])("ignores the retired %s preference and V shortcut", async value => {
    localStorage.setItem("shelf.view", value);
    stubAppFetch(sharedBooks);
    render(<AuthProvider><App /></AuthProvider>);
    const entry = await screen.findByRole("link", {name:/First Shelf/});
    expect(screen.queryByRole("button", { name: "Find a book" })).toBeNull();
    expect(screen.getByRole("link", {name:/Second Shelf/}).getAttribute("href")).toBe("/spaces/s2");
    fireEvent.click(entry);
    const find = await screen.findByRole("button", { name: "Find a book" });
    fireEvent.keyDown(document.body, { key: "v" });
    expect(screen.queryByRole("button", { name: /Index view/ })).toBeNull();
    expect(screen.queryByRole("list", { name: "Book index" })).toBeNull();
    fireEvent.click(find);
    expect(await screen.findByRole("list", { name: "Matching books" })).toHaveTextContent("Walden");
  });

  it("plays open and close sounds from Find when sound is enabled, and stays silent when muted", async () => {
    localStorage.setItem("shelf.sound", "on");
    stubAppFetch(sharedBooks);
    window.history.replaceState(null, "", "/spaces/s1");

    const { unmount } = render(<AuthProvider><App /></AuthProvider>);
    fireEvent.click(await screen.findByRole("button", { name: "Find a book" }));
    const waldenBtn = await screen.findByRole("button", { name: "Open" });
    expect(createBookSoundsMock).toHaveBeenCalledWith({ enabled: true });

    fireEvent.click(waldenBtn);
    expect(mockSounds.pull).toHaveBeenCalledTimes(1);

    const closeBtn = await screen.findByRole("button", { name: /back|close/i }, { timeout: 5000 });
    fireEvent.click(closeBtn);
    await waitFor(() => expect(mockSounds.push).toHaveBeenCalledTimes(1));

    unmount();
    vi.clearAllMocks();

    // Now test muted (shelf.sound = "off")
    localStorage.setItem("shelf.sound", "off");
    window.history.replaceState(null, "", "/spaces/s1");
    render(<AuthProvider><App /></AuthProvider>);
    fireEvent.click(await screen.findByRole("button", { name: "Find a book" }));
    const mutedWalden = await screen.findByRole("button", { name: "Open" });
    expect(createBookSoundsMock).not.toHaveBeenCalled();

    fireEvent.click(mutedWalden);
    expect(mockSounds.pull).not.toHaveBeenCalled();
  });
});
