import "./setup-jest-dom";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearAccessToken, confirmSession, setAccessToken } from "../src/api/client";
import type { components } from "../src/api/generated/schema";
import { BookDetailDialog } from "../src/features/bookDetail";
import { AddBookDialog } from "../src/features/bookForm";
import { EditChaptersDialog } from "../src/features/chapters";
import { TrashPanel } from "../src/features/trash";

type Book = components["schemas"]["Book"];
type DeletedCard = components["schemas"]["DeletedCard"];
type Edition = components["schemas"]["Edition"];
type Member = components["schemas"]["Member"];

const validToken = `hdr.${btoa(JSON.stringify({ sub: "test-reader", exp: Math.floor(Date.now() / 1000) + 600 })).replace(/=+$/, "")}.sig`;

const ownerMember: Member = {
  profile: { id: "u1", display_name: "Ada Lovelace", avatar_url: null },
  is_owner: true,
  flags: {
    can_add_books: true,
    can_edit_books: true,
    can_delete_books: true,
    can_invite: true,
    can_track_progress: true,
  },
  version: "1",
  joined_at: "2026-12-01T00:00:00Z",
};

const baseBook: Book = {
  id: "b1",
  title: "Dune",
  author: "Frank Herbert",
  description: "Desert planet politics and ecology.",
  ol_work_id: "OL893415W",
  cover: null,
  version: "3",
  readers: [{ user_id: "u1", edition_id: "e1", done: 1, total: 2, percent: 50 }],
  editions: [
    {
      id: "e1",
      label: "Paperback",
      isbn13: "9780441172719",
      ol_edition_id: null,
      pages: 658,
      toc_source: "manual",
      version: "2",
      total: 2,
    },
  ],
};

const baseEdition: Edition = {
  ...baseBook.editions[0]!,
  chapters: [
    { id: "c1", title: "Book One: Dune", position: 0 },
    { id: "c2", title: "Book Two: Muad'Dib", position: 1 },
  ],
};

beforeEach(() => {
  confirmSession("test-reader", setAccessToken(validToken, "test-reader"));
});

afterEach(() => {
  cleanup();
  clearAccessToken();
  vi.unstubAllGlobals();
});

describe("AddBookDialog duplicate handling", () => {
  it.each(["ol_work_id", "isbn13"])("guides and stops repeat submissions for a %s conflict", async (matchedBy) => {
    const fetchMock = vi.fn(async () =>
        Response.json(
          {
            error: {
              code: "duplicate_book",
              message: "Duplicate",
              request_id: "req-dup",
              details: {
                matched_by: matchedBy,
                candidates: [{ book: baseBook, editions: baseBook.editions }],
                actions: ["track_existing", "add_edition"],
              },
            },
          },
          { status: 409 },
        ),
    );
    vi.stubGlobal("fetch", fetchMock);

    const onTrackExisting = vi.fn();
    render(
      <AddBookDialog
        open
        onClose={() => {}}
        spaceId="s1"
        canAddBooks
        canTrackProgress
        onTrackExisting={onTrackExisting}
      />,
    );

    fireEvent.change(screen.getByLabelText(/^title/i), { target: { value: "Dune" } });
    fireEvent.change(screen.getByLabelText(/^author/i), { target: { value: "Frank Herbert" } });
    fireEvent.click(screen.getByRole("button", { name: /^add book$/i }));

    expect(await screen.findByText(/already on this shelf/i)).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Duplicate or conflict notice" })).toHaveFocus();
    const addBook = screen.getByRole("button", { name: /^add book$/i });
    expect(addBook).toBeDisabled();
    fireEvent.submit(addBook.closest("form")!);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(Boolean(screen.queryByRole("button", { name: "Add another edition" }))).toBe(matchedBy === "ol_work_id");
    fireEvent.click(screen.getByRole("button", { name: /track my progress/i }));
    expect(onTrackExisting).toHaveBeenCalledWith("b1");
  });

  it("handles 409 possible_duplicate and retries with confirm_distinct + digest", async () => {
    let calls = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const req = input as Request;
      const body = await req.json();
      calls += 1;
      if (calls === 1) {
        return Response.json(
          {
            error: {
              code: "possible_duplicate",
              message: "Possible duplicate",
              request_id: "req-pd",
              details: {
                matched_by: "title_author",
                candidates: [{ book: baseBook, editions: baseBook.editions }],
                actions: ["track_existing", "confirm_distinct"],
                digest: "digest-xyz",
              },
            },
          },
          { status: 409 },
        );
      }
      expect(body.decision).toEqual({ confirm_distinct: true, digest: "digest-xyz" });
      return Response.json({ ...baseBook, id: "b2" }, { status: 201 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const onCreated = vi.fn();
    render(
      <AddBookDialog
        open
        onClose={() => {}}
        spaceId="s1"
        canTrackProgress
        onCreated={onCreated}
      />,
    );

    fireEvent.change(screen.getByLabelText(/^title/i), { target: { value: "Dune" } });
    fireEvent.change(screen.getByLabelText(/^author/i), { target: { value: "Frank Herbert" } });
    fireEvent.click(screen.getByRole("button", { name: /^add book$/i }));

    expect(await screen.findByText(/possible duplicate/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /add anyway as distinct book/i }));

    await waitFor(() => {
      expect(onCreated).toHaveBeenCalledWith(expect.objectContaining({ id: "b2" }));
    });
  });

  it("supports Paste TOC tab inside AddBookDialog using deterministic parseToc", async () => {
    render(<AddBookDialog open onClose={() => {}} spaceId="s1" />);

    fireEvent.click(screen.getByRole("tab", { name: "Paste TOC" }));
    fireEvent.change(
      screen.getByRole("textbox", { name: /paste table of contents/i }),
      {
        target: { value: "Chapter 2 … 17\n00:10:24 Introduction\nPage 4" },
      },
    );

    expect(screen.getByText(/2 chapters detected/i)).toBeInTheDocument();
    expect(screen.getByText(/1 line excluded/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /use parsed chapters/i }));
    expect(screen.getByLabelText("Chapter 1 title")).toHaveValue("Chapter 2");
    expect(screen.getByLabelText("Chapter 2 title")).toHaveValue("Introduction");
  });

  it("handles 409 deleted_match and retries with create_new_after_delete + digest", async () => {
    let calls = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const req = input as Request;
        const body = await req.json();
        calls += 1;
        if (calls === 1) {
          return Response.json(
            {
              error: {
                code: "deleted_match",
                message: "Deleted match",
                request_id: "req-dm",
                details: {
                  matched_by: "ol_work_id",
                  candidates: [{ book: baseBook, editions: baseBook.editions }],
                  actions: ["restore", "create_new_after_delete"],
                  digest: "dm-digest",
                },
              },
            },
            { status: 409 },
          );
        }
        expect(body.decision).toEqual({
          create_new_after_delete: true,
          digest: "dm-digest",
        });
        return Response.json({ ...baseBook, id: "b-new" }, { status: 201 });
      }),
    );

    const onCreated = vi.fn();
    render(
      <AddBookDialog
        open
        onClose={() => {}}
        spaceId="s1"
        onRestoreDeleted={vi.fn()}
        onCreated={onCreated}
      />,
    );

    fireEvent.change(screen.getByLabelText(/^title/i), { target: { value: "Dune" } });
    fireEvent.change(screen.getByLabelText(/^author/i), { target: { value: "Frank Herbert" } });
    fireEvent.click(screen.getByRole("button", { name: /^add book$/i }));

    expect(await screen.findByText(/matching book found in trash/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /restore deleted book/i })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /create as new book/i }));

    await waitFor(() => {
      expect(onCreated).toHaveBeenCalledWith(expect.objectContaining({ id: "b-new" }));
    });
  });

  it("handles 409 identity_conflict showing conflicting candidates", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json(
          {
            error: {
              code: "identity_conflict",
              message: "Work ID and ISBN match different books",
              request_id: "req-ic",
              details: {
                candidates: [
                  { book: baseBook, editions: baseBook.editions },
                  { book: { ...baseBook, id: "b-other", title: "Dune Messiah" }, editions: [] },
                ],
              },
            },
          },
          { status: 409 },
        ),
      ),
    );

    render(<AddBookDialog open onClose={() => {}} spaceId="s1" />);

    fireEvent.change(screen.getByLabelText(/^title/i), { target: { value: "Dune" } });
    fireEvent.change(screen.getByLabelText(/^author/i), { target: { value: "Frank Herbert" } });
    fireEvent.click(screen.getByRole("button", { name: /^add book$/i }));

    expect(await screen.findByText(/conflicting book identifiers/i)).toBeInTheDocument();
    expect(screen.getByText("Dune Messiah")).toBeInTheDocument();
  });

  it("supports Open Library prefill tab with top-level vs all subheadings toggle", async () => {
    render(
      <AddBookDialog
        open
        onClose={() => {}}
        spaceId="s1"
        renderSearchStep={({ onSelectPrefill }) => (
          <button
            type="button"
            onClick={() =>
              onSelectPrefill({
                provider: "ol",
                provider_id: "OL1W",
                title: "Clean Code",
                author: "Robert Martin",
                ol_work_id: "OL1W",
                isbn13: null,
                cover_ref: null,
                pages: 464,
                description: null,
                editions: [],
                warnings: [],
                ol_toc_entries: [
                  { title: "Clean Code", level: 0 },
                  { title: "There Will Be Code", level: 1 },
                  { title: "Meaningful Names", level: 0 },
                ],
              })
            }
          >
            Pick Clean Code
          </button>
        )}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Pick Clean Code" }));
    fireEvent.click(screen.getByRole("tab", { name: "Open Library" }));

    expect(screen.getByText(/2 entries shown/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /show all subheadings/i }));
    expect(screen.getByText(/3 entries shown/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /use open library chapters/i }));
    expect(screen.getByLabelText("Chapter 1 title")).toHaveValue("Clean Code");
    expect(screen.getByLabelText("Chapter 2 title")).toHaveValue("There Will Be Code");
    expect(screen.getByLabelText("Chapter 3 title")).toHaveValue("Meaningful Names");
  });

  it("fetches suggested chapters on demand from /chapters/suggest", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const req = input as Request;
        const url = new URL(req.url);
        if (url.pathname === "/api/v1/spaces/s1/chapters/suggest") {
          expect(url.searchParams.get("title")).toBe("Designing Data-Intensive Applications");
          expect(url.searchParams.get("author")).toBe("Martin Kleppmann");
          return Response.json({
            source: "catalog",
            chapters: [
              { title: "1. Reliable, Scalable, and Maintainable Applications" },
              { title: "2. Data Models and Query Languages" },
            ],
          });
        }
        return new Response("Not found", { status: 404 });
      }),
    );

    render(<AddBookDialog open onClose={() => {}} spaceId="s1" />);
    fireEvent.change(screen.getByLabelText(/^title/i), {
      target: { value: "Designing Data-Intensive Applications" },
    });
    fireEvent.change(screen.getByLabelText(/^author/i), {
      target: { value: "Martin Kleppmann" },
    });

    fireEvent.click(screen.getByRole("button", { name: /fetch chapters/i }));

    await waitFor(() => {
      expect(screen.getByLabelText("Chapter 1 title")).toHaveValue(
        "1. Reliable, Scalable, and Maintainable Applications",
      );
      expect(screen.getByLabelText("Chapter 2 title")).toHaveValue(
        "2. Data Models and Query Languages",
      );
    });
  });
});

describe("EditChaptersDialog", () => {
  it("preserves chapter UUIDs and handles 409 confirmation_required on checked chapter removal", async () => {
    let calls = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const req = input as Request;
      const body = await req.json();
      calls += 1;
      if (calls === 1) {
        expect(body.chapters).toEqual([{ id: "c1", title: "Book One: Dune" }]);
        return Response.json(
          {
            error: {
              code: "confirmation_required",
              message: "Confirm removal",
              request_id: "req-rm",
              details: { affected_count: 3, digest: "rm-digest-1" },
            },
          },
          { status: 409 },
        );
      }
      expect(body.confirm_removal).toBe("rm-digest-1");
      return Response.json({
        ...baseEdition,
        version: "3",
        total: 1,
        chapters: [{ id: "c1", title: "Book One: Dune", position: 0 }],
      });
    });
    vi.stubGlobal("fetch", fetchMock);

    const onSaved = vi.fn();
    render(
      <EditChaptersDialog
        open
        onClose={() => {}}
        spaceId="s1"
        bookId="b1"
        edition={baseEdition}
        onSaved={onSaved}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Remove chapter 2" }));
    fireEvent.click(screen.getByRole("button", { name: /save chapters/i }));

    expect(await screen.findByText(/affects/i)).toHaveTextContent(/3 checks/i);
    fireEvent.click(screen.getByRole("button", { name: /confirm and save/i }));

    await waitFor(() => {
      expect(onSaved).toHaveBeenCalledTimes(1);
    });
  });
});

describe("BookDetailDialog delete confirmation", () => {
  it("shows confirmation modal with affected friend count on 409 confirmation_required", async () => {
    let calls = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const req = input as Request;
      const body = await req.json();
      calls += 1;
      if (calls === 1) {
        expect(body).toEqual({ version: "3" });
        return Response.json(
          {
            error: {
              code: "confirmation_required",
              message: "Confirm delete",
              request_id: "req-del",
              details: { affected_count: 2, digest: "del-digest-9" },
            },
          },
          { status: 409 },
        );
      }
      expect(body).toEqual({ version: "3", confirmation: "del-digest-9" });
      return new Response(null, { status: 204 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const onDeleted = vi.fn();
    render(
      <BookDetailDialog
        open
        onClose={() => {}}
        spaceId="s1"
        book={baseBook}
        progress={{ readers: baseBook.readers, mine: null }}
        edition={baseEdition}
        membersById={{ u1: ownerMember }}
        currentUserId="u1"
        canTrackProgress
        canDeleteBooks
        onDeleted={onDeleted}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /delete book/i }));
    const confirmHeading = await screen.findByRole("heading", { name: /move book to trash\?/i });
    const confirmDialog = confirmHeading.closest("section")!;
    expect(calls).toBe(0);
    fireEvent.click(within(confirmDialog).getByRole("button", { name: /move to trash/i }));
    await within(confirmDialog).findByText(/readers have tracking history/i);

    fireEvent.click(within(confirmDialog).getByRole("button", { name: /move to trash/i }));
    await waitFor(() => {
      expect(onDeleted).toHaveBeenCalledWith("b1");
    });
  });
});

describe("TrashPanel", () => {
  it("lists deleted books, handles 409 restore_conflict, and restores after possible_duplicate confirmation", async () => {
    const deleted: DeletedCard = {
      id: "b-del",
      title: "Foundation",
      author: "Isaac Asimov",
      cover: null,
      version: "4",
      readers: [],
      deleted_at: "2026-12-22T12:00:00Z",
      deleted_by: "u1",
    };

    let restoreAttempts = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const req = input as Request;
        const path = new URL(req.url).pathname;
        if (req.method === "GET" && path === "/api/v1/spaces/s1/trash") {
          return Response.json({ items: [deleted], next_cursor: null });
        }
        if (req.method === "POST" && path === "/api/v1/spaces/s1/books/b-del/restore") {
          const body = await req.json();
          restoreAttempts += 1;
          if (restoreAttempts === 1) {
            return Response.json(
              {
                error: {
                  code: "possible_duplicate",
                  message: "Possible duplicate",
                  request_id: "req-rpd",
                  details: {
                    matched_by: "title_author",
                    candidates: [{ book: { ...baseBook, title: "Foundation" }, editions: [] }],
                    actions: ["track_existing", "confirm_distinct"],
                    digest: "res-digest",
                  },
                },
              },
              { status: 409 },
            );
          }
          expect(body.decision).toEqual({ confirm_distinct: true, digest: "res-digest" });
          return Response.json({ ...baseBook, id: "b-del", title: "Foundation" });
        }
        throw new Error(`Unexpected ${req.method} ${path}`);
      }),
    );

    const onRestored = vi.fn();
    render(<TrashPanel spaceId="s1" canDeleteBooks onRestored={onRestored} />);

    expect(await screen.findByRole("button", { name: /restore foundation/i })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /restore foundation/i }));

    expect(await screen.findByText(/possible duplicate on the shelf/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /restore as distinct book/i }));

    await waitFor(() => {
      expect(onRestored).toHaveBeenCalledWith(expect.objectContaining({ id: "b-del" }));
    });
  });

  it("displays 409 restore_conflict when an active book uses the same identifier", async () => {
    const deleted: DeletedCard = {
      id: "b-del-2",
      title: "Hyperion",
      author: "Dan Simmons",
      cover: null,
      version: "2",
      readers: [],
      deleted_at: "2026-12-22T12:00:00Z",
      deleted_by: "u1",
    };

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const req = input as Request;
        const path = new URL(req.url).pathname;
        if (req.method === "GET" && path === "/api/v1/spaces/s1/trash") {
          return Response.json({ items: [deleted], next_cursor: null });
        }
        return Response.json(
          {
            error: {
              code: "restore_conflict",
              message: "Conflict",
              request_id: "req-rc",
              details: {
                matched_by: "isbn13",
                candidates: [{ book: { ...baseBook, id: "b-live", title: "Hyperion" }, editions: [] }],
                actions: ["track_existing", "add_edition"],
              },
            },
          },
          { status: 409 },
        );
      }),
    );

    const onSelectExisting = vi.fn();
    render(<TrashPanel spaceId="s1" canDeleteBooks onSelectExisting={onSelectExisting} />);

    fireEvent.click(await screen.findByRole("button", { name: /restore hyperion/i }));
    expect(await screen.findByText(/conflicts with an active book/i)).toBeInTheDocument();
    expect(screen.getByText(/same ISBN-13/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /open active book/i }));
    expect(onSelectExisting).toHaveBeenCalledWith("b-live");
  });
});

describe("AddBookDialog ISBN handling", () => {
  it("submits Open Library prefilled ISBN (falling back to work/secondary edition) and allows optional ISBN in manual mode", async () => {
    const submittedBodies: Array<Record<string, unknown>> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const req = input as Request;
        submittedBodies.push((await req.json()) as Record<string, unknown>);
        return Response.json(baseBook, { status: 201 });
      }),
    );

    const onCreated = vi.fn();
    render(
      <AddBookDialog
        open
        onClose={() => {}}
        spaceId="s1"
        canAddBooks
        onCreated={onCreated}
        renderSearchStep={({ onSelectPrefill, onSwitchToManual }) => (
          <div>
            <button
              type="button"
              onClick={() =>
                onSelectPrefill({
                  provider: "ol",
                  provider_id: "OL893415W",
                  title: "Dune",
                  author: "Frank Herbert",
                  ol_work_id: "OL893415W",
                  isbn13: "9780441172719",
                  cover_ref: null,
                  pages: 658,
                  description: null,
                  editions: [
                    {
                      label: "Cover Edition",
                      isbn13: null,
                      ol_edition_id: "OL2M",
                      pages: 658,
                      toc_source: "manual",
                      chapters: [],
                    },
                  ],
                  warnings: [],
                })
              }
            >
              Pick OL Hit
            </button>
            <button type="button" onClick={onSwitchToManual}>
              Manual Mode
            </button>
          </div>
        )}
      />,
    );

    // 1. Open Library prefill carries isbn13 into the visible ISBN input and submits it.
    fireEvent.click(screen.getByRole("button", { name: "Pick OL Hit" }));
    expect(screen.getByLabelText(/isbn-10 or isbn-13/i)).toHaveValue("9780441172719");
    fireEvent.click(screen.getByRole("button", { name: /^add book$/i }));

    await waitFor(() => expect(submittedBodies).toHaveLength(1));
    expect((submittedBodies[0]?.edition as { isbn13: string | null }).isbn13).toBe("9780441172719");

    // 2. Going back and switching to manual mode clears stale prefill and keeps ISBN optional.
    fireEvent.click(screen.getByRole("button", { name: /back/i }));
    fireEvent.click(screen.getByRole("button", { name: "Manual Mode" }));
    expect(screen.getByLabelText(/isbn-10 or isbn-13/i)).toHaveValue("");

    fireEvent.change(screen.getByLabelText(/^title/i), { target: { value: "Homemade Notes" } });
    fireEvent.change(screen.getByLabelText(/^author/i), { target: { value: "Ada Lovelace" } });
    fireEvent.click(screen.getByRole("button", { name: /^add book$/i }));

    await waitFor(() => expect(submittedBodies).toHaveLength(2));
    expect((submittedBodies[1]?.edition as { isbn13: string | null }).isbn13).toBeNull();
    expect(submittedBodies[1]?.ol_work_id).toBeNull();
  });
});
