import "./setup-jest-dom";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearAccessToken, confirmSession, setAccessToken } from "../src/api/client";
import type { components } from "../src/api/generated/schema";
import { BookDetailDialog } from "../src/features/bookDetail";
import { SelectedBook } from "../src/features/bookDetail/SelectedBook";

type Book = components["schemas"]["Book"];
type Edition = components["schemas"]["Edition"];
type Member = components["schemas"]["Member"];
type Progress = components["schemas"]["Progress"];

function fakeJwt(sub: string) {
  const encode = (value: object) =>
    btoa(JSON.stringify(value)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  return `${encode({ alg: "none" })}.${encode({ sub, exp: Math.floor(Date.now() / 1000) + 3600 })}.sig`;
}

function makeMember(id: string, name: string, canEdit: boolean): Member {
  return {
    profile: { id, display_name: name, avatar_url: null },
    is_owner: canEdit,
    flags: {
      can_add_books: canEdit,
      can_edit_books: canEdit,
      can_delete_books: canEdit,
      can_invite: canEdit,
      can_track_progress: true,
    },
    version: "1",
    joined_at: "2026-12-01T00:00:00Z",
  };
}

const ed1Summary: Book["editions"][number] = {
  id: "e1",
  label: "Paperback",
  isbn13: "9780451524935",
  ol_edition_id: "OL101M",
  pages: 208,
  toc_source: "manual",
  version: "3",
  total: 2,
};

const ed2Summary: Book["editions"][number] = {
  id: "e2",
  label: "Hardcover",
  isbn13: null,
  ol_edition_id: null,
  pages: 256,
  toc_source: "manual",
  version: "1",
  total: 1,
};

const twoEditionBook: Book = {
  id: "b1",
  title: "Earthsea",
  author: "Ursula K. Le Guin",
  description: "A young wizard learns the balance of magic.",
  ol_work_id: null,
  cover: null,
  version: "1",
  readers: [],
  editions: [ed1Summary, ed2Summary],
};

const singleEditionBook: Book = {
  ...twoEditionBook,
  editions: [ed1Summary],
};

const ed1: Edition = {
  ...ed1Summary,
  chapters: [
    { id: "c1", title: "A Warrior in the Mist", position: 0 },
    { id: "c2", title: "The Shadow", position: 1 },
  ],
};

const ed2: Edition = {
  ...ed2Summary,
  chapters: [{ id: "c3", title: "Chapter One", position: 0 }],
};

const editorMember = makeMember("u1", "Maya Lin", true);
const readerMember = makeMember("u2", "Omar Farouk", false);

function renderDialog(overrides: Partial<React.ComponentProps<typeof BookDetailDialog>> = {}) {
  return render(
    <BookDetailDialog
      open
      onClose={() => {}}
      spaceId="s1"
      book={twoEditionBook}
      progress={{ readers: [], mine: null }}
      edition={ed1}
      membersById={{ u1: editorMember, u2: readerMember }}
      currentUserId="u1"
      canTrackProgress
      canEditBooks
      {...overrides}
    />,
  );
}

async function openManageMenu() {
  fireEvent.click(screen.getByText("Manage book"));
}

beforeEach(() => {
  const gen = setAccessToken(fakeJwt("u1"), "u1");
  confirmSession("u1", gen);
});

afterEach(() => {
  cleanup();
  clearAccessToken();
  vi.unstubAllGlobals();
});

describe("Edit edition dialog", () => {
  it("hides Edit Edition and Delete Edition for users without canEditBooks", () => {
    renderDialog({ canEditBooks: false, canAddBooks: true });
    fireEvent.click(screen.getByText("Manage book"));
    expect(screen.queryByRole("button", { name: /^edit edition$/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^delete edition$/i })).not.toBeInTheDocument();
  });

  it("validates inputs, sends sparse canonicalized PATCH, and calls onEditionUpdated", async () => {
    const updated: Edition = {
      ...ed1,
      label: "Collector Paperback",
      isbn13: "9780306406157",
      ol_edition_id: "OL202M",
      pages: 320,
      version: "4",
    };
    const patchCalls: Request[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const req = input as Request;
      const pathname = new URL(req.url).pathname;
      if (req.method === "GET" && pathname.endsWith("/pdf")) {
        return new Response(null, { status: 404 });
      }
      if (req.method === "GET" && pathname.endsWith("/reviews")) {
        return Response.json({ average_rating: null, rating_count: 0, mine: null, reviews: [] });
      }
      if (req.method === "GET" && pathname.endsWith("/discussions")) {
        return Response.json({ comment_counts: {}, comments: [], notes: [] });
      }
      patchCalls.push(req);
      expect(req.method).toBe("PATCH");
      expect(new URL(req.url).pathname).toBe("/api/v1/spaces/s1/books/b1/editions/e1");
      const body = await req.json();
      expect(body).toEqual({
        version: "3",
        label: "Collector Paperback",
        isbn13: "9780306406157",
        ol_edition_id: "OL202M",
        pages: 320,
      });
      return Response.json(updated);
    });
    vi.stubGlobal("fetch", fetchMock);

    const onEditionUpdated = vi.fn();
    renderDialog({ onEditionUpdated });
    await openManageMenu();
    fireEvent.click(screen.getByRole("button", { name: /^edit edition$/i }));

    const heading = await screen.findByRole("heading", { name: /^edit edition$/i });
    const modal = heading.closest("section")!;
    const labelInput = within(modal).getByLabelText(/edition label/i);
    const pagesInput = within(modal).getByLabelText(/^pages/i);
    const isbnInput = within(modal).getByLabelText(/isbn-10 or isbn-13/i);
    const olInput = within(modal).getByLabelText(/open library edition id/i);

    // Invalid empty label
    fireEvent.change(labelInput, { target: { value: "   " } });
    fireEvent.click(within(modal).getByRole("button", { name: /save changes/i }));
    await within(modal).findByText(/edition label is required/i);
    expect(patchCalls).toHaveLength(0);

    // Invalid pages
    fireEvent.change(labelInput, { target: { value: "Collector Paperback" } });
    fireEvent.change(pagesInput, { target: { value: "0" } });
    fireEvent.click(within(modal).getByRole("button", { name: /save changes/i }));
    await within(modal).findByText(/whole number between 1 and 100,000/i);

    // Invalid ISBN
    fireEvent.change(pagesInput, { target: { value: "320" } });
    fireEvent.change(isbnInput, { target: { value: "9780306406158" } });
    fireEvent.click(within(modal).getByRole("button", { name: /save changes/i }));
    await within(modal).findByText(/valid isbn-10 or isbn-13/i);

    // Invalid OL edition ID
    fireEvent.change(isbnInput, { target: { value: "0-306-40615-2" } });
    fireEvent.change(olInput, { target: { value: "INVALID" } });
    fireEvent.click(within(modal).getByRole("button", { name: /save changes/i }));
    await within(modal).findByText(/valid open library edition id/i);

    // Valid submit
    fireEvent.change(olInput, { target: { value: "/books/ol202m" } });
    fireEvent.click(within(modal).getByRole("button", { name: /save changes/i }));

    await waitFor(() => {
      expect(onEditionUpdated).toHaveBeenCalledWith(updated);
    });
  });

  it("shows stale version and duplicate errors cleanly", async () => {
    let attempt = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const req = input as Request;
        const pathname = new URL(req.url).pathname;
        if (req.method === "GET" && pathname.endsWith("/pdf")) {
          return new Response(null, { status: 404 });
        }
        if (req.method === "GET" && pathname.endsWith("/reviews")) {
          return Response.json({ average_rating: null, rating_count: 0, mine: null, reviews: [] });
        }
        if (req.method === "GET" && pathname.endsWith("/discussions")) {
          return Response.json({ comment_counts: {}, comments: [], notes: [] });
        }
        if (req.method === "GET" && pathname.endsWith("/editions/e1")) {
          return Response.json({ ...ed1, version: "4", pages: 715 });
        }
        if (attempt === 1) {
          expect(await req.json()).toEqual({ version: "4", label: "Updated" });
        }
        attempt += 1;
        if (attempt === 1) {
          return Response.json(
            {
              error: {
                code: "stale_version",
                message: "Stale",
                request_id: "req-stale",
                details: { current_version: "4" },
              },
            },
            { status: 409 },
          );
        }
        return Response.json(
          {
            error: {
              code: "duplicate_book",
              message: "Duplicate",
              request_id: "req-dup",
              details: {
                matched_by: "isbn13",
                candidates: [{ book: twoEditionBook, editions: [ed1Summary] }],
                actions: ["track_existing"],
              },
            },
          },
          { status: 409 },
        );
      }),
    );

    renderDialog();
    await openManageMenu();
    fireEvent.click(screen.getByRole("button", { name: /^edit edition$/i }));
    const modal = (await screen.findByRole("heading", { name: /^edit edition$/i })).closest("section")!;
    fireEvent.change(within(modal).getByLabelText(/edition label/i), { target: { value: "Updated" } });

    fireEvent.click(within(modal).getByRole("button", { name: /save changes/i }));
    await within(modal).findByText(/changed elsewhere/i);
    fireEvent.click(within(modal).getByRole("button", {name: /reload latest/i}));
    await within(modal).findByDisplayValue("715");
    expect(within(modal).getByLabelText(/edition label/i)).toHaveValue("Updated");

    fireEvent.click(within(modal).getByRole("button", { name: /save changes/i }));
    await within(modal).findByText(/already uses that isbn or edition id/i);
  });

  it("closes without calling API when nothing changed", async () => {
    const patchCalls: Request[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const req = input as Request;
      const pathname = new URL(req.url).pathname;
      if (req.method === "GET" && pathname.endsWith("/pdf")) {
        return new Response(null, { status: 404 });
      }
      if (req.method === "GET" && pathname.endsWith("/reviews")) {
        return Response.json({ average_rating: null, rating_count: 0, mine: null, reviews: [] });
      }
      if (req.method === "GET" && pathname.endsWith("/discussions")) {
        return Response.json({ comment_counts: {}, comments: [], notes: [] });
      }
      patchCalls.push(req);
      return new Response(null, { status: 500 });
    });
    vi.stubGlobal("fetch", fetchMock);
    renderDialog();
    await openManageMenu();
    fireEvent.click(screen.getByRole("button", { name: /^edit edition$/i }));
    const modal = (await screen.findByRole("heading", { name: /^edit edition$/i })).closest("section")!;
    fireEvent.click(within(modal).getByRole("button", { name: /save changes/i }));

    await waitFor(() => {
      expect(screen.queryByRole("heading", { name: /^edit edition$/i })).not.toBeInTheDocument();
    });
    expect(patchCalls).toHaveLength(0);
  });
});

describe("Delete edition dialog", () => {
  it("disables Delete Edition when it is the last remaining edition", async () => {
    renderDialog({ book: singleEditionBook });
    await openManageMenu();
    const deleteBtn = screen.getByRole("button", { name: /delete edition/i });
    expect(deleteBtn).toBeDisabled();
    expect(deleteBtn).toHaveAttribute("title", "A book must keep at least one edition.");
  });

  it("deletes immediately when no readers track the edition", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const req = input as Request;
      const url = new URL(req.url);
      expect(req.method).toBe("DELETE");
      expect(url.pathname).toBe("/api/v1/spaces/s1/books/b1/editions/e1");
      expect(url.searchParams.get("version")).toBe("3");
      expect(url.searchParams.get("target_edition_id")).toBeNull();
      return new Response(null, { status: 204 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const onEditionDeleted = vi.fn();
    renderDialog({ onEditionDeleted });
    await openManageMenu();
    fireEvent.click(screen.getByRole("button", { name: /^delete edition$/i }));

    const modal = (await screen.findByRole("heading", { name: /delete edition\?/i })).closest("section")!;
    fireEvent.click(within(modal).getByRole("button", { name: /^delete edition$/i }));

    await waitFor(() => {
      expect(onEditionDeleted).toHaveBeenCalledWith("e1", null);
    });
  });

  it("warns about active tracking readers and sends target_edition_id", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const req = input as Request;
      const url = new URL(req.url);
      expect(req.method).toBe("DELETE");
      expect(url.searchParams.get("version")).toBe("3");
      expect(url.searchParams.get("target_edition_id")).toBe("e2");
      return new Response(null, { status: 204 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const progress: Progress = {
      readers: [
        { user_id: "u1", edition_id: "e1", done: 1, total: 2, percent: 50 },
        { user_id: "u2", edition_id: "e1", done: 0, total: 2, percent: 0 },
      ],
      mine: null,
    };
    const onEditionDeleted = vi.fn();
    renderDialog({ progress, onEditionDeleted });
    await openManageMenu();
    fireEvent.click(screen.getByRole("button", { name: /^delete edition$/i }));

    const modal = (await screen.findByRole("heading", { name: /delete edition\?/i })).closest("section")!;
    expect(within(modal).getByText(/readers are currently tracking this edition/i)).toBeInTheDocument();
    expect(within(modal).getByLabelText(/move tracking readers to/i)).toHaveTextContent(/Paperback|Hardcover|Edition/i);

    fireEvent.click(within(modal).getByRole("button", { name: /^delete edition$/i }));
    await waitFor(() => {
      expect(onEditionDeleted).toHaveBeenCalledWith("e1", "e2");
    });
  });

  it("handles 409 confirmation_required from departed members and retries with target_edition_id", async () => {
    let calls = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const req = input as Request;
      const url = new URL(req.url);
      if (req.method === "GET" && url.pathname.endsWith("/pdf")) {
        return new Response(null, { status: 404 });
      }
      if (req.method === "GET" && url.pathname.endsWith("/reviews")) {
        return Response.json({ average_rating: null, rating_count: 0, mine: null, reviews: [] });
      }
      if (req.method === "GET" && url.pathname.endsWith("/discussions")) {
        return Response.json({ comment_counts: {}, comments: [], notes: [] });
      }
      calls += 1;
      if (calls === 1) {
        expect(url.searchParams.get("target_edition_id")).toBeNull();
        return Response.json(
          {
            error: {
              code: "confirmation_required",
              message: "Readers are tracking this edition.",
              request_id: "req-conf",
              details: { affected_count: 1, digest: "d1" },
            },
          },
          { status: 409 },
        );
      }
      expect(url.searchParams.get("target_edition_id")).toBe("e2");
      return new Response(null, { status: 204 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const onEditionDeleted = vi.fn();
    renderDialog({ onEditionDeleted });
    await openManageMenu();
    fireEvent.click(screen.getByRole("button", { name: /^delete edition$/i }));

    const modal = (await screen.findByRole("heading", { name: /delete edition\?/i })).closest("section")!;
    fireEvent.click(within(modal).getByRole("button", { name: /^delete edition$/i }));

    await within(modal).findByText(/including departed members/i);
    expect(within(modal).getByLabelText(/move tracking readers to/i)).toHaveTextContent(/Paperback|Hardcover|Edition/i);

    fireEvent.click(within(modal).getByRole("button", { name: /^delete edition$/i }));
    await waitFor(() => {
      expect(onEditionDeleted).toHaveBeenCalledWith("e1", "e2");
    });
  });
});

describe("SelectedBook edition lifecycle", () => {
  it("immediately reflects edited edition metadata and migrates view on delete", async () => {
    let bookState: Book = twoEditionBook;
    let progressState: Progress = {
      readers: [{ user_id: "u1", edition_id: "e1", done: 1, total: 2, percent: 50 }],
      mine: {
        user_id: "u1",
        edition_id: "e1",
        done: 1,
        total: 2,
        percent: 50,
        version: "1",
        checked_chapter_ids: ["c1"],
      },
    };
    let ed1State: Edition = ed1;

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const req = input as Request;
        const url = new URL(req.url);
        if (req.method === "GET" && url.pathname === "/api/v1/spaces/s1/books/b1") {
          return Response.json(bookState);
        }
        if (req.method === "GET" && url.pathname === "/api/v1/spaces/s1/books/b1/progress") {
          return Response.json(progressState);
        }
        if (req.method === "GET" && url.pathname === "/api/v1/spaces/s1/books/b1/editions/e1") {
          return Response.json(ed1State);
        }
        if (req.method === "GET" && url.pathname === "/api/v1/spaces/s1/books/b1/editions/e2") {
          return Response.json(ed2);
        }
        if (req.method === "GET" && url.pathname.endsWith("/pdf")) {
          return new Response(null, { status: 404 });
        }
        if (req.method === "GET" && url.pathname.endsWith("/reviews")) {
          return Response.json({ average_rating: null, rating_count: 0, mine: null, reviews: [] });
        }
        if (req.method === "PATCH" && url.pathname === "/api/v1/spaces/s1/books/b1/editions/e1") {
          ed1State = { ...ed1State, label: "Deluxe Paperback", version: "4" };
          bookState = {
            ...bookState,
            editions: [
              { ...ed1Summary, label: "Deluxe Paperback", version: "4" },
              ed2Summary,
            ],
          };
          return Response.json(ed1State);
        }
        if (req.method === "DELETE" && url.pathname === "/api/v1/spaces/s1/books/b1/editions/e1") {
          expect(url.searchParams.get("target_edition_id")).toBe("e2");
          bookState = { ...bookState, editions: [ed2Summary] };
          progressState = {
            readers: [{ user_id: "u1", edition_id: "e2", done: 0, total: 1, percent: 0 }],
            mine: {
              user_id: "u1",
              edition_id: "e2",
              done: 0,
              total: 1,
              percent: 0,
              version: "2",
              checked_chapter_ids: [],
            },
          };
          return new Response(null, { status: 204 });
        }
        throw new Error(`Unexpected ${req.method} ${url.pathname}`);
      }),
    );

    const onChanged = vi.fn();
    render(
      <SelectedBook
        bookId="b1"
        spaceId="s1"
        userId="u1"
        membersById={{ u1: editorMember }}
        canTrackProgress
        canAddBooks
        canEditBooks
        canDeleteBooks={false}
        onClose={() => {}}
        onChanged={onChanged}
      />,
    );

    await screen.findByRole("heading", { name: "Earthsea" });
    fireEvent.click(screen.getByText("Manage book"));
    fireEvent.click(screen.getByRole("button", { name: /^edit edition$/i }));
    const editModal = (await screen.findByRole("heading", { name: /^edit edition$/i })).closest("section")!;
    fireEvent.change(within(editModal).getByLabelText(/edition label/i), {
      target: { value: "Deluxe Paperback" },
    });
    fireEvent.click(within(editModal).getByRole("button", { name: /save changes/i }));

    await waitFor(() => {
      expect(screen.getByRole("combobox", { name: /edition/i })).toHaveTextContent("Deluxe Paperback");
    });
    expect(onChanged).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByText("Manage book"));
    fireEvent.click(screen.getByRole("button", { name: /^delete edition$/i }));
    const deleteModal = (await screen.findByRole("heading", { name: /delete edition\?/i })).closest("section")!;
    fireEvent.click(within(deleteModal).getByRole("button", { name: /^delete edition$/i }));

    await waitFor(() => {
      expect(screen.queryByRole("heading", { name: /delete edition\?/i })).not.toBeInTheDocument();
      expect(screen.getByText("Chapter One")).toBeInTheDocument();
    });
    expect(onChanged).toHaveBeenCalledTimes(2);
  });
});
