import "./setup-jest-dom";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api, ApiError } from "../src/api/client";
import type { components } from "../src/api/generated/schema";
import { BookDetailDialog } from "../src/features/bookDetail";

type Book = components["schemas"]["Book"];
type Chapter = components["schemas"]["Chapter"];
type Edition = components["schemas"]["Edition"];
type Member = components["schemas"]["Member"];
type Progress = components["schemas"]["Progress"];

function makeMember(
  id: string,
  displayName: string,
  avatarUrl: string | null = null,
  isOwner = false,
): Member {
  return {
    profile: { id, display_name: displayName, avatar_url: avatarUrl },
    is_owner: isOwner,
    flags: {
      can_add_books: isOwner,
      can_edit_books: isOwner,
      can_delete_books: isOwner,
      can_invite: isOwner,
      can_track_progress: true,
    },
    version: "1",
    joined_at: "2026-12-01T00:00:00Z",
  };
}

const membersById: Record<string, Member> = {
  u1: makeMember("u1", "Maya Lin", null, true),
  u2: makeMember("u2", "Omar Farouk", "https://lh3.googleusercontent.com/omar.png"),
  u3: makeMember("u3", "Samir Patel"),
  u4: makeMember("u4", "Grace Hopper"),
  u5: makeMember("u5", "Jordan Reed"),
  u6: makeMember("u6", "David Chen"),
  u7: makeMember("u7", "Elena Rostova"),
  u8: makeMember("u8", "Ada Reader"),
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

function makeLongEdition(count = 100): Edition {
  const chapters: Chapter[] = Array.from({ length: count }, (_, idx) => ({
    id: `c${idx + 1}`,
    title:
      idx === 4
        ? "Arrival at Lyme Regis"
        : idx === 37
          ? "A Sudden Fall on the Cobb"
          : idx === 41
            ? "Lady Russell's Quiet Counsel"
            : idx === 86
              ? "Letters from Uppercross"
              : `Chapter Title ${idx + 1}`,
    position: idx,
  }));

  return {
    id: "e1",
    label: "Penguin Classics Paperback",
    isbn13: null,
    ol_edition_id: null,
    pages: 312,
    toc_source: "manual",
    version: "1",
    total: count,
    chapters,
  };
}

function makeLongBook(id = "b-long"): Book {
  return {
    id,
    title: "Persuasion",
    author: "Jane Austen",
    description: "Anne Elliot encounters Captain Wentworth eight years after their broken engagement.",
    ol_work_id: null,
    cover: null,
    version: "1",
    readers: [],
    editions: [
      {
        id: "e1",
        label: "Penguin Classics Paperback",
        isbn13: null,
        ol_edition_id: null,
        pages: 312,
        toc_source: "manual",
        version: "1",
        total: 100,
      },
      {
        id: "e2",
        label: "Illustrated",
        isbn13: null,
        ol_edition_id: null,
        pages: 340,
        toc_source: "manual",
        version: "1",
        total: 24,
      },
    ],
  };
}

afterEach(() => {
  cleanup();
});

describe("BookDetailDialog", () => {
  it("shows friends' progress in the flat reading circle and lets an untracked reader start tracking", () => {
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
    expect(screen.getByRole("heading", { name: "Reading Circle" })).toBeInTheDocument();
    expect(within(screen.getByRole("region", { name: "Reading Circle" })).getByText("2 readers")).toBeInTheDocument();
    // Anti-slop: zero progressbars rendered on the Reading Desk
    expect(screen.queryByRole("progressbar")).toBeNull();

    const circleList = screen.getByRole("list", { name: "Reading circle members" });
    expect(within(circleList).getByText("Omar Farouk")).toBeInTheDocument();
    expect(within(circleList).getByText("Ch. 2 · The Shadow")).toBeInTheDocument();
    expect(within(circleList).getByText("1/2")).toBeInTheDocument();
    // Same edition as viewed is NOT repeated on Omar's row; different edition IS shown on Maya's row
    expect(within(circleList).queryByText(/Paperback/)).not.toBeInTheDocument();
    expect(within(circleList).getByText("· Illustrated")).toBeInTheDocument();
    expect(within(circleList).getByText("No chapters yet")).toBeInTheDocument();
    expect(screen.getByAltText("Omar Farouk")).toHaveAttribute("referrerpolicy", "no-referrer");

    fireEvent.click(screen.getByRole("button", { name: /track my progress/i }));
    expect(onTrackProgress).toHaveBeenCalledWith("e1");
  });

  it("shows the Reading Circle for a solo reader and still lets them check chapters", () => {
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

    const circle = screen.getByRole("region", { name: "Reading Circle" });
    expect(circle).toHaveClass("lg:sticky");
    expect(within(circle).getByText("1 reader")).toBeInTheDocument();
    expect(within(circle).getByText("1/2")).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Chapters (1/2)" })).toHaveAttribute("aria-selected", "true");
    // Narrow-column regression: titles wrap by word, not character-by-character,
    // and the hover-only Set bookmark button reserves no layout width.
    expect(screen.getByText("A Warrior in the Mist")).not.toHaveClass("wrap-anywhere");
    expect(screen.getByText("A Warrior in the Mist")).toHaveClass("break-words");
    const ch1 = screen.getByRole("button", {
      name: "Mark chapter 1 incomplete: A Warrior in the Mist",
    });
    const ch2 = screen.getByRole("button", {
      name: "Mark chapter 2 complete: The Shadow",
    });
    expect(ch1).toHaveAttribute("aria-pressed", "true");
    expect(ch1.querySelector("svg")).toHaveClass("bookmark-pop");
    expect(ch2).toHaveAttribute("aria-pressed", "false");
    expect(ch2.querySelector("svg")).not.toHaveClass("bookmark-pop");

    fireEvent.click(ch2);
    expect(onToggleChapter).toHaveBeenCalledWith("c2", true);

    fireEvent.click(ch1);
    expect(onToggleChapter).toHaveBeenCalledWith("c1", false);
  });

  it("flips aria-pressed and label from complete to incomplete when a chapter becomes checked", () => {
    const onToggleChapter = vi.fn();
    const makeProgress = (checked: string[]): Progress => ({
      readers: [{ user_id: "u1", edition_id: "e1", done: checked.length, total: 2, percent: 0 }],
      mine: {
        user_id: "u1",
        edition_id: "e1",
        done: checked.length,
        total: 2,
        percent: 0,
        version: "2",
        checked_chapter_ids: checked,
      },
    });
    const tree = (progress: Progress) => (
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
      />
    );

    const { rerender } = render(tree(makeProgress([])));
    const off = screen.getByRole("button", {
      name: "Mark chapter 1 complete: A Warrior in the Mist",
    });
    expect(off).toHaveAttribute("aria-pressed", "false");
    expect(off.querySelector("svg")).not.toHaveClass("bookmark-pop");

    rerender(tree(makeProgress(["c1"])));
    const on = screen.getByRole("button", {
      name: "Mark chapter 1 incomplete: A Warrior in the Mist",
    });
    expect(on).toHaveAttribute("aria-pressed", "true");
    expect(on.querySelector("svg")).toHaveClass("bookmark-pop");
  });

  it("disables completion buttons when not interactive and blocks toggles while pending or busy", () => {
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
    const tree = (props: { canTrackProgress: boolean; progressBusy?: boolean; pending?: string[] }) => (
      <BookDetailDialog
        open
        onClose={() => {}}
        book={book}
        progress={progress}
        edition={edition}
        membersById={membersById}
        currentUserId="u1"
        canTrackProgress={props.canTrackProgress}
        progressBusy={props.progressBusy}
        pendingChapterIds={props.pending}
        onToggleChapter={onToggleChapter}
      />
    );

    // Not interactive (view-only permission while tracking this edition): disabled.
    const { rerender } = render(tree({ canTrackProgress: false }));
    const disabledBtn = screen.getByRole("button", {
      name: "Mark chapter 1 incomplete: A Warrior in the Mist",
    });
    expect(disabledBtn).toBeDisabled();
    expect(disabledBtn).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(disabledBtn);
    expect(onToggleChapter).not.toHaveBeenCalled();

    // Pending chapter: not disabled attribute, but aria-disabled and click is a no-op.
    rerender(tree({ canTrackProgress: true, pending: ["c2"] }));
    const pendingBtn = screen.getByRole("button", {
      name: "Mark chapter 2 complete: The Shadow",
    });
    expect(pendingBtn).not.toBeDisabled();
    expect(pendingBtn).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(pendingBtn);
    expect(onToggleChapter).not.toHaveBeenCalled();

    // Busy progress sync: same guard.
    rerender(tree({ canTrackProgress: true, progressBusy: true }));
    const busyBtn = screen.getByRole("button", {
      name: "Mark chapter 2 complete: The Shadow",
    });
    expect(busyBtn).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(busyBtn);
    expect(onToggleChapter).not.toHaveBeenCalled();
  });

  it("filters chapters with All/Completed pills combined with the text filter", () => {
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
        onToggleChapter={vi.fn()}
      />,
    );

    const pills = screen.getByRole("group", { name: "Chapter filter" });
    const allPill = within(pills).getByRole("button", { name: "All (2)" });
    const completedPill = within(pills).getByRole("button", { name: "Completed (1)" });
    expect(allPill).toHaveAttribute("aria-pressed", "true");
    expect(completedPill).toHaveAttribute("aria-pressed", "false");

    const chaptersList = screen.getByRole("list", { name: "Chapters" });
    expect(within(chaptersList).getAllByRole("listitem")).toHaveLength(2);

    // Completed pill restricts to checked chapters only and updates aria-pressed.
    fireEvent.click(completedPill);
    expect(completedPill).toHaveAttribute("aria-pressed", "true");
    expect(allPill).toHaveAttribute("aria-pressed", "false");
    expect(within(chaptersList).getAllByRole("listitem")).toHaveLength(1);
    expect(within(chaptersList).getByText("A Warrior in the Mist")).toBeInTheDocument();
    expect(within(chaptersList).queryByText("The Shadow")).not.toBeInTheDocument();

    // Text filter ANDs with the pill: matching completed chapter stays visible.
    const filterInput = screen.getByRole("textbox", { name: "Filter chapters" });
    fireEvent.change(filterInput, { target: { value: "Warrior" } });
    expect(within(chaptersList).getByText("A Warrior in the Mist")).toBeInTheDocument();

    // ...and a non-completed match yields completed-aware empty copy.
    fireEvent.change(filterInput, { target: { value: "Shadow" } });
    expect(screen.getByText(/No completed chapters match/)).toBeInTheDocument();

    // Clearing from the empty state restores All + both chapters.
    fireEvent.click(screen.getByRole("button", { name: "Clear filter" }));
    expect(allPill).toHaveAttribute("aria-pressed", "true");
    const restoredList = screen.getByRole("list", { name: "Chapters" });
    expect(within(restoredList).getByText("The Shadow")).toBeInTheDocument();
    expect(within(restoredList).getByText("A Warrior in the Mist")).toBeInTheDocument();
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
        onSetPosition={vi.fn()}
      />,
    );

    expect(screen.queryByRole("button", { name: /track my progress/i })).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /^Mark chapter \d+ (complete|incomplete):/ }),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /bookmark actions/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /set .* as current chapter/i })).not.toBeInTheDocument();
    expect(screen.getByText(/view-only access/i)).toBeInTheDocument();
  });

  it("displays relative friend deltas and inline chapter pins", () => {
    const longBook = makeLongBook("b-deltas");
    const longEdition = makeLongEdition(100);
    const checkedIds = Array.from({ length: 37 }, (_, i) => `c${i + 1}`);
    const progress: Progress = {
      readers: [
        { user_id: "u3", edition_id: "e1", done: 100, total: 100, percent: 100 },
        {
          user_id: "u1",
          edition_id: "e1",
          done: 41,
          total: 100,
          percent: 41,
          current_chapter_id: "c42",
          current_chapter_title: "Lady Russell's Quiet Counsel",
          current_chapter_position: 41,
        },
        {
          user_id: "u5",
          edition_id: "e1",
          done: 37,
          total: 100,
          percent: 37,
          current_chapter_id: "c38",
          current_chapter_title: "A Sudden Fall on the Cobb",
          current_chapter_position: 37,
        },
        {
          user_id: "u8",
          edition_id: "e1",
          done: 37,
          total: 100,
          percent: 37,
          current_chapter_id: "c38",
          current_chapter_title: "A Sudden Fall on the Cobb",
          current_chapter_position: 37,
        },
        {
          user_id: "u4",
          edition_id: "e1",
          done: 16,
          total: 100,
          percent: 16,
          current_chapter_id: "c17",
          current_chapter_title: "Chapter Title 17",
          current_chapter_position: 16,
        },
        { user_id: "u6", edition_id: "e1", done: 0, total: 100, percent: 0 },
      ],
      mine: {
        user_id: "u8",
        edition_id: "e1",
        done: 37,
        total: 100,
        percent: 37,
        current_chapter_id: "c38",
        current_chapter_title: "A Sudden Fall on the Cobb",
        current_chapter_position: 37,
        version: "5",
        checked_chapter_ids: checkedIds,
      },
    };

    render(
      <BookDetailDialog
        open
        onClose={() => {}}
        book={longBook}
        progress={progress}
        edition={longEdition}
        membersById={membersById}
        currentUserId="u8"
        canTrackProgress
      />,
    );

    const circleList = screen.getByRole("list", { name: "Reading circle members" });
    expect(within(circleList).getByText("+4 ahead")).toBeInTheDocument();
    expect(within(circleList).getByText("Same chapter")).toBeInTheDocument();
    expect(within(circleList).getByText("21 behind")).toBeInTheDocument();
    expect(within(circleList).getAllByText("Finished").length).toBeGreaterThan(0);
    expect(within(circleList).getAllByText("Not started").length).toBeGreaterThan(0);
    expect(within(circleList).getByText("Ch. 42 · Lady Russell's Quiet Counsel")).toBeInTheDocument();

    // Auto-opened to 21-40 where Ch. 38 lives, showing Jordan's inline chapter pin
    const chaptersList = screen.getByRole("list", { name: "Chapters" });
    const ch38Row = within(chaptersList).getByText("A Sudden Fall on the Cobb").closest("li")!;
    expect(within(ch38Row).getByLabelText("Jordan Reed is on this chapter")).toBeInTheDocument();
    expect(within(ch38Row).getByText("Current")).toBeInTheDocument();
  });

  it("previews a friend's chapter across ranges without mutating progress and supports other-edition preview", () => {
    const longBook = makeLongBook("b-preview");
    const longEdition = makeLongEdition(100);
    const onSetPosition = vi.fn();
    const onToggleChapter = vi.fn();
    const onTrackProgress = vi.fn();
    const onSelectEdition = vi.fn();
    const checkedIds = Array.from({ length: 37 }, (_, i) => `c${i + 1}`);

    const progress: Progress = {
      readers: [
        {
          user_id: "u1",
          edition_id: "e1",
          done: 41,
          total: 100,
          percent: 41,
          current_chapter_id: "c42",
          current_chapter_title: "Lady Russell's Quiet Counsel",
          current_chapter_position: 41,
        },
        {
          user_id: "u8",
          edition_id: "e1",
          done: 37,
          total: 100,
          percent: 37,
          current_chapter_id: "c38",
          current_chapter_title: "A Sudden Fall on the Cobb",
          current_chapter_position: 37,
        },
        {
          user_id: "u7",
          edition_id: "e2",
          done: 10,
          total: 24,
          percent: 42,
          current_chapter_id: "e2-c11",
          current_chapter_title: "Bath Assemble",
          current_chapter_position: 10,
        },
      ],
      mine: {
        user_id: "u8",
        edition_id: "e1",
        done: 37,
        total: 100,
        percent: 37,
        current_chapter_id: "c38",
        current_chapter_title: "A Sudden Fall on the Cobb",
        current_chapter_position: 37,
        version: "5",
        checked_chapter_ids: checkedIds,
      },
    };

    render(
      <BookDetailDialog
        open
        onClose={() => {}}
        book={longBook}
        progress={progress}
        edition={longEdition}
        membersById={membersById}
        currentUserId="u8"
        canTrackProgress
        onSetPosition={onSetPosition}
        onToggleChapter={onToggleChapter}
        onTrackProgress={onTrackProgress}
        onSelectEdition={onSelectEdition}
      />,
    );

    const circleList = screen.getByRole("list", { name: "Reading circle members" });
    expect(within(circleList).getByText("Other edition")).toBeInTheDocument();

    // Click Maya Lin (Ch. 42) — should jump Zone 3 to 41-60 without mutating progress
    fireEvent.click(within(circleList).getByText("Maya Lin").closest("button")!);

    expect(onSetPosition).not.toHaveBeenCalled();
    expect(onToggleChapter).not.toHaveBeenCalled();
    expect(onTrackProgress).not.toHaveBeenCalled();

    expect(screen.getByText(/Maya Lin's/)).toBeInTheDocument();
    const chaptersList = screen.getByRole("list", { name: "Chapters" });
    const ch42Row = within(chaptersList).getByText("Lady Russell's Quiet Counsel").closest("li")!;
    expect(ch42Row).toHaveAttribute("data-previewed", "true");
    expect(within(ch42Row).getByText("Maya is here")).toBeInTheDocument();

    // Click "Back to my chapter" restores range 21-40 and clears preview
    fireEvent.click(screen.getByRole("button", { name: "Back to my chapter" }));
    expect(screen.queryByText("Maya is here")).not.toBeInTheDocument();
    expect(
      within(screen.getByRole("list", { name: "Chapters" })).getByText("A Sudden Fall on the Cobb"),
    ).toBeInTheDocument();

    // Click Elena (on Illustrated edition e2) offers "View Illustrated" without switching tracking
    fireEvent.click(within(circleList).getByText("Elena Rostova").closest("button")!);
    const viewEditionBtn = screen.getByRole("button", { name: "View Illustrated" });
    fireEvent.click(viewEditionBtn);
    expect(onSelectEdition).toHaveBeenCalledWith("e2");
    expect(onTrackProgress).not.toHaveBeenCalled();
    expect(onSetPosition).not.toHaveBeenCalled();
  });

  it("auto-opens the 20-chapter range for your current chapter and filters across all chapters", () => {
    const longBook = makeLongBook("b-ranges");
    const longEdition = makeLongEdition(100);
    const checkedIds = Array.from({ length: 37 }, (_, i) => `c${i + 1}`);

    const progress: Progress = {
      readers: [
        {
          user_id: "u8",
          edition_id: "e1",
          done: 37,
          total: 100,
          percent: 37,
          current_chapter_id: "c38",
          current_chapter_title: "A Sudden Fall on the Cobb",
          current_chapter_position: 37,
        },
      ],
      mine: {
        user_id: "u8",
        edition_id: "e1",
        done: 37,
        total: 100,
        percent: 37,
        current_chapter_id: "c38",
        current_chapter_title: "A Sudden Fall on the Cobb",
        current_chapter_position: 37,
        version: "5",
        checked_chapter_ids: checkedIds,
      },
    };

    render(
      <BookDetailDialog
        open
        onClose={() => {}}
        book={longBook}
        progress={progress}
        edition={longEdition}
        membersById={membersById}
        currentUserId="u8"
        canTrackProgress
      />,
    );

    const rangesGroup = screen.getByRole("group", { name: "Chapter ranges" });
    const range21to40 = within(rangesGroup).getByRole("button", { name: /21–40/ });
    expect(range21to40).toHaveAttribute("aria-pressed", "true");

    // Only 20 chapters rendered (21..40), not all 100
    const chaptersList = screen.getByRole("list", { name: "Chapters" });
    expect(within(chaptersList).getAllByRole("listitem")).toHaveLength(20);
    expect(within(chaptersList).getByText("A Sudden Fall on the Cobb")).toBeInTheDocument();
    expect(within(chaptersList).queryByText("Arrival at Lyme Regis")).not.toBeInTheDocument();

    // Switch to range 61-80 -> shows "Back to my chapter" button
    fireEvent.click(within(rangesGroup).getByRole("button", { name: /61–80/ }));
    expect(screen.getByRole("button", { name: "Back to my chapter" })).toBeInTheDocument();
    expect(
      within(screen.getByRole("list", { name: "Chapters" })).getByText("Chapter Title 61"),
    ).toBeInTheDocument();

    // Cross-range jump by chapter number ("87") finds Ch. 87 directly
    const filterInput = screen.getByRole("textbox", { name: "Filter chapters" });
    fireEvent.change(filterInput, { target: { value: "87" } });
    expect(
      within(screen.getByRole("list", { name: "Chapters" })).getByText("Letters from Uppercross"),
    ).toBeInTheDocument();

    // Cross-range search by title keyword ("Lyme") finds Ch. 5 directly
    fireEvent.change(filterInput, { target: { value: "Lyme" } });
    expect(
      within(screen.getByRole("list", { name: "Chapters" })).getByText("Arrival at Lyme Regis"),
    ).toBeInTheDocument();

    // Clearing filter restores the browsed range (61-80)
    fireEvent.click(screen.getByRole("button", { name: "Clear chapter filter" }));
    expect(
      within(screen.getByRole("list", { name: "Chapters" })).getByText("Chapter Title 61"),
    ).toBeInTheDocument();
  });

  it("handles forward bookmark updates immediately, confirms backward jumps, and exposes secondary actions menu", async () => {
    const longBook = makeLongBook("b-jumps");
    const longEdition = makeLongEdition(40);
    const checkedIds = Array.from({ length: 37 }, (_, i) => `c${i + 1}`);
    const onSetPosition = vi.fn().mockResolvedValue(true);

    const progress: Progress = {
      readers: [
        {
          user_id: "u8",
          edition_id: "e1",
          done: 37,
          total: 40,
          percent: 93,
          current_chapter_id: "c38",
          current_chapter_title: "A Sudden Fall on the Cobb",
          current_chapter_position: 37,
        },
      ],
      mine: {
        user_id: "u8",
        edition_id: "e1",
        done: 37,
        total: 40,
        percent: 93,
        current_chapter_id: "c38",
        current_chapter_title: "A Sudden Fall on the Cobb",
        current_chapter_position: 37,
        version: "5",
        checked_chapter_ids: checkedIds,
      },
    };

    render(
      <BookDetailDialog
        open
        onClose={() => {}}
        book={longBook}
        progress={progress}
        edition={longEdition}
        membersById={membersById}
        currentUserId="u8"
        canTrackProgress
        onSetPosition={onSetPosition}
      />,
    );

    // Forward jump to Ch. 40 executes immediately and shows inline confirmation
    fireEvent.click(screen.getByRole("button", { name: "Set Chapter Title 40 as current chapter" }));
    expect(onSetPosition).toHaveBeenCalledWith("current", "c40");
    expect(await screen.findByText("Bookmark updated to Ch. 40")).toBeInTheDocument();

    onSetPosition.mockClear();

    // Backward jump to Ch. 30 requires confirmation (Ch. 30..37 = 8 checked chapters)
    fireEvent.click(screen.getByRole("button", { name: "Set Chapter Title 30 as current chapter" }));
    expect(onSetPosition).not.toHaveBeenCalled();
    expect(
      screen.getByText("Move bookmark back to Ch. 30? This will uncheck 8 completed chapters."),
    ).toBeInTheDocument();

    // Cancel aborts without mutating
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onSetPosition).not.toHaveBeenCalled();
    expect(screen.queryByText(/Move bookmark back to Ch\. 30/)).not.toBeInTheDocument();

    // Re-trigger and Confirm executes the backward jump
    fireEvent.click(screen.getByRole("button", { name: "Set Chapter Title 30 as current chapter" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
    expect(onSetPosition).toHaveBeenCalledWith("current", "c30");
    expect(await screen.findByText("Bookmark updated to Ch. 30")).toBeInTheDocument();

    // Secondary ••• bookmark actions menu: Mark finished and Reset progress
    fireEvent.click(screen.getByRole("button", { name: "Bookmark actions" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Mark finished" }));
    expect(onSetPosition).toHaveBeenCalledWith("finished", null);

    fireEvent.click(screen.getByRole("button", { name: "Bookmark actions" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Reset progress" }));
    expect(onSetPosition).toHaveBeenCalledWith("reset", null);
  });

  it("caps large reading circles at 6 readers (keeping you visible) with searchable expansion", () => {
    const progress: Progress = {
      readers: [
        { user_id: "u1", edition_id: "e1", done: 2, total: 2, percent: 100 },
        { user_id: "u2", edition_id: "e1", done: 2, total: 2, percent: 100 },
        { user_id: "u3", edition_id: "e1", done: 1, total: 2, percent: 50 },
        { user_id: "u4", edition_id: "e1", done: 1, total: 2, percent: 50 },
        { user_id: "u5", edition_id: "e1", done: 1, total: 2, percent: 50 },
        { user_id: "u6", edition_id: "e1", done: 1, total: 2, percent: 50 },
        { user_id: "u7", edition_id: "e1", done: 1, total: 2, percent: 50 },
        { user_id: "u8", edition_id: "e1", done: 0, total: 2, percent: 0 },
      ],
      mine: {
        user_id: "u8",
        edition_id: "e1",
        done: 0,
        total: 2,
        percent: 0,
        version: "1",
        checked_chapter_ids: [],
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
        currentUserId="u8"
        canTrackProgress
      />,
    );

    const circleList = screen.getByRole("list", { name: "Reading circle members" });
    expect(within(circleList).getAllByRole("listitem")).toHaveLength(6);
    // Current user ("Ada Reader") is always kept in the collapsed top 6
    expect(within(circleList).getByText("Ada Reader")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "View all 8 readers" }));
    expect(within(circleList).getAllByRole("listitem")).toHaveLength(8);

    const readerSearch = screen.getByRole("textbox", { name: "Filter readers" });
    fireEvent.change(readerSearch, { target: { value: "Elena" } });
    expect(within(circleList).getAllByRole("listitem")).toHaveLength(1);
    expect(within(circleList).getByText("Elena Rostova")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Show fewer" }));
    expect(within(circleList).getAllByRole("listitem")).toHaveLength(6);
  });

  it("renders empty-chapters state with permission-gated Add chapters button", () => {
    const onEditChapters = vi.fn();
    const emptyEdition: Edition = { ...edition, total: 0, chapters: [] };

    const { rerender } = render(
      <BookDetailDialog
        open
        onClose={() => {}}
        book={book}
        progress={{ readers: [], mine: null }}
        edition={emptyEdition}
        membersById={membersById}
        currentUserId="u1"
        canTrackProgress
        canEditBooks
        onEditChapters={onEditChapters}
      />,
    );

    expect(screen.getByText("No chapters added to this edition yet.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /add chapters/i }));
    expect(onEditChapters).toHaveBeenCalledTimes(1);

    rerender(
      <BookDetailDialog
        open
        onClose={() => {}}
        book={book}
        progress={{ readers: [], mine: null }}
        edition={emptyEdition}
        membersById={membersById}
        currentUserId="u1"
        canTrackProgress
        canEditBooks={false}
        onEditChapters={onEditChapters}
      />,
    );

    expect(screen.queryByRole("button", { name: /add chapters/i })).not.toBeInTheDocument();
  });

  it("focuses the editorial region instead of Back button, closes popovers before dialog on Escape, strips OL suffix, and switches mobile tabs", async () => {
    const onClose = vi.fn();
    const longDescription =
      "In the archipelago of Earthsea, a gifted boy named Ged discovers the power of true names and must journey across endless seas to confront a shadow he unwittingly loosed upon the world, learning balance, humility, and the quiet wisdom of the mages of Roke.";
    const longBook: Book = {
      ...book,
      id: "b-editorial",
      description: longDescription,
      editions: [
        {
          ...book.editions[0]!,
          label: "Hardcover · OL123456M",
        },
      ],
    };

    render(
      <BookDetailDialog
        open
        onClose={onClose}
        book={longBook}
        progress={{
          readers: [{ user_id: "u2", edition_id: "e1", done: 1, total: 2, percent: 50 }],
          mine: null,
        }}
        edition={{ ...edition, label: "Hardcover · OL123456M" }}
        membersById={membersById}
        currentUserId="u1"
        spaceId="s1"
        canTrackProgress
        canEditBooks
        canDeleteBooks
        onEditMetadata={vi.fn()}
      />,
    );

    expect(screen.queryByRole("dialog")).toBeNull();
    const region = screen.getByRole("region", { name: "Earthsea" });
    // Focus moves to the editorial section, NOT the ← Back button (preventing focus ring on mouse open)
    expect(region).toHaveFocus();
    expect(screen.getByRole("button", { name: /back/i })).not.toHaveFocus();

    expect(screen.getByText("Hardcover")).toBeInTheDocument();
    expect(screen.queryByText(/OL123456M/)).not.toBeInTheDocument();
    expect(screen.queryByRole("combobox")).not.toBeInTheDocument();

    // Long description toggle
    fireEvent.click(screen.getByRole("button", { name: /read more/i }));
    expect(screen.getByRole("button", { name: /show less/i })).toBeInTheDocument();

    // Mobile tablist toggles between Reading Circle and Chapters
    const circleTab = screen.getByRole("tab", { name: /Reading Circle/ });
    const chaptersTab = screen.getByRole("tab", { name: /Chapters/ });
    expect(circleTab).toHaveAttribute("aria-selected", "true");
    expect(chaptersTab).toHaveAttribute("aria-selected", "false");
    fireEvent.click(chaptersTab);
    expect(chaptersTab).toHaveAttribute("aria-selected", "true");
    expect(circleTab).toHaveAttribute("aria-selected", "false");

    // Manage book popover closes on first Escape without closing the dialog
    const manageSummary = screen.getByText("Manage book").closest("summary")!;
    const manageDetails = manageSummary.closest("details")!;
    expect(manageDetails).not.toHaveAttribute("open");
    fireEvent.click(manageSummary);
    expect(manageDetails).toHaveAttribute("open");

    fireEvent.keyDown(region, { key: "Escape" });
    expect(onClose).not.toHaveBeenCalled();
    await waitFor(() => expect(manageDetails).not.toHaveAttribute("open"));

    // Second Escape closes the dialog
    fireEvent.keyDown(region, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("exposes Set current button safely for touch and hover without overlapping avatars (#21)", () => {
    const progress: Progress = {
      readers: [
        { user_id: "u1", edition_id: "e1", done: 1, total: 2, percent: 50 },
        { user_id: "u2", edition_id: "e1", done: 0, total: 2, percent: 0 },
      ],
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
        onSetPosition={vi.fn()}
      />,
    );

    const setCurrentBtn = screen.getByRole("button", {
      name: "Set A Warrior in the Mist as current chapter",
    });
    expect(setCurrentBtn.className).not.toContain("absolute");
    expect(setCurrentBtn.className).toContain("pointer-events-none");
    expect(setCurrentBtn.className).toContain("group-hover:pointer-events-auto");
    expect(setCurrentBtn.className).toContain("group-focus-within:pointer-events-auto");
    expect(setCurrentBtn.className).toContain("focus-visible:pointer-events-auto");
    expect(setCurrentBtn.className).toContain("[@media(hover:none)]:opacity-100");
    expect(setCurrentBtn.className).toContain("[@media(hover:none)]:pointer-events-auto");
  });

  it("clusters same-percent 0% readers without fake rightward drift and reflects optimisticCheck (#21)", () => {
    const progress: Progress = {
      readers: [
        { user_id: "u1", edition_id: "e1", done: 0, total: 2, percent: 0 },
        { user_id: "u2", edition_id: "e1", done: 0, total: 2, percent: 0 },
        { user_id: "u3", edition_id: "e1", done: 0, total: 2, percent: 0 },
        { user_id: "u4", edition_id: "e1", done: 0, total: 2, percent: 0 },
      ],
      mine: {
        user_id: "u1",
        edition_id: "e1",
        done: 0,
        total: 2,
        percent: 0,
        version: "1",
        checked_chapter_ids: [],
      },
    };

    const { container, rerender } = render(
      <BookDetailDialog
        open
        onClose={() => {}}
        book={book}
        progress={progress}
        edition={edition}
        membersById={membersById}
        currentUserId="u1"
        canTrackProgress
      />,
    );

    const cluster = container.querySelector<HTMLElement>("[data-ruler-cluster='true']");
    expect(cluster).not.toBeNull();
    expect(cluster!.style.left).toBe("0%");
    expect(screen.getByRole("button", { name: "2 more readers at 0%" })).toBeInTheDocument();

    // Optimistic check moves Maya from 0% to 50% immediately
    rerender(
      <BookDetailDialog
        open
        onClose={() => {}}
        book={book}
        progress={progress}
        edition={edition}
        membersById={membersById}
        currentUserId="u1"
        canTrackProgress
        optimisticCheck={{ id: "c1", checked: true }}
      />,
    );

    const mayaPin = screen.getByRole("button", { name: /Maya Lin:/ });
    const mayaCluster = mayaPin.parentElement!;
    expect(mayaCluster.style.left).toBe("50%");
    const zeroCluster = container.querySelector<HTMLElement>("[data-ruler-cluster='true']");
    expect(zeroCluster!.style.left).toBe("0%");
    expect(screen.getByRole("button", { name: "1 more reader at 0%" })).toBeInTheDocument();
  });

  it("clears deleteError on open/close and renders it only inside the dialog while open (#21)", async () => {
    const postSpy = vi.spyOn(api, "POST").mockRejectedValueOnce(
      new ApiError(new Response(null, { status: 500 }), {
        code: "internal_error",
        message: "Delete failed temporarily",
        request_id: "req-1",
      }),
    );
    try {
      render(
        <BookDetailDialog
          open
          onClose={() => {}}
          book={book}
          progress={{ readers: [], mine: null }}
          edition={edition}
          membersById={membersById}
          currentUserId="u1"
          spaceId="s1"
          canTrackProgress
          canDeleteBooks
        />,
      );

      // Open Manage -> Move to Trash
      fireEvent.click(screen.getByText("Manage book").closest("summary")!);
      fireEvent.click(screen.getByRole("button", { name: "Move to Trash" }));

      const dialog = screen.getByRole("dialog", { name: "Move book to trash?" });
      fireEvent.click(within(dialog).getByRole("button", { name: "Move to trash" }));

      // Shown ONLY inside the dialog while open (not duplicated on the page)
      expect(await screen.findAllByText("Delete failed temporarily")).toHaveLength(1);
      expect(within(dialog).getByText("Delete failed temporarily")).toBeInTheDocument();

      // Closing clears deleteError so it does not linger on the page
      fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
      await waitFor(() =>
        expect(screen.queryByRole("dialog", { name: "Move book to trash?" })).toBeNull(),
      );
      expect(screen.queryByText("Delete failed temporarily")).not.toBeInTheDocument();

      // Re-opening starts with a clean dialog
      fireEvent.click(screen.getByText("Manage book").closest("summary")!);
      fireEvent.click(screen.getByRole("button", { name: "Move to Trash" }));
      expect(screen.queryByText("Delete failed temporarily")).not.toBeInTheDocument();
    } finally {
      postSpy.mockRestore();
    }
  });

  it("trims whitespace in PageBookmark and preserves active edit across 1024px resize (#23)", async () => {
    const listeners = new Set<(event: MediaQueryListEvent) => void>();
    let matchesDesktop = false;
    const originalMatchMedia = window.matchMedia;
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      writable: true,
      value: vi.fn().mockImplementation((query: string) => ({
        get matches() {
          return query === "(min-width: 1024px)" ? matchesDesktop : false;
        },
        media: query,
        addEventListener: (_: string, cb: (event: MediaQueryListEvent) => void) => listeners.add(cb),
        removeEventListener: (_: string, cb: (event: MediaQueryListEvent) => void) => listeners.delete(cb),
      })),
    });

    const onSetPageBookmark = vi.fn().mockResolvedValue(true);
    const progress: Progress = {
      readers: [{ user_id: "u1", edition_id: "e1", done: 1, total: 2, percent: 50 }],
      mine: {
        user_id: "u1",
        edition_id: "e1",
        done: 1,
        total: 2,
        percent: 50,
        current_chapter_id: "c2",
        current_chapter_title: "The Shadow",
        current_chapter_position: 1,
        version: "2",
        checked_chapter_ids: ["c1"],
      },
    };

    try {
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
          onSetPageBookmark={onSetPageBookmark}
        />,
      );

      // Start editing on mobile (<1024px)
      fireEvent.click(screen.getByRole("button", { name: "Add page" }));
      const mobileInput = screen.getByRole("textbox", { name: "Current page" });
      fireEvent.change(mobileInput, { target: { value: " 42 " } });

      // Simulate crossing the 1024px breakpoint
      matchesDesktop = true;
      for (const listener of listeners) {
        listener({ matches: true, media: "(min-width: 1024px)" } as MediaQueryListEvent);
      }

      // Active edit & draft survive resize and Save trims whitespace cleanly
      const desktopInput = await screen.findByRole("textbox", { name: "Current page" });
      expect(desktopInput).toHaveValue(" 42 ");
      fireEvent.click(screen.getByRole("button", { name: "Save" }));
      await waitFor(() => expect(onSetPageBookmark).toHaveBeenCalledWith("c2", 42));
    } finally {
      Object.defineProperty(window, "matchMedia", {
        configurable: true,
        writable: true,
        value: originalMatchMedia,
      });
    }
  });

  it("supports roving tabIndex and Home/End/Arrow keyboard navigation on mobile tabs (#29)", () => {
    render(
      <BookDetailDialog
        open
        onClose={() => {}}
        book={book}
        progress={{
          readers: [{ user_id: "u2", edition_id: "e1", done: 1, total: 2, percent: 50 }],
          mine: null,
        }}
        edition={edition}
        membersById={membersById}
        currentUserId="u1"
        canTrackProgress
      />,
    );

    const circleTab = screen.getByRole("tab", { name: /Reading Circle/ });
    const chaptersTab = screen.getByRole("tab", { name: /Chapters/ });

    expect(circleTab).toHaveAttribute("tabindex", "0");
    expect(chaptersTab).toHaveAttribute("tabindex", "-1");

    circleTab.focus();
    fireEvent.keyDown(circleTab, { key: "ArrowRight" });
    expect(chaptersTab).toHaveFocus();
    expect(chaptersTab).toHaveAttribute("aria-selected", "true");
    expect(chaptersTab).toHaveAttribute("tabindex", "0");
    expect(circleTab).toHaveAttribute("tabindex", "-1");

    fireEvent.keyDown(chaptersTab, { key: "Home" });
    expect(circleTab).toHaveFocus();
    expect(circleTab).toHaveAttribute("aria-selected", "true");

    fireEvent.keyDown(circleTab, { key: "End" });
    expect(chaptersTab).toHaveFocus();
    expect(chaptersTab).toHaveAttribute("aria-selected", "true");
  });

  it("manages focus, arrow navigation, and Tab close in Bookmark actions and Manage book menus (#29)", async () => {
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
        spaceId="s1"
        canTrackProgress
        canEditBooks
        canDeleteBooks
        onSetPosition={vi.fn()}
        onEditMetadata={vi.fn()}
        onEditChapters={vi.fn()}
      />,
    );

    // Manage book summary must NOT carry redundant aria-expanded
    const manageSummary = screen.getByText("Manage book").closest("summary")!;
    expect(manageSummary).not.toHaveAttribute("aria-expanded");

    fireEvent.click(manageSummary);
    const manageDetails = manageSummary.closest("details")!;
    const addEditionBtn = screen.getByRole("button", { name: "Add Edition" });
    const editDetailsBtn = screen.getByRole("button", { name: "Edit details" });
    const moveToTrashBtn = screen.getByRole("button", { name: "Move to Trash" });
    const deletePermanentlyBtn = screen.getByRole("button", { name: "Delete Permanently" });
    await waitFor(() => expect(addEditionBtn).toHaveFocus());

    fireEvent.keyDown(addEditionBtn, { key: "ArrowDown" });
    expect(editDetailsBtn).toHaveFocus();
    fireEvent.keyDown(editDetailsBtn, { key: "End" });
    expect(deletePermanentlyBtn).toHaveFocus();
    fireEvent.keyDown(deletePermanentlyBtn, { key: "Home" });
    expect(addEditionBtn).toHaveFocus();
    fireEvent.keyDown(addEditionBtn, { key: "ArrowUp" });
    expect(deletePermanentlyBtn).toHaveFocus();
    fireEvent.keyDown(deletePermanentlyBtn, { key: "ArrowUp" });
    expect(moveToTrashBtn).toHaveFocus();
    fireEvent.keyDown(moveToTrashBtn, { key: "Tab" });
    expect(manageDetails).not.toHaveAttribute("open");

    // Bookmark actions menu
    const bookmarkBtn = screen.getByRole("button", { name: "Bookmark actions" });
    fireEvent.click(bookmarkBtn);
    const markFinished = screen.getByRole("menuitem", { name: "Mark finished" });
    const resetProgress = screen.getByRole("menuitem", { name: "Reset progress" });
    await waitFor(() => expect(markFinished).toHaveFocus());

    fireEvent.keyDown(markFinished, { key: "ArrowDown" });
    expect(resetProgress).toHaveFocus();
    fireEvent.keyDown(resetProgress, { key: "Home" });
    expect(markFinished).toHaveFocus();
    fireEvent.keyDown(markFinished, { key: "End" });
    expect(resetProgress).toHaveFocus();
    fireEvent.keyDown(resetProgress, { key: "Tab" });
    expect(screen.queryByRole("menu", { name: "Bookmark actions" })).toBeNull();
  });

  it("scopes Escape inside search inputs, backward-jump confirmation, and friend preview; keeps focus-visible outlines (#29)", () => {
    const onClose = vi.fn();
    const progress: Progress = {
      readers: [
        { user_id: "u1", edition_id: "e1", done: 1, total: 2, percent: 50 },
        { user_id: "u2", edition_id: "e1", done: 1, total: 2, percent: 50 },
        { user_id: "u3", edition_id: "e1", done: 0, total: 2, percent: 0 },
        { user_id: "u4", edition_id: "e1", done: 0, total: 2, percent: 0 },
        { user_id: "u5", edition_id: "e1", done: 0, total: 2, percent: 0 },
        { user_id: "u6", edition_id: "e1", done: 0, total: 2, percent: 0 },
        { user_id: "u7", edition_id: "e1", done: 0, total: 2, percent: 0 },
      ],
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
        onClose={onClose}
        book={book}
        progress={progress}
        edition={edition}
        membersById={membersById}
        currentUserId="u1"
        canTrackProgress
        onSetPosition={vi.fn()}
      />,
    );

    const region = screen.getByRole("region", { name: "Earthsea" });

    // Chapter filter input: no focus:outline-none, uses focus-visible outline
    const chapterInput = screen.getByRole("textbox", { name: "Filter chapters" });
    expect(chapterInput.className).not.toContain("focus:outline-none");
    expect(chapterInput.className).toContain("focus-visible:outline-2");
    fireEvent.change(chapterInput, { target: { value: "Shadow" } });
    chapterInput.focus();
    fireEvent.keyDown(chapterInput, { key: "Escape" });
    expect(chapterInput).toHaveValue("");
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(chapterInput, { key: "Escape" });
    expect(chapterInput).not.toHaveFocus();
    expect(onClose).not.toHaveBeenCalled();

    // Reader filter input: no focus:outline-none, uses focus-visible outline
    fireEvent.click(screen.getByRole("button", { name: "View all 7 readers" }));
    const readerInput = screen.getByRole("textbox", { name: "Filter readers" });
    expect(readerInput.className).not.toContain("focus:outline-none");
    expect(readerInput.className).toContain("focus-visible:outline-2");
    fireEvent.change(readerInput, { target: { value: "Elena" } });
    readerInput.focus();
    fireEvent.keyDown(readerInput, { key: "Escape" });
    expect(readerInput).toHaveValue("");
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(readerInput, { key: "Escape" });
    expect(readerInput).not.toHaveFocus();
    expect(onClose).not.toHaveBeenCalled();

    // Escape cancels backward-jump confirmation before closing book
    fireEvent.click(screen.getByRole("button", { name: "Set A Warrior in the Mist as current chapter" }));
    expect(screen.getByText(/Move bookmark back to Ch\. 1\?/)).toBeInTheDocument();
    fireEvent.keyDown(region, { key: "Escape" });
    expect(screen.queryByText(/Move bookmark back to Ch\. 1\?/)).not.toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();

    // Escape exits friend preview before closing book
    const circleList = screen.getByRole("list", { name: "Reading circle members" });
    fireEvent.click(within(circleList).getByText("Omar Farouk").closest("button")!);
    expect(screen.getByText(/Omar Farouk's/)).toBeInTheDocument();
    fireEvent.keyDown(region, { key: "Escape" });
    expect(screen.queryByText(/Omar Farouk's/)).not.toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();

    // Final Escape closes the book
    fireEvent.keyDown(region, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("validates MAX_EDITION_LABEL_LENGTH (200) in AddEditionModal (#29)", async () => {
    render(
      <BookDetailDialog
        open
        onClose={() => {}}
        book={book}
        progress={{ readers: [], mine: null }}
        edition={edition}
        membersById={membersById}
        currentUserId="u1"
        spaceId="s1"
        canTrackProgress
        canAddBooks
      />,
    );

    fireEvent.click(screen.getByText("Manage book").closest("summary")!);
    fireEvent.click(screen.getByRole("button", { name: "Add Edition" }));

    const labelInput = screen.getByLabelText(/Edition label/);
    fireEvent.change(labelInput, { target: { value: "a".repeat(201) } });
    fireEvent.click(screen.getByRole("button", { name: "Add edition" }));
    expect(await screen.findByText("Edition label must be 200 characters or fewer.")).toBeInTheDocument();
  });

  it("links only public reading circle members to /u/{handle} without nesting inside button (#49)", () => {
    const onOpenPortfolio = vi.fn();
    const circleMembers: Record<string, Member> = {
      u1: {
        ...makeMember("u1", "Ada Lovelace"),
        profile: {
          id: "u1",
          display_name: "Ada Lovelace",
          avatar_url: null,
          handle: "ada-lovelace",
          portfolio_public: true,
        },
      },
      u2: {
        ...makeMember("u2", "Bob Private"),
        profile: {
          id: "u2",
          display_name: "Bob Private",
          avatar_url: null,
          handle: "secret-bob",
          portfolio_public: false,
        },
      },
    };
    const circleProgress: Progress = {
      readers: [
        { user_id: "u1", edition_id: edition.id, done: 1, total: 3, percent: 33 },
        { user_id: "u2", edition_id: edition.id, done: 2, total: 3, percent: 67 },
      ],
      mine: null,
    };

    render(
      <BookDetailDialog
        open
        onClose={() => {}}
        book={book}
        progress={circleProgress}
        edition={edition}
        membersById={circleMembers}
        currentUserId="u1"
        spaceId="s1"
        canTrackProgress
        onOpenPortfolio={onOpenPortfolio}
      />,
    );

    const adaLink = screen.getByRole("link", {
      name: "View Ada Lovelace's reading portfolio",
    });
    expect(adaLink).toHaveAttribute("href", "/u/ada-lovelace");
    expect(adaLink.closest("button")).toBeNull();
    expect(
      screen.queryByRole("link", { name: "View Bob Private's reading portfolio" }),
    ).not.toBeInTheDocument();
    expect(screen.queryByText("@secret-bob")).not.toBeInTheDocument();

    fireEvent.click(adaLink);
    expect(onOpenPortfolio).toHaveBeenCalledWith("ada-lovelace");
  });

  it("renders the full frosted-glass Book Detail layout when seated in the 3D library (#199)", () => {
    const onClose = vi.fn();
    const onToggleChapter = vi.fn();
    const onSelectEdition = vi.fn();
    const onSetStatus = vi.fn();
    const progress: Progress = {
      readers: [
        { user_id: "u1", edition_id: "e1", status: "reading", done: 1, total: 2, percent: 50, current_chapter_id: "c1" },
        { user_id: "u2", edition_id: "e1", status: "reading", done: 2, total: 2, percent: 100 },
      ],
      mine: {
        user_id: "u1",
        edition_id: "e1",
        status: "reading",
        done: 1,
        total: 2,
        percent: 50,
        current_chapter_id: "c1",
        checked_chapter_ids: ["c1"],
        version: "1",
      },
    };

    const { container } = render(
      <BookDetailDialog
        inLibrary
        open
        onClose={onClose}
        book={book}
        progress={progress}
        edition={edition}
        membersById={membersById}
        currentUserId="u1"
        spaceId="s1"
        canTrackProgress
        canEditBooks
        canDeleteBooks
        onToggleChapter={onToggleChapter}
        onSelectEdition={onSelectEdition}
        onSetStatus={onSetStatus}
        onStartManualReading={vi.fn()}
        onStopManualReading={vi.fn()}
      />,
    );

    // Frosted-glass layout surfaces over the 3D seated desk
    expect(container.querySelector(".library-desk-sheet")).toBeInTheDocument();
    expect(container.querySelector(".library-glass-bar")).toBeInTheDocument();
    expect(container.querySelectorAll(".library-glass-pane").length).toBeGreaterThanOrEqual(3);

    // Complete book detail controls are exposed directly (no barebones <select> fallback)
    expect(screen.getByRole("button", { name: "Stand up" })).toBeInTheDocument();
    expect(screen.getByText("Seated in the library")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Reading Circle" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Mark chapter 2 complete: The Shadow" })).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "Edition" })).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "Reading status" })).toBeInTheDocument();
    expect(screen.getByText("Manage book")).toBeInTheDocument();
    // Redundant "Take a chair in the room" box is omitted when already seated
    expect(screen.queryByText(/Reading a physical or external copy/i)).not.toBeInTheDocument();

    // Layered Escape closes Manage book popover before standing up
    fireEvent.click(screen.getByText("Manage book"));
    expect(screen.getByRole("button", { name: "Move to Trash" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Delete Permanently" })).toBeInTheDocument();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).toHaveBeenCalledOnce();
  });
});
