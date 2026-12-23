import "./setup-jest-dom";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { components } from "../src/api/generated/schema";
import { ShelfListView } from "../src/features/shelf/ShelfListView";
import { createBookSounds } from "../src/lib/audio";

type Card = components["schemas"]["Card"];
type Member = components["schemas"]["Member"];

function makeMember(id: string, displayName: string, avatarUrl: string | null = null): Member {
  return {
    profile: { id, display_name: displayName, avatar_url: avatarUrl },
    is_owner: false,
    flags: {
      can_add_books: false,
      can_edit_books: false,
      can_delete_books: false,
      can_invite: false,
      can_track_progress: true,
    },
    version: "1",
    joined_at: "2026-12-01T00:00:00Z",
  };
}

function makeMockAudioContext(state: AudioContextState = "running") {
  const created = {
    state,
    sampleRate: 44100,
    currentTime: 1,
    destination: {},
    resume: vi.fn(() => Promise.reject(new Error("Autoplay blocked"))),
    close: vi.fn(() => Promise.resolve()),
    createGain: vi.fn(() => ({
      gain: {
        value: 1,
        setValueAtTime: vi.fn(),
        linearRampToValueAtTime: vi.fn(),
        exponentialRampToValueAtTime: vi.fn(),
        setTargetAtTime: vi.fn(),
      },
      connect: vi.fn(function (this: unknown) {
        return this;
      }),
      disconnect: vi.fn(),
    })),
    createBuffer: vi.fn((_channels: number, length: number) => ({
      duration: length / 44100,
      getChannelData: () => new Float32Array(length),
    })),
    createBufferSource: vi.fn(() => {
      const node = {
        buffer: null as unknown,
        onended: null as (() => void) | null,
        connect: vi.fn((target: unknown) => target),
        start: vi.fn(),
        stop: vi.fn(),
      };
      return node;
    }),
    createBiquadFilter: vi.fn(() => ({
      type: "bandpass",
      Q: { value: 1 },
      frequency: {
        setValueAtTime: vi.fn(),
        exponentialRampToValueAtTime: vi.fn(),
      },
      connect: vi.fn((target: unknown) => target),
    })),
    createOscillator: vi.fn(() => ({
      type: "sine",
      frequency: {
        setValueAtTime: vi.fn(),
        exponentialRampToValueAtTime: vi.fn(),
      },
      connect: vi.fn((target: unknown) => target),
      start: vi.fn(),
      stop: vi.fn(),
    })),
  };
  return created;
}

function mockMatchMedia(reducedMotion: boolean) {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: vi.fn((query: string) => ({
      matches: query === "(prefers-reduced-motion: reduce)" ? reducedMotion : false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("ShelfListView (Phase 4D upgrades)", () => {
  const membersById: Record<string, Member> = {
    u1: makeMember("u1", "Samira Haddad", "https://lh3.googleusercontent.com/samira"),
    u2: makeMember("u2", "Ben Carter"),
    u3: makeMember("u3", "Nadia Kim"),
    u4: makeMember("u4", "Omar Ali"),
    u5: makeMember("u5", "Maya Lin"),
    u6: makeMember("u6", "Leo Diaz"),
    u7: makeMember("u7", "Hannah Brooks"),
  };

  const sampleBooks: Card[] = [
    {
      id: "b1",
      title: "Zebra Tales",
      author: "Zoe Writer",
      cover: { id: "c1", public_url: "https://blob.example/zebra.webp" },
      version: "1",
      readers: [{ user_id: "u2", edition_id: "e1", done: 1, total: 4, percent: 25 }],
    },
    {
      id: "b2",
      title: "Alpha Guide",
      author: "Ada Lovelace",
      cover: { id: "c2", public_url: "https://blob.example/alpha.webp" },
      version: "1",
      readers: [
        { user_id: "u2", edition_id: "e2", done: 1, total: 2, percent: 50 },
        { user_id: "u3", edition_id: "e2", done: 2, total: 2, percent: 100 },
        { user_id: "u4", edition_id: "e2", done: 0, total: 0, percent: null },
        { user_id: "u5", edition_id: "e2", done: 1, total: 5, percent: 20 },
        { user_id: "u6", edition_id: "e2", done: 3, total: 5, percent: 60 },
        { user_id: "u7", edition_id: "e2", done: 4, total: 5, percent: 80 },
        { user_id: "u1", edition_id: "e2", done: 1, total: 10, percent: 10 },
      ],
    },
    {
      id: "b3",
      title: "Middle Ground",
      author: "Clara Reed",
      cover: null,
      version: "1",
      readers: [],
    },
  ];

  it("filters by title/author and tracking status, sorts, and clears filters", () => {
    render(
      <ShelfListView
        books={sampleBooks}
        membersById={membersById}
        selectedBookId="b2"
        onSelectBook={() => {}}
        currentUserId="u1"
      />,
    );

    const alphaButton = screen.getByRole("button", { name: /alpha guide/i });
    expect(alphaButton).toHaveAttribute("aria-current", "true");
    expect(alphaButton).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText("+1 more")).toBeInTheDocument();

    // Cover and avatar images use safe loading/referrer defaults.
    const zebraImg = screen.getByAltText("Cover of Zebra Tales");
    expect(zebraImg).toHaveAttribute("loading", "lazy");
    expect(zebraImg).toHaveAttribute("decoding", "async");
    expect(zebraImg).toHaveAttribute("referrerpolicy", "no-referrer");

    const samiraAvatar = screen.getByAltText("Samira Haddad");
    expect(samiraAvatar).toHaveAttribute("referrerpolicy", "no-referrer");

    // Current user filter narrows strictly to books u1 is tracking.
    fireEvent.click(screen.getByRole("button", { name: /currently tracking/i }));
    expect(screen.getAllByRole("listitem")).toHaveLength(1);
    expect(screen.getByText("Alpha Guide")).toBeInTheDocument();

    // Text filter matching nothing shows empty filter state with Clear button.
    fireEvent.change(screen.getByLabelText(/filter books by title or author/i), {
      target: { value: "nonexistent" },
    });
    expect(screen.getByText(/no matching books/i)).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole("button", { name: /clear filters/i })[0]!);
    expect(screen.getAllByRole("listitem")).toHaveLength(3);

    // Sort by title A-Z.
    fireEvent.change(screen.getByRole("combobox", { name: /sort books/i }), {
      target: { value: "title" },
    });
    const buttonsByTitle = screen
      .getAllByRole("listitem")
      .map((item) => item.textContent ?? "");
    expect(buttonsByTitle[0]).toContain("Alpha Guide");
    expect(buttonsByTitle[1]).toContain("Middle Ground");
    expect(buttonsByTitle[2]).toContain("Zebra Tales");

    // Sort by most readers.
    fireEvent.change(screen.getByRole("combobox", { name: /sort books/i }), {
      target: { value: "readers" },
    });
    const buttonsByReaders = screen
      .getAllByRole("listitem")
      .map((item) => item.textContent ?? "");
    expect(buttonsByReaders[0]).toContain("Alpha Guide");
    expect(buttonsByReaders[1]).toContain("Zebra Tales");
    expect(buttonsByReaders[2]).toContain("Middle Ground");
  });

  it("supports keyboard navigation across list items and scales to 120 books", () => {
    const manyBooks: Card[] = Array.from({ length: 120 }, (_, i) => ({
      id: `book-${i + 1}`,
      title: `Volume ${i + 1}`,
      author: `Author ${i + 1}`,
      cover: null,
      version: "1",
      readers: [],
    }));

    render(
      <ShelfListView
        books={manyBooks}
        membersById={membersById}
        selectedBookId={null}
        onSelectBook={() => {}}
      />,
    );

    expect(screen.getByText("120 books")).toBeInTheDocument();
    // Scope accessible-name computation to a single row at a time. Querying
    // the full jsdom tree by accessible name for each book is expensive here.
    const rows = screen.getAllByRole("listitem", { hidden: true });
    expect(rows).toHaveLength(120);
    const first = within(rows[0]!).getByRole("button", { name: /volume 1\b/i });
    const second = within(rows[1]!).getByRole("button", { name: /volume 2\b/i });
    const last = within(rows[119]!).getByRole("button", { name: /volume 120\b/i });

    first.focus();
    fireEvent.keyDown(first, { key: "ArrowDown" });
    expect(second).toHaveFocus();

    fireEvent.keyDown(second, { key: "End" });
    expect(last).toHaveFocus();

    fireEvent.keyDown(last, { key: "Home" });
    expect(first).toHaveFocus();

    fireEvent.keyDown(first, { key: "ArrowDown" });
    fireEvent.keyDown(second, { key: "ArrowUp" });
    expect(first).toHaveFocus();
  });

  it("falls back to deterministic placeholder swatch when a cover image errors", () => {
    render(
      <ShelfListView
        books={[sampleBooks[0]!]}
        membersById={membersById}
        selectedBookId={null}
        onSelectBook={() => {}}
      />,
    );

    const img = screen.getByAltText("Cover of Zebra Tales");
    fireEvent.error(img);
    expect(screen.queryByAltText("Cover of Zebra Tales")).not.toBeInTheDocument();
  });
});

describe("createBookSounds", () => {
  it("defaults to OFF and does not create an AudioContext", () => {
    mockMatchMedia(false);
    const ctorSpy = vi.fn();
    vi.stubGlobal("AudioContext", ctorSpy);

    const sounds = createBookSounds();
    expect(sounds.isEnabled()).toBe(false);
    sounds.prepare();
    sounds.tap();
    sounds.pull();
    sounds.push();
    expect(ctorSpy).not.toHaveBeenCalled();
    sounds.dispose();
  });

  it("stays silent when prefers-reduced-motion: reduce matches even if enabled", () => {
    mockMatchMedia(true);
    const ctorSpy = vi.fn();
    vi.stubGlobal("AudioContext", ctorSpy);

    const sounds = createBookSounds({ enabled: true });
    sounds.prepare();
    sounds.tap();
    sounds.pull();
    sounds.push();
    expect(ctorSpy).not.toHaveBeenCalled();
    sounds.dispose();
  });

  it("plays sounds when enabled, rate-limits tap, and ignores suspended resume rejection", () => {
    mockMatchMedia(false);
    const mockCtx = makeMockAudioContext("suspended");
    const ctorSpy = vi.fn(function () {
      return mockCtx;
    });
    vi.stubGlobal("AudioContext", ctorSpy);

    const sounds = createBookSounds({ enabled: true });
    expect(() => {
      sounds.prepare();
      sounds.tap();
      sounds.tap(); // Same currentTime => rate limited
      sounds.pull();
      sounds.push();
    }).not.toThrow();

    expect(ctorSpy).toHaveBeenCalledOnce();
    expect(mockCtx.resume).toHaveBeenCalled();
    // 1 tap (2nd skipped) + 3 pull bursts + 3 push bursts = 7 buffer sources
    expect(mockCtx.createBufferSource).toHaveBeenCalledTimes(7);
    // 1 pull body + 1 push body = 2 oscillators
    expect(mockCtx.createOscillator).toHaveBeenCalledTimes(2);

    sounds.dispose();
    expect(mockCtx.close).toHaveBeenCalledOnce();
  });
});
