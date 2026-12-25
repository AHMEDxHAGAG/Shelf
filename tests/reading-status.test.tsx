import "./setup-jest-dom";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { confirmSession, setAccessToken } from "../src/api/client";
import type { components } from "../src/api/generated/schema";
import { BookDetailDialog } from "../src/features/bookDetail";
import { SelectedBook } from "../src/features/bookDetail/SelectedBook";
import { BookIndex } from "../src/features/shelf/BookIndex";
import { formatReaderStatusLabel, resolveReadingStatus } from "../src/features/shelf/readingStatus";

type Book = components["schemas"]["Book"];
type Card = components["schemas"]["Card"];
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
  u3: makeMember("u3", "Samir Patel"),
  u4: makeMember("u4", "Grace Hopper"),
};

const book: Book = {
  id: "b1",
  title: "Earthsea",
  author: "Ursula K. Le Guin",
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
      pages: 208,
      toc_source: "manual",
      version: "1",
      total: 2,
    },
  ],
};

const edition: Edition = {
  ...book.editions[0]!,
  chapters: [
    { id: "c1", title: "A Warrior in the Mist", position: 0 },
    { id: "c2", title: "The Shadow", position: 1 },
  ],
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("readingStatus helpers", () => {
  it("resolves explicit status and formats readable labels", () => {
    expect(resolveReadingStatus({ status: "paused", done: 1, total: 2 })).toBe("paused");
    expect(resolveReadingStatus({ done: 2, total: 2 })).toBe("finished");
    expect(resolveReadingStatus({ done: 1, total: 2 })).toBe("reading");
    expect(resolveReadingStatus({ done: 0, total: 2 })).toBe("want_to_read");

    expect(formatReaderStatusLabel({ status: "want_to_read", percent: 0 })).toBe("Want to read");
    expect(formatReaderStatusLabel({ status: "paused", percent: 50 })).toBe("Paused (50%)");
    expect(formatReaderStatusLabel({ status: "dnf", percent: 25 })).toBe("Did not finish (25%)");
    expect(formatReaderStatusLabel({ status: "dnf", percent: null })).toBe("Did not finish");
    expect(formatReaderStatusLabel({ status: "finished", percent: null })).toBe("Finished");
  });
});

describe("BookIndex reading statuses", () => {
  it("renders status badges alongside progress percentages", () => {
    const cards: Card[] = [
      {
        id: "b1",
        title: "Dune",
        author: "Frank Herbert",
        cover: null,
        version: "1",
        readers: [{ user_id: "u1", edition_id: "e1", status: "reading", done: 1, total: 2, percent: 50 }],
      },
      {
        id: "b2",
        title: "Piranesi",
        author: "Susanna Clarke",
        cover: null,
        version: "1",
        readers: [{ user_id: "u1", edition_id: "e2", status: "paused", done: 0, total: 2, percent: 0 }],
      },
      {
        id: "b3",
        title: "Infinite Jest",
        author: "David Foster Wallace",
        cover: null,
        version: "1",
        readers: [{ user_id: "u1", edition_id: "e3", status: "dnf", done: 1, total: 10, percent: 10 }],
      },
    ];

    render(<BookIndex books={cards} userId="u1" onSelect={vi.fn()} />);

    expect(screen.getByText("Reading")).toBeInTheDocument();
    expect(screen.getByText("Paused")).toBeInTheDocument();
    expect(screen.getByText("DNF")).toBeInTheDocument();
    expect(screen.getByText("50%")).toBeInTheDocument();
  });
});

describe("BookDetailDialog reading status and stop tracking", () => {
  it("renders reading statuses in the Reading Circle and updates status via selector", async () => {
    const onSetStatus = vi.fn().mockResolvedValue(true);
    const progress: Progress = {
      readers: [
        { user_id: "u1", edition_id: "e1", status: "reading", done: 1, total: 2, percent: 50 },
        { user_id: "u2", edition_id: "e1", status: "paused", done: 1, total: 2, percent: 50 },
        { user_id: "u3", edition_id: "e1", status: "dnf", done: 0, total: 2, percent: 0 },
        { user_id: "u4", edition_id: "e1", status: "want_to_read", done: 0, total: 2, percent: 0 },
      ],
      mine: {
        user_id: "u1",
        edition_id: "e1",
        status: "reading",
        done: 1,
        total: 2,
        percent: 50,
        version: "2",
        checked_chapter_ids: ["c1"],
      },
    };

    render(
      <BookDetailDialog
        open
        onClose={vi.fn()}
        book={book}
        progress={progress}
        edition={edition}
        membersById={membersById}
        currentUserId="u1"
        canTrackProgress
        onSetStatus={onSetStatus}
      />,
    );

    const circleList = screen.getByRole("list", { name: "Reading circle members" });
    expect(within(circleList).getByText("Paused")).toBeInTheDocument();
    expect(within(circleList).getByText("Did not finish")).toBeInTheDocument();
    expect(within(circleList).getByText("Want to read")).toBeInTheDocument();

    const statusSelect = screen.getByRole("combobox", { name: "Reading status" });
    expect(statusSelect).toHaveTextContent("Reading");
    fireEvent.click(statusSelect);
    fireEvent.click(await screen.findByRole("option", { name: "Paused" }));
    expect(onSetStatus).toHaveBeenCalledWith("paused");
    expect(await screen.findByText("Status set to Paused")).toBeInTheDocument();
  });

  it("requires confirmation before stopping tracking and supports tracked 0-chapter editions", async () => {
    const onStopTracking = vi.fn().mockResolvedValue(true);
    const zeroEd: Edition = { ...edition, total: 0, chapters: [] };
    const zeroBook: Book = { ...book, editions: [{ ...book.editions[0]!, total: 0 }] };
    const progress: Progress = {
      readers: [{ user_id: "u1", edition_id: "e1", status: "finished", done: 0, total: 0, percent: null }],
      mine: {
        user_id: "u1",
        edition_id: "e1",
        status: "finished",
        done: 0,
        total: 0,
        percent: null,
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
        edition={zeroEd}
        membersById={membersById}
        currentUserId="u1"
        canTrackProgress
        onStopTracking={onStopTracking}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Bookmark actions" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Stop tracking" }));

    const dialog = screen.getByRole("region", { name: "Stop tracking this book?" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(onStopTracking).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Bookmark actions" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Stop tracking" }));
    const confirmDialog = screen.getByRole("region", { name: "Stop tracking this book?" });
    fireEvent.click(within(confirmDialog).getByRole("button", { name: "Stop tracking" }));
    await waitFor(() => expect(onStopTracking).toHaveBeenCalledTimes(1));
  });
});

describe("SelectedBook stop tracking and status API wiring", () => {
  it("calls PUT /progress/me for status updates and DELETE /progress/me for stop tracking", async () => {
    confirmSession("u1", setAccessToken(makeToken("u1"), "u1"));
    const onChanged = vi.fn();
    let mineState: Progress["mine"] = {
      user_id: "u1",
      edition_id: "e1",
      status: "reading",
      done: 1,
      total: 2,
      percent: 50,
      version: "2",
      checked_chapter_ids: ["c1"],
    };

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = input instanceof Request ? input : new Request(input, init);
      const url = new URL(request.url);
      if (url.pathname === "/api/v1/spaces/s1/books/b1") return Response.json(book);
      if (url.pathname === "/api/v1/spaces/s1/books/b1/editions/e1") return Response.json(edition);
      if (url.pathname === "/api/v1/spaces/s1/books/b1/progress") {
        return Response.json({
          readers: mineState
            ? [{ user_id: "u1", edition_id: "e1", status: mineState.status, done: 1, total: 2, percent: 50 }]
            : [],
          mine: mineState,
        });
      }
      if (url.pathname === "/api/v1/spaces/s1/books/b1/progress/me" && request.method === "PUT") {
        const body = await request.json();
        expect(body).toEqual({ edition_id: "e1", version: "2", status: "paused" });
        mineState = { ...mineState!, status: "paused", version: "3" };
        return Response.json(mineState);
      }
      if (url.pathname === "/api/v1/spaces/s1/books/b1/progress/me" && request.method === "DELETE") {
        mineState = null;
        return new Response(null, { status: 204 });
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

    const statusSelect = await screen.findByRole("combobox", { name: "Reading status" });
    fireEvent.click(statusSelect);
    fireEvent.click(await screen.findByRole("option", { name: "Paused" }));
    await waitFor(() => expect(statusSelect).toHaveTextContent("Paused"));
    expect(onChanged).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "Bookmark actions" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Stop tracking" }));
    const confirmDialog = screen.getByRole("region", { name: "Stop tracking this book?" });
    fireEvent.click(within(confirmDialog).getByRole("button", { name: "Stop tracking" }));

    await waitFor(() =>
      expect(screen.getByText("No readers are tracking this book yet.")).toBeInTheDocument(),
    );
    expect(onChanged).toHaveBeenCalledTimes(2);
  });
});
