import "./setup-jest-dom";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { components } from "../src/api/generated/schema";
import { BookDetailDialog } from "../src/features/bookDetail";

type Book = components["schemas"]["Book"];
type Edition = components["schemas"]["Edition"];
type Member = components["schemas"]["Member"];
type Progress = components["schemas"]["Progress"];

const membersById: Record<string, Member> = {
  u1: {
    profile: { id: "u1", display_name: "Maya Lin", avatar_url: null },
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
    profile: {
      id: "u2",
      display_name: "Omar Farouk",
      avatar_url: "https://lh3.googleusercontent.com/omar.png",
    },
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

const book: Book = {
  id: "b1",
  title: "Earthsea",
  author: "Ursula K. Le Guin",
  description: "A young wizard learns the balance of magic.",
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
    {
      id: "e2",
      label: "Illustrated",
      isbn13: null,
      ol_edition_id: null,
      pages: 240,
      toc_source: "manual",
      version: "1",
      total: 0,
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
});

describe("BookDetailDialog", () => {
  it("shows friends' progress and lets an untracked reader start tracking", () => {
    const onTrackProgress = vi.fn();
    const progress: Progress = {
      readers: [
        { user_id: "u2", edition_id: "e1", done: 1, total: 2, percent: 50 },
        { user_id: "u1", edition_id: "e2", done: 0, total: 0, percent: null },
      ],
      mine: null,
    };

    render(
      <BookDetailDialog
        open
        onClose={() => {}}
        book={book}
        progress={progress}
        edition={edition}
        membersById={membersById}
        currentUserId="u1"
        canTrackProgress
        onTrackProgress={onTrackProgress}
      />,
    );

    expect(screen.getByRole("heading", { name: "Earthsea" })).toBeInTheDocument();
    expect(screen.getByText("A young wizard learns the balance of magic.")).toBeInTheDocument();
    expect(screen.getByText("Omar Farouk")).toBeInTheDocument();
    expect(screen.getByText("1/2 · 50%")).toBeInTheDocument();
    expect(screen.getByText("No chapters yet")).toBeInTheDocument();
    expect(screen.getByAltText("Omar Farouk")).toHaveAttribute("referrerpolicy", "no-referrer");

    fireEvent.click(screen.getByRole("button", { name: /track my progress/i }));
    expect(onTrackProgress).toHaveBeenCalledWith("e1");
  });

  it("renders chapter checkboxes and calls onToggleChapter when tracking", () => {
    const onToggleChapter = vi.fn();
    const progress: Progress = {
      readers: [{ user_id: "u1", edition_id: "e1", done: 1, total: 2, percent: 50 }],
      mine: {
        user_id: "u1",
        edition_id: "e1",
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
        onClose={() => {}}
        book={book}
        progress={progress}
        edition={edition}
        membersById={membersById}
        currentUserId="u1"
        canTrackProgress
        onToggleChapter={onToggleChapter}
      />,
    );

    expect(screen.getByText("1/2 (50%)")).toBeInTheDocument();
    const ch1 = screen.getByRole("checkbox", { name: "A Warrior in the Mist" });
    const ch2 = screen.getByRole("checkbox", { name: "The Shadow" });
    expect(ch1).toBeChecked();
    expect(ch2).not.toBeChecked();

    fireEvent.click(ch2);
    expect(onToggleChapter).toHaveBeenCalledWith("c2", true);

    fireEvent.click(ch1);
    expect(onToggleChapter).toHaveBeenCalledWith("c1", false);
  });

  it("is read-only when canTrackProgress is false", () => {
    const progress: Progress = {
      readers: [{ user_id: "u2", edition_id: "e1", done: 1, total: 2, percent: 50 }],
      mine: null,
    };

    render(
      <BookDetailDialog
        open
        onClose={() => {}}
        book={book}
        progress={progress}
        edition={edition}
        membersById={membersById}
        currentUserId="u1"
        canTrackProgress={false}
      />,
    );

    expect(screen.queryByRole("button", { name: /track my progress/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
    expect(screen.getByText(/view-only access/i)).toBeInTheDocument();
  });
});
