import { pdfUploadManager } from "../src/features/pdfs/uploadManager";
import "./setup-jest-dom";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearAccessToken, confirmSession, setAccessToken } from "../src/api/client";
import type { components } from "../src/api/generated/schema";
import { BookDetailDialog } from "../src/features/bookDetail";
import { AddBookDialog, EditBookDialog } from "../src/features/bookForm";
import {
  ChapterEditor,
  EditChaptersDialog,
  MAX_CHAPTERS,
  createChapterRow,
} from "../src/features/chapters";
import { buildReplacedChapterRows } from "../src/features/chapters/ChapterEditor";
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

it("queues the selected PDF for the new edition only after confirmation and creation", async () => {
  vi.doMock("../src/features/pdfs/pdfRuntime", () => ({
    pdfjsLib: { getDocument: () => ({ promise: Promise.resolve({ numPages: 23 }), destroy: async () => {} }) },
  }));
  const upload = vi.spyOn(pdfUploadManager, "startUpload").mockResolvedValue(null);
  try {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json(baseBook, { status: 201 })));
    render(<AddBookDialog open currentUserId="test-reader" spaceId="s1" onClose={() => {}} />);
    const file = new File(["%PDF-"], "notes.pdf", { type: "application/pdf" });
    Object.defineProperty(file, "slice", {value: () => ({text: async () => "%PDF-"})});
    Object.defineProperty(file, "arrayBuffer", { value: async () => new ArrayBuffer(5) });
    fireEvent.change(screen.getByLabelText(/^title/i), { target: { value: "Dune" } });
    fireEvent.change(screen.getByLabelText(/^author/i), { target: { value: "Frank Herbert" } });
    fireEvent.change(screen.getByLabelText("Attach PDF or EPUB"), {target:{files:[file]}});
    const add = screen.getByRole("button", { name: /^add book$/i });
    expect(add).toBeDisabled();
    fireEvent.click(screen.getByLabelText(/legal right/i));
    expect(upload).not.toHaveBeenCalled();
    fireEvent.click(add);
    await waitFor(() => expect(upload).toHaveBeenCalledWith(expect.objectContaining({
      bookId: "b1", editionId: "e1", pageCount: 23, legalAttestation: true, file,
    })));
  } finally {
    upload.mockRestore();
    vi.doUnmock("../src/features/pdfs/pdfRuntime");
  }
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
    if (matchedBy === "isbn13") {
      fireEvent.change(screen.getByLabelText(/isbn-10 or isbn-13/i), {
        target: { value: "9780441172719" },
      });
    }
    fireEvent.click(screen.getByRole("button", { name: /^add book$/i }));

    expect(await screen.findByText(/already on this shelf/i)).toBeInTheDocument();
    if (matchedBy === "isbn13") {
      expect(screen.getByText(/9780441172719/)).toBeInTheDocument();
      expect(screen.getByText(/change the identifier/i)).toBeInTheDocument();
    }
    await waitFor(() => {
      expect(screen.getByRole("region", { name: "Duplicate or conflict notice" })).toHaveFocus();
    });
    const addBook = screen.getByRole("button", { name: /^add book$/i });
    expect(addBook).toBeDisabled();
    expect(addBook).toHaveAttribute("aria-describedby");
    expect(screen.getByText(/resolve the duplicate notice above/i)).toBeInTheDocument();
    fireEvent.submit(addBook.closest("form")!);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(Boolean(screen.queryByRole("button", { name: "Add another edition" }))).toBe(matchedBy === "ol_work_id");
    fireEvent.click(screen.getByRole("button", { name: /track my progress/i }));
    expect(onTrackExisting).toHaveBeenCalledWith("b1");
  });

  it("respects server actions filtering and explains duplicate edition 409 errors", async () => {
    let calls = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        calls += 1;
        if (calls === 1) {
          return Response.json(
            {
              error: {
                code: "duplicate_book",
                message: "Duplicate",
                request_id: "req-dup-actions",
                details: {
                  matched_by: "ol_work_id",
                  candidates: [{ book: baseBook, editions: baseBook.editions }],
                  actions: ["add_edition"],
                },
              },
            },
            { status: 409 },
          );
        }
        return Response.json(
          {
            error: {
              code: "duplicate_book",
              message: "This book is already on the shelf.",
              request_id: "req-ed-dup",
              details: {
                matched_by: "isbn13",
                candidates: [{ book: baseBook, editions: baseBook.editions }],
                actions: ["track_existing"],
              },
            },
          },
          { status: 409 },
        );
      }),
    );

    render(
      <AddBookDialog
        open
        onClose={() => {}}
        spaceId="s1"
        canAddBooks
        canTrackProgress
        onTrackExisting={vi.fn()}
      />,
    );

    fireEvent.change(screen.getByLabelText(/^title/i), { target: { value: "Dune" } });
    fireEvent.change(screen.getByLabelText(/^author/i), { target: { value: "Frank Herbert" } });
    fireEvent.click(screen.getByRole("button", { name: /^add book$/i }));

    expect(await screen.findByText(/already on this shelf/i)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /track my progress/i })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Add another edition" }));
    expect(
      await screen.findByText(/another book or edition on this shelf already uses that isbn-13/i),
    ).toBeInTheDocument();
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

    fireEvent.click(screen.getByRole("button", { name: /move to trash/i }));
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
    fireEvent.click(screen.getByRole("button", { name: /back to search/i }));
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

describe("Issue #25 AddBookDialog & EditBookDialog regressions", () => {
  it.each([
    ["title", () => screen.getByLabelText(/^title/i), "Dune Messiah"],
    ["author", () => screen.getByLabelText(/^author/i), "Brian Herbert"],
    ["isbn", () => screen.getByLabelText(/isbn-10 or isbn-13/i), "9780441172719"],
    ["ol_work_id", () => screen.getByLabelText(/open library work id/i), "OL99999W"],
    ["ol_edition_id", () => screen.getByLabelText(/open library edition id/i), "OL88888M"],
  ])("clears conflict and re-enables Submit when editing %s", async (_field, getInput, nextValue) => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json(
          {
            error: {
              code: "duplicate_book",
              message: "Duplicate",
              request_id: "req-dup-clear",
              details: {
                matched_by: "ol_work_id",
                candidates: [{ book: baseBook, editions: baseBook.editions }],
                actions: ["track_existing", "add_edition"],
              },
            },
          },
          { status: 409 },
        ),
      ),
    );

    render(<AddBookDialog open onClose={() => {}} spaceId="s1" canAddBooks />);
    fireEvent.change(screen.getByLabelText(/^title/i), { target: { value: "Dune" } });
    fireEvent.change(screen.getByLabelText(/^author/i), { target: { value: "Frank Herbert" } });
    fireEvent.click(screen.getByRole("button", { name: /^add book$/i }));

    expect(await screen.findByText(/already on this shelf/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^add book$/i })).toBeDisabled();

    fireEvent.change(getInput(), { target: { value: nextValue } });
    expect(screen.queryByText(/already on this shelf/i)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^add book$/i })).toBeEnabled();
  });

  it("focuses #book-search-input cleanly when opening in search mode", async () => {
    render(
      <AddBookDialog
        open
        onClose={() => {}}
        spaceId="s1"
        initialMode="search"
        renderSearchStep={() => (
          <input id="book-search-input" aria-label="Search books" type="text" />
        )}
      />,
    );

    await waitFor(() => {
      expect(screen.getByLabelText("Search books")).toHaveFocus();
    });
  });

  it("rejects submitting more than MAX_CHAPTERS in AddBookDialog", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    render(<AddBookDialog open onClose={() => {}} spaceId="s1" />);
    fireEvent.change(screen.getByLabelText(/^title/i), { target: { value: "Huge Book" } });
    fireEvent.change(screen.getByLabelText(/^author/i), { target: { value: "Author" } });

    // Paste 1005 chapters -> ChapterEditor truncates to 1000 and warns.
    const lines = Array.from({ length: MAX_CHAPTERS + 5 }, (_, i) => `Chapter ${i + 1}`).join("\n");
    fireEvent.click(screen.getByRole("tab", { name: "Paste TOC" }));
    fireEvent.change(screen.getByRole("textbox", { name: /paste table of contents/i }), {
      target: { value: lines },
    });
    fireEvent.click(screen.getByRole("button", { name: /use parsed chapters/i }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/first 1,000 chapters were kept/i);
    expect(screen.getByText(/1000 chapters will be saved/i)).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("clears possibleDuplicate in EditBookDialog when title, author, or ol_work_id changes", async () => {
    const fetchMock = vi.fn(async () =>
      Response.json(
        {
          error: {
            code: "possible_duplicate",
            message: "Possible duplicate",
            request_id: "req-edit-pd",
            details: {
              matched_by: "title_author",
              candidates: [{ book: { ...baseBook, id: "b2" }, editions: [] }],
              actions: ["track_existing", "confirm_distinct"],
              digest: "stale-digest",
            },
          },
        },
        { status: 409 },
      ),
    );
    vi.stubGlobal("fetch", fetchMock);

    render(
      <EditBookDialog
        open
        onClose={() => {}}
        spaceId="s1"
        book={baseBook}
        onSaved={vi.fn()}
      />,
    );

    const triggerConflictAndEdit = async (input: HTMLElement, nextValue: string) => {
      fireEvent.change(input, { target: { value: nextValue } });
      fireEvent.click(screen.getByRole("button", { name: /save changes/i }));
      expect(await screen.findByRole("alert", { name: /possible duplicate/i })).toBeInTheDocument();
      fireEvent.change(input, { target: { value: `${nextValue} x` } });
      expect(screen.queryByRole("alert", { name: /possible duplicate/i })).not.toBeInTheDocument();
    };

    await triggerConflictAndEdit(screen.getByLabelText(/^title/i), "Dune Revised");
    await triggerConflictAndEdit(screen.getByLabelText(/^author/i), "F. Herbert");
    await triggerConflictAndEdit(screen.getByLabelText(/open library work id/i), "OL12345W");
  });

  it("preserves unsaved edits in EditBookDialog on same-id re-render and resets when book.id changes", () => {
    const { rerender } = render(
      <EditBookDialog
        open
        onClose={() => {}}
        spaceId="s1"
        book={baseBook}
        onSaved={vi.fn()}
      />,
    );

    fireEvent.change(screen.getByLabelText(/^title/i), { target: { value: "Dune Unsaved" } });

    // Re-render with fresh object reference, same id and version.
    rerender(
      <EditBookDialog
        open
        onClose={() => {}}
        spaceId="s1"
        book={{ ...baseBook }}
        onSaved={vi.fn()}
      />,
    );
    expect(screen.getByLabelText(/^title/i)).toHaveValue("Dune Unsaved");

    // Re-render with a different book id -> resets form.
    rerender(
      <EditBookDialog
        open
        onClose={() => {}}
        spaceId="s1"
        book={{ ...baseBook, id: "b2", title: "Dune Messiah" }}
        onSaved={vi.fn()}
      />,
    );
    expect(screen.getByLabelText(/^title/i)).toHaveValue("Dune Messiah");
  });

  it("handles 409 deleted_match in EditBookDialog and retries with create_new_after_delete", async () => {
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
                request_id: "req-edit-dm",
                details: {
                  matched_by: "ol_work_id",
                  candidates: [{ book: { ...baseBook, id: "b-trash", title: "Trashed Dune" }, editions: [] }],
                  actions: ["restore", "create_new_after_delete"],
                  digest: "edit-dm-digest",
                },
              },
            },
            { status: 409 },
          );
        }
        expect(body.decision).toEqual({
          create_new_after_delete: true,
          digest: "edit-dm-digest",
        });
        return Response.json({ ...baseBook, ol_work_id: "OL777W", version: "4" });
      }),
    );

    const onSaved = vi.fn();
    render(
      <EditBookDialog
        open
        onClose={() => {}}
        spaceId="s1"
        book={baseBook}
        onSaved={onSaved}
      />,
    );

    fireEvent.change(screen.getByLabelText(/open library work id/i), {
      target: { value: "OL777W" },
    });
    fireEvent.click(screen.getByRole("button", { name: /save changes/i }));

    expect(await screen.findByRole("alert", { name: /matching book found in trash/i })).toBeInTheDocument();
    expect(screen.getByText(/Trashed Dune/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /save changes anyway/i }));
    await waitFor(() => {
      expect(onSaved).toHaveBeenCalledWith(expect.objectContaining({ ol_work_id: "OL777W" }));
    });
  });
});

describe("Issue #26 & #29 ChapterEditor regressions", () => {
  it("preserves matching server IDs in order, consumes each once, and caps at MAX_CHAPTERS", () => {
    const existing = [
      createChapterRow("Prologue", "id-pro"),
      createChapterRow("Interlude", "id-int-1"),
      createChapterRow("Interlude", "id-int-2"),
      createChapterRow("Epilogue", "id-epi"),
    ];

    const replaced = buildReplacedChapterRows(existing, [
      "  prologue  ",
      "INTERLUDE",
      "New Chapter",
      "interlude",
      "interlude",
    ]);

    expect(replaced.rows.map((r) => ({ id: r.id, title: r.title }))).toEqual([
      { id: "id-pro", title: "prologue" },
      { id: "id-int-1", title: "INTERLUDE" },
      { id: undefined, title: "New Chapter" },
      { id: "id-int-2", title: "interlude" },
      { id: undefined, title: "interlude" },
    ]);
    expect(replaced.preservedCount).toBe(3);
    expect(replaced.removedIdCount).toBe(1);
    expect(replaced.truncatedCount).toBe(0);

    const overflow = buildReplacedChapterRows(
      [],
      Array.from({ length: MAX_CHAPTERS + 12 }, (_, i) => `Ch ${i + 1}`),
    );
    expect(overflow.rows).toHaveLength(MAX_CHAPTERS);
    expect(overflow.truncatedCount).toBe(12);
  });

  it("preserves matching IDs and requires inline confirmation before replacing tracked chapters", async () => {
    const submittedBodies: Array<Record<string, unknown>> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const req = input as Request;
        submittedBodies.push((await req.json()) as Record<string, unknown>);
        return Response.json({ ...baseEdition, version: "3" });
      }),
    );

    render(
      <EditChaptersDialog
        open
        onClose={() => {}}
        spaceId="s1"
        bookId="b1"
        edition={baseEdition}
        onSaved={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole("tab", { name: "Paste TOC" }));
    fireEvent.change(screen.getByRole("textbox", { name: /paste table of contents/i }), {
      target: { value: "  book one:   dune \nBrand New Chapter" },
    });
    fireEvent.click(screen.getByRole("button", { name: /use parsed chapters/i }));

    const confirmBox = await screen.findByRole("alert", { name: /confirm replacing chapters/i });
    expect(confirmBox).toHaveTextContent(/remove 1 existing tracked chapter/i);
    expect(confirmBox).toHaveTextContent(/1 matching chapter will keep its saved ID/i);

    fireEvent.click(within(confirmBox).getByRole("button", { name: /replace chapters/i }));
    fireEvent.click(screen.getByRole("button", { name: /save chapters/i }));

    await waitFor(() => expect(submittedBodies).toHaveLength(1));
    expect(submittedBodies[0]?.chapters).toEqual([
      { id: "c1", title: "book one: dune" },
      { title: "Brand New Chapter" },
    ]);
  });

  it("shows honest catalog note and sends valid toc_source when /chapters/suggest returns source=catalog", async () => {
    let savedBody: Record<string, unknown> | null = null;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const req = input as Request;
        const url = new URL(req.url);
        if (url.pathname === "/api/v1/spaces/s1/chapters/suggest") {
          return Response.json({
            source: "catalog",
            chapters: [
              { title: "Book One: Dune" },
              { title: "Book Two: Muad'Dib" },
              { title: "Book Three: The Prophet" },
            ],
          });
        }
        savedBody = (await req.json()) as Record<string, unknown>;
        return Response.json({ ...baseEdition, version: "3" });
      }),
    );

    render(
      <EditChaptersDialog
        open
        onClose={() => {}}
        spaceId="s1"
        bookId="b1"
        edition={baseEdition}
        bookTitle="Dune"
        onSaved={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /fetch chapters/i }));
    expect(
      await screen.findByText(/Suggested from audiobook catalog — review before saving/i),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /save chapters/i }));
    await waitFor(() => expect(savedBody).not.toBeNull());
    expect(savedBody?.["toc_source"]).toBe("manual");
    expect(savedBody?.["chapters"]).toEqual([
      { id: "c1", title: "Book One: Dune" },
      { id: "c2", title: "Book Two: Muad'Dib" },
      { title: "Book Three: The Prophet" },
    ]);
  });

  it("falls back to manual tab when olEntries becomes empty", async () => {
    const { rerender } = render(
      <ChapterEditor
        rows={[createChapterRow("Chapter 1")]}
        tocSource="manual"
        olEntries={[{ title: "OL Chapter 1", level: 0 }]}
        onChange={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole("tab", { name: "Open Library" }));
    expect(screen.getByRole("tabpanel", { name: /open library toc preview/i })).toBeInTheDocument();

    rerender(
      <ChapterEditor
        rows={[createChapterRow("Chapter 1")]}
        tocSource="manual"
        olEntries={[]}
        onChange={vi.fn()}
      />,
    );

    expect(screen.getByRole("tabpanel", { name: /manual chapter list/i })).toBeInTheDocument();
  });

  it("preserves dirty chapter rows on polling re-render and resets on edition.id change", () => {
    const { rerender } = render(
      <EditChaptersDialog
        open
        onClose={() => {}}
        spaceId="s1"
        bookId="b1"
        edition={baseEdition}
        onSaved={vi.fn()}
      />,
    );

    fireEvent.change(screen.getByLabelText("Chapter 1 title"), {
      target: { value: "Dirty Chapter One" },
    });

    // Polling re-render with identical edition.id.
    rerender(
      <EditChaptersDialog
        open
        onClose={() => {}}
        spaceId="s1"
        bookId="b1"
        edition={{ ...baseEdition, version: "9" }}
        onSaved={vi.fn()}
      />,
    );
    expect(screen.getByLabelText("Chapter 1 title")).toHaveValue("Dirty Chapter One");

    // Different edition.id -> resets rows.
    rerender(
      <EditChaptersDialog
        open
        onClose={() => {}}
        spaceId="s1"
        bookId="b1"
        edition={{
          ...baseEdition,
          id: "e2",
          label: "Hardcover",
          chapters: [{ id: "c9", title: "Hardcover Ch 1", position: 0 }],
        }}
        onSaved={vi.fn()}
      />,
    );
    expect(screen.getByLabelText("Chapter 1 title")).toHaveValue("Hardcover Ch 1");
  });

  it("uses accessible light-surface warning icon color without dark:text-[#deb77c]", async () => {
    const { container } = render(
      <ChapterEditor
        rows={[]}
        tocSource="manual"
        onChange={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole("tab", { name: "Paste TOC" }));
    fireEvent.change(screen.getByRole("textbox", { name: /paste table of contents/i }), {
      target: { value: "Chapter 1\nChapter 1" },
    });

    expect(await screen.findByText(/repeated title/i)).toBeInTheDocument();
    expect(container.querySelector(".dark\\:text-\\[\\#deb77c\\]")).toBeNull();
    const warningIcon = container.querySelector("svg.text-warning-text");
    expect(warningIcon).not.toBeNull();
  });

  it("blocks saving more than MAX_CHAPTERS in EditChaptersDialog", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const hugeEdition: Edition = {
      ...baseEdition,
      chapters: Array.from({ length: MAX_CHAPTERS + 1 }, (_, i) => ({
        id: `c-${i}`,
        title: `Chapter ${i + 1}`,
        position: i,
      })),
    };

    render(
      <EditChaptersDialog
        open
        onClose={() => {}}
        spaceId="s1"
        bookId="b1"
        edition={hugeEdition}
        onSaved={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /save chapters/i }));
    expect(await screen.findByText(/at most 1,000 chapters/i)).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  }, 60_000);
});
