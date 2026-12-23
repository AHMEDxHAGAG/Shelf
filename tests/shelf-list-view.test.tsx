import "./setup-jest-dom";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { components } from "../src/api/generated/schema";
import { ShelfListView } from "../src/features/shelf/ShelfListView";

type Card = components["schemas"]["Card"];
type Member = components["schemas"]["Member"];

const membersById: Record<string, Member> = {
  u1: {
    profile: { id: "u1", display_name: "Samira Haddad", avatar_url: null },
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
  },
  u2: {
    profile: { id: "u2", display_name: "Ben Carter", avatar_url: null },
    is_owner: false,
    flags: {
      can_add_books: false,
      can_edit_books: false,
      can_delete_books: false,
      can_invite: false,
      can_track_progress: true,
    },
    version: "1",
    joined_at: "2026-12-02T00:00:00Z",
  },
};

const books: Card[] = [
  {
    id: "book-1",
    title: "Dune",
    author: "Frank Herbert",
    cover: { id: "cov-1", public_url: "https://example.com/dune.webp" },
    version: "1",
    readers: [
      { user_id: "u1", edition_id: "ed-1", done: 3, total: 10, percent: 30 },
      { user_id: "u2", edition_id: "ed-2", done: 0, total: 0, percent: null },
    ],
  },
  {
    id: "book-2",
    title: "Invisible Cities",
    author: "Italo Calvino",
    cover: null,
    version: "1",
    readers: [],
  },
];

afterEach(() => {
  cleanup();
});

describe("ShelfListView", () => {
  it("renders empty state when there are no books", () => {
    render(
      <ShelfListView
        books={[]}
        membersById={membersById}
        selectedBookId={null}
        onSelectBook={() => {}}
      />,
    );

    expect(screen.getByText(/no books on this shelf yet/i)).toBeInTheDocument();
  });

  it("renders semantic book list with reader progress pills and handles selection", () => {
    const onSelectBook = vi.fn();

    render(
      <ShelfListView
        books={books}
        membersById={membersById}
        selectedBookId="book-1"
        onSelectBook={onSelectBook}
      />,
    );

    expect(screen.getByRole("list", { name: /books on shelf/i })).toBeInTheDocument();
    expect(screen.getAllByRole("listitem")).toHaveLength(2);

    const duneBtn = screen.getByRole("button", { name: /dune/i });
    const calvinoBtn = screen.getByRole("button", { name: /invisible cities/i });

    expect(duneBtn).toHaveAttribute("aria-pressed", "true");
    expect(calvinoBtn).toHaveAttribute("aria-pressed", "false");

    expect(screen.getByText("Samira Haddad")).toBeInTheDocument();
    expect(screen.getByText("30%")).toBeInTheDocument();
    expect(screen.getByText("Ben Carter")).toBeInTheDocument();
    expect(screen.getByText("No chapters yet")).toBeInTheDocument();
    expect(screen.getByText("Not tracking")).toBeInTheDocument();
    expect(screen.getByAltText("Cover of Dune")).toBeInTheDocument();

    fireEvent.click(calvinoBtn);
    expect(onSelectBook).toHaveBeenCalledWith("book-2");
  });
});
