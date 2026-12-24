import "./setup-jest-dom";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { confirmSession, setAccessToken } from "../src/api/client";
import type { components } from "../src/api/generated/schema";
import { BookDetailDialog } from "../src/features/bookDetail";
import { SelectedBook } from "../src/features/bookDetail/SelectedBook";
import { EditChaptersDialog } from "../src/features/chapters";

type Book = components["schemas"]["Book"];
type Edition = components["schemas"]["Edition"];
type Member = components["schemas"]["Member"];
type Progress = components["schemas"]["Progress"];

function makeToken(sub = "u1") {
  return `header.${btoa(JSON.stringify({ sub, exp: Date.now() / 1000 + 600 })).replace(/=+$/, "")}.signature`;
}

function makeMember(id: string, displayName: string): Member {
  return {
    profile: { id, display_name: displayName, avatar_url: null },
    is_owner: id === "u1",
    flags: {
      can_add_books: id === "u1",
      can_edit_books: id === "u1",
      can_delete_books: id === "u1",
      can_invite: id === "u1",
      can_track_progress: true,
    },
    version: "1",
    joined_at: "2026-12-01T00:00:00Z",
  };
}

const membersById: Record<string, Member> = {
  u1: makeMember("u1", "Maya Lin"),
  u2: makeMember("u2", "Omar Farouk"),
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("Issue #36 page tracking for 0-chapter editions", () => {
  const zeroBook: Book = {
    id: "b1",
    title: "The Hobbit",
    author: "J. R. R. Tolkien",
    description: null,
    ol_work_id: null,
    cover: null,
    version: "1",
    readers: [],
    editions: [
      {
        id: "e1",
        label: "Paperback",
        isbn13: null,
        ol_edition_id: null,
        pages: 250,
        toc_source: "manual",
        version: "1",
        total: 0,
      },
    ],
  };
  const zeroEdition: Edition = { ...zeroBook.editions[0]!, chapters: [] };

  it("renders PageBookmark, percent progress, and Mark finished on 0-chapter editions with pages > 0", async () => {
    const onSetPageBookmark = vi.fn().mockResolvedValue(true);
    const onSetPosition = vi.fn().mockResolvedValue(true);
    const progress: Progress = {
      readers: [
        { user_id: "u1", edition_id: "e1", status: "reading", done: 0, total: 0, percent: 20, current_page: 50 },
        { user_id: "u2", edition_id: "e1", status: "reading", done: 0, total: 0, percent: 60, current_page: 150 },
      ],
      mine: {
        user_id: "u1",
        edition_id: "e1",
        status: "reading",
        done: 0,
        total: 0,
        percent: 20,
        current_page: 50,
        version: "1",
        checked_chapter_ids: [],
      },
    };

    render(
      <BookDetailDialog
        open
        onClose={vi.fn()}
        book={zeroBook}
        progress={progress}
        edition={zeroEdition}
        membersById={membersById}
        currentUserId="u1"
        canTrackProgress
        onSetPageBookmark={onSetPageBookmark}
        onSetPosition={onSetPosition}
      />,
    );

    const circle = screen.getByRole("list", { name: "Reading circle members" });
    expect(within(circle).getByText("Page 50 of 250")).toBeInTheDocument();
    expect(within(circle).getByText("20%")).toBeInTheDocument();
    expect(within(circle).getByText("Page 150 of 250")).toBeInTheDocument();
    expect(within(circle).getByText("60%")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Edit page bookmark, page 50" }));
    const input = screen.getByRole("textbox", { name: "Current page" });
    fireEvent.change(input, { target: { value: "100" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(onSetPageBookmark).toHaveBeenCalledWith(null, 100));

    fireEvent.click(screen.getByRole("button", { name: "Mark finished" }));
    await waitFor(() => expect(onSetPosition).toHaveBeenCalledWith("finished", null));
  });

  it("wires SelectedBook page save on 0-chapter edition with chapter_id=null", async () => {
    confirmSession("u1", setAccessToken(makeToken("u1"), "u1"));
    const onChanged = vi.fn();
    let mineState: Progress["mine"] = {
      user_id: "u1",
      edition_id: "e1",
      status: "want_to_read",
      done: 0,
      total: 0,
      percent: null,
      version: "1",
      checked_chapter_ids: [],
    };

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = input instanceof Request ? input : new Request(input, init);
      const url = new URL(request.url);
      if (url.pathname === "/api/v1/spaces/s1/books/b1") return Response.json(zeroBook);
      if (url.pathname === "/api/v1/spaces/s1/books/b1/editions/e1") return Response.json(zeroEdition);
      if (url.pathname === "/api/v1/spaces/s1/books/b1/progress") {
        return Response.json({
          readers: mineState ? [{ user_id: "u1", edition_id: "e1", status: mineState.status, done: 0, total: 0, percent: mineState.percent, ...(mineState.current_page !== undefined ? { current_page: mineState.current_page } : {}) }] : [],
          mine: mineState,
        });
      }
      if (url.pathname === "/api/v1/spaces/s1/books/b1/editions/e1/progress/position" && request.method === "PUT") {
        const body = await request.json();
        expect(body).toEqual({
          mode: "page",
          chapter_id: null,
          page: 125,
          version: "1",
          edition_version: "1",
        });
        mineState = { ...mineState!, status: "reading", current_page: 125, percent: 50, version: "2" };
        return Response.json(mineState);
      }
      throw new Error(`Unexpected request: ${request.method} ${url.pathname}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    render(
      <SelectedBook
        bookId="b1"
        spaceId="s1"
        userId="u1"
        membersById={membersById}
        canTrackProgress
        canAddBooks={false}
        canEditBooks={false}
        canDeleteBooks={false}
        onClose={vi.fn()}
        onChanged={onChanged}
      />,
    );

    fireEvent.click(await screen.findByRole("button", { name: "Add page" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Current page" }), { target: { value: "125" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
    const circle = screen.getByRole("list", { name: "Reading circle members" });
    expect(await within(circle).findByText("50%")).toBeInTheDocument();
  });
});

describe("Issue #36 chapter page ranges and boundary suggestions", () => {
  const rangedBook: Book = {
    id: "b2",
    title: "Dune",
    author: "Frank Herbert",
    description: null,
    ol_work_id: null,
    cover: null,
    version: "1",
    readers: [],
    editions: [
      {
        id: "e2",
        label: "Hardcover",
        isbn13: null,
        ol_edition_id: null,
        pages: 200,
        toc_source: "manual",
        version: "1",
        total: 2,
      },
    ],
  };
  const rangedEdition: Edition = {
    ...rangedBook.editions[0]!,
    chapters: [
      { id: "c1", title: "Book One", position: 0, start_page: 1, end_page: 100 },
      { id: "c2", title: "Book Two", position: 1, start_page: 101, end_page: 200 },
    ],
  };

  it("displays chapter page ranges and suggests moving chapters when entering a page in another chapter", async () => {
    const onMoveToChapterAndPage = vi.fn().mockResolvedValue(true);
    const progress: Progress = {
      readers: [
        {
          user_id: "u1",
          edition_id: "e2",
          status: "reading",
          done: 0,
          total: 2,
          percent: 10,
          current_chapter_id: "c1",
          current_chapter_title: "Book One",
          current_chapter_position: 0,
          current_page: 20,
        },
      ],
      mine: {
        user_id: "u1",
        edition_id: "e2",
        status: "reading",
        done: 0,
        total: 2,
        percent: 10,
        current_chapter_id: "c1",
        current_chapter_title: "Book One",
        current_chapter_position: 0,
        current_page: 20,
        version: "2",
        checked_chapter_ids: [],
      },
    };

    render(
      <BookDetailDialog
        open
        onClose={vi.fn()}
        book={rangedBook}
        progress={progress}
        edition={rangedEdition}
        membersById={membersById}
        currentUserId="u1"
        canTrackProgress
        onSetPageBookmark={vi.fn().mockResolvedValue(true)}
        onMoveToChapterAndPage={onMoveToChapterAndPage}
      />,
    );

    expect(screen.getByText("pp. 1–100")).toBeInTheDocument();
    expect(screen.getByText("pp. 101–200")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Edit page bookmark, page 20" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Current page" }), { target: { value: "130" } });

    const moveButton = await screen.findByRole("button", { name: "Move to Ch. 2 & save" });
    fireEvent.click(moveButton);
    await waitFor(() => expect(onMoveToChapterAndPage).toHaveBeenCalledWith("c2", 130));
  });

  it("validates and saves optional start_page/end_page in EditChaptersDialog", async () => {
    confirmSession("u1", setAccessToken(makeToken("u1"), "u1"));
    const onSaved = vi.fn();
    let submittedBody: unknown = null;

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const request = input instanceof Request ? input : new Request(input, init);
        const url = new URL(request.url);
        if (url.pathname === "/api/v1/spaces/s1/books/b2/editions/e2/chapters" && request.method === "PUT") {
          submittedBody = await request.json();
          return Response.json(rangedEdition);
        }
        throw new Error(`Unexpected request: ${request.method} ${url.pathname}`);
      }),
    );

    render(
      <EditChaptersDialog
        open
        onClose={vi.fn()}
        spaceId="s1"
        bookId="b2"
        edition={rangedEdition}
        onSaved={onSaved}
      />,
    );

    const startInput = screen.getByLabelText("Chapter 1 start page");
    const endInput = screen.getByLabelText("Chapter 1 end page");
    expect(startInput).toHaveValue("1");
    expect(endInput).toHaveValue("100");

    fireEvent.change(endInput, { target: { value: "0" } });
    fireEvent.click(screen.getByRole("button", { name: "Save chapters" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/end page must be a whole number/i);

    fireEvent.change(startInput, { target: { value: "10" } });
    fireEvent.change(endInput, { target: { value: "80" } });
    fireEvent.click(screen.getByRole("button", { name: "Save chapters" }));

    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
    expect(submittedBody).toEqual({
      version: "1",
      toc_source: "manual",
      chapters: [
        { id: "c1", title: "Book One", start_page: 10, end_page: 80 },
        { id: "c2", title: "Book Two", start_page: 101, end_page: 200 },
      ],
    });
  });
});
