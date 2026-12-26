import "./setup-jest-dom";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearAccessToken, confirmSession, setAccessToken } from "../src/api/client";
import type { components } from "../src/api/generated/schema";
import App from "../src/App";
import { AuthProvider } from "../src/auth";
import { BookDetailDialog } from "../src/features/bookDetail";
import { PortfolioPage } from "../src/features/portfolio";
import {
  READING_HISTORY_CSV_FILENAME,
  buildReadingHistoryCsv,
  escapeCsvField,
} from "../src/features/portfolio/readingHistoryCsv";
import {
  clearLastRead,
  formatContinueReadingMeta,
  getTopTierResumableCount,
  pickContinueReadingBook,
  readLocalLastRead,
  recordLastRead,
} from "../src/features/shelf/continueReading";
import { describeActiveShelfFilters } from "../src/features/shelf/shelfQuery";

type Book = components["schemas"]["Book"];
type Card = components["schemas"]["Card"];
type Edition = components["schemas"]["Edition"];
type Member = components["schemas"]["Member"];
type Portfolio = components["schemas"]["Portfolio"];
type PortfolioBook = components["schemas"]["PortfolioBook"];
type Progress = components["schemas"]["Progress"];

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

function mockMatchMedia(matchesDesktop = false) {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: vi.fn((query: string) => ({
      matches: query.includes("min-width") ? matchesDesktop : false,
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

function makePortfolioBook(overrides: Partial<PortfolioBook> = {}): PortfolioBook {
  return {
    book_id: "b1",
    space_id: "s1",
    title: "Dune",
    author: "Frank Herbert",
    cover_url: null,
    edition_label: "Paperback",
    pages: 412,
    total_chapters: 10,
    completed_chapters: 10,
    percent: 100,
    finished_at: "2026-12-10T18:30:00Z",
    last_read_at: "2026-12-10T18:30:00Z",
    ...overrides,
  };
}

function makePortfolio(overrides: Partial<Portfolio> = {}): Portfolio {
  const finished = overrides.finished_books ?? [];
  const reading = overrides.currently_reading ?? [];
  return {
    display_name: "Ada Lovelace",
    avatar_url: null,
    handle: "ada-lovelace",
    bio: null,
    portfolio_public: false,
    stats: {
      books_finished: finished.length,
      currently_reading: reading.length,
      chapters_read: 0,
      pages_read: 0,
    },
    finished_books: finished,
    currently_reading: reading,
    ...overrides,
  };
}

beforeEach(() => {
  localStorage.clear();
  window.history.replaceState(null, "", "/spaces/s1");
  mockMatchMedia(false);
  vi.clearAllMocks();
});

afterEach(() => {
  cleanup();
  clearAccessToken();
  localStorage.clear();
  window.history.replaceState(null, "", "/");
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("Issue #4 — quick progress filters and active filter empty state", () => {
  const books: Card[] = [
    {
      id: "b1",
      title: "Dune",
      author: "Frank Herbert",
      cover: null,
      version: "1",
      has_chapters: true,
      readers: [
        { user_id: "u1", edition_id: "e1", status: "reading", done: 2, total: 10, percent: 20 },
        { user_id: "u2", edition_id: "e1", status: "finished", done: 10, total: 10, percent: 100 },
      ],
    },
    {
      id: "b2",
      title: "Piranesi",
      author: "Susanna Clarke",
      cover: null,
      version: "1",
      has_chapters: true,
      readers: [
        { user_id: "u1", edition_id: "e2", status: "finished", done: 8, total: 8, percent: 100 },
      ],
    },
    {
      id: "b3",
      title: "Solaris",
      author: "Stanislaw Lem",
      cover: null,
      version: "1",
      has_chapters: true,
      readers: [
        { user_id: "u2", edition_id: "e3", status: "reading", done: 3, total: 12, percent: 25 },
      ],
    },
  ];

  function stubShelf() {
    const token = makeJwt("u1");
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const rawUrl = input instanceof Request ? input.url : String(input);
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
        if (pathname === "/api/v1/spaces") {
          return Response.json([{ id: "s1", name: "Reading Room", revision: "1", my_membership: ada }]);
        }
        if (pathname === "/api/v1/spaces/s1/members") {
          return Response.json([ada, maya]);
        }
        if (pathname === "/api/v1/spaces/s1/shelf") {
          return Response.json({ revision: "1", books }, { headers: { ETag: 'W/"s1-1"' } });
        }
        if (pathname === "/library/manifest.json") return new Response(null, { status: 404 });
        if (/^\/api\/v1\/spaces\/[^/]+\/presence(\/[^/]+)?$/.test(pathname)) {
          return Response.json({ server_time: "2026-12-26T00:00:00Z", lease_ttl_seconds: 45, members: [] });
        }
        if (pathname === "/api/v1/me/portfolio") {
          return Response.json(makePortfolio());
        }
        throw new Error(`Unexpected fetch: ${pathname}`);
      }),
    );
  }

  it("describes active shelf filters cleanly", () => {
    expect(
      describeActiveShelfFilters({
        query: "",
        statusFilter: "all",
        readerFilter: "all",
        noChaptersOnly: false,
      }),
    ).toEqual([]);
    expect(
      describeActiveShelfFilters({
        query: "dune",
        statusFilter: "reading",
        readerFilter: "all",
        noChaptersOnly: false,
      }),
    ).toEqual(["In progress", "“dune”"]);
    expect(
      describeActiveShelfFilters(
        {
          query: "",
          statusFilter: "finished",
          readerFilter: "u2",
          noChaptersOnly: true,
        },
        { u2: maya },
      ),
    ).toEqual(["Maya Lin", "Finished", "No chapters"]);
  });

  it("filters exclusively by the signed-in reader across Library Find and BookIndex and shows active filter on empty match", async () => {
    stubShelf();
    render(<AuthProvider><App /></AuthProvider>);
    await screen.findByRole("heading", { name: "Reading Room" });

    // Open Find sheet in Library view to access quick progress filters
    fireEvent.click(screen.getByRole("button", { name: "Find a book" }));
    const group = screen.getByRole("group", { name: "My reading progress" });
    const allBtn = within(group).getByRole("button", { name: /All/ });
    const inProgressBtn = within(group).getByRole("button", { name: /In progress/ });
    const finishedBtn = within(group).getByRole("button", { name: /Finished/ });

    expect(allBtn).toHaveAttribute("aria-pressed", "true");
    expect(inProgressBtn).toHaveAttribute("aria-pressed", "false");
    expect(finishedBtn).toHaveAttribute("aria-pressed", "false");

    const matchingTitles = () =>
      within(screen.getByRole("list", { name: "Matching books" }))
        .getAllByRole("listitem")
        .map((li) => li.textContent ?? "");

    // In progress excludes b3 even though Maya is reading b3, and excludes b2 (Ada finished).
    fireEvent.click(inProgressBtn);
    expect(inProgressBtn).toHaveAttribute("aria-pressed", "true");
    expect(matchingTitles()).toHaveLength(1);
    expect(matchingTitles()[0]).toContain("Dune");

    // Finished excludes b1 even though Maya finished b1.
    fireEvent.click(finishedBtn);
    expect(finishedBtn).toHaveAttribute("aria-pressed", "true");
    expect(matchingTitles()).toHaveLength(1);
    expect(matchingTitles()[0]).toContain("Piranesi");

    // Even if another member was selected in the reader dropdown, clicking In progress scopes back to self.
    fireEvent.click(screen.getByRole("combobox", { name: "Filter by reader" }));
    fireEvent.click(await screen.findByRole("option", { name: /Maya/i }));
    fireEvent.click(inProgressBtn);
    expect(screen.getByRole("combobox", { name: "Filter by reader" })).toHaveTextContent("All readers");
    expect(matchingTitles()).toHaveLength(1);
    expect(matchingTitles()[0]).toContain("Dune");

    // Compose with search in BookIndex view.
    fireEvent.click(screen.getByRole("button", { name: "Index view" }));
    const indexList = await screen.findByRole("list", { name: "Book index" });
    expect(within(indexList).getAllByRole("button")).toHaveLength(1);
    expect(indexList).toHaveTextContent("Dune");

    const searchInput = screen.getByRole("searchbox", { name: "Search shelf" });
    fireEvent.change(searchInput, { target: { value: "herbert" } });
    expect(within(screen.getByRole("list", { name: "Book index" })).getAllByRole("button")).toHaveLength(1);

    // Non-matching composition clearly names active filters and offers a reset action.
    fireEvent.change(searchInput, { target: { value: "solaris" } });
    expect(screen.queryByRole("list", { name: "Book index" })).toBeNull();
    expect(screen.getByText("No matching books")).toBeInTheDocument();
    expect(screen.getByText("Active filters: In progress, “solaris”")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(searchInput).toHaveValue("");
    expect(within(screen.getByRole("group", { name: "My reading progress" })).getByRole("button", { name: /All books/ })).toHaveAttribute("aria-pressed", "true");
    expect(within(screen.getByRole("list", { name: "Book index" })).getAllByRole("button")).toHaveLength(3);
  });
});

describe("Issue #5 — Continue reading from the shelf", () => {
  it("picks the latest unfinished tracked entry, skips finished/dnf/unstarted, and formats metadata", () => {
    const sample: Card[] = [
      {
        id: "finished",
        title: "Finished Book",
        author: "A",
        cover: null,
        version: "1",
        readers: [{ user_id: "u1", edition_id: "e1", status: "finished", done: 10, total: 10, percent: 100 }],
      },
      {
        id: "dnf",
        title: "Abandoned Book",
        author: "B",
        cover: null,
        version: "1",
        readers: [{ user_id: "u1", edition_id: "e2", status: "dnf", done: 2, total: 10, percent: 20 }],
      },
      {
        id: "other-member",
        title: "Maya's Book",
        author: "C",
        cover: null,
        version: "1",
        readers: [{ user_id: "u2", edition_id: "e3", status: "reading", done: 4, total: 10, percent: 40 }],
      },
      {
        id: "want",
        title: "Unstarted Book",
        author: "D",
        cover: null,
        version: "1",
        readers: [{ user_id: "u1", edition_id: "e4", status: "want_to_read", done: 0, total: 10, percent: 0 }],
      },
    ];

    expect(pickContinueReadingBook(sample, "u1")).toBeNull();
    expect(getTopTierResumableCount(sample, "u1")).toBe(0);

    const pausedBook: Card = {
      id: "paused",
      title: "Paused Book",
      author: "E",
      cover: null,
      version: "1",
      readers: [{ user_id: "u1", edition_id: "e5", status: "paused", done: 1, total: 5, percent: 20 }],
    };
    expect(pickContinueReadingBook([...sample, pausedBook], "u1")?.book.id).toBe("paused");

    const readingOld: Card = {
      id: "r1",
      title: "Older Read",
      author: "F",
      cover: null,
      version: "1",
      readers: [
        {
          user_id: "u1",
          edition_id: "e6",
          status: "reading",
          done: 2,
          total: 10,
          percent: 20,
          current_chapter_id: "c3",
          current_chapter_title: "Storm",
          current_chapter_position: 2,
          current_page: 84,
        },
      ],
    };
    const readingNew: Card = {
      id: "r2",
      title: "Newer Read",
      author: "G",
      cover: null,
      version: "1",
      readers: [
        {
          user_id: "u1",
          edition_id: "e7",
          status: "reading",
          done: 0,
          total: 0,
          percent: 45,
          current_page: 142,
        },
      ],
    };

    const pickedServer = pickContinueReadingBook(
      [...sample, pausedBook, readingOld, readingNew],
      "u1",
      { server: { r1: 2000, r2: 1000 } },
    );
    expect(pickedServer?.book.id).toBe("r1");

    const pickedLocalOverride = pickContinueReadingBook(
      [...sample, pausedBook, readingOld, readingNew],
      "u1",
      { server: { r1: 2000, r2: 1000 }, local: { r2: 3000 } },
    );
    expect(pickedLocalOverride?.book.id).toBe("r2");

    expect(formatContinueReadingMeta(readingOld.readers[0]!)).toBe("Ch. 3: Storm · p. 84");
    expect(formatContinueReadingMeta(readingNew.readers[0]!)).toBe("p. 142");
    expect(
      formatContinueReadingMeta({
        user_id: "u1",
        edition_id: "e8",
        status: "reading",
        done: 1,
        total: 4,
        percent: 25,
      }),
    ).toBe("25%");

    recordLastRead("u1", "s1", "r2", 5000);
    expect(readLocalLastRead("u1", "s1")).toEqual({ r2: 5000 });
    clearLastRead("u1", "s1", "r2");
    expect(readLocalLastRead("u1", "s1")).toEqual({});
  });

  it("omits Continue reading when no resumable books exist", async () => {
    const token = makeJwt("u1");
    const nonResumable: Card[] = [
      {
        id: "b1",
        title: "Done Book",
        author: "A",
        cover: null,
        version: "1",
        readers: [{ user_id: "u1", edition_id: "e1", status: "finished", done: 4, total: 4, percent: 100 }],
      },
      {
        id: "b2",
        title: "DNF Book",
        author: "B",
        cover: null,
        version: "1",
        readers: [{ user_id: "u1", edition_id: "e2", status: "dnf", done: 1, total: 4, percent: 25 }],
      },
    ];

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const rawUrl = input instanceof Request ? input.url : String(input);
        const { pathname } = new URL(rawUrl, window.location.origin);
        if (pathname === "/api/auth/get-session") {
          return Response.json({ session: { id: "sess1", userId: "u1" }, user: { id: "u1", name: "Ada Lovelace" } });
        }
        if (pathname === "/api/auth/token") return Response.json({ token });
        if (pathname === "/api/v1/me/sync") return Response.json(ada.profile);
        if (pathname === "/api/v1/spaces") {
          return Response.json([{ id: "s1", name: "Quiet Shelf", revision: "1", my_membership: ada }]);
        }
        if (pathname === "/api/v1/spaces/s1/members") return Response.json([ada]);
        if (pathname === "/library/manifest.json") return new Response(null, { status: 404 });
        if (/^\/api\/v1\/spaces\/[^/]+\/presence(\/[^/]+)?$/.test(pathname)) {
          return Response.json({ server_time: "2026-12-26T00:00:00Z", lease_ttl_seconds: 45, members: [] });
        }
        if (pathname === "/api/v1/spaces/s1/shelf") {
          return Response.json({ revision: "1", books: nonResumable }, { headers: { ETag: 'W/"s1-1"' } });
        }
        throw new Error(`Unexpected fetch: ${pathname}`);
      }),
    );

    render(<AuthProvider><App /></AuthProvider>);
    await screen.findByRole("heading", { name: "Quiet Shelf" });
    expect(screen.queryByRole("complementary", { name: "Continue reading" })).toBeNull();
  });

  it("shows Continue reading for the latest entry in the current space and opens its chapter on narrow screens", async () => {
    const token = makeJwt("u1");
    const chapters = Array.from({ length: 24 }, (_, idx) => ({
      id: `c${idx + 1}`,
      title: idx === 21 ? "Into the Deep" : `Chapter ${idx + 1}`,
      position: idx,
    }));
    const bookDetail: Book = {
      id: "b1",
      title: "Deep Sea",
      author: "Ursula K. Le Guin",
      description: null,
      ol_work_id: null,
      cover: null,
      version: "1",
      readers: [],
      editions: [
        {
          id: "e1",
          label: "Hardcover",
          isbn13: null,
          ol_edition_id: null,
          pages: 400,
          toc_source: "manual",
          version: "1",
          total: 24,
        },
      ],
    };
    const edition: Edition = { ...bookDetail.editions[0]!, chapters };
    const progress: Progress = {
      mine: {
        user_id: "u1",
        edition_id: "e1",
        status: "reading",
        done: 21,
        total: 24,
        percent: 88,
        current_chapter_id: "c22",
        current_chapter_title: "Into the Deep",
        current_chapter_position: 21,
        current_page: 312,
        version: "1",
        checked_chapter_ids: chapters.slice(0, 21).map((ch) => ch.id),
      },
      readers: [
        {
          user_id: "u1",
          edition_id: "e1",
          status: "reading",
          done: 21,
          total: 24,
          percent: 88,
          current_chapter_id: "c22",
          current_chapter_title: "Into the Deep",
          current_chapter_position: 21,
          current_page: 312,
        },
        {
          user_id: "u2",
          edition_id: "e1",
          status: "reading",
          done: 2,
          total: 24,
          percent: 8,
        },
      ],
    };
    const cards: Card[] = [
      {
        id: "b1",
        title: "Deep Sea",
        author: "Ursula K. Le Guin",
        cover: null,
        version: "1",
        has_chapters: true,
        readers: progress.readers,
      },
      {
        id: "b2",
        title: "Older Book",
        author: "Frank Herbert",
        cover: null,
        version: "1",
        has_chapters: true,
        readers: [
          {
            user_id: "u1",
            edition_id: "e2",
            status: "reading",
            done: 1,
            total: 10,
            percent: 10,
            current_chapter_id: "x2",
            current_chapter_title: "Second Step",
            current_chapter_position: 1,
          },
        ],
      },
    ];

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const rawUrl = input instanceof Request ? input.url : String(input);
        const { pathname } = new URL(rawUrl, window.location.origin);
        if (pathname === "/api/auth/get-session") {
          return Response.json({ session: { id: "sess1", userId: "u1" }, user: { id: "u1", name: "Ada Lovelace" } });
        }
        if (pathname === "/api/auth/token") return Response.json({ token });
        if (pathname === "/api/v1/me/sync") return Response.json(ada.profile);
        if (pathname === "/api/v1/spaces") {
          return Response.json([{ id: "s1", name: "Deep Shelf", revision: "1", my_membership: ada }]);
        }
        if (pathname === "/api/v1/spaces/s1/members") return Response.json([ada, maya]);
        if (pathname === "/api/v1/spaces/s1/shelf") {
          return Response.json({ revision: "1", books: cards }, { headers: { ETag: 'W/"s1-1"' } });
        }
        if (pathname === "/library/manifest.json") return new Response(null, { status: 404 });
        if (/^\/api\/v1\/spaces\/[^/]+\/presence(\/[^/]+)?$/.test(pathname)) {
          return Response.json({ server_time: "2026-12-26T00:00:00Z", lease_ttl_seconds: 45, members: [] });
        }
        if (pathname === "/api/v1/me/portfolio") {
          return Response.json(
            makePortfolio({
              currently_reading: [
                makePortfolioBook({
                  book_id: "b2",
                  space_id: "s2",
                  title: "Other Space Book",
                  last_read_at: "2026-12-25T00:00:00Z",
                }),
                makePortfolioBook({
                  book_id: "b1",
                  space_id: "s1",
                  title: "Deep Sea",
                  last_read_at: "2026-12-22T12:00:00Z",
                }),
                makePortfolioBook({
                  book_id: "b2",
                  space_id: "s1",
                  title: "Older Book",
                  last_read_at: "2026-12-20T12:00:00Z",
                }),
              ],
            }),
          );
        }
        if (pathname === "/api/v1/spaces/s1/books/b1") return Response.json(bookDetail);
        if (pathname === "/api/v1/spaces/s1/books/b1/progress") return Response.json(progress);
        if (pathname === "/api/v1/spaces/s1/books/b1/editions/e1") return Response.json(edition);
        throw new Error(`Unexpected fetch: ${pathname}`);
      }),
    );

    render(<AuthProvider><App /></AuthProvider>);
    const resumeAside = await screen.findByRole("complementary", { name: "Continue reading" });
    await waitFor(() => {
      expect(resumeAside).toHaveTextContent("Deep Sea");
    });
    expect(resumeAside).toHaveTextContent("Ch. 22: Into the Deep · p. 312");

    fireEvent.click(within(resumeAside).getByRole("button"));

    // Narrow screen must switch straight to Chapters tab and display chapter 22's range.
    const chaptersTab = await screen.findByRole("tab", { name: /chapters/i });
    await waitFor(() => {
      expect(chaptersTab).toHaveAttribute("aria-selected", "true");
    });
    expect(await screen.findByText("Into the Deep")).toBeInTheDocument();
  });

  it("opens BookDetailDialog directly to Chapters tab on narrow screens when openToChapters is true", () => {
    mockMatchMedia(false);
    const chapters = Array.from({ length: 22 }, (_, idx) => ({
      id: `ch-${idx + 1}`,
      title: `Part ${idx + 1}`,
      position: idx,
    }));
    const book: Book = {
      id: "narrow-book",
      title: "Wide Ocean",
      author: "Author",
      description: null,
      ol_work_id: null,
      cover: null,
      version: "1",
      readers: [],
      editions: [
        {
          id: "ed-1",
          label: "Paperback",
          isbn13: null,
          ol_edition_id: null,
          pages: 300,
          toc_source: "manual",
          version: "1",
          total: 22,
        },
      ],
    };
    const edition: Edition = { ...book.editions[0]!, chapters };
    const progress: Progress = {
      mine: {
        user_id: "u1",
        edition_id: "ed-1",
        status: "reading",
        done: 20,
        total: 22,
        percent: 91,
        current_chapter_id: "ch-21",
        version: "1",
        checked_chapter_ids: chapters.slice(0, 20).map((ch) => ch.id),
      },
      readers: [
        { user_id: "u1", edition_id: "ed-1", status: "reading", done: 20, total: 22, percent: 91 },
        { user_id: "u2", edition_id: "ed-1", status: "reading", done: 1, total: 22, percent: 5 },
      ],
    };

    render(
      <BookDetailDialog
        open
        onClose={vi.fn()}
        book={book}
        edition={edition}
        progress={progress}
        membersById={{ u1: ada, u2: maya }}
        currentUserId="u1"
        canTrackProgress
        initialChapterId="ch-21"
        openToChapters
      />,
    );

    expect(screen.getByRole("tab", { name: /chapters/i })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByText("Part 21")).toBeInTheDocument();
  });
});

describe("Issue #6 — Personal reading history CSV export", () => {
  it("escapes RFC 4180 delimiters, preserves Unicode, and guards formula injection", () => {
    expect(escapeCsvField("Dune")).toBe("Dune");
    expect(escapeCsvField('He said, "Hello"\nWorld')).toBe('"He said, ""Hello""\nWorld"');
    expect(escapeCsvField("=SUM(A1:A2)")).toBe("'=SUM(A1:A2)");
    expect(escapeCsvField("+1+2")).toBe("'+1+2");
    expect(escapeCsvField("-1984")).toBe("'-1984");
    expect(escapeCsvField("@cmd|calc")).toBe("'@cmd|calc");
    expect(escapeCsvField("  =1+1")).toBe("'  =1+1");
    expect(escapeCsvField("\t=1+1")).toBe("'\t=1+1");

    const csv = buildReadingHistoryCsv([
      {
        title: "موسم الهجرة إلى الشمال",
        author: "الطيب صالح",
        finished_at: "2026-12-10T23:55:00Z",
      },
      {
        title: 'Book, "Two"\nSecond Line',
        author: "=MALICIOUS(1,2)",
        finished_at: undefined,
      },
    ]);

    expect(csv.startsWith("\uFEFFTitle,Author,Completed Date\r\n")).toBe(true);
    expect(csv).toContain("موسم الهجرة إلى الشمال,الطيب صالح,2026-12-10\r\n");
    expect(csv).toContain('"Book, ""Two""\nSecond Line","\'=MALICIOUS(1,2)",\r\n');

    expect(buildReadingHistoryCsv([])).toBe("\uFEFFTitle,Author,Completed Date\r\n");
  });

  it("downloads only the signed-in reader's completed books even when portfolio_public is disabled", async () => {
    confirmSession("u1", setAccessToken(makeJwt("u1"), "u1"));
    const privatePortfolio = makePortfolio({
      portfolio_public: false,
      finished_books: [
        makePortfolioBook({
          book_id: "f1",
          title: "Café, Vol. 1",
          author: "Émile Zola",
          finished_at: "2026-11-02T10:00:00Z",
        }),
        makePortfolioBook({
          book_id: "f2",
          title: "=HACK()",
          author: "Safe Author",
          finished_at: undefined,
        }),
      ],
      currently_reading: [
        makePortfolioBook({
          book_id: "c1",
          title: "Should Not Export",
          author: "In Progress Author",
          percent: 40,
          finished_at: undefined,
        }),
      ],
    });

    vi.stubGlobal("fetch", vi.fn(async () => Response.json(privatePortfolio)));

    let capturedBlob: Blob | null = null;
    const createObjectURL = vi.fn((blob: Blob) => {
      capturedBlob = blob;
      return "blob:reading-history";
    });
    const revokeObjectURL = vi.fn();
    Object.defineProperty(URL, "createObjectURL", { configurable: true, value: createObjectURL });
    Object.defineProperty(URL, "revokeObjectURL", { configurable: true, value: revokeObjectURL });

    const clickedDownloads: string[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
      clickedDownloads.push(this.download);
    });

    render(<PortfolioPage mode="self" />);
    fireEvent.click(await screen.findByRole("button", { name: "Portfolio options" }));
    const downloadBtn = await screen.findByRole("menuitem", { name: "Download CSV" });
    expect(downloadBtn).toBeEnabled();

    fireEvent.click(downloadBtn);

    expect(createObjectURL).toHaveBeenCalledTimes(1);
    expect(clickedDownloads).toEqual([READING_HISTORY_CSV_FILENAME]);
    expect(capturedBlob).not.toBeNull();
    const text = await capturedBlob!.text();
    expect(text).toContain('"Café, Vol. 1",Émile Zola,2026-11-02\r\n');
    expect(text).toContain("'=HACK(),Safe Author,\r\n");
    expect(text).not.toContain("Should Not Export");
    expect(screen.getByRole("status")).toHaveTextContent("Reading history CSV downloaded.");
  });

  it("handles empty histories gracefully and hides Download CSV on public portfolios", async () => {
    confirmSession("u1", setAccessToken(makeJwt("u1"), "u1"));
    const emptyPortfolio = makePortfolio({
      portfolio_public: false,
      finished_books: [],
      currently_reading: [],
    });

    vi.stubGlobal("fetch", vi.fn(async () => Response.json(emptyPortfolio)));

    const { unmount } = render(<PortfolioPage mode="self" />);
    fireEvent.click(await screen.findByRole("button", { name: "Portfolio options" }));
    const downloadBtn = await screen.findByRole("menuitem", { name: "Download CSV" });
    expect(downloadBtn).toBeDisabled();
    expect(downloadBtn).toHaveAttribute("title", "No finished books to export yet");

    unmount();

    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json(
          makePortfolio({
            portfolio_public: true,
            finished_books: [makePortfolioBook()],
          }),
        ),
      ),
    );

    render(<PortfolioPage mode="public" handle="ada-lovelace" />);
    await screen.findByRole("heading", { level: 1, name: "Ada Lovelace" });
    expect(screen.queryByRole("button", { name: "Download CSV" })).toBeNull();
  });
});
