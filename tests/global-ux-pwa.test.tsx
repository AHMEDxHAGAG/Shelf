import "./setup-jest-dom";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "@/App";
import { api } from "@/api/client";
import type { components } from "@/api/generated/schema";
import { AuthProvider } from "@/auth";
import { createBookDetailCache } from "@/features/bookDetail";
import { BookDetailDialog } from "@/features/bookDetail/BookDetailDialog";
import { SelectedBook } from "@/features/bookDetail/SelectedBook";
import { ShortcutsDialog, isEditableTarget, useGlobalShortcuts } from "@/features/shortcuts";
import { SpaceCatalog } from "@/features/spaces/SpaceCatalog";
import { ShelfBrand, ShelfBrandNavigationProvider } from "@/features/spaces";
import {
  APP_TITLE,
  formatDocumentTitle,
  formatPortfolioTitle,
  formatSpaceTitle,
} from "@/router/documentTitle";
import { buildSpaceHref, parseRoutePanel, useShelfRoute } from "@/router/useShelfRoute";
import { ErrorBoundary, OfflineBanner, ToastProvider, useToast } from "@/ui";

type Book = components["schemas"]["Book"];
type Edition = components["schemas"]["Edition"];
type Member = components["schemas"]["Member"];
type Mine = components["schemas"]["Mine"];
type Progress = components["schemas"]["Progress"];
type Space = components["schemas"]["Space"];

function makeToken(sub: string) {
  const payload = btoa(JSON.stringify({ sub, exp: Math.floor(Date.now() / 1000) + 600 })).replace(/=+$/, "");
  return `header.${payload}.sig`;
}

function makeSpace(id = "s1", name = "Reading Group", overrides: Partial<Space["my_membership"]["flags"]> = {}): Space {
  return {
    id,
    name,
    revision: "1",
    my_membership: {
      is_owner: true,
      version: "1",
      joined_at: "2025-01-01T00:00:00Z",
      profile: { id: "u1", display_name: "Ada", avatar_url: null, handle: "ada", portfolio_public: true },
      flags: {
        can_add_books: true,
        can_edit_books: true,
        can_delete_books: true,
        can_invite: true,
        can_track_progress: true,
        ...overrides,
      },
    },
  };
}

const sampleMember: Member = {
  is_owner: true,
  version: "1",
  joined_at: "2025-01-01T00:00:00Z",
  profile: { id: "u1", display_name: "Ada", avatar_url: null, handle: "ada", portfolio_public: true },
  flags: {
    can_add_books: true,
    can_edit_books: true,
    can_delete_books: true,
    can_invite: true,
    can_track_progress: true,
  },
};

const sampleBook: Book = {
  id: "b1",
  title: "Dune",
  author: "Frank Herbert",
  description: null,
  ol_work_id: null,
  cover: null,
  version: "1",
  editions: [
    {
      id: "e1",
      label: "Hardcover",
      isbn13: null,
      ol_edition_id: null,
      pages: 412,
      toc_source: "manual",
      version: "1",
      total: 4,
    },
  ],
  readers: [{ user_id: "u1", edition_id: "e1", done: 0, total: 4, percent: 0 }],
};

const sampleEdition: Edition = {
  id: "e1",
  label: "Hardcover",
  isbn13: null,
  ol_edition_id: null,
  pages: 412,
  toc_source: "manual",
  version: "1",
  total: 4,
  chapters: [
    { id: "c1", position: 0, title: "Chapter One" },
    { id: "c2", position: 1, title: "Chapter Two" },
    { id: "c3", position: 2, title: "Chapter Three" },
    { id: "c4", position: 3, title: "Chapter Four" },
  ],
};

const sampleProgress: Progress = {
  mine: {
    user_id: "u1",
    edition_id: "e1",
    done: 0,
    total: 4,
    percent: 0,
    version: "1",
    checked_chapter_ids: [],
  },
  readers: [{ user_id: "u1", edition_id: "e1", done: 0, total: 4, percent: 0 }],
};

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem("shelf.graphics.u1", "low");
  document.title = "Shelf";
  window.history.replaceState(null, "", "/");
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: (query: string) => ({
      matches: false,
      media: query,
      addEventListener() {},
      removeEventListener() {},
    }),
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("ShelfBrand navigation", () => {
  it("renders a link and delegates plain clicks to ShelfBrandNavigationProvider", () => {
    const onNavigateHome = vi.fn();
    render(
      <ShelfBrandNavigationProvider value={{ href: "/spaces/s1", onNavigateHome }}>
        <ShelfBrand />
      </ShelfBrandNavigationProvider>,
    );

    const link = screen.getByRole("link", { name: "Shelf home" });
    expect(link).toHaveAttribute("href", "/spaces/s1");

    fireEvent.click(link);
    expect(onNavigateHome).toHaveBeenCalledTimes(1);

    // Modified clicks let the browser handle navigation
    fireEvent.click(link, { ctrlKey: true });
    fireEvent.click(link, { metaKey: true });
    expect(onNavigateHome).toHaveBeenCalledTimes(1);
  });

  it("navigates to the space catalog and closes open panels/books when clicked in App", async () => {
    const profile = { id: "u1", display_name: "Ada", avatar_url: null };
    const space = makeSpace("s1", "Reading Group");
    window.history.replaceState(null, "", "/spaces/s1?panel=members");

    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
      const pathname = input instanceof Request ? new URL(input.url).pathname : String(input);
      if (pathname === "/api/auth/get-session") return Response.json({ session: { userId: "u1" }, user: profile });
      if (pathname === "/api/auth/token") return Response.json({ token: makeToken("u1") });
      if (pathname === "/api/v1/me/sync") return Response.json(profile);
      if (pathname === "/api/v1/spaces") return Response.json([space]);
      if (pathname === "/api/v1/spaces/s1/shelf") {
        return Response.json({ revision: "1", books: [] }, { headers: { ETag: 'W/"1"' } });
      }
      if (pathname === "/api/v1/spaces/s1/members") return Response.json([sampleMember]);
      if (pathname === "/api/v1/spaces/s1/trash") return Response.json({ items: [], next_cursor: null, total_count: 0 });
      throw new Error(`Unexpected fetch ${pathname}`);
    });

    render(
      <ToastProvider>
        <AuthProvider>
          <App />
        </AuthProvider>
      </ToastProvider>,
    );

    await screen.findAllByRole("dialog", { name: "Space members" });
    fireEvent.click(screen.getByRole("link", { name: "Shelf home" }));

    await waitFor(() => {
      expect(window.location.pathname).toBe("/");
      expect(screen.getByRole("heading", {name:"Your spaces"})).toBeInTheDocument();
      expect(window.location.search).toBe("");
      expect(screen.queryAllByRole("dialog", { name: "Space members" })).toHaveLength(0);
    });
  });
});

describe("document.title formatting", () => {
  it("formats space, book, panel, portfolio, and fallback titles", () => {
    expect(formatDocumentTitle()).toBe(APP_TITLE);
    expect(formatDocumentTitle("   ")).toBe(APP_TITLE);
    expect(formatSpaceTitle({ spaceName: "Reading Group" })).toBe("Reading Group — Shelf");
    expect(formatSpaceTitle({ spaceName: "Reading Group", bookTitle: "Dune" })).toBe("Dune · Reading Group — Shelf");
    expect(formatSpaceTitle({ spaceName: "Reading Group", panel: "members" })).toBe("Members · Reading Group — Shelf");
    expect(formatPortfolioTitle("Ada")).toBe("Ada's Reading Portfolio — Shelf");
  });

  it("updates document.title dynamically as routes, panels, and books change", async () => {
    const profile = { id: "u1", display_name: "Ada", avatar_url: null };
    const space = makeSpace("s1", "Reading Group");
    window.history.replaceState(null, "", "/spaces/s1");

    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
      const pathname = input instanceof Request ? new URL(input.url).pathname : String(input);
      if (pathname === "/api/auth/get-session") return Response.json({ session: { userId: "u1" }, user: profile });
      if (pathname === "/api/auth/token") return Response.json({ token: makeToken("u1") });
      if (pathname === "/api/v1/me/sync") return Response.json(profile);
      if (pathname === "/api/v1/spaces") return Response.json([space]);
      if (pathname === "/api/v1/spaces/s1/shelf") {
        return Response.json(
          {
            revision: "1",
            books: [
              {
                id: "b1",
                title: "Dune",
                author: "Frank Herbert",
                cover: null,
                version: "1",
                readers: sampleBook.readers,
                edition_count: 1,
                total_chapters: 4,
              },
            ],
          },
          { headers: { ETag: 'W/"1"' } },
        );
      }
      if (pathname === "/api/v1/spaces/s1/books/b1") return Response.json(sampleBook);
      if (pathname === "/api/v1/spaces/s1/books/b1/progress") return Response.json(sampleProgress);
      if (pathname === "/api/v1/spaces/s1/books/b1/editions/e1") return Response.json(sampleEdition);
      if (pathname === "/api/v1/spaces/s1/members") return Response.json([sampleMember]);
      if (pathname === "/api/v1/spaces/s1/trash") return Response.json({ items: [], next_cursor: null, total_count: 0 });
      if (pathname === "/library/manifest.json") return new Response(null, { status: 404 });
      if (/^\/api\/v1\/spaces\/[^/]+\/presence(\/[^/]+)?$/.test(pathname)) {
        return Response.json({ server_time: "2026-12-26T00:00:00Z", lease_ttl_seconds: 45, members: [] });
      }
      if (pathname === "/api/v1/me/portfolio") {
        return Response.json({
          display_name: "Ada",
          avatar_url: null,
          handle: "ada",
          bio: "",
          portfolio_public: true,
          stats: {
            books_finished: 0,
            currently_reading: 0,
            chapters_read: 0,
            pages_read: 0,
          },
          currently_reading: [],
          finished_books: [],
        });
      }
      throw new Error(`Unexpected fetch ${pathname}`);
    });

    render(
      <ToastProvider>
        <AuthProvider>
          <App />
        </AuthProvider>
      </ToastProvider>,
    );

    await waitFor(() => expect(document.title).toBe("Reading Group — Shelf"));

    fireEvent.click(screen.getByRole("button", { name: "Find a book" }));
    fireEvent.click(await screen.findByRole("button", { name: "Open" }));
    await screen.findByRole("region", { name: "Dune" });
    await waitFor(() => expect(document.title).toBe("Dune · Reading Group — Shelf"));

    fireEvent.keyDown(document.body, { key: "Escape" });
    await waitFor(() => expect(document.title).toBe("Reading Group — Shelf"));

    fireEvent.click(screen.getByRole("button", { name: "More library tools" }));
    fireEvent.click(screen.getByRole("button", { name: /^Members/ }));
    await waitFor(() => expect(document.title).toBe("Members · Reading Group — Shelf"));

    fireEvent.click(screen.getByRole("button", { name: "Reading portfolio for Ada" }));
    await waitFor(() => expect(document.title).toBe("Ada's Reading Portfolio — Shelf"));
  });
});

describe("URL panel state and browser Back", () => {
  it("lists the library in Public and keeps private spaces on their own tab", () => {
    window.history.replaceState(null, "", "/spaces");
    const onSelect = vi.fn();
    render(<SpaceCatalog spaces={[makeSpace(), makeSpace("midnight-shelf", "Midnight Shelf")]}
      onSelect={onSelect} onCreate={vi.fn()} />);
    expect(screen.getByRole("link", { name: /Reading Group/ })).toHaveAttribute("href", "/spaces/s1");
    expect(screen.queryByRole("link", { name: /Midnight Shelf/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Public" }));
    const library = screen.getByRole("link", { name: /Midnight Shelf/ });
    expect(library).toHaveAttribute("href", "/library");
    expect(screen.queryByRole("link", { name: /Reading Group/ })).toBeNull();
    fireEvent.click(library);
    expect(onSelect).toHaveBeenCalledWith("midnight-shelf");
  });

  it.each(["/library", "/library/", "/spaces/midnight-shelf"])("uses the main space route for %s", (url) => {
    window.history.replaceState(null, "", url + "?space=private&book=b1&panel=add");
    const { result } = renderHook(() => useShelfRoute());
    expect(result.current.route).toMatchObject({ notFound: false, spaceId: "midnight-shelf", bookId: "b1", panel: null });
    act(() => result.current.navigate("midnight-shelf"));
    expect(window.location.pathname + window.location.search).toBe("/library");
    expect(buildSpaceHref("midnight-shelf", "b2")).toBe("/library?book=b2");
    expect(buildSpaceHref("midnight-shelf", null, "study-timer")).toBe("/library?panel=study-timer");
  });

  it("parses valid panels, ignores invalid ones, and prioritizes book over panel", () => {
    expect(parseRoutePanel("add")).toBe("add");
    expect(parseRoutePanel("members")).toBe("members");
    expect(parseRoutePanel("invites")).toBe("invites");
    expect(parseRoutePanel("trash")).toBe("trash");
    expect(parseRoutePanel("unknown")).toBeNull();
    expect(parseRoutePanel(null)).toBeNull();
    expect(buildSpaceHref("s1", null, "invites")).toBe("/spaces/s1?panel=invites");
    expect(buildSpaceHref("s1", "b1", "invites")).toBe("/spaces/s1?book=b1");
  });

  it("opens nested book links directly and honors Back to the picker", () => {
    window.history.replaceState(null, "", "/spaces/room-1/books/b_2/?book=ignored&panel=add");
    const { result } = renderHook(() => useShelfRoute());
    expect(result.current.route).toMatchObject({ notFound: false, spaceId: "room-1", bookId: "b_2", panel: null });
    act(() => {
      window.history.replaceState(null, "", "/");
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    expect(result.current.route).toMatchObject({ spaceId: null, bookId: null, panel: null });
  });

  it("navigates to panels via query params and clears panel on popstate", () => {
    window.history.replaceState(null, "", "/spaces/s1");
    const { result } = renderHook(() => useShelfRoute());
    expect(result.current.route.panel).toBeNull();

    act(() => {
      result.current.navigateToPanel("s1", "trash");
    });
    expect(window.location.search).toBe("?panel=trash");
    expect(result.current.route.panel).toBe("trash");

    act(() => {
      window.history.pushState(null, "", "/spaces/s1");
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    expect(result.current.route.panel).toBeNull();
  });

  it("opens Members via ?panel=members and closes it on browser Back without leaving the space", async () => {
    const profile = { id: "u1", display_name: "Ada", avatar_url: null };
    const space = makeSpace("s1", "Reading Group");
    window.history.replaceState(null, "", "/spaces/s1");

    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
      const pathname = input instanceof Request ? new URL(input.url).pathname : String(input);
      if (pathname === "/api/auth/get-session") return Response.json({ session: { userId: "u1" }, user: profile });
      if (pathname === "/api/auth/token") return Response.json({ token: makeToken("u1") });
      if (pathname === "/api/v1/me/sync") return Response.json(profile);
      if (pathname === "/api/v1/spaces") return Response.json([space]);
      if (pathname === "/api/v1/spaces/s1/shelf") {
        return Response.json({ revision: "1", books: [] }, { headers: { ETag: 'W/"1"' } });
      }
      if (pathname === "/api/v1/spaces/s1/members") return Response.json([sampleMember]);
      if (pathname === "/library/manifest.json") return new Response(null, { status: 404 });
      if (/^\/api\/v1\/spaces\/[^/]+\/presence(\/[^/]+)?$/.test(pathname)) {
        return Response.json({ server_time: "2026-12-26T00:00:00Z", lease_ttl_seconds: 45, members: [] });
      }
      if (pathname === "/api/v1/spaces/s1/trash") return Response.json({ items: [], next_cursor: null, total_count: 0 });
      throw new Error(`Unexpected fetch ${pathname}`);
    });

    render(
      <ToastProvider>
        <AuthProvider>
          <App />
        </AuthProvider>
      </ToastProvider>,
    );

    await screen.findByRole("heading", { name: "Reading Group" });
    const historyBefore = window.history.length;

    fireEvent.click(screen.getByRole("button", { name: "More library tools" }));
    fireEvent.click(screen.getByRole("button", { name: /^Members/ }));

    await screen.findAllByRole("dialog", { name: "Space members" });
    expect(window.location.pathname).toBe("/spaces/s1");
    expect(window.location.search).toBe("?panel=members");
    expect(window.history.length).toBe(historyBefore + 1);

    // Clicking Back button inside dialog navigates back instead of leaving the space
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    await waitFor(() => {
      expect(window.location.pathname).toBe("/spaces/s1");
      expect(window.location.search).toBe("");
      expect(screen.queryAllByRole("dialog", { name: "Space members" })).toHaveLength(0);
    });
  });
});

describe("Global keyboard shortcuts", () => {
  it("handles /, Cmd/Ctrl+K, and ?, and ignores editable targets", () => {
    const onFocusSearch = vi.fn();
    const onToggleHelp = vi.fn();

    function Harness() {
      useGlobalShortcuts({
        enabled: true,
        browsing: true,
        onFocusSearch,
        onToggleHelp,
      });
      return (
        <div>
          <input aria-label="Text input" />
          <textarea aria-label="Text area" />
          <select aria-label="Select field">
            <option value="a">A</option>
          </select>
          <div contentEditable suppressContentEditableWarning data-testid="editable" />
        </div>
      );
    }

    render(<Harness />);

    fireEvent.keyDown(document.body, { key: "/" });
    expect(onFocusSearch).toHaveBeenCalledTimes(1);

    fireEvent.keyDown(document.body, { key: "k", ctrlKey: true });
    expect(onFocusSearch).toHaveBeenCalledTimes(2);

    fireEvent.keyDown(document.body, { key: "k", metaKey: true });
    expect(onFocusSearch).toHaveBeenCalledTimes(3);


    fireEvent.keyDown(document.body, { key: "?", shiftKey: true });
    expect(onToggleHelp).toHaveBeenCalledTimes(1);

    for (const props of [{ role: "listbox" }, { "aria-modal": "true" }, { class: "library-sheet" }]) {
      const overlay = document.createElement("div");
      for (const [name, value] of Object.entries(props)) overlay.setAttribute(name, value);
      document.body.appendChild(overlay);
      fireEvent.keyDown(document.body, { key: "?" });
      fireEvent.keyDown(document.body, { key: "v" });
      overlay.remove();
    }

    // Ignored when typing in input, textarea, select, or contenteditable
    for (const el of [
      screen.getByLabelText("Text input"),
      screen.getByLabelText("Text area"),
      screen.getByLabelText("Select field"),
      screen.getByTestId("editable"),
    ]) {
      expect(isEditableTarget(el)).toBe(true);
      fireEvent.keyDown(el, { key: "/" });
      fireEvent.keyDown(el, { key: "k", ctrlKey: true });
      fireEvent.keyDown(el, { key: "v" });
      fireEvent.keyDown(el, { key: "a" });
      fireEvent.keyDown(el, { key: "?", shiftKey: true });
    }
    expect(onFocusSearch).toHaveBeenCalledTimes(3);
    expect(onToggleHelp).toHaveBeenCalledTimes(1);
  });

  it("renders ShortcutsDialog and closes on Escape", () => {
    const onClose = vi.fn();
    render(<ShortcutsDialog open onClose={onClose} />);
    expect(screen.getByRole("dialog", { name: "Keyboard shortcuts" })).toBeInTheDocument();
    expect(screen.getByText("Focus shelf search")).toBeInTheDocument();
    expect(screen.getByText("Check or uncheck a range of chapters")).toBeInTheDocument();

    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe("ErrorBoundary and Toast notifications", () => {
  it("catches render errors and recovers when Try again is clicked", () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    let shouldThrow = true;

    function Bomb() {
      if (shouldThrow) throw new Error("Simulated crash");
      return <p>Recovered content</p>;
    }

    render(
      <ErrorBoundary>
        <Bomb />
      </ErrorBoundary>,
    );

    expect(screen.getByRole("alert")).toHaveTextContent("Something went wrong");
    expect(screen.getByText("Simulated crash")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Reload page" })).toBeInTheDocument();

    shouldThrow = false;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(screen.getByText("Recovered content")).toBeInTheDocument();
    consoleError.mockRestore();
  });

  it("announces toasts politely, auto-dismisses, and supports manual dismissal", () => {
    vi.useFakeTimers();

    function Trigger() {
      const { showToast } = useToast();
      return (
        <button type="button" onClick={() => showToast("Space renamed", { durationMs: 2000 })}>
          Notify
        </button>
      );
    }

    render(
      <ToastProvider>
        <Trigger />
      </ToastProvider>,
    );

    const region = screen.getByRole("region", { name: "Notifications" });
    expect(region).toHaveAttribute("aria-live", "polite");

    fireEvent.click(screen.getByRole("button", { name: "Notify" }));
    expect(screen.getByText("Space renamed")).toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(2000);
    });
    expect(screen.queryByText("Space renamed")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Notify" }));
    expect(screen.getByText("Space renamed")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Dismiss notification" }));
    expect(screen.queryByText("Space renamed")).toBeNull();
  });

  it("shows a toast when a space is renamed in App", async () => {
    const profile = { id: "u1", display_name: "Ada", avatar_url: null };
    let space = makeSpace("s1", "Reading Group");
    window.history.replaceState(null, "", "/spaces/s1");

    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = input instanceof Request ? new URL(input.url) : new URL(String(input), window.location.origin);
      const pathname = url.pathname;
      const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
      if (pathname === "/api/auth/get-session") return Response.json({ session: { userId: "u1" }, user: profile });
      if (pathname === "/api/auth/token") return Response.json({ token: makeToken("u1") });
      if (pathname === "/api/v1/me/sync") return Response.json(profile);
      if (pathname === "/api/v1/spaces") return Response.json([space]);
      if (pathname === "/api/v1/spaces/s1" && method === "PATCH") {
        const body = JSON.parse(await (input instanceof Request ? input.clone().text() : String(init?.body)));
        space = { ...space, name: body.name, revision: "2" };
        return Response.json(space);
      }
      if (pathname === "/api/v1/spaces/s1/shelf") {
        return Response.json({ revision: space.revision, books: [] }, { headers: { ETag: `W/"${space.revision}"` } });
      }
      if (pathname === "/api/v1/spaces/s1/members") return Response.json([sampleMember]);
      if (pathname === "/library/manifest.json") return new Response(null, { status: 404 });
      if (/^\/api\/v1\/spaces\/[^/]+\/presence(\/[^/]+)?$/.test(pathname)) {
        if (method === "DELETE") return new Response(null, { status: 204 });
        return Response.json({ server_time: "2026-12-26T00:00:00Z", lease_ttl_seconds: 45, members: [] });
      }
      if (pathname === "/api/v1/spaces/s1/trash") return Response.json({ items: [], next_cursor: null, total_count: 0 });
      throw new Error(`Unexpected fetch ${method} ${pathname}`);
    });

    render(
      <ToastProvider>
        <AuthProvider>
          <App />
        </AuthProvider>
      </ToastProvider>,
    );

    await screen.findByRole("heading", { name: "Reading Group" });
    fireEvent.click(screen.getByRole("button", { name: "More library tools" }));
    fireEvent.click(screen.getByRole("button", { name: "Rename space" }));
    fireEvent.change(await screen.findByLabelText("Space name"), { target: { value: "Book Club" } });
    fireEvent.click(screen.getByRole("button", { name: "Save name" }));

    expect(await screen.findByText('Renamed space to "Book Club"')).toBeInTheDocument();
  });
});

describe("Book detail cache, queued chapter checks, and Shift+click range select", () => {
  it("caches book details with edition matching, invalidation, clear, and LRU cap", () => {
    const cache = createBookDetailCache(2);
    cache.set("s1", "b1", { book: sampleBook, progress: sampleProgress, edition: sampleEdition });
    expect(cache.get("s1", "b1")?.book.title).toBe("Dune");
    expect(cache.get("s1", "b1", "e1")?.edition?.id).toBe("e1");
    expect(cache.get("s1", "b1", "other")).toBeUndefined();

    cache.set("s1", "b2", { book: { ...sampleBook, id: "b2" }, progress: sampleProgress, edition: sampleEdition });
    cache.set("s2", "b3", { book: { ...sampleBook, id: "b3" }, progress: sampleProgress, edition: sampleEdition });
    expect(cache.size()).toBe(2);
    // b1 was least recently used and evicted
    expect(cache.get("s1", "b1")).toBeUndefined();

    cache.invalidateSpace("s1");
    expect(cache.get("s1", "b2")).toBeUndefined();
    expect(cache.get("s2", "b3")).toBeDefined();

    cache.clear();
    expect(cache.size()).toBe(0);
  });

  it("queues unrelated chapter checks without blocking and chains versions sequentially", async () => {
    const cache = createBookDetailCache();
    cache.set("s1", "b1", { book: sampleBook, progress: sampleProgress, edition: sampleEdition });

    const deferredResolvers: Array<(mine: Mine) => void> = [];
    const sentBodies: Array<{ chapterId: string; version: string; checked: boolean }> = [];

    const getSpy = vi.spyOn(api, "GET").mockImplementation(async (path: string) => {
      if (path === "/spaces/{spaceId}/books/{bookId}") return { data: sampleBook, response: new Response() } as never;
      if (path === "/spaces/{spaceId}/books/{bookId}/progress") return { data: sampleProgress, response: new Response() } as never;
      if (path === "/spaces/{spaceId}/books/{bookId}/editions/{editionId}") return { data: sampleEdition, response: new Response() } as never;
      throw new Error(`Unexpected GET ${path}`);
    });
    const putSpy = vi.spyOn(api, "PUT").mockImplementation((_path, opts) => {
      const options = opts as {
        params?: { path?: { chapterId?: string } };
        body?: { version?: string; checked?: boolean };
      };
      const chapterId = options?.params?.path?.chapterId ?? "";
      sentBodies.push({
        chapterId,
        version: options?.body?.version ?? "",
        checked: Boolean(options?.body?.checked),
      });
      return new Promise((resolve) => {
        deferredResolvers.push((mine) => {
          resolve({ data: mine, response: new Response() } as never);
        });
      }) as never;
    });

    const onChanged = vi.fn();
    render(
      <ToastProvider>
        <SelectedBook
          bookId="b1"
          spaceId="s1"
          userId="u1"
          membersById={{ u1: sampleMember }}
          canTrackProgress
          canAddBooks
          canEditBooks
          canDeleteBooks
          bookDetailCache={cache}
          onClose={() => {}}
          onChanged={onChanged}
        />
      </ToastProvider>,
    );

    const ch1 = await screen.findByRole("button", { name: "Mark chapter 1 complete: Chapter One" });
    const ch2 = screen.getByRole("button", { name: "Mark chapter 2 complete: Chapter Two" });

    // Click chapter 1, then immediately click chapter 2 while chapter 1 is still in flight
    fireEvent.click(ch1);
    expect(ch1).toHaveAttribute("aria-disabled", "true");
    expect(ch2).toHaveAttribute("aria-disabled", "false");

    fireEvent.click(ch2);
    expect(sentBodies).toHaveLength(1);
    expect(sentBodies[0]).toEqual({ chapterId: "c1", version: "1", checked: true });

    // Optimistic state shows BOTH checked right away
    expect(screen.getByRole("button", { name: "Mark chapter 1 incomplete: Chapter One" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "Mark chapter 2 incomplete: Chapter Two" })).toHaveAttribute("aria-pressed", "true");

    // Resolve chapter 1 -> chapter 2 should fire immediately with version "2"
    await act(async () => {
      deferredResolvers[0]!({
        user_id: "u1",
        edition_id: "e1",
        done: 1,
        total: 4,
        percent: 25,
        version: "2",
        checked_chapter_ids: ["c1"],
      });
    });

    await waitFor(() => expect(sentBodies).toHaveLength(2));
    expect(sentBodies[1]).toEqual({ chapterId: "c2", version: "2", checked: true });

    await act(async () => {
      deferredResolvers[1]!({
        user_id: "u1",
        edition_id: "e1",
        done: 2,
        total: 4,
        percent: 50,
        version: "3",
        checked_chapter_ids: ["c1", "c2"],
      });
    });

    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
    expect(cache.get("s1", "b1")?.progress.mine?.checked_chapter_ids).toEqual(["c1", "c2"]);

    getSpy.mockRestore();
    putSpy.mockRestore();
  });

  it("supports Shift+click range selection across chapters", () => {
    const onToggleChapter = vi.fn();
    const onToggleChaptersBatch = vi.fn();

    render(
      <BookDetailDialog
        open
        onClose={() => {}}
        book={sampleBook}
        progress={sampleProgress}
        edition={sampleEdition}
        membersById={{ u1: sampleMember }}
        currentUserId="u1"
        canTrackProgress
        onToggleChapter={onToggleChapter}
        onToggleChaptersBatch={onToggleChaptersBatch}
      />,
    );

    const ch1 = screen.getByRole("button", { name: "Mark chapter 1 complete: Chapter One" });
    const ch3 = screen.getByRole("button", { name: "Mark chapter 3 complete: Chapter Three" });

    fireEvent.click(ch1);
    expect(onToggleChapter).toHaveBeenCalledWith("c1", true);

    fireEvent.click(ch3, { shiftKey: true });
    expect(onToggleChaptersBatch).toHaveBeenCalledWith([
      { chapterId: "c1", checked: true },
      { chapterId: "c2", checked: true },
      { chapterId: "c3", checked: true },
    ]);
  });
});

describe("OfflineBanner", () => {
  it("displays offline notice when offline and brief reconnect message when back online", () => {
    vi.useFakeTimers();
    Object.defineProperty(navigator, "onLine", { configurable: true, value: true });

    render(<OfflineBanner />);
    expect(screen.queryByRole("status")).toBeNull();

    act(() => {
      Object.defineProperty(navigator, "onLine", { configurable: true, value: false });
      window.dispatchEvent(new Event("offline"));
    });
    expect(screen.getByRole("status")).toHaveTextContent(/you're offline/i);

    act(() => {
      Object.defineProperty(navigator, "onLine", { configurable: true, value: true });
      window.dispatchEvent(new Event("online"));
    });
    expect(screen.getByRole("status")).toHaveTextContent(/back online/i);

    act(() => {
      vi.advanceTimersByTime(3000);
    });
    expect(screen.queryByRole("status")).toBeNull();
  });
});
