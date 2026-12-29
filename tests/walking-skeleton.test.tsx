import "./setup-jest-dom";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import App from "../src/App";
import { clearAccessToken } from "../src/api/client";
import type { components } from "../src/api/generated/schema";
import { AuthProvider } from "../src/auth";

type Schemas = components["schemas"];

beforeEach(() => { localStorage.setItem("shelf.graphics.owner", "low"); });
afterEach(() => {
  cleanup();
  clearAccessToken();
  localStorage.clear();
  window.history.replaceState(null, "", "/");
  vi.unstubAllGlobals();
});

it("creates a space and 3D book, persists a chapter check, and clears the shelf after a final 401", async () => {
  vi.stubGlobal("CSS", { supports: () => true });
  const profile = { id: "owner", display_name: "Ada", avatar_url: null };
  const token = `header.${btoa(JSON.stringify({ sub: profile.id, exp: Date.now() / 1000 + 600 })).replace(/=+$/, "")}.signature`;
  const space: Schemas["Space"] = {
    id: "s1",
    name: "Reading group",
    revision: "1",
    my_membership: {
      profile,
      is_owner: true,
      version: "1",
      joined_at: "2026-12-01T00:00:00Z",
      flags: {
        can_add_books: true,
        can_edit_books: true,
        can_delete_books: true,
        can_invite: true,
        can_track_progress: true,
      },
    },
  };
  const edition: Schemas["Edition"] = {
    id: "e1",
    label: "Default Edition",
    isbn13: null,
    ol_edition_id: null,
    pages: null,
    toc_source: "manual",
    version: "4",
    total: 1,
    chapters: [{ id: "c1", title: "The Pond", position: 0 }],
  };
  let revision = 1;
  let revoked = false;
  let spaceExists = false;
  let book: Schemas["Book"] | undefined;
  let mine: Schemas["Mine"] | null = null;
  const shelfConditions: (string | null)[] = [];

  vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
    const pathname = input instanceof Request ? new URL(input.url).pathname : String(input);
    if (pathname === "/api/auth/get-session")
      return Response.json({ session: { userId: profile.id }, user: profile });
    if (pathname === "/api/auth/token") return Response.json({ token });
    if (pathname === "/library/manifest.json") return new Response(null, { status: 404 });
    if (/^\/api\/v1\/spaces\/[^/]+\/presence(\/[^/]+)?$/.test(pathname)) {
      const m = input instanceof Request ? input.method : "GET";
      if (m === "DELETE") return new Response(null, { status: 204 });
      return Response.json({ server_time: "2026-12-26T00:00:00Z", lease_ttl_seconds: 45, members: [] });
    }
    if (!(input instanceof Request)) throw new Error(`Unexpected fetch ${pathname}`);
    expect(input.headers.get("Authorization")).toBe(`Bearer ${token}`);
    if (revoked) {
      return Response.json(
        {
          error: {
            code: "unauthenticated",
            message: "Sign in again",
            request_id: "request-1",
          },
        },
        { status: 401 },
      );
    }
    switch (`${input.method} ${pathname}`) {
      case "POST /api/v1/me/sync":
        return Response.json(profile);
      case "GET /api/v1/spaces":
        return Response.json(spaceExists ? [space] : []);
      case "POST /api/v1/spaces":
        expect(await input.json()).toEqual({ name: space.name });
        spaceExists = true;
        return Response.json(space, { status: 201 });
      case "GET /api/v1/spaces/s1/members":
        return Response.json([space.my_membership]);
      case "POST /api/v1/spaces/s1/books": {
        const draft: Schemas["BookDraft"] = await input.json();
        expect(draft.edition.chapters).toEqual([{ title: "The Pond" }]);
        book = {
          id: "b1",
          title: draft.title,
          author: draft.author,
          description: null,
          ol_work_id: null,
          cover: null,
          version: "1",
          readers: [],
          editions: [edition],
        };
        revision += 1;
        return Response.json(book, { status: 201 });
      }
      case "GET /api/v1/spaces/s1/shelf": {
        const etag = `W/"${revision}"`;
        const condition = input.headers.get("If-None-Match");
        const headers = { ETag: etag };
        shelfConditions.push(condition);
        if (condition === etag) return new Response(null, { status: 304, headers });
        return Response.json({ revision: String(revision), books: book ? [book] : [] }, { headers });
      }
      case "GET /api/v1/spaces/s1/books/b1":
        return Response.json(book);
      case "GET /api/v1/spaces/s1/books/b1/editions/e1":
        return Response.json(edition);
      case "GET /api/v1/spaces/s1/books/b1/editions/e1/pdf":
        return new Response(null, { status: 204 });
      case "GET /api/v1/spaces/s1/books/b1/progress":
        return Response.json({ mine, readers: book?.readers ?? [] });
      case "PUT /api/v1/spaces/s1/books/b1/progress/me":
        expect(await input.json()).toEqual({ edition_id: "e1", version: "0" });
        mine = {
          user_id: "owner",
          edition_id: "e1",
          done: 0,
          total: 1,
          percent: 0,
          version: "1",
          checked_chapter_ids: [],
          current_chapter_id: "c1",
        };
        if (book) book = { ...book, readers: [mine] };
        revision += 1;
        return Response.json(mine);
      case "PUT /api/v1/spaces/s1/books/b1/editions/e1/progress/position":
        expect(await input.json()).toEqual({
          mode: "page", chapter_id: "c1", page: 42, version: "1", edition_version: "4",
        });
        if (!mine || !book) throw new Error("Tracking should already exist");
        mine = { ...mine, current_page: 42, version: "2" };
        book = { ...book, readers: [mine] };
        revision += 1;
        return Response.json(mine);
      case "PUT /api/v1/spaces/s1/books/b1/editions/e1/chapters/c1/check":
        expect(await input.json()).toEqual({ checked: true, version: "2", edition_version: "4" });
        if (!mine || !book) throw new Error("Tracking should already exist");
        mine = { ...mine, done: 1, percent: 100, version: "3", checked_chapter_ids: ["c1"] };
        delete mine.current_page;
        delete mine.current_chapter_id;
        book = { ...book, readers: [mine] };
        revision += 1;
        return Response.json(mine);
      default:
        throw new Error(`Unexpected fetch ${input.method} ${pathname}`);
    }
  });

  const mount = () =>
    render(
      <AuthProvider>
        <App />
      </AuthProvider>,
    );
  const app = mount();
  fireEvent.click(await screen.findByRole("button", { name: /create space/i }, { timeout: 5000 }));
  const spaceForm = (await screen.findByLabelText("Space name", undefined, { timeout: 5000 })).closest("form")!;
  fireEvent.change(within(spaceForm).getByLabelText("Space name"), { target: { value: space.name } });
  fireEvent.click(within(spaceForm).getByRole("button", { name: "Create space" }));
  await screen.findByText(/the shelves are waiting/i);

  fireEvent.click(await screen.findByRole("button", { name: "Add Book" }));
  const addPage = await screen.findByRole("dialog", { name: "Add a book" });
  expect(addPage).toHaveAttribute("aria-modal", "true");
  fireEvent.click(await within(addPage).findByRole("button", { name: "Enter book manually" }));
  fireEvent.change(within(addPage).getByLabelText(/title/i, { selector: "input[required]" }), {
    target: { value: "Walden" },
  });
  fireEvent.change(within(addPage).getByLabelText(/^author/i, { selector: "input[required]" }), { target: { value: "Thoreau" } });
  fireEvent.change(within(addPage).getByLabelText("Chapter 1 title"), { target: { value: "The Pond" } });
  fireEvent.click(within(addPage).getByRole("button", { name: "Add book" }));

  // Open Find sheet to locate and open Walden
  fireEvent.click(await screen.findByRole("button", { name: "Find a book" }));
  await screen.findByText("Walden");
  expect(shelfConditions).toEqual([null, 'W/"1"']);
  const bookButton = screen.getByRole("button", { name: "Open" });
  bookButton.focus();
  fireEvent.click(bookButton);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(await screen.findByText("No readers are tracking this book yet.")).toBeInTheDocument();
  fireEvent.click(await screen.findByRole("button", { name: "Track my progress" }));
  const chapters = within(screen.getByRole("region", { name: "Your bookmark" }));
  fireEvent.click(await chapters.findByRole("button", { name: "Add page" }));
  const pageInput = screen.getByRole("textbox", { name: "Current page" });
  fireEvent.change(pageInput, { target: { value: "0" } });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  expect(await screen.findByText(/Enter a whole page number/)).toBeVisible();
  fireEvent.change(pageInput, { target: { value: "42" } });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  expect(await chapters.findByRole("button", { name: "Edit page bookmark, page 42" })).toBeVisible();

  fireEvent.click(
    await screen.findByRole("button", { name: "Mark chapter 1 complete: The Pond" }),
  );
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Mark chapter 1 incomplete: The Pond" })).toHaveAttribute("aria-pressed", "true"),
  );

  fireEvent.keyDown(screen.getByRole("region", { name: "Walden" }), { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("region", { name: "Walden" })).toBeNull());
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "missing" } });
  expect(screen.queryByText("Walden")).toBeNull();
  fireEvent.click(screen.getAllByRole("button", { name: "Clear filters" })[0]!);
  expect(screen.getByText("Walden")).toBeVisible();
  app.unmount();

  mount();
  await screen.findByRole("heading", { name: "Reading group" });
  fireEvent.click(screen.getByRole("button", { name: "Find a book" }));
  await screen.findByText("Walden");
  expect(shelfConditions.at(-1)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Open" }));
  const pondBookmark = await screen.findByRole("button", {
    name: "Mark chapter 1 incomplete: The Pond",
  });
  expect(pondBookmark).toHaveAttribute("aria-pressed", "true");

  revoked = true;
  fireEvent(window, new Event("online"));
  await screen.findByRole("button", { name: "Enter with Google" });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.queryByText("Walden")).toBeNull();
}, 15000);

it("refreshes invites on focus/online/visibilitychange and retries without re-polling the shelf", async () => {
  window.history.replaceState(null, "", "/spaces/s1");
  const profile = { id: "owner", display_name: "Ada", avatar_url: null };
  const token = `header.${btoa(JSON.stringify({ sub: profile.id, exp: Date.now() / 1000 + 600 })).replace(/=+$/, "")}.signature`;
  const space: Schemas["Space"] = {
    id: "s1",
    name: "Reading group",
    revision: "1",
    my_membership: {
      profile,
      is_owner: true,
      version: "1",
      joined_at: "2026-12-01T00:00:00Z",
      flags: { can_add_books: true, can_edit_books: true, can_delete_books: true, can_invite: true, can_track_progress: true },
    },
  };
  let inviteFetches = 0;
  let shelfFetches = 0;
  let uses = 0;
  let failNextInvite = false;

  vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
    const pathname = input instanceof Request ? new URL(input.url).pathname : String(input);
    if (pathname === "/api/auth/get-session") return Response.json({ session: { userId: profile.id }, user: profile });
    if (pathname === "/api/auth/token") return Response.json({ token });
    if (pathname === "/library/manifest.json") return new Response(null, { status: 404 });
    if (/^\/api\/v1\/spaces\/[^/]+\/presence(\/[^/]+)?$/.test(pathname)) {
      const m = input instanceof Request ? input.method : "GET";
      if (m === "DELETE") return new Response(null, { status: 204 });
      return Response.json({ server_time: "2026-12-26T00:00:00Z", lease_ttl_seconds: 45, members: [] });
    }
    switch (`${input instanceof Request ? input.method : "GET"} ${pathname}`) {
      case "POST /api/v1/me/sync":
        return Response.json(profile);
      case "GET /api/v1/spaces":
        return Response.json([space]);
      case "GET /api/v1/spaces/s1/members":
        return Response.json([space.my_membership]);
      case "GET /api/v1/spaces/s1/shelf":
        shelfFetches += 1;
        return Response.json({ revision: "1", books: [] }, { headers: { ETag: 'W/"1"' } });
      case "GET /api/v1/spaces/s1/invites":
        inviteFetches += 1;
        if (failNextInvite) {
          failNextInvite = false;
          return Response.json({ error: { code: "internal_error", message: "Invite load failed", request_id: "r" } }, { status: 500 });
        }
        return Response.json([{
          id: "inv1",
          max_uses: 1,
          uses,
          expires_at: "2030-01-01T00:00:00Z",
          created_at: "2026-12-01T00:00:00Z",
          revoked_at: null,
        }]);
      default:
        throw new Error(`Unexpected fetch ${pathname}`);
    }
  });

  render(<AuthProvider><App /></AuthProvider>);
  fireEvent.click(await screen.findByRole("button", { name: "More library tools" }));
  fireEvent.click(screen.getByRole("button", { name: "Invites" }));
  await screen.findByText("Active");
  expect(inviteFetches).toBe(1);
  const shelfBefore = shelfFetches;

  uses = 1;
  fireEvent(window, new Event("focus"));
  await screen.findByText("Exhausted");
  expect(inviteFetches).toBe(2);

  fireEvent(window, new Event("online"));
  await waitFor(() => expect(inviteFetches).toBe(3));

  Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
  document.dispatchEvent(new Event("visibilitychange"));
  await waitFor(() => expect(inviteFetches).toBe(4));

  failNextInvite = true;
  fireEvent(window, new Event("focus"));
  await screen.findByText("Invite load failed");
  const shelfBeforeRetry = shelfFetches;
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await waitFor(() => expect(inviteFetches).toBe(6));
  expect(shelfFetches).toBe(shelfBeforeRetry);
  expect(shelfBeforeRetry).toBeGreaterThanOrEqual(shelfBefore);
});

it("avoids duplicate history entries on book close, preserves active space across /profile & /u/{handle}, and validates RenameSpaceDialog", async () => {
  const profile = { id: "owner", display_name: "Ada", avatar_url: null };
  const token = `header.${btoa(JSON.stringify({ sub: profile.id, exp: Date.now() / 1000 + 600 })).replace(/=+$/, "")}.signature`;
  const mkSpace = (id: string, name: string): Schemas["Space"] => ({
    id,
    name,
    revision: "1",
    my_membership: {
      profile,
      is_owner: true,
      version: "1",
      joined_at: "2026-12-01T00:00:00Z",
      flags: { can_add_books: true, can_edit_books: true, can_delete_books: true, can_invite: true, can_track_progress: true },
    },
  });
  const spaces = [mkSpace("s1", "First Space"), mkSpace("s2", "Second Space")];
  const book = { id: "b1", title: "Dune", author: "Herbert", cover: null, version: "1", readers: [], editions: [] };
  let patchCalls = 0;
  const s2Etags: (string | null)[] = [];

  window.history.replaceState(null, "", "/spaces/s2");
  vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
    const pathname = input instanceof Request ? new URL(input.url).pathname : String(input);
    if (pathname === "/api/auth/get-session") return Response.json({ session: { userId: profile.id }, user: profile });
    if (pathname === "/api/auth/token") return Response.json({ token });
    if (pathname === "/library/manifest.json") return new Response(null, { status: 404 });
    if (/^\/api\/v1\/spaces\/[^/]+\/presence(\/[^/]+)?$/.test(pathname)) {
      const m = input instanceof Request ? input.method : "GET";
      if (m === "DELETE") return new Response(null, { status: 204 });
      return Response.json({ server_time: "2026-12-26T00:00:00Z", lease_ttl_seconds: 45, members: [] });
    }
    const method = input instanceof Request ? input.method : "GET";
    switch (`${method} ${pathname}`) {
      case "POST /api/v1/me/sync":
        return Response.json(profile);
      case "GET /api/v1/spaces":
        return Response.json(spaces);
      case "GET /api/v1/spaces/s2/members":
      case "GET /api/v1/spaces/s1/members":
        return Response.json([spaces[0]!.my_membership]);
      case "GET /api/v1/spaces/s2/shelf":
      case "GET /api/v1/spaces/s1/shelf":
        if (pathname === "/api/v1/spaces/s2/shelf" && input instanceof Request) {
          s2Etags.push(input.headers.get("If-None-Match"));
        }
        return Response.json({ revision: "1", books: [book] }, { headers: { ETag: 'W/"1"' } });
      case "GET /api/v1/spaces/s2/books/b1":
        return Response.json(book);
      case "GET /api/v1/spaces/s2/books/b1/progress":
        return Response.json({ mine: null, readers: [] });
      case "PATCH /api/v1/spaces/s2":
        patchCalls += 1;
        return Response.json({ ...spaces[1]!, name: "Renamed", revision: "2" });
      case "GET /api/v1/me/portfolio":
      case "GET /api/v1/portfolios/ada":
        return Response.json({
          handle: "ada",
          display_name: "Ada",
          avatar_url: null,
          bio: "",
          portfolio_public: true,
          stats: { books_finished: 0, currently_reading: 0, chapters_read: 0, pages_read: 0 },
          currently_reading: [],
          finished_books: [],
        } satisfies Schemas["Portfolio"]);
      default:
        throw new Error(`Unexpected fetch ${method} ${pathname}`);
    }
  });

  render(<AuthProvider><App /></AuthProvider>);
  fireEvent.click(await screen.findByRole("button", { name: "Find a book" }));
  await screen.findByText("Dune");
  const bookButton = screen.getByRole("button", { name: "Open" });
  const lenBeforeOpen = window.history.length;
  bookButton.focus();
  fireEvent.click(bookButton);
  await screen.findByRole("region", { name: "Dune" });
  expect(window.location.search).toBe("?book=b1");
  expect(window.history.length).toBe(lenBeforeOpen + 1);

  fireEvent.keyDown(screen.getByRole("region", { name: "Dune" }), { key: "Escape" });
  await waitFor(() => expect(window.location.search).toBe(""));
  expect(window.history.length).toBe(lenBeforeOpen + 1);
  await waitFor(() => expect(bookButton).toHaveFocus());

  // Open RenameSpaceDialog and verify noValidate explicit error, dir=auto, and no-op skip
  fireEvent.click(screen.getByRole("button", { name: "More library tools" }));
  fireEvent.click(screen.getByRole("button", { name: "Rename space" }));
  expect(await screen.findByRole("dialog", { name: "Rename space" })).toBeInTheDocument();
  const renameInput = screen.getByLabelText("Space name");
  expect(renameInput).toHaveAttribute("dir", "auto");
  fireEvent.click(screen.getByRole("button", { name: "Save name" }));
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "Rename space" })).toBeNull());
  expect(patchCalls).toBe(0);

  fireEvent.click(screen.getByRole("button", { name: "More library tools" }));
  fireEvent.click(screen.getByRole("button", { name: "Rename space" }));
  const renameInput2 = await screen.findByLabelText("Space name");
  fireEvent.change(renameInput2, { target: { value: "   " } });
  fireEvent.click(screen.getByRole("button", { name: "Save name" }));
  expect(await within(screen.getByRole("dialog", {name: "Rename space"})).findByRole("alert")).toHaveTextContent(/please enter a space name/i);
  fireEvent.keyDown(renameInput2, { key: "Escape" });

  // Selecting active space closes open panel
  fireEvent.click(screen.getByRole("button", { name: "More library tools" }));
  fireEvent.click(screen.getByRole("button", { name: /^Members/ }));
  expect((await screen.findAllByRole("dialog", { name: "Space members" })).length).toBeGreaterThan(0);
  fireEvent.click(screen.getByRole("combobox", { name: /your spaces/i }));
  fireEvent.click(screen.getByRole("option", { name: /Second Space/ }));
  await waitFor(() => expect(screen.queryAllByRole("dialog", { name: "Space members" })).toHaveLength(0));

  // Preserve active space (s2) across /profile and return from /u/ada preview to /profile
  fireEvent.click(screen.getByRole("button", { name: "Reading portfolio for Ada" }));
  await waitFor(() => expect(window.location.pathname).toBe("/profile"));
  expect(screen.getByRole("combobox", { name: /your spaces/i })).toHaveTextContent("Second Space");
  const viewPublic = await screen.findByRole("button", { name: "Preview" });
  fireEvent.click(viewPublic);
  await waitFor(() => expect(window.location.pathname).toBe("/u/ada"));
  fireEvent.click(await screen.findByRole("button", { name: /back to profile/i }));
  await waitFor(() => expect(window.location.pathname).toBe("/profile"));
  expect(screen.getByRole("combobox", { name: /your spaces/i })).toHaveTextContent("Second Space");
  const [backToShelf] = await screen.findAllByRole("button", { name: /back to shelf/i });
  fireEvent.click(backToShelf!);
  await waitFor(() => expect(window.location.pathname).toBe("/spaces/s2"));
  await waitFor(() => expect(s2Etags.at(-1)).toBe('W/"1"'));
});

it.each(["/settings", "/u/bad.handle", "/spaces/a/b"])("renders Not Found for unknown path %s", async (path) => {
  window.history.replaceState(null, "", path);
  vi.stubGlobal("fetch", async () => Response.json(null));

  render(<AuthProvider><App /></AuthProvider>);
  expect(await screen.findByRole("heading", { name: /page not found/i })).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Back to Shelf" }));
  await waitFor(() => expect(window.location.pathname).toBe("/"));
});

it("renders only one main landmark when spaces is empty and route.spaceId is set", async () => {
  const profile = { id: "owner", display_name: "Ada", avatar_url: null };
  const token = `header.${btoa(JSON.stringify({ sub: profile.id, exp: Date.now() / 1000 + 600 })).replace(/=+$/, "")}.signature`;
  window.history.replaceState(null, "", "/spaces/missing");
  vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
    const pathname = input instanceof Request ? new URL(input.url).pathname : String(input);
    if (pathname === "/api/auth/get-session") return Response.json({ session: { userId: profile.id }, user: profile });
    if (pathname === "/api/auth/token") return Response.json({ token });
    if (pathname === "/api/v1/me/sync") return Response.json(profile);
    if (pathname === "/api/v1/spaces") return Response.json([]);
    throw new Error(`Unexpected fetch ${pathname}`);
  });

  render(<AuthProvider><App /></AuthProvider>);
  expect(await screen.findByText("This space is unavailable.")).toBeInTheDocument();
  expect(screen.getAllByRole("main")).toHaveLength(1);
});

it("does not flash Start your own shelf on /u/{handle} while auth status is loading", async () => {
  window.history.replaceState(null, "", "/u/ada");
  let resolveSession!: (res: Response) => void;
  vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
    const pathname = input instanceof Request ? new URL(input.url).pathname : String(input);
    if (pathname === "/api/auth/get-session") {
      return new Promise<Response>((resolve) => { resolveSession = resolve; });
    }
    if (pathname === "/api/v1/portfolios/ada") {
      return Response.json({
        handle: "ada",
        display_name: "Ada",
        avatar_url: null,
        bio: "",
        portfolio_public: true,
        stats: { books_finished: 0, currently_reading: 0, chapters_read: 0, pages_read: 0 },
        currently_reading: [],
        finished_books: [],
      } satisfies Schemas["Portfolio"]);
    }
    throw new Error(`Unexpected fetch ${pathname}`);
  });

  render(<AuthProvider><App /></AuthProvider>);
  await screen.findByText("Ada");
  expect(screen.queryByRole("button", { name: /start your own shelf/i })).toBeNull();
  resolveSession(Response.json(null));
  const ctas = await screen.findAllByRole("button", { name: /start your own shelf/i });
  expect(ctas.length).toBeGreaterThan(0);
});
