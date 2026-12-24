import "./setup-jest-dom";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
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
    expect(screen.getByText("2 readers")).toBeInTheDocument();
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

  it("collapses Zone 2 for solo readers, renders chapter bookmark buttons, and calls onToggleChapter", () => {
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

    // Solo reader collapses Reading Circle column and shows concise 1-line note
    expect(screen.queryByRole("heading", { name: "Reading Circle" })).not.toBeInTheDocument();
    expect(
      screen.getByText(
        "Reading solo — invite friends from Space settings to follow each other's chapters.",
      ),
    ).toBeInTheDocument();

    expect(screen.getByText("1/2")).toBeInTheDocument();
    // Solo readers still get an always-visible progress summary: pinned card at
    // the top of the book column plus a mini bar in the pinned chapters header.
    expect(screen.getByText("Your progress")).toBeInTheDocument();
    expect(
      screen.getByRole("region", { name: "Your reading progress" }),
    ).toHaveClass("sticky");
    expect(screen.getAllByText("50%").length).toBeGreaterThan(0);
    expect(screen.getByRole("progressbar", { name: "Your reading progress" })).toHaveAttribute(
      "aria-valuenow",
      "50",
    );
    expect(screen.getByText(/1\/2 chapters · Ch\. 2 of 2/)).toBeInTheDocument();
    // Narrow-column regression: titles wrap by word, not character-by-character,
    // and the hover-only Set bookmark button reserves no layout width.
    expect(screen.getByText("A Warrior in the Mist")).not.toHaveClass("wrap-anywhere");
    expect(screen.getByText("A Warrior in the Mist")).toHaveClass("break-words");
    const ch1 = screen.getByRole("button", {
      name: "Remove bookmark from chapter 1: A Warrior in the Mist",
    });
    const ch2 = screen.getByRole("button", {
      name: "Bookmark chapter 2: The Shadow",
    });
    expect(ch1).toHaveAttribute("aria-pressed", "true");
    expect(ch1.querySelector("svg")).toHaveClass("fill-current");
    expect(ch1.querySelector("svg")).toHaveClass("bookmark-pop");
    expect(ch2).toHaveAttribute("aria-pressed", "false");
    expect(ch2.querySelector("svg")).not.toHaveClass("fill-current");

    fireEvent.click(ch2);
    expect(onToggleChapter).toHaveBeenCalledWith("c2", true);

    fireEvent.click(ch1);
    expect(onToggleChapter).toHaveBeenCalledWith("c1", false);
  });

  it("flips aria-pressed and label from Bookmark to Remove bookmark when a chapter becomes checked", () => {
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
      name: "Bookmark chapter 1: A Warrior in the Mist",
    });
    expect(off).toHaveAttribute("aria-pressed", "false");
    expect(off.querySelector("svg")).not.toHaveClass("fill-current");

    rerender(tree(makeProgress(["c1"])));
    const on = screen.getByRole("button", {
      name: "Remove bookmark from chapter 1: A Warrior in the Mist",
    });
    expect(on).toHaveAttribute("aria-pressed", "true");
    expect(on.querySelector("svg")).toHaveClass("fill-current");
    expect(on.querySelector("svg")).toHaveClass("bookmark-pop");
  });

  it("disables bookmark buttons when not interactive and blocks toggles while pending or busy", () => {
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
      name: "Remove bookmark from chapter 1: A Warrior in the Mist",
    });
    expect(disabledBtn).toBeDisabled();
    expect(disabledBtn).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(disabledBtn);
    expect(onToggleChapter).not.toHaveBeenCalled();

    // Pending chapter: not disabled attribute, but aria-disabled and click is a no-op.
    rerender(tree({ canTrackProgress: true, pending: ["c2"] }));
    const pendingBtn = screen.getByRole("button", {
      name: "Bookmark chapter 2: The Shadow",
    });
    expect(pendingBtn).not.toBeDisabled();
    expect(pendingBtn).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(pendingBtn);
    expect(onToggleChapter).not.toHaveBeenCalled();

    // Busy progress sync: same guard.
    rerender(tree({ canTrackProgress: true, progressBusy: true }));
    const busyBtn = screen.getByRole("button", {
      name: "Bookmark chapter 2: The Shadow",
    });
    expect(busyBtn).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(busyBtn);
    expect(onToggleChapter).not.toHaveBeenCalled();
  });

  it("filters chapters with All/Bookmarked pills combined with the text filter", () => {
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
    const bookmarkedPill = within(pills).getByRole("button", { name: "Bookmarked (1)" });
    expect(allPill).toHaveAttribute("aria-pressed", "true");
    expect(bookmarkedPill).toHaveAttribute("aria-pressed", "false");

    const chaptersList = screen.getByRole("list", { name: "Chapters" });
    expect(within(chaptersList).getAllByRole("listitem")).toHaveLength(2);

    // Bookmarked pill restricts to checked chapters only and updates aria-pressed.
    fireEvent.click(bookmarkedPill);
    expect(bookmarkedPill).toHaveAttribute("aria-pressed", "true");
    expect(allPill).toHaveAttribute("aria-pressed", "false");
    expect(within(chaptersList).getAllByRole("listitem")).toHaveLength(1);
    expect(within(chaptersList).getByText("A Warrior in the Mist")).toBeInTheDocument();
    expect(within(chaptersList).queryByText("The Shadow")).not.toBeInTheDocument();

    // Text filter ANDs with the pill: matching bookmarked chapter stays visible.
    const filterInput = screen.getByRole("textbox", { name: "Filter chapters" });
    fireEvent.change(filterInput, { target: { value: "Warrior" } });
    expect(within(chaptersList).getByText("A Warrior in the Mist")).toBeInTheDocument();

    // ...and a non-bookmarked match yields bookmark-aware empty copy.
    fireEvent.change(filterInput, { target: { value: "Shadow" } });
    expect(screen.getByText(/No bookmarked chapters match/)).toBeInTheDocument();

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
      screen.queryByRole("button", { name: /^(Bookmark|Remove bookmark) chapter/ }),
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
});
