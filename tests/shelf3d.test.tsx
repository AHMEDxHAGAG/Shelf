import "./setup-jest-dom";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as bookColor from "../src/features/shelf/bookColor";
import { Shelf3D } from "../src/features/shelf/Shelf3D";
import type { BookLaunchOrigin, Card } from "../src/features/shelf/types";

function makeBook(index: number, overrides: Partial<Card> = {}): Card {
  return {
    id: `book-${index}`,
    title: `Book Title ${index}`,
    author: `Author ${index}`,
    cover: null,
    version: "1",
    readers: [],
    ...overrides,
  };
}

function makeBooks(count: number): Card[] {
  return Array.from({ length: count }, (_, idx) => makeBook(idx + 1));
}

function setShelfClientWidth(element: HTMLElement, width: number) {
  Object.defineProperty(element, "clientWidth", {
    configurable: true,
    value: width,
  });
}

function stubIntersectionObserver() {
  let callback: IntersectionObserverCallback | null = null;
  let options: IntersectionObserverInit | undefined;
  const observed = new Set<Element>();

  class MockIntersectionObserver implements IntersectionObserver {
    readonly root = null;
    readonly rootMargin: string;
    readonly thresholds: readonly number[] = [];

    constructor(cb: IntersectionObserverCallback, init?: IntersectionObserverInit) {
      callback = cb;
      options = init;
      this.rootMargin = init?.rootMargin ?? "0px";
    }

    observe(target: Element) {
      observed.add(target);
    }

    unobserve(target: Element) {
      observed.delete(target);
    }

    disconnect() {
      observed.clear();
    }

    takeRecords(): IntersectionObserverEntry[] {
      return [];
    }
  }

  vi.stubGlobal("IntersectionObserver", MockIntersectionObserver);

  return {
    getOptions: () => options,
    getObservedCount: () => observed.size,
    trigger(entries: Array<{ target: Element; isIntersecting: boolean }>) {
      if (!callback) throw new Error("IntersectionObserver callback not initialized");
      callback(
        entries.map(
          (entry) =>
            ({
              target: entry.target,
              isIntersecting: entry.isIntersecting,
            }) as IntersectionObserverEntry,
        ),
        {} as IntersectionObserver,
      );
    },
  };
}

function stubResizeObserver() {
  let callback: ResizeObserverCallback | null = null;
  const observed = new Set<Element>();

  class MockResizeObserver implements ResizeObserver {
    constructor(cb: ResizeObserverCallback) {
      callback = cb;
    }

    observe(target: Element) {
      observed.add(target);
    }

    unobserve(target: Element) {
      observed.delete(target);
    }

    disconnect() {
      observed.clear();
    }
  }

  vi.stubGlobal("ResizeObserver", MockResizeObserver);

  return {
    trigger() {
      if (!callback) throw new Error("ResizeObserver callback not initialized");
      callback([], {} as ResizeObserver);
    },
  };
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("Shelf3D vertical scrolling and fluid layout", () => {
  it("renders all 51 books across vertically stacked walnut rows with no pagination footer", () => {
    const books = makeBooks(51);
    const { container } = render(<Shelf3D books={books} onSelectBook={vi.fn()} />);

    const shelfEl = container.querySelector<HTMLElement>(".shelf3d")!;
    expect(shelfEl).not.toBeNull();
    expect(container.firstElementChild).toBe(shelfEl);

    // Default layout width (720px) fits 12 books/row -> 5 rows (12, 12, 12, 12, 3)
    expect(container.querySelectorAll(".shelf3d-bay")).toHaveLength(5);
    expect(screen.getByText("Shelf 01 · 12 books")).toBeInTheDocument();
    expect(screen.getByText("Shelf 02 · 12 books")).toBeInTheDocument();
    expect(screen.getByText("Shelf 03 · 12 books")).toBeInTheDocument();
    expect(screen.getByText("Shelf 04 · 12 books")).toBeInTheDocument();
    expect(screen.getByText("Shelf 05 · 3 books")).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: /Book Title/ })).toHaveLength(51);

    // No pagination controls or summary footer rendered
    expect(container.querySelector(".shelf3d-footer")).toBeNull();
    expect(screen.queryByRole("navigation", { name: "Shelf pages" })).toBeNull();
    expect(screen.queryByText(/Books \d+–\d+ of/)).toBeNull();
    expect(screen.queryByRole("button", { name: /Previous/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /Next/i })).toBeNull();
  });

  it("renders a single row cleanly without any pagination chrome", () => {
    const books = makeBooks(10);
    render(<Shelf3D books={books} onSelectBook={vi.fn()} />);

    expect(screen.getByText("Shelf 01 · 10 books")).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: /Book Title/ })).toHaveLength(10);
    expect(screen.queryByRole("navigation", { name: "Shelf pages" })).toBeNull();
    expect(screen.queryByText(/Books \d+–\d+ of/)).toBeNull();
  });

  it("scales spine density fluidly across wide desktop and compact mobile widths via ResizeObserver", () => {
    const resizeObserver = stubResizeObserver();
    const books = makeBooks(60);
    const { container } = render(<Shelf3D books={books} onSelectBook={vi.fn()} />);

    const shelfEl = container.querySelector<HTMLElement>(".shelf3d")!;

    // Wide desktop 1440px (usable 1392px -> 24 spines/row): 60 books = 3 rows (24, 24, 12)
    setShelfClientWidth(shelfEl, 1440);
    act(() => resizeObserver.trigger());
    expect(shelfEl).not.toHaveAttribute("data-compact");
    expect(container.querySelectorAll(".shelf3d-bay")).toHaveLength(3);
    expect(screen.getByText("Shelf 01 · 24 books")).toBeInTheDocument();
    expect(screen.getByText("Shelf 02 · 24 books")).toBeInTheDocument();
    expect(screen.getByText("Shelf 03 · 12 books")).toBeInTheDocument();

    // Ultrawide desktop 1920px (usable 1872px -> 33 spines/row): 60 books = 2 rows (33, 27)
    setShelfClientWidth(shelfEl, 1920);
    act(() => resizeObserver.trigger());
    expect(container.querySelectorAll(".shelf3d-bay")).toHaveLength(2);
    expect(screen.getByText("Shelf 01 · 33 books")).toBeInTheDocument();
    expect(screen.getByText("Shelf 02 · 27 books")).toBeInTheDocument();

    // Mobile 360px (inset 14, usable 332px -> 7 spines/row): 60 books = 9 rows (8*7 + 4)
    setShelfClientWidth(shelfEl, 360);
    act(() => resizeObserver.trigger());
    expect(shelfEl).toHaveAttribute("data-compact", "true");
    expect(container.querySelectorAll(".shelf3d-bay")).toHaveLength(9);
    expect(screen.getByText("Shelf 01 · 7 books")).toBeInTheDocument();
    expect(screen.getByText("Shelf 09 · 4 books")).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: /Book Title/ })).toHaveLength(60);
  });

  it("does not oscillate data-compact between 620px and 627px when compact padding shifts (#16)", () => {
    const resizeObserver = stubResizeObserver();
    const realGetComputedStyle = window.getComputedStyle.bind(window);

    vi.spyOn(window, "getComputedStyle").mockImplementation((el, pseudo) => {
      const style = realGetComputedStyle(el, pseudo);
      if (el instanceof HTMLElement && el.classList.contains("shelf3d")) {
        const frame = el.hasAttribute("data-compact") ? "10px" : "14px";
        return new Proxy(style, {
          get(target, prop) {
            if (prop === "paddingLeft" || prop === "paddingRight") return frame;
            const value = Reflect.get(target, prop, target);
            return typeof value === "function" ? value.bind(target) : value;
          },
        });
      }
      return style;
    });

    const books = makeBooks(20);
    const { container } = render(<Shelf3D books={books} onSelectBook={vi.fn()} />);
    const shelfEl = container.querySelector<HTMLElement>(".shelf3d")!;

    const contentBoxWidth = () => {
      const { paddingLeft, paddingRight } = getComputedStyle(shelfEl);
      return shelfEl.clientWidth - (parseFloat(paddingLeft) + parseFloat(paddingRight));
    };

    const resizeAndSettle = (nextClientWidth: number) => {
      const maxIterations = 10;
      let transitions = 0;
      let lastCompact = shelfEl.hasAttribute("data-compact");
      let lastContentWidth = contentBoxWidth();

      setShelfClientWidth(shelfEl, nextClientWidth);
      act(() => resizeObserver.trigger());

      let iterations = 1;
      while (iterations < maxIterations) {
        const currentCompact = shelfEl.hasAttribute("data-compact");
        if (currentCompact !== lastCompact) {
          transitions += 1;
          lastCompact = currentCompact;
        }
        const currentContentWidth = contentBoxWidth();
        if (currentContentWidth === lastContentWidth) break;
        lastContentWidth = currentContentWidth;
        act(() => resizeObserver.trigger());
        iterations += 1;
      }

      return { iterations, transitions, contentWidth: contentBoxWidth() };
    };

    // Every width in the former 620-627px oscillation band stays stably non-compact
    // and packs books using desktop metrics (usable 544-551px -> 9 spines/row).
    for (const width of [620, 621, 622, 623, 624, 625, 626, 627]) {
      const result = resizeAndSettle(width);
      expect(result.iterations).toBeLessThan(10);
      expect(result.transitions).toBe(0);
      expect(result.contentWidth).toBe(width - 28);
      expect(shelfEl).not.toHaveAttribute("data-compact");
      expect(screen.getByText("Shelf 01 · 9 books")).toBeInTheDocument();
      expect(screen.getByText("Shelf 02 · 9 books")).toBeInTheDocument();
      expect(screen.getByText("Shelf 03 · 2 books")).toBeInTheDocument();
    }

    // Crossing down into compact mode (599px) settles once padding drops 14px -> 10px
    // (content 579px, inset 14px, usable 551px -> 11 spines/row).
    const enteredCompact = resizeAndSettle(599);
    expect(enteredCompact.iterations).toBeLessThan(10);
    expect(enteredCompact.transitions).toBe(1);
    expect(enteredCompact.contentWidth).toBe(579);
    expect(shelfEl).toHaveAttribute("data-compact", "true");
    expect(screen.getByText("Shelf 01 · 11 books")).toBeInTheDocument();
    expect(screen.getByText("Shelf 02 · 9 books")).toBeInTheDocument();

    // Crossing back up to the former oscillation band (624px) settles stably non-compact.
    const returnedToBand = resizeAndSettle(624);
    expect(returnedToBand.iterations).toBeLessThan(10);
    expect(returnedToBand.transitions).toBe(1);
    expect(returnedToBand.contentWidth).toBe(596);
    expect(shelfEl).not.toHaveAttribute("data-compact");
    expect(screen.getByText("Shelf 01 · 9 books")).toBeInTheDocument();

    // Right at the 600px boundary (non-compact, content 572px, usable 524px -> 9 spines/row).
    const atBoundary = resizeAndSettle(600);
    expect(atBoundary.iterations).toBeLessThan(10);
    expect(atBoundary.transitions).toBe(0);
    expect(atBoundary.contentWidth).toBe(572);
    expect(shelfEl).not.toHaveAttribute("data-compact");
    expect(screen.getByText("Shelf 01 · 9 books")).toBeInTheDocument();
  });

  it("marks only the first shelf row (row 0) and its slots with data-first-row", () => {
    const books = makeBooks(51);
    const { container } = render(<Shelf3D books={books} onSelectBook={vi.fn()} />);

    const bays = Array.from(container.querySelectorAll<HTMLElement>(".shelf3d-bay"));
    expect(bays).toHaveLength(5);
    expect(bays[0]).toHaveAttribute("data-first-row", "true");

    const row1Slots = Array.from(bays[0]!.querySelectorAll(".shelf3d-slot"));
    expect(row1Slots.length).toBeGreaterThan(0);
    expect(row1Slots.every((slot) => slot.getAttribute("data-first-row") === "true")).toBe(
      true,
    );

    for (const bay of bays.slice(1)) {
      expect(bay).not.toHaveAttribute("data-first-row");
      const slots = Array.from(bay.querySelectorAll(".shelf3d-slot"));
      expect(slots.every((slot) => !slot.hasAttribute("data-first-row"))).toBe(true);
    }
  });

  it("virtualizes offscreen row 3D faces with IntersectionObserver rootMargin 210px 0px", () => {
    const io = stubIntersectionObserver();
    const books = makeBooks(51);
    const { container } = render(<Shelf3D books={books} onSelectBook={vi.fn()} />);

    expect(io.getOptions()).toEqual({ rootMargin: "210px 0px" });
    expect(io.getObservedCount()).toBe(5);

    const bay0 = container.querySelector<HTMLElement>('[data-shelf-row="0"]')!;
    const bay2 = container.querySelector<HTMLElement>('[data-shelf-row="2"]')!;

    // Row 0 is initially live; offscreen row 2 keeps spines & plaque without 3D cover/pages
    expect(bay0.querySelector(".shelf3d-cover")).not.toBeNull();
    expect(bay2.querySelector(".shelf3d-spine")).not.toBeNull();
    expect(bay2.querySelector(".shelf3d-cover")).toBeNull();
    expect(bay2.querySelector(".shelf3d-pages")).toBeNull();

    // Scrolling row 2 near viewport mounts its 3D faces
    act(() => io.trigger([{ target: bay2, isIntersecting: true }]));
    expect(bay2.querySelector(".shelf3d-cover")).not.toBeNull();
    expect(bay2.querySelector(".shelf3d-pages")).not.toBeNull();

    // Scrolling row 2 away unmounts its 3D faces again
    act(() => io.trigger([{ target: bay2, isIntersecting: false }]));
    expect(bay2.querySelector(".shelf3d-cover")).toBeNull();

    // Focusing a book on row 2 keeps that row live even when outside the observer margin
    const book25 = screen.getByRole("button", { name: "Book Title 25, Author 25" });
    fireEvent.focus(book25);
    expect(bay2.querySelector(".shelf3d-cover")).not.toBeNull();
  });
});

describe("Shelf3D keyboard navigation", () => {
  it("supports arrow, Home, End, and Escape navigation across all rows without hijacking PageDown/PageUp", () => {
    const books = makeBooks(51);
    const { container } = render(<Shelf3D books={books} onSelectBook={vi.fn()} />);

    const book1 = screen.getByRole("button", { name: "Book Title 1, Author 1" });
    const book2 = screen.getByRole("button", { name: "Book Title 2, Author 2" });
    const book13 = screen.getByRole("button", { name: "Book Title 13, Author 13" });
    const book25 = screen.getByRole("button", { name: "Book Title 25, Author 25" });
    const book51 = screen.getByRole("button", { name: "Book Title 51, Author 51" });

    expect(book1).toHaveAttribute("tabindex", "0");
    expect(book2).toHaveAttribute("tabindex", "-1");

    book1.focus();
    fireEvent.keyDown(book1, { key: "ArrowRight" });
    expect(book2).toHaveFocus();

    fireEvent.keyDown(book2, { key: "ArrowLeft" });
    expect(book1).toHaveFocus();

    // ArrowDown steps cleanly across multiple vertically stacked rows
    fireEvent.keyDown(book1, { key: "ArrowDown" });
    expect(book13).toHaveFocus();

    fireEvent.keyDown(book13, { key: "ArrowDown" });
    expect(book25).toHaveFocus();

    fireEvent.keyDown(book25, { key: "ArrowUp" });
    expect(book13).toHaveFocus();

    // End jumps across all rows to the very last book (Book 51)
    fireEvent.keyDown(book13, { key: "End" });
    expect(book51).toHaveFocus();

    // Home jumps back to the first book (Book 1)
    fireEvent.keyDown(book51, { key: "Home" });
    expect(book1).toHaveFocus();

    // Escape sets data-resting on the focused slot
    fireEvent.keyDown(book1, { key: "Escape" });
    expect(container.querySelector(".shelf3d-slot")).toHaveAttribute("data-resting", "true");

    // PageDown/PageUp remain un-intercepted for native vertical scrolling
    const pageDownEvent = new KeyboardEvent("keydown", {
      key: "PageDown",
      bubbles: true,
      cancelable: true,
    });
    book1.dispatchEvent(pageDownEvent);
    expect(pageDownEvent.defaultPrevented).toBe(false);
    expect(book1).toHaveFocus();

    const pageUpEvent = new KeyboardEvent("keydown", {
      key: "PageUp",
      bubbles: true,
      cancelable: true,
    });
    book1.dispatchEvent(pageUpEvent);
    expect(pageUpEvent.defaultPrevented).toBe(false);
    expect(book1).toHaveFocus();
  });
});

describe("Shelf3D cover-derived spines and mini cover emblem", () => {
  it("extracts cover spine palette, renders mini emblem on load, passes derived colors on select, and falls back cleanly for coverless books", () => {
    const derivedPalette: bookColor.SpinePalette = {
      cloth: "#1d3557",
      ink: "#f7efe0",
      foil: "#e2c896",
    };
    const extractSpy = vi
      .spyOn(bookColor, "extractSpinePaletteFromImage")
      .mockReturnValue(derivedPalette);
    vi.spyOn(bookColor, "getCachedSpinePalette").mockReturnValue(undefined);

    const coveredBook = makeBook(1, {
      title: "Persuasion",
      author: "Jane Austen",
      cover: { id: "cov-1", public_url: "https://covers.example/persuasion.jpg" },
    });
    const coverlessBook = makeBook(2, {
      title: "Walden",
      author: "Henry David Thoreau",
      cover: null,
    });

    const onSelectBook = vi.fn();
    const { container } = render(
      <Shelf3D books={[coveredBook, coverlessBook]} onSelectBook={onSelectBook} />,
    );

    const slots = container.querySelectorAll<HTMLElement>(".shelf3d-slot");
    const coveredSlot = slots[0]!;
    const coverlessSlot = slots[1]!;

    // Before cover finishes loading: no emblem yet, cover img requests CORS anonymous
    const coverImg = coveredSlot.querySelector<HTMLImageElement>(".shelf3d-cover > img")!;
    expect(coverImg).toHaveAttribute("crossorigin", "anonymous");
    expect(coveredSlot.querySelector(".shelf3d-spine-emblem")).toBeNull();
    expect(coverlessSlot.querySelector(".shelf3d-spine-emblem")).toBeNull();

    // Load cover image -> palette extracted & mini cover emblem mounts inside spine
    fireEvent.load(coverImg);
    expect(extractSpy).toHaveBeenCalledWith(coverImg, "https://covers.example/persuasion.jpg");

    expect(coveredSlot).toHaveAttribute("data-has-emblem", "true");
    const emblemImg = coveredSlot.querySelector<HTMLImageElement>(
      ".shelf3d-spine .shelf3d-spine-emblem > img",
    );
    expect(emblemImg).not.toBeNull();
    expect(emblemImg).toHaveAttribute("src", "https://covers.example/persuasion.jpg");
    expect(emblemImg).toHaveAttribute("crossorigin", "anonymous");

    // Derived CSS custom properties applied to slot
    expect(coveredSlot.style.getPropertyValue("--shelf-cloth")).toBe("#1d3557");
    expect(coveredSlot.style.getPropertyValue("--shelf-ink")).toBe("#f7efe0");
    expect(coveredSlot.style.getPropertyValue("--shelf-foil")).toBe("#e2c896");

    // Clicking covered book passes derived cloth, ink & foil into BookLaunchOrigin
    fireEvent.click(screen.getByRole("button", { name: "Persuasion, Jane Austen" }));
    expect(onSelectBook).toHaveBeenCalledTimes(1);
    const [, origin] = onSelectBook.mock.calls[0] as [string, BookLaunchOrigin];
    expect(origin.cloth).toBe("#1d3557");
    expect(origin.ink).toBe("#f7efe0");
    expect(origin.foil).toBe("#e2c896");

    // Coverless book falls back cleanly to deterministic bookAppearance with no emblem
    const fallback = bookColor.bookAppearance(coverlessBook.id);
    expect(coverlessSlot).not.toHaveAttribute("data-has-emblem");
    expect(coverlessSlot.querySelector(".shelf3d-spine-emblem")).toBeNull();
    expect(coverlessSlot.style.getPropertyValue("--shelf-cloth")).toBe(fallback.cloth);
    expect(coverlessSlot.style.getPropertyValue("--shelf-ink")).toBe(fallback.ink);
    expect(coverlessSlot.style.getPropertyValue("--shelf-foil")).toBe("");
  });

  it("initializes synchronously from getCachedSpinePalette without waiting for onLoad", () => {
    const cachedPalette: bookColor.SpinePalette = {
      cloth: "#4a2545",
      ink: "#f7efe0",
      foil: "#dfbe8f",
    };
    vi.spyOn(bookColor, "getCachedSpinePalette").mockImplementation((url) =>
      url === "https://covers.example/cached.jpg" ? cachedPalette : undefined,
    );

    const book = makeBook(1, {
      cover: { id: "cov-cached", public_url: "https://covers.example/cached.jpg" },
    });
    const { container } = render(<Shelf3D books={[book]} onSelectBook={vi.fn()} />);

    const slot = container.querySelector<HTMLElement>(".shelf3d-slot")!;
    expect(slot.style.getPropertyValue("--shelf-cloth")).toBe("#4a2545");
    expect(slot.style.getPropertyValue("--shelf-ink")).toBe("#f7efe0");
    expect(slot.style.getPropertyValue("--shelf-foil")).toBe("#dfbe8f");
  });

  it("retries once without crossOrigin on CORS error so cover images never break", () => {
    const extractSpy = vi.spyOn(bookColor, "extractSpinePaletteFromImage");
    vi.spyOn(bookColor, "getCachedSpinePalette").mockReturnValue(undefined);

    const corsBlockedBook = makeBook(1, {
      title: "Cors Blocked",
      author: "Author",
      cover: { id: "cov-cors", public_url: "https://nocors.example/cover.jpg" },
    });
    const brokenBook = makeBook(2, {
      title: "Broken Cover",
      author: "Author",
      cover: { id: "cov-broken", public_url: "https://broken.example/404.jpg" },
    });

    const { container } = render(
      <Shelf3D books={[corsBlockedBook, brokenBook]} onSelectBook={vi.fn()} />,
    );

    const slots = container.querySelectorAll<HTMLElement>(".shelf3d-slot");
    const corsSlot = slots[0]!;
    const brokenSlot = slots[1]!;

    // First attempt with crossOrigin="anonymous" fails -> retries without crossOrigin
    const firstImg = corsSlot.querySelector<HTMLImageElement>(".shelf3d-cover > img")!;
    expect(firstImg).toHaveAttribute("crossorigin", "anonymous");
    fireEvent.error(firstImg);

    const retryImg = corsSlot.querySelector<HTMLImageElement>(".shelf3d-cover > img")!;
    expect(retryImg).not.toBeNull();
    expect(retryImg).not.toHaveAttribute("crossorigin");

    // Non-CORS retry loads -> emblem renders without crossOrigin, skips canvas extraction, uses fallback colors
    fireEvent.load(retryImg);
    expect(extractSpy).not.toHaveBeenCalled();
    const emblemImg = corsSlot.querySelector<HTMLImageElement>(".shelf3d-spine-emblem > img")!;
    expect(emblemImg).not.toBeNull();
    expect(emblemImg).not.toHaveAttribute("crossorigin");

    // Completely broken cover fails both attempts -> hides broken image and renders no emblem
    const brokenFirst = brokenSlot.querySelector<HTMLImageElement>(".shelf3d-cover > img")!;
    fireEvent.error(brokenFirst);
    const brokenRetry = brokenSlot.querySelector<HTMLImageElement>(".shelf3d-cover > img")!;
    fireEvent.error(brokenRetry);
    expect(brokenSlot.querySelector(".shelf3d-cover > img")).toBeNull();
    expect(brokenSlot.querySelector(".shelf3d-spine-emblem")).toBeNull();
  });
});
