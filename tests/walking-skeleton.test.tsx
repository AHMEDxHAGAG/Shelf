import "./setup-jest-dom";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import App from "../src/App";
import { clearAccessToken } from "../src/api/client";
import type { components } from "../src/api/generated/schema";
import { AuthProvider } from "../src/auth";

type Schemas = components["schemas"];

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
        return Response.json(
          { error: { code: "unavailable", message: "Not found", request_id: "req-pdf-404" } },
          { status: 404 },
        );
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
  fireEvent.click(await screen.findByRole("button", { name: /create space/i }));
  const spaceForm = screen.getByLabelText("Space name").closest("form")!;
  fireEvent.change(within(spaceForm).getByLabelText("Space name"), { target: { value: space.name } });
  fireEvent.click(within(spaceForm).getByRole("button", { name: "Create space" }));
  await screen.findByText("This shelf is empty");

  fireEvent.click(await screen.findByRole("button", { name: "Add Book" }));
  const addPage = screen.getByRole("region", { name: "Add a book" });
  expect(screen.queryByRole("dialog")).toBeNull();
  fireEvent.click(within(addPage).getByRole("button", { name: "Enter book manually" }));
  fireEvent.change(within(addPage).getByLabelText(/title/i, { selector: "input[required]" }), {
    target: { value: "Walden" },
  });
  fireEvent.change(within(addPage).getByLabelText(/author/i), { target: { value: "Thoreau" } });
  fireEvent.change(within(addPage).getByLabelText("Chapter 1 title"), { target: { value: "The Pond" } });
  fireEvent.click(within(addPage).getByRole("button", { name: "Add book" }));

  const bookButton = await screen.findByRole("button", { name: "Walden, Thoreau" });
  expect(shelfConditions).toEqual([null, 'W/"1"']);
  expect(screen.queryByRole("group", { name: "Shelf view" })).toBeNull();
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
  expect(bookButton).toHaveAccessibleDescription("Ada: 0% read");

  fireEvent.click(
    await screen.findByRole("button", { name: "Bookmark chapter 1: The Pond" }),
  );
  await waitFor(() => expect(bookButton).toHaveAccessibleDescription("Ada: 100% read"));

  fireEvent.keyDown(screen.getByRole("region", { name: "Walden" }), { key: "Escape" });
  await waitFor(() => expect(bookButton).toHaveFocus());
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "missing" } });
  expect(screen.queryByRole("button", { name: /Walden/ })).toBeNull();
  fireEvent.click(screen.getByText("Clear search"));
  expect(screen.getByRole("button", { name: /Walden/ })).toBeVisible();
  app.unmount();

  mount();
  const reloadedBook = await screen.findByRole("button", { name: /Walden/ });
  expect(screen.queryByRole("button", { name: "List View" })).toBeNull();
  expect(shelfConditions.at(-1)).toBeNull();
  fireEvent.click(reloadedBook);
  const pondBookmark = await screen.findByRole("button", {
    name: "Remove bookmark from chapter 1: The Pond",
  });
  expect(pondBookmark).toHaveAttribute("aria-pressed", "true");

  revoked = true;
  fireEvent(window, new Event("online"));
  await screen.findByRole("button", { name: "Continue with Google" });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.queryByText("Walden")).toBeNull();
});
