import "./setup-jest-dom";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { components } from "../src/api/generated/schema";
import App from "../src/App";
import { AuthProvider } from "../src/auth";
import {
  filterAndSortBooks,
  formatShelfResultSummary,
  matchesBookSearch,
  normalizeSearchKey,
  parseShelfSort,
} from "../src/features/shelf/shelfQuery";

type Card = components["schemas"]["Card"];
type Member = components["schemas"]["Member"];

function makeJwt(sub: string) {
  return `header.${btoa(JSON.stringify({ sub, exp: Math.floor(Date.now() / 1000) + 3600 })).replace(/=+$/, "")}.sig`;
}

function makeMember(id: string, displayName: string): Member {
  return {
    profile: { id, display_name: displayName, avatar_url: null },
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

const ada = makeMember("u1", "Ada Lovelace");
const maya = makeMember("u2", "Maya Lin");
const omar = makeMember("u3", "Omar Farouk");

// Oldest-first order matching backend GET /shelf (ORDER BY b.created_at, b.id).
const sampleBooks: Card[] = [
  {
    id: "b1",
    title: "Café de Flore",
    author: "Émile Zola",
    cover: null,
    version: "1",
    has_chapters: true,
    readers: [
      { user_id: "u1", edition_id: "e1", status: "reading", done: 1, total: 4, percent: 25 },
      { user_id: "u2", edition_id: "e1", status: "reading", done: 2, total: 4, percent: 50 },
      { user_id: "u3", edition_id: "e1", status: "paused", done: 1, total: 4, percent: 25 },
    ],
  },
  {
    id: "b2",
    title: "Dune",
    author: "Frank Herbert",
    cover: null,
    version: "1",
    has_chapters: true,
    readers: [
      { user_id: "u1", edition_id: "e2", status: "finished", done: 10, total: 10, percent: 100 },
      { user_id: "u2", edition_id: "e2", status: "finished", done: 10, total: 10, percent: 100 },
    ],
  },
  {
    id: "b3",
    title: "Alpha Notes",
    author: "Zoe Writer",
    cover: null,
    version: "1",
    has_chapters: false,
    readers: [],
  },
  {
    id: "b4",
    title: "Book 2",
    author: "Aaron Smith",
    cover: null,
    version: "1",
    has_chapters: false,
    readers: [
      { user_id: "u2", edition_id: "e4", status: "reading", done: 0, total: 0, percent: null },
      { user_id: "u3", edition_id: "e4", status: "reading", done: 0, total: 0, percent: null },
    ],
  },
  {
    id: "b5",
    title: "Book 10",
    author: "Gabriel García Márquez",
    cover: null,
    version: "1",
    has_chapters: true,
    readers: [
      { user_id: "u1", edition_id: "e5", status: "reading", done: 3, total: 4, percent: 75 },
    ],
  },
];

function mockMatchMedia() {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: vi.fn(() => ({
      matches: false,
      media: "",
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
}

function stubAppFetch(booksBySpace: Record<string, Card[]>, members: Member[] = [ada, maya, omar]) {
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
      if (pathname === "/library/manifest.json") return new Response(null, { status: 404 });
      if (/^\/api\/v1\/spaces\/[^/]+\/presence(\/[^/]+)?$/.test(pathname)) {
        return Response.json({ server_time: "2026-12-26T00:00:00Z", lease_ttl_seconds: 45, members: [] });
      }
      if (pathname === "/api/v1/spaces") {
        return Response.json(spaces);
      }
      if (/^\/api\/v1\/spaces\/[^/]+\/members$/.test(pathname)) {
        return Response.json(members);
      }
      const shelfMatch = pathname.match(/^\/api\/v1\/spaces\/([^/]+)\/shelf$/);
      if (shelfMatch) {
        const spaceId = shelfMatch[1]!;
        return Response.json(
          { revision: "1", books: booksBySpace[spaceId] ?? [] },
          { headers: { ETag: `W/"${spaceId}-1"` } },
        );
      }
      throw new Error(`Unexpected fetch: ${method} ${pathname}`);
    }),
  );
}

beforeEach(() => {
  localStorage.clear();
  window.history.replaceState(null, "", "/spaces/s1");
  mockMatchMedia();
  vi.clearAllMocks();
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  window.history.replaceState(null, "", "/");
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("shelfQuery helpers", () => {
  it("parses valid sort preferences and defaults invalid values to recently_added", () => {
    expect(parseShelfSort(null)).toBe("recently_added");
    expect(parseShelfSort("unknown")).toBe("recently_added");
    expect(parseShelfSort("recently_added")).toBe("recently_added");
    expect(parseShelfSort("title")).toBe("title");
    expect(parseShelfSort("author")).toBe("author");
    expect(parseShelfSort("most_active")).toBe("most_active");
    expect(parseShelfSort("my_progress")).toBe("my_progress");
  });

  it("performs diacritic-insensitive and Unicode-normalized search matching", () => {
    expect(normalizeSearchKey("  Ｓtraße—Guide…\u00a0")).toBe("strasse guide");
    expect(normalizeSearchKey("E\u0301tude / #1")).toBe("etude 1");
    expect(normalizeSearchKey("Gabriel García Márquez")).toBe("gabriel garcia marquez");

    expect(matchesBookSearch({ title: "Café de Flore", author: "Émile Zola" }, "cafe")).toBe(true);
    expect(matchesBookSearch({ title: "Café de Flore", author: "Émile Zola" }, "emile zola")).toBe(true);
    expect(matchesBookSearch({ title: "Ｓtraße—Guide", author: "Anon" }, "strasse guide")).toBe(true);
    expect(matchesBookSearch({ title: "A—B", author: "Anon" }, "—")).toBe(true);
    expect(matchesBookSearch({ title: "كِتَاب", author: "مؤلف" }, "كتاب")).toBe(true);
    expect(matchesBookSearch({ title: "Dune", author: "Frank Herbert" }, "cafe")).toBe(false);
    expect(matchesBookSearch({ title: "Dune", author: "Frank Herbert" }, "   ")).toBe(true);
  });

  it("supports all 5 sort modes", () => {
    const base = {
      userId: "u1",
      query: "",
      statusFilter: "all" as const,
      readerFilter: "all" as const,
      noChaptersOnly: false,
    };

    expect(filterAndSortBooks(sampleBooks, { ...base, sort: "recently_added" }).map((b) => b.id)).toEqual([
      "b5",
      "b4",
      "b3",
      "b2",
      "b1",
    ]);

    expect(filterAndSortBooks(sampleBooks, { ...base, sort: "title" }).map((b) => b.title)).toEqual([
      "Alpha Notes",
      "Book 2",
      "Book 10",
      "Café de Flore",
      "Dune",
    ]);

    expect(filterAndSortBooks(sampleBooks, { ...base, sort: "author" }).map((b) => b.author)).toEqual([
      "Aaron Smith",
      "Émile Zola",
      "Frank Herbert",
      "Gabriel García Márquez",
      "Zoe Writer",
    ]);

    // Active reading counts: b1=2 (total 3), b4=2 (total 2), b5=1, b2=0 (total 2), b3=0 (total 0).
    expect(filterAndSortBooks(sampleBooks, { ...base, sort: "most_active" }).map((b) => b.id)).toEqual([
      "b1",
      "b4",
      "b5",
      "b2",
      "b3",
    ]);

    // My progress (u1): b2=100% finished, b5=75% reading, b1=25% reading, then untracked (b4, b3 newest first).
    expect(filterAndSortBooks(sampleBooks, { ...base, sort: "my_progress" }).map((b) => b.id)).toEqual([
      "b2",
      "b5",
      "b1",
      "b4",
      "b3",
    ]);
  });

  it("composes member, active-readers, no-chapters, reading-status, and search filters", () => {
    const base = {
      userId: "u1",
      query: "",
      statusFilter: "all" as const,
      readerFilter: "all" as const,
      noChaptersOnly: false,
      sort: "recently_added" as const,
    };

    // Books Maya is tracking (any status)
    expect(filterAndSortBooks(sampleBooks, { ...base, readerFilter: "u2" }).map((b) => b.id)).toEqual([
      "b4",
      "b2",
      "b1",
    ]);

    // Books Maya is actively reading
    expect(
      filterAndSortBooks(sampleBooks, { ...base, readerFilter: "u2", statusFilter: "reading" }).map((b) => b.id),
    ).toEqual(["b4", "b1"]);

    // Books Maya is NOT tracking
    expect(
      filterAndSortBooks(sampleBooks, { ...base, readerFilter: "u2", statusFilter: "untracked" }).map((b) => b.id),
    ).toEqual(["b5", "b3"]);

    // Books with active readers that current user (u1) has not tracked yet
    expect(
      filterAndSortBooks(sampleBooks, { ...base, readerFilter: "active", statusFilter: "untracked" }).map((b) => b.id),
    ).toEqual(["b4"]);

    // Books without chapters (includes unread book b3 and 0-chapter tracked book b4)
    expect(filterAndSortBooks(sampleBooks, { ...base, noChaptersOnly: true }).map((b) => b.id)).toEqual([
      "b4",
      "b3",
    ]);

    // Fallback when has_chapters is omitted on older payloads
    const legacyBooks: Card[] = [
      { id: "l1", title: "No Chaps Tracked", author: "A", cover: null, version: "1", readers: [{ user_id: "u1", edition_id: "e1", done: 0, total: 0, percent: null }] },
      { id: "l2", title: "Unread Unknown", author: "B", cover: null, version: "1", readers: [] },
      { id: "l3", title: "Has Chaps", author: "C", cover: null, version: "1", readers: [{ user_id: "u1", edition_id: "e3", done: 0, total: 5, percent: 0 }] },
    ];
    expect(filterAndSortBooks(legacyBooks, { ...base, noChaptersOnly: true }).map((b) => b.id)).toEqual(["l1"]);

    // Full composition: Maya + reading + no chapters + search
    expect(
      filterAndSortBooks(sampleBooks, {
        ...base,
        readerFilter: "u2",
        statusFilter: "reading",
        noChaptersOnly: true,
        query: "book 2",
      }).map((b) => b.id),
    ).toEqual(["b4"]);
  });

  it("formats singular and plural result summaries", () => {
    expect(formatShelfResultSummary(5, 5, false)).toBe("5 books");
    expect(formatShelfResultSummary(1, 1, false)).toBe("1 book");
    expect(formatShelfResultSummary(2, 5, true)).toBe("Showing 2 of 5 books");
    expect(formatShelfResultSummary(0, 1, true)).toBe("Showing 0 of 1 book");
  });
});

describe("App shelf sorting, multi-reader filtering, diacritic search, and aria-live count", () => {
  function getFindOrder() {
    const list = screen.getByRole("list", { name: "Matching books" });
    return within(list)
      .getAllByRole("listitem")
      .map((item) => item.textContent ?? "");
  }

  function getIndexOrder() {
    const list = screen.getByRole("list", { name: "Book index" });
    return within(list)
      .getAllByRole("button")
      .map((btn) => btn.textContent ?? "");
  }

  it("applies all 5 sort modes across Library Find and Book Index and persists shelf.sort", async () => {
    stubAppFetch({ s1: sampleBooks, s2: sampleBooks });

    const { unmount } = render(<AuthProvider><App /></AuthProvider>);
    await screen.findByRole("heading", { name: "First Shelf" });
    fireEvent.click(screen.getByRole("button", { name: "Find a book" }));
    const sortSelect = await screen.findByRole("combobox", { name: "Sort books" });

    // Default: recently added (newest first)
    expect(sortSelect).toHaveTextContent("Recently added");
    expect(getFindOrder()[0]).toContain("Book 10");

    fireEvent.click(sortSelect);
    fireEvent.click(await screen.findByRole("option", { name: "Title A–Z" }));
    expect(localStorage.getItem("shelf.sort")).toBe("title");
    expect(getFindOrder()[0]).toContain("Alpha Notes");

    fireEvent.click(sortSelect);
    fireEvent.click(await screen.findByRole("option", { name: "Author A–Z" }));
    expect(getFindOrder()[0]).toContain("Book 2");

    fireEvent.click(sortSelect);
    fireEvent.click(await screen.findByRole("option", { name: "Most active readers" }));
    expect(getFindOrder()[0]).toContain("Café de Flore");

    fireEvent.click(sortSelect);
    fireEvent.click(await screen.findByRole("option", { name: "My progress" }));
    expect(getFindOrder()[0]).toContain("Dune");

    // Switch to Index view and verify same sort order
    fireEvent.click(screen.getByRole("button", { name: "Index view" }));
    expect(await screen.findByRole("list", { name: "Book index" })).toBeInTheDocument();
    expect(getIndexOrder()[0]).toContain("Dune");
    expect(getIndexOrder()[1]).toContain("Book 10");
    expect(getIndexOrder()[2]).toContain("Café de Flore");

    // Change sort in Index view and verify persistence across reload/space switch
    fireEvent.click(screen.getByRole("combobox", { name: "Sort books" }));
    fireEvent.click(await screen.findByRole("option", { name: "Title A–Z" }));
    expect(localStorage.getItem("shelf.sort")).toBe("title");
    expect(getIndexOrder()[0]).toContain("Alpha Notes");

    fireEvent.click(screen.getByRole("combobox", { name: "Your spaces" }));
    fireEvent.click(await screen.findByRole("option", { name: /Second Shelf/ }));
    await waitFor(() => {
      expect(screen.getByRole("combobox", { name: "Sort books" })).toHaveTextContent("Title A–Z");
      expect(getIndexOrder()[0]).toContain("Alpha Notes");
    });

    unmount();
    render(<AuthProvider><App /></AuthProvider>);
    expect(await screen.findByRole("combobox", { name: "Sort books" })).toHaveTextContent("Title A–Z");
    await screen.findByRole("list", { name: "Book index" });
    expect(getIndexOrder()[0]).toContain("Alpha Notes");
  });

  it("filters by member, active readers, no chapters, status, and diacritic-insensitive search with aria-live count", async () => {
    stubAppFetch({ s1: sampleBooks, s2: [] });

    render(<AuthProvider><App /></AuthProvider>);
    await screen.findByRole("heading", { name: "First Shelf" });
    fireEvent.click(screen.getByRole("button", { name: "Find a book" }));

    const liveRegion = screen.getByRole("status");
    expect(liveRegion).toHaveAttribute("aria-live", "polite");
    expect(liveRegion).toHaveTextContent("5 books");

    // Diacritic-insensitive search: "cafe" matches "Café de Flore"
    const searchInput = screen.getByRole("searchbox", { name: "Search shelf" });
    fireEvent.change(searchInput, { target: { value: "cafe" } });
    expect(getFindOrder()).toHaveLength(1);
    expect(getFindOrder()[0]).toContain("Café de Flore");
    expect(liveRegion).toHaveTextContent("Showing 1 of 5 books");

    fireEvent.change(searchInput, { target: { value: "" } });
    expect(liveRegion).toHaveTextContent("5 books");

    // "Books Maya is reading" = member Maya + status Reading
    const readerSelect = screen.getByRole("combobox", { name: "Filter by reader" });
    const statusSelect = screen.getByRole("combobox", { name: "Filter by reading status" });
    fireEvent.click(readerSelect);
    fireEvent.click(await screen.findByRole("option", { name: /Maya/i }));
    expect(getFindOrder()).toHaveLength(3);
    expect(liveRegion).toHaveTextContent("Showing 3 of 5 books");

    fireEvent.click(statusSelect);
    fireEvent.click(await screen.findByRole("option", { name: "Reading" }));
    expect(getFindOrder()).toHaveLength(2);
    expect(liveRegion).toHaveTextContent("Showing 2 of 5 books");

    // Compose with "No chapters" toggle
    const noChaptersBtn = screen.getByRole("button", { name: "No chapters" });
    fireEvent.click(noChaptersBtn);
    expect(noChaptersBtn).toHaveAttribute("aria-pressed", "true");
    expect(getFindOrder()).toHaveLength(1);
    expect(getFindOrder()[0]).toContain("Book 2");
    expect(liveRegion).toHaveTextContent("Showing 1 of 5 books");

    // Compose with search that excludes everything
    fireEvent.change(searchInput, { target: { value: "garcia" } });
    expect(screen.queryByRole("list", { name: "Matching books" })).toBeNull();
    expect(liveRegion).toHaveTextContent("Showing 0 of 5 books");
    expect(screen.getByText("No matches")).toBeInTheDocument();

    // Clear all filters
    fireEvent.click(screen.getAllByRole("button", { name: "Clear filters" })[0]!);
    expect(searchInput).toHaveValue("");
    expect(readerSelect).toHaveTextContent("All readers");
    expect(statusSelect).toHaveTextContent(/All statuses/i);
    expect(noChaptersBtn).toHaveAttribute("aria-pressed", "false");
    expect(getFindOrder()).toHaveLength(5);
    expect(liveRegion).toHaveTextContent("5 books");

    // Filter by "With active readers" composed with current user's "Not tracking"
    fireEvent.click(readerSelect);
    fireEvent.click(await screen.findByRole("option", { name: "With active readers" }));
    expect(getFindOrder()).toHaveLength(3);
    expect(liveRegion).toHaveTextContent("Showing 3 of 5 books");

    fireEvent.click(statusSelect);
    fireEvent.click(await screen.findByRole("option", { name: "Not tracking" }));
    expect(getFindOrder()).toHaveLength(1);
    expect(getFindOrder()[0]).toContain("Book 2");
    expect(liveRegion).toHaveTextContent("Showing 1 of 5 books");
  });
});
