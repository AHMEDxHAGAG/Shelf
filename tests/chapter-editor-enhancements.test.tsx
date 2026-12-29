import "./setup-jest-dom";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { clearAccessToken, confirmSession, setAccessToken } from "../src/api/client";
import type { components } from "../src/api/generated/schema";
import {
  ChapterEditor,
  EditChaptersDialog,
  MAX_CHAPTERS,
  autoNumberChapterRows,
  buildAppendedChapterRows,
  buildReplacedChapterRows,
  createChapterRow,
  reorderChapterRows,
  type ChapterEditorRow,
} from "../src/features/chapters";
import { stripLeadingChapterNumber } from "../src/lib/toc";

type Edition = components["schemas"]["Edition"];
type TocSource = Edition["toc_source"];

function makeToken(sub: string): string {
  const payload = btoa(
    JSON.stringify({ sub, exp: Math.floor(Date.now() / 1000) + 3600 }),
  )
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
  return `h.${payload}.s`;
}

function StatefulChapterEditor({
  initialRows,
  initialSource = "manual",
  olEntries,
  onFetchChapters,
  onSnapshot,
}: {
  initialRows: ChapterEditorRow[];
  initialSource?: TocSource;
  olEntries?: { title: string; level: number; label?: string }[];
  onFetchChapters?: (signal: AbortSignal) => Promise<{
    chapters: readonly { title: string }[];
    source: "ol" | "catalog" | null;
  }>;
  onSnapshot?: (rows: ChapterEditorRow[], source: TocSource) => void;
}) {
  const [rows, setRows] = useState<ChapterEditorRow[]>(initialRows);
  const [source, setSource] = useState<TocSource>(initialSource);
  return (
    <ChapterEditor
      rows={rows}
      tocSource={source}
      olEntries={olEntries}
      onFetchChapters={onFetchChapters}
      onChange={(nextRows, nextSource) => {
        setRows(nextRows);
        setSource(nextSource);
        onSnapshot?.(nextRows, nextSource);
      }}
    />
  );
}

describe("chapter helper utilities", () => {
  it("strips unambiguous leading chapter prefixes without mangling real titles", () => {
    expect(stripLeadingChapterNumber("Chapter 1: Prologue")).toBe("Prologue");
    expect(stripLeadingChapterNumber("Ch. 2 - Awakening")).toBe("Awakening");
    expect(stripLeadingChapterNumber("Ch 12 — Storm")).toBe("Storm");
    expect(stripLeadingChapterNumber("1. Beginning")).toBe("Beginning");
    expect(stripLeadingChapterNumber("04) Finale")).toBe("Finale");
    expect(stripLeadingChapterNumber("5: Epilogue")).toBe("Epilogue");
    expect(stripLeadingChapterNumber("1984")).toBe("1984");
    expect(stripLeadingChapterNumber("Chapter 2")).toBe("Chapter 2");
    expect(stripLeadingChapterNumber("Fahrenheit 451")).toBe("Fahrenheit 451");
  });

  it("reorders rows without losing IDs or page ranges", () => {
    const a = createChapterRow("A", "id-a", 1, 10);
    const b = createChapterRow("B", "id-b", 11, 20);
    const c = createChapterRow("C", "id-c", 21, 30);

    const moved = reorderChapterRows([a, b, c], 2, 0);
    expect(moved.map((r) => [r.id, r.title, r.startPage, r.endPage])).toEqual([
      ["id-c", "C", "21", "30"],
      ["id-a", "A", "1", "10"],
      ["id-b", "B", "11", "20"],
    ]);

    expect(reorderChapterRows([a, b], -1, 1)).toEqual([a, b]);
    expect(reorderChapterRows([a, b], 0, 5)).toEqual([a, b]);
  });

  it("auto-numbers non-empty rows idempotently and skips blanks", () => {
    const r1 = createChapterRow("Chapter 2: Beta", "id-b", 11, 20);
    const r2 = createChapterRow("   ");
    const r3 = createChapterRow("1. Alpha", "id-a", 1, 10);

    const result = autoNumberChapterRows([r1, r2, r3]);
    expect(result.changed).toBe(true);
    expect(result.numberedCount).toBe(2);
    expect(result.rows.map((r) => [r.id, r.title, r.startPage, r.endPage])).toEqual([
      ["id-b", "Chapter 1: Beta", "11", "20"],
      [undefined, "   ", undefined, undefined],
      ["id-a", "Chapter 2: Alpha", "1", "10"],
    ]);

    const second = autoNumberChapterRows(result.rows);
    expect(second.changed).toBe(false);
  });

  it("builds appended rows preserving existing IDs/page ranges and dropping blank placeholders", () => {
    const existing = [
      createChapterRow("Saved Ch 1", "id-1", 1, 20),
      createChapterRow("   "),
    ];
    const appended = buildAppendedChapterRows(existing, ["New Ch 2", "New Ch 3"]);
    expect(appended.preservedCount).toBe(1);
    expect(appended.appendedCount).toBe(2);
    expect(appended.truncatedCount).toBe(0);
    expect(appended.rows.map((r) => [r.id, r.title, r.startPage, r.endPage])).toEqual([
      ["id-1", "Saved Ch 1", "1", "20"],
      [undefined, "New Ch 2", undefined, undefined],
      [undefined, "New Ch 3", undefined, undefined],
    ]);

    const full = Array.from({ length: MAX_CHAPTERS - 1 }, (_, i) => createChapterRow(`Ch ${i + 1}`, `id-${i}`));
    const overflow = buildAppendedChapterRows(full, ["Extra 1", "Extra 2", "Extra 3"]);
    expect(overflow.rows).toHaveLength(MAX_CHAPTERS);
    expect(overflow.appendedCount).toBe(1);
    expect(overflow.truncatedCount).toBe(2);
  });

  it("preserves hadStartPage/hadEndPage flags on matched rows during replace", () => {
    const existing = [{ ...createChapterRow("Dune", "id-1", 1, 50), startPage: "", endPage: "" }];
    const replaced = buildReplacedChapterRows(existing, ["dune"]);
    expect(replaced.rows[0]?.id).toBe("id-1");
    expect(replaced.rows[0]?.hadStartPage).toBe(true);
    expect(replaced.rows[0]?.hadEndPage).toBe(true);
  });
});

describe("ChapterEditor UX enhancements", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    clearAccessToken();
  });

  it("aborts an in-flight catalog search when the reader edits a chapter", () => {
    const fetch = vi.fn((_signal: AbortSignal) => new Promise<never>(() => {}));
    render(<StatefulChapterEditor initialRows={[createChapterRow("Draft")]} onFetchChapters={fetch} />);
    fireEvent.click(screen.getByRole("button", { name: /fetch chapters/i }));
    const signal = fetch.mock.calls[0]![0];
    expect(signal.aborted).toBe(false);
    fireEvent.change(screen.getByDisplayValue("Draft"), { target: { value: "My edit" } });
    expect(signal.aborted).toBe(true);
  });

  it("reorders chapters via drag-and-drop and preserves IDs/page ranges with aria-live announcement", () => {
    let latestRows: ChapterEditorRow[] = [];
    render(
      <StatefulChapterEditor
        initialRows={[
          createChapterRow("First", "c1", 1, 10),
          createChapterRow("Second", "c2", 11, 20),
          createChapterRow("Third", "c3", 21, 30),
        ]}
        onSnapshot={(rows) => {
          latestRows = rows;
        }}
      />,
    );

    const listItems = screen.getAllByRole("listitem");
    expect(listItems).toHaveLength(3);

    const dt = {
      effectAllowed: "move",
      dropEffect: "move",
      setData: vi.fn(),
      getData: vi.fn(() => ""),
    };
    fireEvent.dragStart(listItems[2]!, { dataTransfer: dt });
    fireEvent.dragOver(listItems[0]!, { dataTransfer: dt });
    fireEvent.drop(listItems[0]!, { dataTransfer: dt });

    expect(latestRows.map((r) => [r.id, r.title, r.startPage, r.endPage])).toEqual([
      ["c3", "Third", "21", "30"],
      ["c1", "First", "1", "10"],
      ["c2", "Second", "11", "20"],
    ]);
    expect(screen.getByRole("status")).toHaveTextContent(/moved "Third" to position 1 of 3/i);
  });

  it("ignores dragStart originating from text inputs", () => {
    let latestRows: ChapterEditorRow[] = [];
    render(
      <StatefulChapterEditor
        initialRows={[
          createChapterRow("First", "c1"),
          createChapterRow("Second", "c2"),
        ]}
        onSnapshot={(rows) => {
          latestRows = rows;
        }}
      />,
    );

    const input1 = screen.getByLabelText("Chapter 1 title");
    const cancelled = !fireEvent.dragStart(input1);
    expect(cancelled).toBe(true);
    fireEvent.drop(screen.getAllByRole("listitem")[1]!);
    expect(latestRows).toHaveLength(0);
  });

  it("reorders chapters via Alt+Arrow keyboard shortcuts and Space grab mode with Escape cancel", () => {
    let latestRows: ChapterEditorRow[] = [];
    render(
      <StatefulChapterEditor
        initialRows={[
          createChapterRow("One", "c1"),
          createChapterRow("Two", "c2"),
          createChapterRow("Three", "c3"),
        ]}
        onSnapshot={(rows) => {
          latestRows = rows;
        }}
      />,
    );

    // Alt+ArrowDown on chapter 1 title input moves it to position 2
    fireEvent.keyDown(screen.getByLabelText("Chapter 1 title"), { key: "ArrowDown", altKey: true });
    expect(latestRows.map((r) => r.title)).toEqual(["Two", "One", "Three"]);
    expect(screen.getByRole("status")).toHaveTextContent(/moved "One" to position 2 of 3/i);

    // Space grab mode on handle: pick up "One" at index 1, move down, drop with Space
    const handle2 = screen.getByRole("button", { name: "Drag to reorder chapter 2" });
    fireEvent.keyDown(handle2, { key: " " });
    expect(handle2).toHaveAttribute("aria-pressed", "true");
    fireEvent.keyDown(handle2, { key: "ArrowDown" });
    expect(latestRows.map((r) => r.title)).toEqual(["Two", "Three", "One"]);
    const handle3 = screen.getByRole("button", { name: "Drag to reorder chapter 3" });
    fireEvent.keyDown(handle3, { key: " " });
    expect(handle3).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByRole("status")).toHaveTextContent(/dropped "One" at position 3 of 3/i);

    // Escape cancels grab and restores pre-grab order
    fireEvent.keyDown(handle3, { key: " " });
    fireEvent.keyDown(handle3, { key: "ArrowUp" });
    expect(latestRows.map((r) => r.title)).toEqual(["Two", "One", "Three"]);
    fireEvent.keyDown(screen.getByRole("button", { name: "Drag to reorder chapter 2" }), { key: "Escape" });
    expect(latestRows.map((r) => r.title)).toEqual(["Two", "Three", "One"]);
  });

  it("supports multi-select delete with undo, auto-number with undo, and insert at position", () => {
    let latestRows: ChapterEditorRow[] = [];
    render(
      <StatefulChapterEditor
        initialRows={[
          createChapterRow("Prologue", "c1", 1, 10),
          createChapterRow("The Gate", "c2", 11, 20),
          createChapterRow("The Desert", "c3", 21, 30),
        ]}
        onSnapshot={(rows) => {
          latestRows = rows;
        }}
      />,
    );

    // Multi-select chapters 1 and 3 and delete
    fireEvent.click(screen.getByLabelText("Select chapter 1"));
    fireEvent.click(screen.getByLabelText("Select chapter 3"));
    expect(screen.getByText("2 selected")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Delete selected chapters" }));

    expect(latestRows.map((r) => [r.id, r.title])).toEqual([["c2", "The Gate"]]);
    expect(screen.getByRole("status", { name: /undo last bulk chapter action/i })).toHaveTextContent(
      /removed 2 chapters/i,
    );

    // Undo restores exact rows including IDs and page ranges
    fireEvent.click(screen.getByRole("button", { name: /undo/i }));
    expect(latestRows.map((r) => [r.id, r.title, r.startPage, r.endPage])).toEqual([
      ["c1", "Prologue", "1", "10"],
      ["c2", "The Gate", "11", "20"],
      ["c3", "The Desert", "21", "30"],
    ]);

    // Auto-number and undo
    fireEvent.click(screen.getByRole("button", { name: "Auto-number chapters" }));
    expect(latestRows.map((r) => r.title)).toEqual([
      "Chapter 1: Prologue",
      "Chapter 2: The Gate",
      "Chapter 3: The Desert",
    ]);
    fireEvent.click(screen.getByRole("button", { name: /undo/i }));
    expect(latestRows.map((r) => r.title)).toEqual(["Prologue", "The Gate", "The Desert"]);

    // Insert at position 2
    fireEvent.click(screen.getByRole("button", { name: /insert at/i }));
    const posInput = screen.getByLabelText(/insert at position/i);
    fireEvent.change(posInput, { target: { value: "2" } });
    fireEvent.click(screen.getByRole("button", { name: /^insert$/i }));
    expect(latestRows.map((r) => r.title)).toEqual(["Prologue", "", "The Gate", "The Desert"]);
  });

  it("supports Append vs Replace mode for Paste TOC, Open Library, and Fetch preserving IDs/page ranges", async () => {
    let latestRows: ChapterEditorRow[] = [];
    let latestSource: TocSource = "manual";
    render(
      <StatefulChapterEditor
        initialRows={[
          createChapterRow("Book One", "c1", 1, 100),
          createChapterRow("Book Two", "c2", 101, 200),
        ]}
        olEntries={[{ title: "OL Appendix", level: 0 }]}
        onFetchChapters={async () => ({
          chapters: [{ title: "Fetched Bonus" }],
          source: "ol",
        })}
        onSnapshot={(rows, src) => {
          latestRows = rows;
          latestSource = src;
        }}
      />,
    );

    // Paste TOC in Append mode keeps existing IDs & page ranges with no replace confirmation
    fireEvent.click(screen.getByRole("tab", { name: "Paste TOC" }));
    fireEvent.click(screen.getByRole("radio", { name: "Append" }));
    fireEvent.change(screen.getByRole("textbox", { name: /paste table of contents/i }), {
      target: { value: "Book Three\nBook Four" },
    });
    fireEvent.click(screen.getByRole("button", { name: /append parsed chapters/i }));

    expect(screen.queryByRole("alert", { name: /confirm replacing chapters/i })).not.toBeInTheDocument();
    expect(latestSource).toBe("paste");
    expect(latestRows.map((r) => [r.id, r.title, r.startPage, r.endPage])).toEqual([
      ["c1", "Book One", "1", "100"],
      ["c2", "Book Two", "101", "200"],
      [undefined, "Book Three", undefined, undefined],
      [undefined, "Book Four", undefined, undefined],
    ]);

    // Open Library in Append mode preserves existing rows
    fireEvent.click(screen.getByRole("tab", { name: "Open Library" }));
    fireEvent.click(screen.getByRole("button", { name: /append open library chapters/i }));
    expect(latestSource).toBe("ol");
    expect(latestRows).toHaveLength(5);
    expect(latestRows[0]?.id).toBe("c1");
    expect(latestRows[4]?.title).toBe("OL Appendix");

    // Fetch in Append mode keeps existing rows and appends fetched chapter
    fireEvent.click(screen.getByRole("button", { name: /fetch chapters/i }));
    await waitFor(() => expect(latestRows).toHaveLength(6));
    expect(latestRows[5]?.title).toBe("Fetched Bonus");
    expect(latestRows[1]?.id).toBe("c2");
    expect(latestRows[1]?.startPage).toBe("101");

    // Switch back to Replace mode and confirm replacing preserves matching IDs & page ranges
    fireEvent.click(screen.getByRole("radio", { name: "Replace" }));
    fireEvent.click(screen.getByRole("tab", { name: "Paste TOC" }));
    fireEvent.change(screen.getByRole("textbox", { name: /paste table of contents/i }), {
      target: { value: "book two\nNew Epilogue" },
    });
    fireEvent.click(screen.getByRole("button", { name: /use parsed chapters/i }));
    const confirmBox = await screen.findByRole("alert", { name: /confirm replacing chapters/i });
    fireEvent.click(within(confirmBox).getByRole("button", { name: /replace chapters/i }));

    expect(latestRows.map((r) => [r.id, r.title, r.startPage, r.endPage])).toEqual([
      ["c2", "book two", "101", "200"],
      [undefined, "New Epilogue", undefined, undefined],
    ]);
  });

  it("saves reordered and appended chapters with preserved IDs and page ranges in EditChaptersDialog", async () => {
    confirmSession("u1", setAccessToken(makeToken("u1"), "u1"));
    const edition: Edition = {
      id: "e1",
      label: "Paperback",
      isbn13: null,
      ol_edition_id: null,
      pages: 300,
      toc_source: "manual",
      version: "1",
      total: 2,
      chapters: [
        { id: "c1", title: "Ch 1", position: 0, start_page: 1, end_page: 50 },
        { id: "c2", title: "Ch 2", position: 1, start_page: 51, end_page: 120 },
      ],
    };

    let savedBody: unknown = null;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const req = input instanceof Request ? input : new Request(input, init);
        savedBody = await req.json();
        return Response.json({ ...edition, version: "2" });
      }),
    );

    const onClose = vi.fn();
    render(
      <EditChaptersDialog
        open
        onClose={onClose}
        spaceId="s1"
        bookId="b1"
        edition={edition}
        onSaved={vi.fn()}
      />,
    );

    // Escape during handle grab mode cancels reorder without closing dialog
    const handle1 = screen.getByRole("button", { name: "Drag to reorder chapter 1" });
    fireEvent.keyDown(handle1, { key: " " });
    fireEvent.keyDown(handle1, { key: "Escape" });
    expect(onClose).not.toHaveBeenCalled();

    // Append chapter via Paste TOC and save
    fireEvent.click(screen.getByRole("tab", { name: "Paste TOC" }));
    fireEvent.click(screen.getByRole("radio", { name: "Append" }));
    fireEvent.change(screen.getByRole("textbox", { name: /paste table of contents/i }), {
      target: { value: "Ch 3" },
    });
    fireEvent.click(screen.getByRole("button", { name: /append parsed chapters/i }));
    fireEvent.click(screen.getByRole("button", { name: /save chapters/i }));

    await waitFor(() => expect(savedBody).not.toBeNull());
    expect(savedBody).toEqual({
      version: "1",
      toc_source: "paste",
      chapters: [
        { id: "c1", title: "Ch 1", start_page: 1, end_page: 50 },
        { id: "c2", title: "Ch 2", start_page: 51, end_page: 120 },
        { title: "Ch 3" },
      ],
    });
  });
});
