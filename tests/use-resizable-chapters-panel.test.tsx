import "./setup-jest-dom";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { components } from "../src/api/generated/schema";
import { BookDetailDialog } from "../src/features/bookDetail";
import {
  CHAPTERS_PANEL_MIN_WIDTH,
  CHAPTERS_PANEL_STORAGE_KEY,
  DOSSIER_WIDTH,
  READING_CIRCLE_MIN_WIDTH,
  clampChaptersPanelWidth,
  getMaxChaptersPanelWidth,
  parseStoredChaptersPanelWidth,
  useResizableChaptersPanel,
} from "../src/features/bookDetail/useResizableChaptersPanel";

type Book = components["schemas"]["Book"];
type Edition = components["schemas"]["Edition"];
type Member = components["schemas"]["Member"];
type Progress = components["schemas"]["Progress"];

function rect(width: number, height = 600): DOMRect {
  return {
    width,
    height,
    x: 0,
    y: 0,
    top: 0,
    left: 0,
    right: width,
    bottom: height,
    toJSON: () => ({}),
  } as DOMRect;
}

function mockElementWidth(element: HTMLElement, width: number) {
  return vi.spyOn(element, "getBoundingClientRect").mockReturnValue(rect(width));
}

function mockXlViewport(matches: boolean) {
  vi.stubGlobal(
    "matchMedia",
    vi.fn().mockImplementation((query: string) => ({
      matches,
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(() => false),
    })),
  );
}

function Harness({ layout }: { layout?: "three-column" | "two-column" }) {
  const resize = useResizableChaptersPanel({ layout });
  return (
    <div>
      <div ref={resize.containerRef} data-testid="grid">
        <section ref={resize.panelRef} data-testid="panel">
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label="Resize chapters panel"
            aria-valuemin={CHAPTERS_PANEL_MIN_WIDTH}
            aria-valuemax={resize.maxWidth}
            aria-valuenow={resize.ariaValueNow}
            tabIndex={0}
            data-testid="handle"
            onPointerDown={resize.handlePointerDown}
            onKeyDown={resize.handleKeyDown}
          />
        </section>
      </div>
      <output data-testid="width">{resize.width ?? "auto"}</output>
      <output data-testid="template">{resize.gridTemplateColumns ?? "none"}</output>
      <output data-testid="dragging">{String(resize.isDragging)}</output>
      <output data-testid="xl">{String(resize.isXlViewport)}</output>
    </div>
  );
}

beforeEach(() => {
  window.localStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.localStorage.clear();
  document.body.style.userSelect = "";
  document.body.style.cursor = "";
});

describe("clampChaptersPanelWidth", () => {
  it("clamps to the 280px minimum", () => {
    expect(clampChaptersPanelWidth(100, 1000)).toBe(280);
    expect(clampChaptersPanelWidth(280, 1000)).toBe(280);
  });

  it("clamps to 55% of the container width when remaining space allows", () => {
    expect(getMaxChaptersPanelWidth(1400)).toBe(770);
    expect(clampChaptersPanelWidth(900, 1400)).toBe(770);
    expect(clampChaptersPanelWidth(500, 1400)).toBe(500);
  });

  it("caps max width so the 3 xl columns never overflow at 1280-1429px viewports (#19)", () => {
    // At 1000px container: 1000 - 320 - 280 = 400 (< 550)
    expect(getMaxChaptersPanelWidth(1000)).toBe(400);
    expect(clampChaptersPanelWidth(900, 1000)).toBe(400);

    // At 1280px viewport (1184px inner container with 96px xl padding)
    const max1280 = getMaxChaptersPanelWidth(1184);
    expect(max1280).toBe(1184 - READING_CIRCLE_MIN_WIDTH - DOSSIER_WIDTH);
    expect(max1280 + READING_CIRCLE_MIN_WIDTH + DOSSIER_WIDTH).toBeLessThanOrEqual(1184);

    // At 1400px viewport (1304px inner container with 96px xl padding)
    const max1400 = getMaxChaptersPanelWidth(1304);
    expect(max1400).toBe(1304 - READING_CIRCLE_MIN_WIDTH - DOSSIER_WIDTH);
    expect(max1400 + READING_CIRCLE_MIN_WIDTH + DOSSIER_WIDTH).toBeLessThanOrEqual(1304);
  });

  it("keeps the minimum when 55% of a small container is below it", () => {
    expect(getMaxChaptersPanelWidth(400)).toBe(280);
    expect(clampChaptersPanelWidth(500, 400)).toBe(280);
  });

  it("skips the upper bound when the container width is unknown", () => {
    expect(clampChaptersPanelWidth(700, 0)).toBe(700);
    expect(clampChaptersPanelWidth(700)).toBe(700);
  });

  it("falls back to the minimum for non-finite requests and rounds", () => {
    expect(clampChaptersPanelWidth(Number.NaN, 1400)).toBe(280);
    expect(clampChaptersPanelWidth(Number.POSITIVE_INFINITY, 1400)).toBe(280);
    expect(clampChaptersPanelWidth(400.6, 1400)).toBe(401);
  });
});

describe("parseStoredChaptersPanelWidth", () => {
  it("returns null for missing, empty, or invalid values", () => {
    expect(parseStoredChaptersPanelWidth(null)).toBeNull();
    expect(parseStoredChaptersPanelWidth(undefined)).toBeNull();
    expect(parseStoredChaptersPanelWidth("")).toBeNull();
    expect(parseStoredChaptersPanelWidth("abc")).toBeNull();
    expect(parseStoredChaptersPanelWidth("NaN")).toBeNull();
  });

  it("returns null (auto) for values below the minimum", () => {
    expect(parseStoredChaptersPanelWidth("120")).toBeNull();
    expect(parseStoredChaptersPanelWidth("279")).toBeNull();
  });

  it("parses plain and px-suffixed widths", () => {
    expect(parseStoredChaptersPanelWidth("480")).toBe(480);
    expect(parseStoredChaptersPanelWidth("480px")).toBe(480);
    expect(parseStoredChaptersPanelWidth(" 320 ")).toBe(320);
  });

  it("clamps against the container when known", () => {
    expect(parseStoredChaptersPanelWidth("900", 1400)).toBe(770);
    expect(parseStoredChaptersPanelWidth("900", 1000)).toBe(400);
    expect(parseStoredChaptersPanelWidth("900", 0)).toBe(900);
  });
});

describe("useResizableChaptersPanel hook", () => {
  it("starts at auto and applies no inline grid template by default", () => {
    render(<Harness />);
    expect(screen.getByTestId("width")).toHaveTextContent("auto");
    expect(screen.getByTestId("template")).toHaveTextContent("none");
  });

  it("reads a persisted width back on mount", () => {
    window.localStorage.setItem(CHAPTERS_PANEL_STORAGE_KEY, "520");
    render(<Harness />);
    expect(screen.getByTestId("width")).toHaveTextContent("520");
  });

  it("falls back to auto for an invalid persisted width", () => {
    window.localStorage.setItem(CHAPTERS_PANEL_STORAGE_KEY, "120");
    render(<Harness />);
    expect(screen.getByTestId("width")).toHaveTextContent("auto");
  });

  it("adjusts by 16px with arrow keys and persists to localStorage", () => {
    render(<Harness />);
    mockElementWidth(screen.getByTestId("panel"), 400);
    mockElementWidth(screen.getByTestId("grid"), 1400);
    const handle = screen.getByTestId("handle");

    fireEvent.keyDown(handle, { key: "ArrowRight" });
    expect(screen.getByTestId("width")).toHaveTextContent("416");
    expect(window.localStorage.getItem(CHAPTERS_PANEL_STORAGE_KEY)).toBe("416");

    fireEvent.keyDown(handle, { key: "ArrowLeft" });
    expect(screen.getByTestId("width")).toHaveTextContent("400");
    expect(window.localStorage.getItem(CHAPTERS_PANEL_STORAGE_KEY)).toBe("400");
  });

  it("supports Home (min) and End (max) keyboard resizes", () => {
    window.localStorage.setItem(CHAPTERS_PANEL_STORAGE_KEY, "520");
    render(<Harness />);
    mockElementWidth(screen.getByTestId("panel"), 400);
    mockElementWidth(screen.getByTestId("grid"), 1400);
    const handle = screen.getByTestId("handle");

    fireEvent.keyDown(handle, { key: "Home" });
    expect(screen.getByTestId("width")).toHaveTextContent("280");
    expect(window.localStorage.getItem(CHAPTERS_PANEL_STORAGE_KEY)).toBe("280");

    fireEvent.keyDown(handle, { key: "End" });
    expect(screen.getByTestId("width")).toHaveTextContent("770");
    expect(window.localStorage.getItem(CHAPTERS_PANEL_STORAGE_KEY)).toBe("770");

    // Already at max: ArrowRight stays clamped.
    fireEvent.keyDown(handle, { key: "ArrowRight" });
    expect(screen.getByTestId("width")).toHaveTextContent("770");
  });

  it("drags with pointer events, sets body styles while dragging, and persists", () => {
    render(<Harness />);
    mockElementWidth(screen.getByTestId("panel"), 400);
    mockElementWidth(screen.getByTestId("grid"), 1400);
    const handle = screen.getByTestId("handle");

    fireEvent.pointerDown(handle, { button: 0, clientX: 400, pointerId: 1 });
    expect(screen.getByTestId("dragging")).toHaveTextContent("true");
    expect(document.body.style.userSelect).toBe("none");
    expect(document.body.style.cursor).toBe("col-resize");

    fireEvent.pointerMove(window, { clientX: 500 });
    expect(screen.getByTestId("width")).toHaveTextContent("500");
    expect(window.localStorage.getItem(CHAPTERS_PANEL_STORAGE_KEY)).toBe("500");

    // Dragging far left clamps at the minimum.
    fireEvent.pointerMove(window, { clientX: 0 });
    expect(screen.getByTestId("width")).toHaveTextContent("280");

    fireEvent.pointerUp(window, { clientX: 0 });
    expect(screen.getByTestId("dragging")).toHaveTextContent("false");
    expect(document.body.style.userSelect).toBe("");
    expect(document.body.style.cursor).toBe("");
    expect(window.localStorage.getItem(CHAPTERS_PANEL_STORAGE_KEY)).toBe("280");
  });

  it("emits an xl-only inline grid template for the three-column layout", () => {
    mockXlViewport(true);
    window.localStorage.setItem(CHAPTERS_PANEL_STORAGE_KEY, "520");
    render(<Harness />);
    expect(screen.getByTestId("xl")).toHaveTextContent("true");
    expect(screen.getByTestId("template")).toHaveTextContent(
      "520px minmax(320px,1fr) 280px",
    );
  });

  it("emits a two-column template in the solo layout at xl", () => {
    mockXlViewport(true);
    window.localStorage.setItem(CHAPTERS_PANEL_STORAGE_KEY, "520");
    render(<Harness layout="two-column" />);
    expect(screen.getByTestId("template")).toHaveTextContent("520px 280px");
  });

  it("emits no inline template below xl even with a persisted width", () => {
    mockXlViewport(false);
    window.localStorage.setItem(CHAPTERS_PANEL_STORAGE_KEY, "520");
    render(<Harness />);
    expect(screen.getByTestId("xl")).toHaveTextContent("false");
    expect(screen.getByTestId("template")).toHaveTextContent("none");
    expect(screen.getByTestId("width")).toHaveTextContent("520");
  });
});

// --- Dialog-level layout assertions (real BookDetailDialog markup) ---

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
  ],
};

const edition: Edition = {
  ...book.editions[0]!,
  chapters: [
    { id: "c1", title: "A Warrior in the Mist", position: 0 },
    { id: "c2", title: "The Shadow", position: 1 },
  ],
};

const progressWithCircle: Progress = {
  readers: [
    { user_id: "u2", edition_id: "e1", done: 1, total: 2, percent: 50 },
    { user_id: "u1", edition_id: "e1", done: 0, total: 2, percent: 0 },
  ],
  mine: null,
};

function renderDialog() {
  return render(
    <BookDetailDialog
      open
      onClose={() => {}}
      book={book}
      progress={progressWithCircle}
      edition={edition}
      membersById={membersById}
      currentUserId="u1"
      canTrackProgress
    />,
  );
}

describe("BookDetailDialog resize handle + sticky Reading Circle", () => {
  it("renders the chapters resize handle as a vertical separator hidden below xl", () => {
    renderDialog();
    const handle = screen.getByTestId("chapters-resize-handle");
    expect(handle).toHaveAttribute("role", "separator");
    expect(handle).toHaveAttribute("aria-orientation", "vertical");
    expect(handle).toHaveAttribute("aria-label", "Resize chapters panel");
    expect(handle).toHaveAttribute("aria-valuemin", "280");
    expect(handle).toHaveAttribute("tabindex", "0");
    expect(handle).toHaveClass("hidden");
    expect(handle).toHaveClass("xl:flex");
    expect(handle).toHaveClass("cursor-col-resize");
    expect(
      screen.getByRole("separator", { name: "Resize chapters panel" }),
    ).toBeInTheDocument();
  });

  it("resizes the chapters column with arrow keys on the dialog handle", () => {
    renderDialog();
    const handle = screen.getByTestId("chapters-resize-handle");
    const panel = handle.parentElement!;
    mockElementWidth(panel, 400);

    fireEvent.keyDown(handle, { key: "ArrowRight" });
    expect(window.localStorage.getItem(CHAPTERS_PANEL_STORAGE_KEY)).toBe("416");
    expect(handle).toHaveAttribute("aria-valuenow", "416");
  });

  it("exposes live measured panel width in ariaValueNow when auto-sized (#19)", () => {
    const origGetBoundingClientRect = HTMLElement.prototype.getBoundingClientRect;
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
      this: HTMLElement,
    ) {
      if (this.dataset?.testid === "panel") return rect(468);
      if (this.dataset?.testid === "grid") return rect(1280);
      return origGetBoundingClientRect.call(this);
    });
    render(<Harness />);
    expect(screen.getByTestId("handle")).toHaveAttribute("aria-valuenow", "468");
  });

  it("resets custom width on double-click of the dialog resize handle (#19)", () => {
    window.localStorage.setItem(CHAPTERS_PANEL_STORAGE_KEY, "520");
    renderDialog();
    const handle = screen.getByTestId("chapters-resize-handle");
    expect(handle).toHaveAttribute("aria-valuenow", "520");

    fireEvent.doubleClick(handle);
    expect(window.localStorage.getItem(CHAPTERS_PANEL_STORAGE_KEY)).toBeNull();
    expect(handle).toHaveAttribute("aria-valuenow", "280");
  });

  it("makes the Reading Circle sticky below the 52px navbar at lg (#20)", () => {
    renderDialog();
    const heading = screen.getByRole("heading", { name: "Reading Circle" });
    expect(heading).toBeInTheDocument();

    const section = heading.closest("section");
    expect(section).not.toBeNull();
    expect(section!.className).toContain("lg:sticky");
    expect(section!.className).toContain("lg:top-13");
    expect(section!.className).toContain("lg:self-start");
    // Independent-pane scrolling is preserved.
    expect(section!.className).toContain("lg:overflow-y-auto");
  });

  it("constrains Zone 1 dossier height at lg and offsets mobile sticky chapters header (#19, #20)", () => {
    renderDialog();
    const aside = screen.getByRole("heading", { name: "Earthsea" }).closest("aside");
    expect(aside).not.toBeNull();
    expect(aside!.className).toContain("lg:max-h-[42dvh]");
    expect(aside!.className).toContain("lg:overflow-y-auto");
    expect(aside!.className).toContain("xl:max-h-none");

    const chaptersHeading = screen.getByRole("heading", { name: "Your bookmark" });
    const stickyHeader = chaptersHeading.closest("div.shrink-0");
    expect(stickyHeader).not.toBeNull();
    expect(stickyHeader!.className).toContain("max-lg:sticky");
    expect(stickyHeader!.className).toContain("max-lg:top-13");
  });

  it("keeps the default grid classes (no inline template) at non-xl widths", () => {
    window.localStorage.setItem(CHAPTERS_PANEL_STORAGE_KEY, "520");
    renderDialog();
    const heading = screen.getByRole("heading", { name: "Earthsea" });
    const gridContainer = heading.closest("aside")?.parentElement;
    expect(gridContainer).not.toBeNull();
    expect((gridContainer as HTMLElement).style.gridTemplateColumns).toBe("");
  });
});
