import "./setup-jest-dom";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { components } from "../src/api/generated/schema";
import { BookIndex } from "../src/features/shelf/BookIndex";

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

const membersById: Record<string, Member> = {
  u1: ada,
  u2: omar,
  u3: samir,
  u4: grace,
  u5: maya,
  u6: lina,
};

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

describe("BookIndex other readers parity", () => {
  it("renders other members' avatars and status summaries when current user has not started", () => {
    const books: Card[] = [
      {
        id: "b1",
        title: "Piranesi",
        author: "Susanna Clarke",
        cover: null,
        version: "1",
        readers: [
          { user_id: "u2", edition_id: "e1", status: "paused", done: 1, total: 2, percent: 50 },
          { user_id: "u3", edition_id: "e1", status: "finished", done: 2, total: 2, percent: 100 },
        ],
      },
      {
        id: "b2",
        title: "Dune",
        author: "Frank Herbert",
        cover: null,
        version: "1",
        readers: [
          { user_id: "u4", edition_id: "e2", status: "dnf", done: 1, total: 4, percent: 25 },
          { user_id: "u5", edition_id: "e2", status: "want_to_read", done: 0, total: 4, percent: 0 },
        ],
      },
      {
        id: "b3",
        title: "Invisible Cities",
        author: "Italo Calvino",
        cover: null,
        version: "1",
        readers: [
          { user_id: "unknown-user", edition_id: "e3", done: 0, total: 0, percent: null },
        ],
      },
    ];

    render(<BookIndex books={books} userId="u1" membersById={membersById} onSelect={vi.fn()} />);

    const piranesiBtn = screen.getByRole("button", { name: /Piranesi/ });
    expect(piranesiBtn).toHaveAccessibleDescription("Omar Farouk: Paused (50%). Samir Patel: Finished");
    expect(within(piranesiBtn).queryByText("Your progress")).toBeNull();
    expect(within(piranesiBtn).getByText("Omar Farouk: Paused (50%) · Samir Patel: Finished")).toBeInTheDocument();
    expect(piranesiBtn.querySelector('img[src="https://example.com/omar.png"]')).not.toBeNull();
    expect(within(piranesiBtn).getByText("SP")).toBeInTheDocument();

    const duneBtn = screen.getByRole("button", { name: /Dune/ });
    expect(duneBtn).toHaveAccessibleDescription("Grace Hopper: Did not finish (25%). Maya Lin: Want to read");
    expect(within(duneBtn).getByText("Grace Hopper: Did not finish (25%) · Maya Lin: Want to read")).toBeInTheDocument();

    const citiesBtn = screen.getByRole("button", { name: /Invisible Cities/ });
    expect(citiesBtn).toHaveAccessibleDescription("Reader: no chapters yet");
    expect(within(citiesBtn).getByText("Reader: no chapters yet")).toBeInTheDocument();
  });

  it("keeps current user badge/progress separate and caps extra other readers with overflow", () => {
    const books: Card[] = [
      {
        id: "b1",
        title: "Earthsea",
        author: "Ursula K. Le Guin",
        cover: null,
        version: "1",
        readers: [
          { user_id: "u1", edition_id: "e1", status: "reading", done: 1, total: 2, percent: 50 },
          { user_id: "u2", edition_id: "e1", status: "reading", done: 3, total: 4, percent: 75 },
          { user_id: "u3", edition_id: "e1", status: "finished", done: 4, total: 4, percent: 100 },
          { user_id: "u4", edition_id: "e1", status: "paused", done: 1, total: 4, percent: 25 },
          { user_id: "u5", edition_id: "e1", status: "want_to_read", done: 0, total: 4, percent: 0 },
        ],
      },
    ];

    render(<BookIndex books={books} userId="u1" membersById={membersById} onSelect={vi.fn()} />);

    const button = screen.getByRole("button", { name: /Earthsea/ });
    expect(within(button).getByText("Reading")).toBeInTheDocument();
    expect(within(button).getByText("50%")).toBeInTheDocument();
    expect(within(button).getByText("+1")).toBeInTheDocument();
    expect(within(button).getByText("Omar Farouk: 75% read · Samir Patel: Finished · +2 more")).toBeInTheDocument();
    expect(within(button).queryByText(/Ada Lovelace/)).toBeNull();
    expect(button).toHaveAccessibleDescription(
      "Ada Lovelace: 50% read. Omar Farouk: 75% read. Samir Patel: Finished. and 2 more readers",
    );
  });

  it("calls onBookSound before onSelect when clicking a book", () => {
    const order: string[] = [];
    const books: Card[] = [
      { id: "b1", title: "Dune", author: "Frank Herbert", cover: null, version: "1", readers: [] },
    ];

    render(
      <BookIndex
        books={books}
        userId="u1"
        onBookSound={() => order.push("sound")}
        onSelect={(id) => order.push(`select:${id}`)}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /Dune/ }));
    expect(order).toEqual(["sound", "select:b1"]);
  });
});

describe("App shelf.view persistence and BookIndex open sound", () => {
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

  it("defaults to 3D Shelf when shelf.view is unset or invalid", async () => {
    stubAppFetch(sharedBooks);

    const first = render(<AuthProvider><App /></AuthProvider>);
    expect(await screen.findByRole("button", { name: "Library view" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "Index view" })).toHaveAttribute("aria-pressed", "false");
    expect(screen.queryByRole("list", { name: "Book index" })).toBeNull();
    first.unmount();

    localStorage.setItem("shelf.view", "bogus-value");
    const invalid = render(<AuthProvider><App /></AuthProvider>);
    expect(await screen.findByRole("button", { name: "Library view" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.queryByRole("list", { name: "Book index" })).toBeNull();
    invalid.unmount();

    localStorage.setItem("shelf.view", "list");
    render(<AuthProvider><App /></AuthProvider>);
    expect(await screen.findByRole("list", { name: "Book index" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Index view" })).toHaveAttribute("aria-pressed", "true");
  });

  it("persists Index view across space switch, /profile visit, and remount", async () => {
    stubAppFetch(sharedBooks);
    window.history.replaceState(null, "", "/spaces/s1");

    const { unmount } = render(<AuthProvider><App /></AuthProvider>);
    const indexToggle = await screen.findByRole("button", { name: "Index view" });
    fireEvent.click(indexToggle);

    expect(localStorage.getItem("shelf.view")).toBe("index");
    const indexList = await screen.findByRole("list", { name: "Book index" });
    const waldenBtn = within(indexList).getByRole("button", { name: /Walden/ });
    expect(waldenBtn).toHaveAccessibleDescription("Omar Farouk: 50% read");
    expect(within(waldenBtn).getByText("Omar Farouk: 50% read")).toBeInTheDocument();

    // Switch to second space (remounts SpaceWorkspace via key={space.id})
    fireEvent.click(screen.getByRole("combobox", { name: "Your spaces" }));
    fireEvent.click(await screen.findByRole("option", { name: /Second Shelf/ }));
    await waitFor(() => {
      const list = screen.getByRole("list", { name: "Book index" });
      const ficcionesBtn = within(list).getByRole("button", { name: /Ficciones/ });
      expect(ficcionesBtn).toHaveAccessibleDescription("Samir Patel: Finished");
      expect(within(ficcionesBtn).getByText("Samir Patel: Finished")).toBeInTheDocument();
    });
    expect(screen.getByRole("button", { name: "Index view" })).toHaveAttribute("aria-pressed", "true");

    // Visit /profile and navigate back
    fireEvent.click(screen.getByRole("button", { name: "Reading portfolio for Ada Lovelace" }));
    const backButtons = await screen.findAllByRole("button", { name: /Back to shelf/i });
    fireEvent.click(backButtons[0]!);
    await waitFor(() => {
      expect(screen.getByRole("list", { name: "Book index" })).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Index view" })).toHaveAttribute("aria-pressed", "true");
    });

    // Simulate reload by unmounting and remounting App
    unmount();
    render(<AuthProvider><App /></AuthProvider>);
    expect(await screen.findByRole("list", { name: "Book index" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Index view" })).toHaveAttribute("aria-pressed", "true");

    // Switching back to Library persists "shelf"
    fireEvent.click(screen.getByRole("button", { name: "Library view" }));
    expect(localStorage.getItem("shelf.view")).toBe("shelf");
    expect(screen.queryByRole("list", { name: "Book index" })).toBeNull();
  });

  it("plays open and close sounds from BookIndex when sound is enabled, and stays silent when muted", async () => {
    localStorage.setItem("shelf.view", "index");
    localStorage.setItem("shelf.sound", "on");
    stubAppFetch(sharedBooks);
    window.history.replaceState(null, "", "/spaces/s1");

    const { unmount } = render(<AuthProvider><App /></AuthProvider>);
    const waldenBtn = await screen.findByRole("button", { name: /Walden/ });
    expect(createBookSoundsMock).toHaveBeenCalledWith({ enabled: true });

    fireEvent.click(waldenBtn);
    expect(mockSounds.pull).toHaveBeenCalledTimes(1);

    const closeBtn = await screen.findByRole("button", { name: /back|close/i });
    fireEvent.click(closeBtn);
    await waitFor(() => expect(mockSounds.push).toHaveBeenCalledTimes(1));

    unmount();
    vi.clearAllMocks();

    // Now test muted (shelf.sound = "off")
    localStorage.setItem("shelf.sound", "off");
    window.history.replaceState(null, "", "/spaces/s1");
    render(<AuthProvider><App /></AuthProvider>);
    const mutedWalden = await screen.findByRole("button", { name: /Walden/ });
    expect(createBookSoundsMock).not.toHaveBeenCalled();

    fireEvent.click(mutedWalden);
    expect(mockSounds.pull).not.toHaveBeenCalled();
  });
});
