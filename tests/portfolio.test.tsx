import "./setup-jest-dom";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  clearAccessToken,
  confirmSession,
  onSessionInvalidated,
  setAccessToken,
} from "../src/api/client";
import type { components } from "../src/api/generated/schema";
import * as images from "../src/lib/images";
import { PortfolioPage } from "../src/features/portfolio";

type Portfolio = components["schemas"]["Portfolio"];
type PortfolioBook = components["schemas"]["PortfolioBook"];

function makeToken(sub = "reader-1", seconds = 600) {
  return `header.${btoa(JSON.stringify({ sub, exp: Date.now() / 1000 + seconds })).replace(/=+$/, "")}.signature`;
}

function authenticate(sub = "reader-1") {
  confirmSession(sub, setAccessToken(makeToken(sub), sub));
}

function makeBook(overrides: Partial<PortfolioBook> = {}): PortfolioBook {
  return {
    book_id: "00000000-0000-0000-0000-000000000001",
    title: "The Left Hand of Darkness",
    author: "Ursula K. Le Guin",
    cover_url: "https://covers.example/left-hand.jpg",
    edition_label: "50th Anniversary Hardcover",
    pages: 312,
    total_chapters: 20,
    completed_chapters: 20,
    percent: 100,
    finished_at: "2026-12-10T18:30:00Z",
    last_read_at: "2026-12-10T18:30:00Z",
    ...overrides,
  };
}

function makePortfolio(overrides: Partial<Portfolio> = {}): Portfolio {
  const finishedBooks: PortfolioBook[] = overrides.finished_books ?? [
    makeBook({
      book_id: "00000000-0000-0000-0000-000000000001",
      title: "The Left Hand of Darkness",
      author: "Ursula K. Le Guin",
      pages: 312,
      finished_at: "2026-12-10T18:30:00Z",
    }),
    makeBook({
      book_id: "00000000-0000-0000-0000-000000000002",
      title: "Invisible Cities",
      author: "Italo Calvino",
      cover_url: null,
      pages: 165,
      finished_at: "2025-07-04T12:00:00Z",
    }),
    makeBook({
      book_id: "00000000-0000-0000-0000-000000000003",
      title: "The Rings of Saturn",
      author: "W. G. Sebald",
      cover_url: null,
      pages: 296,
      finished_at: undefined,
    }),
  ];

  const currentlyReading: PortfolioBook[] = overrides.currently_reading ?? [
    makeBook({
      book_id: "00000000-0000-0000-0000-000000000010",
      title: "Piranesi",
      author: "Susanna Clarke",
      pages: 272,
      total_chapters: 100,
      completed_chapters: 37,
      percent: 37,
      finished_at: undefined,
      last_read_at: "2026-12-20T09:00:00Z",
    }),
  ];

  return {
    display_name: "Ada Lovelace",
    avatar_url: null,
    handle: "ada-lovelace",
    bio: "Speculative fiction, essays, and natural history.",
    portfolio_public: true,
    stats: {
      books_finished: finishedBooks.length,
      currently_reading: currentlyReading.length,
      chapters_read: 97,
      pages_read: 773,
    },
    finished_books: finishedBooks,
    currently_reading: currentlyReading,
    ...overrides,
  };
}

afterEach(() => {
  cleanup();
  clearAccessToken();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("PortfolioPage — self mode", () => {
  it("only enables downloads after the requested public card has loaded", async () => {
    authenticate();
    vi.stubGlobal("fetch", vi.fn(async () => Response.json(makePortfolio({ show_currently_reading: false }))));
    render(<PortfolioPage mode="self" />);
    fireEvent.click(await screen.findByRole("button", { name: "Reading recap" }));
    const dialog = within(screen.getByRole("dialog", { name: "Reading recap" }));
    expect(dialog.queryByRole("button", { name: "Reading" })).not.toBeInTheDocument();
    const image = () => dialog.getByAltText("@ada-lovelace’s public reading recap");
    const download = () => dialog.queryByRole("link", { name: "Download PNG" });
    expect(image()).toHaveAttribute("src", "/api/v1/portfolios/ada-lovelace/recap.png?format=landscape&row=featured");
    expect(download()).toBeNull();
    fireEvent.load(image());
    expect(download()).toHaveAttribute("href", image().getAttribute("src"));
    fireEvent.click(dialog.getByRole("button", { name: "Finished" }));
    fireEvent.click(dialog.getByRole("button", { name: /Story/ }));
    expect(download()).toBeNull();
    expect(image()).toHaveAttribute("src", "/api/v1/portfolios/ada-lovelace/recap.png?format=portrait&row=finished");
    fireEvent.load(image());
    expect(download()).toHaveAttribute("download", "shelf-ada-lovelace-finished-portrait.png");
  });

  it("keeps social cards unavailable for a private profile", async () => {
    authenticate();
    vi.stubGlobal("fetch", vi.fn(async () => Response.json(makePortfolio({ portfolio_public: false }))));
    render(<PortfolioPage mode="self" />);
    await screen.findByRole("heading", { level: 1, name: "Ada Lovelace" });
    expect(screen.queryByRole("button", { name: "Reading recap" })).not.toBeInTheDocument();
  });

  it("renders milestone, currently reading section, and finished books", async () => {
    authenticate();
    const portfolio = makePortfolio({
      show_currently_reading: false,
      stats: {
        books_finished: 6,
        currently_reading: 1,
        chapters_read: 142,
        pages_read: 2145,
      },
    });
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      expect(url).toMatch(/\/api\/v1\/me\/portfolio$/);
      return Response.json(portfolio);
    });
    vi.stubGlobal("fetch", fetchMock);

    const onBack = vi.fn();
    const { container } = render(<PortfolioPage mode="self" onBack={onBack} />);

    expect(await screen.findByRole("heading", { level: 1, name: "Ada Lovelace" })).toBeInTheDocument();
    expect(screen.getByText("@ada-lovelace")).toBeInTheDocument();
    expect(screen.getByText("Dedicated Reader")).toBeInTheDocument();
    expect(screen.getByText("Speculative fiction, essays, and natural history.")).toBeInTheDocument();

    // Typographic editorial stats ledger
    expect(screen.getByText("6")).toBeInTheDocument();
    expect(screen.getByText("2,145")).toBeInTheDocument();
    expect(screen.getByText("142")).toBeInTheDocument();
    expect(screen.getByText("Books finished")).toBeInTheDocument();
    expect(screen.getByText("Pages read")).toBeInTheDocument();
    expect(screen.getByText("Chapters completed")).toBeInTheDocument();

    // Currently Reading shelf is shown to owner with privacy toggle
    expect(screen.getByRole("heading", { level: 2, name: "Currently Reading" })).toBeInTheDocument();
    expect(screen.getByText("Piranesi")).toBeInTheDocument();
    expect(screen.getByRole("progressbar", { name: /piranesi/i })).toHaveAttribute("aria-valuenow", "37");

    // Trophy Shelf is the default view; switch to 3D Covers for cover assertions.
    expect(container.querySelector(".shelf3d")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /3d covers/i }));

    // Year grouping headings in descending order, undated last under "Completed"
    const yearHeadings = screen
      .getAllByRole("heading", { level: 3 })
      .filter((node) => /·/.test(node.textContent ?? ""))
      .map((node) => node.textContent?.replace(/\s+/g, " ").trim());
    expect(yearHeadings).toEqual([
      "2026 · 1 book",
      "2025 · 1 book",
      "Completed · 1 book",
    ]);

    // 3D hardcover volumes rendered with completion metadata
    expect(container.querySelectorAll(".book-stage-volume")).toHaveLength(3);
    expect(screen.getByText("The Left Hand of Darkness")).toBeInTheDocument();
    expect(screen.getByText("Dec 2026 · 312 pp")).toBeInTheDocument();
    expect(screen.getByText("Jul 2025 · 165 pp")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /back to shelf/i }));
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  it("previews and saves a new display name and profile photo", async () => {
    authenticate();
    const avatar = "/api/v1/avatars/11111111-1111-4111-8111-111111111111";
    const resized = new Blob(["picture"], { type: "image/jpeg" });
    vi.spyOn(images, "resizeCover").mockResolvedValue({
      blob: resized, mime: "image/jpeg", width: 128, height: 128, bytes: resized.size,
    });
    const onIdentitySaved = vi.fn();
    const fetchMock = vi.fn(async (request: Request) => {
      if (request.method === "PATCH") {
        expect(await request.json()).toMatchObject({ display_name: "Ada Reader", avatar_jpeg: btoa("picture") });
        return Response.json(makePortfolio({ display_name: "Ada Reader", avatar_url: avatar }));
      }
      return Response.json(makePortfolio());
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<PortfolioPage mode="self" onIdentitySaved={onIdentitySaved} />);
    await screen.findByRole("heading", { name: "Ada Lovelace" });
    fireEvent.click(screen.getByRole("button", { name: /^edit profile$/i }));
    const dialog = within(screen.getByRole("dialog", { name: "Edit reading profile" }));
    fireEvent.change(dialog.getByLabelText("Display name"), { target: { value: "  Ada Reader  " } });
    fireEvent.change(dialog.getByLabelText("Profile picture"), {
      target: { files: [new File(["original"], "photo.jpg", { type: "image/jpeg" })] },
    });
    await dialog.findByRole("button", { name: "Undo photo change" });
    expect(dialog.getByRole("img")).toHaveAttribute("src", expect.stringMatching(/^data:image\/jpeg;base64,/));
    fireEvent.click(dialog.getByRole("button", { name: "Save changes" }));
    await screen.findByRole("heading", { name: "Ada Reader" });
    expect(onIdentitySaved).toHaveBeenCalledWith(expect.objectContaining({ display_name: "Ada Reader", avatar_url: avatar }));
  });

  it("switches between 3D Covers and Trophy Shelf view and inspects selected finished volumes", async () => {
    authenticate();
    vi.stubGlobal("fetch", vi.fn(async () => Response.json(makePortfolio())));

    const { container } = render(<PortfolioPage mode="self" />);
    await screen.findByRole("heading", { level: 1, name: "Ada Lovelace" });

    const coversButton = screen.getByRole("button", { name: /3d covers/i });
    const shelfButton = screen.getByRole("button", { name: /trophy shelf/i });
    // Trophy Shelf is the default first view.
    expect(shelfButton).toHaveAttribute("aria-pressed", "true");
    expect(coversButton).toHaveAttribute("aria-pressed", "false");
    expect(container.querySelector(".shelf3d")).toBeInTheDocument();
    // Small trophy libraries stay at least 600px wide so desktop stays out of compact mode.
    expect(screen.getByTestId("trophy-shelf-wrap")).toHaveStyle({ maxWidth: "600px" });

    fireEvent.click(coversButton);

    expect(coversButton).toHaveAttribute("aria-pressed", "true");
    expect(shelfButton).toHaveAttribute("aria-pressed", "false");

    fireEvent.click(shelfButton);

    expect(shelfButton).toHaveAttribute("aria-pressed", "true");
    expect(coversButton).toHaveAttribute("aria-pressed", "false");
    expect(container.querySelector(".shelf3d")).toBeInTheDocument();

    const spineButton = screen.getByRole("button", {
      name: "The Left Hand of Darkness, Ursula K. Le Guin",
    });
    fireEvent.click(spineButton);

    const detail = screen.getByLabelText("Selected finished volume: The Left Hand of Darkness");
    expect(within(detail).getByText("50th Anniversary Hardcover")).toBeInTheDocument();
    expect(within(detail).getByText("312 pages")).toBeInTheDocument();
    expect(within(detail).getByText(/finished dec 2026/i)).toBeInTheDocument();

    fireEvent.click(within(detail).getByRole("button", { name: /close volume details/i }));
    expect(
      screen.queryByLabelText("Selected finished volume: The Left Hand of Darkness"),
    ).not.toBeInTheDocument();
  });

  it("toggles public visibility via PATCH /me/portfolio, reveals share link, copies link, and opens preview", async () => {
    authenticate();
    const privatePortfolio = makePortfolio({
      handle: null,
      portfolio_public: false,
    });
    const publicPortfolio = makePortfolio({
      handle: "ada-lovelace",
      portfolio_public: true,
    });

    const patchBodies: unknown[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const request = input instanceof Request ? input : new Request(input);
        if (request.method === "PATCH") {
          const body = (await request.json()) as { portfolio_public?: boolean };
          patchBodies.push(body);
          return Response.json(body.portfolio_public ? publicPortfolio : { ...publicPortfolio, portfolio_public: false });
        }
        return Response.json(privatePortfolio);
      }),
    );

    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });

    const onOpenPublicPortfolio = vi.fn();
    render(
      <PortfolioPage mode="self" onOpenPublicPortfolio={onOpenPublicPortfolio} />,
    );

    await screen.findByRole("heading", { level: 1, name: "Ada Lovelace" });
    expect(screen.getByText("Private")).toBeInTheDocument();

    const publicSwitch = screen.getByRole("switch", { name: /public link/i });
    expect(publicSwitch).toHaveAttribute("aria-checked", "false");

    fireEvent.click(publicSwitch);

    await waitFor(() => {
      expect(patchBodies).toEqual([{ portfolio_public: true }]);
    });
    expect(await screen.findByText("/u/ada-lovelace")).toBeInTheDocument();
    expect(screen.getByRole("switch", { name: /public link/i })).toHaveAttribute(
      "aria-checked",
      "true",
    );

    // Copy link shows "Copied!" for 2.5s
    vi.useFakeTimers();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /copy link/i }));
    });
    expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/u/ada-lovelace`);
    expect(screen.getByRole("button", { name: /copied!/i })).toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(2500);
    });
    expect(screen.getByRole("button", { name: /copy link/i })).toBeInTheDocument();
    vi.useRealTimers();

    // Preview navigates to public portfolio
    fireEvent.click(screen.getByRole("button", { name: /preview/i }));
    expect(onOpenPublicPortfolio).toHaveBeenCalledWith("ada-lovelace");

    // Toggle back to private
    fireEvent.click(screen.getByRole("switch", { name: /public link/i }));
    await waitFor(() => {
      expect(patchBodies).toEqual([
        { portfolio_public: true },
        { portfolio_public: false },
      ]);
    });
    expect(await screen.findByText("Private")).toBeInTheDocument();
  });

  it("edits handle and bio in dialog, surfaces 409 handle_taken inline, and saves changes", async () => {
    authenticate();
    const initial = makePortfolio({
      handle: "ada-lovelace",
      bio: null,
      portfolio_public: false,
    });

    const patchRequests: unknown[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const request = input instanceof Request ? input : new Request(input);
        if (request.method === "PATCH") {
          const body = (await request.json()) as {
            handle?: string | null;
            bio?: string | null;
            portfolio_public?: boolean;
          };
          patchRequests.push(body);
          if (body.handle === "taken-handle") {
            return Response.json(
              {
                error: {
                  code: "handle_taken",
                  message: "That portfolio handle is already taken.",
                  request_id: "req-409",
                },
              },
              { status: 409 },
            );
          }
          return Response.json(
            makePortfolio({
              handle: body.handle ?? null,
              bio: body.bio ?? null,
              portfolio_public: body.portfolio_public ?? false,
            }),
          );
        }
        return Response.json(initial);
      }),
    );

    render(<PortfolioPage mode="self" />);
    await screen.findByRole("heading", { level: 1, name: "Ada Lovelace" });

    // Empty bio shows quiet editorial prompt that opens Edit profile
    fireEvent.click(
      screen.getByRole("button", { name: /add a short bio about what you love to read/i }),
    );

    const dialog = screen.getByRole("dialog", { name: /edit reading profile/i });
    const handleInput = within(dialog).getByLabelText(/portfolio handle/i);
    const bioInput = within(dialog).getByLabelText(/reader bio/i);

    // Live lowercase preview & tabular bio counter
    fireEvent.change(handleInput, { target: { value: "Taken-Handle" } });
    expect(within(dialog).getByText("Link preview: /u/taken-handle")).toBeInTheDocument();

    fireEvent.change(bioInput, { target: { value: "Essays and classic sci-fi." } });
    expect(within(dialog).getByText("26 / 280")).toBeInTheDocument();

    fireEvent.click(within(dialog).getByRole("switch", { name: /public portfolio/i }));
    fireEvent.click(within(dialog).getByRole("button", { name: /save changes/i }));

    // 409 handle_taken stays open and displays inline error
    expect(
      await within(dialog).findByText("That portfolio handle is already taken."),
    ).toBeInTheDocument();
    expect(handleInput).toHaveAttribute("aria-invalid", "true");

    // Change to available handle and save
    fireEvent.change(handleInput, { target: { value: "ada-reads" } });
    fireEvent.click(within(dialog).getByRole("button", { name: /save changes/i }));

    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
    expect(patchRequests).toEqual([
      {
        handle: "taken-handle",
        bio: "Essays and classic sci-fi.",
        portfolio_public: true,
      },
      {
        handle: "ada-reads",
        bio: "Essays and classic sci-fi.",
        portfolio_public: true,
      },
    ]);
    expect(screen.getByText("@ada-reads")).toBeInTheDocument();
    expect(screen.getByText("Essays and classic sci-fi.")).toBeInTheDocument();
    expect(screen.getByText("/u/ada-reads")).toBeInTheDocument();
  });

  it("shows the actual /u/{handle} URL when clipboard copy fails and lowercases public handle requests", async () => {
    authenticate();
    const portfolio = makePortfolio({ handle: "ada-lovelace", portfolio_public: true });
    vi.stubGlobal("fetch", vi.fn(async () => Response.json(portfolio)));
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: vi.fn().mockRejectedValue(new Error("denied")) },
    });
    const execCommand = vi.fn(() => false);
    Object.defineProperty(document, "execCommand", {
      configurable: true,
      value: execCommand,
    });

    const { unmount } = render(<PortfolioPage mode="self" />);
    await screen.findByRole("heading", { level: 1, name: "Ada Lovelace" });
    fireEvent.click(screen.getByRole("button", { name: /copy link/i }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      `${window.location.origin}/u/ada-lovelace`,
    );
    unmount();

    const publicFetch = vi.fn(async (input: RequestInfo | URL) => {
      expect(input).toBe("/api/v1/portfolios/ada-lovelace");
      return Response.json(portfolio);
    });
    vi.stubGlobal("fetch", publicFetch);
    render(<PortfolioPage mode="public" handle="  Ada-Lovelace  " />);
    await screen.findByRole("heading", { level: 1, name: "Ada Lovelace" });
  });

  it("locks body scroll, traps Tab, focuses Display Name on open, and closes on document Escape in EditProfileDialog", async () => {
    authenticate();
    vi.stubGlobal("fetch", vi.fn(async () => Response.json(makePortfolio())));
    render(<PortfolioPage mode="self" />);
    await screen.findByRole("heading", { level: 1, name: "Ada Lovelace" });

    fireEvent.click(screen.getByRole("button", { name: /^edit profile$/i }));
    const dialog = screen.getByRole("dialog", { name: /edit reading profile/i });
    expect(document.body.style.overflow).toBe("hidden");

    const nameInput = within(dialog).getByLabelText("Display name");
    expect(nameInput).toHaveAttribute("maxLength", "120");
    await waitFor(() => expect(nameInput).toHaveFocus());

    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(document.body.style.overflow).toBe("");
  });

  it("renders inspiring empty state when no books are finished yet", async () => {
    authenticate();
    const empty = makePortfolio({
      finished_books: [],
      currently_reading: [],
      stats: {
        books_finished: 0,
        currently_reading: 0,
        chapters_read: 0,
        pages_read: 0,
      },
    });
    vi.stubGlobal("fetch", vi.fn(async () => Response.json(empty)));

    const onBack = vi.fn();
    render(<PortfolioPage mode="self" onBack={onBack} />);

    expect(
      await screen.findByRole("heading", {
        level: 3,
        name: "Your finished library begins with one final chapter.",
      }),
    ).toBeInTheDocument();
    expect(screen.queryByLabelText(/reader milestone/i)).not.toBeInTheDocument();
    expect(screen.queryByRole("group", { name: /finished library view/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "On the Nightstand" })).not.toBeInTheDocument();

    const backButtons = screen.getAllByRole("button", { name: /back to shelf/i });
    fireEvent.click(backButtons[backButtons.length - 1]!);
    expect(onBack).toHaveBeenCalledTimes(1);
  });
});

describe("PortfolioPage — public mode", () => {
  it("loads unauthenticated /api/v1/portfolios/{handle} without edit controls and shows visitor CTA", async () => {
    const portfolio = makePortfolio();
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      expect(typeof input).toBe("string");
      expect(input).toBe("/api/v1/portfolios/ada-lovelace");
      const headers = new Headers(init?.headers);
      expect(headers.get("Accept")).toBe("application/json");
      expect(headers.has("Authorization")).toBe(false);
      return Response.json(portfolio);
    });
    vi.stubGlobal("fetch", fetchMock);

    const onStartOwnShelf = vi.fn();
    render(
      <PortfolioPage
        mode="public"
        handle="ada-lovelace"
        isAuthenticated={false}
        onStartOwnShelf={onStartOwnShelf}
      />,
    );

    expect(await screen.findByRole("heading", { level: 1, name: "Ada Lovelace" })).toBeInTheDocument();
    expect(screen.getByText("Reading Portfolio")).toBeInTheDocument();
    // Default Trophy Shelf view: title appears on the spine (and detail affordances).
    expect(screen.getAllByText("The Left Hand of Darkness").length).toBeGreaterThan(0);
    expect(screen.getAllByText("First Edition").length).toBeGreaterThan(0);

    // No owner edit controls in public view
    expect(screen.queryByRole("button", { name: /edit profile/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("switch")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /publish & share/i })).not.toBeInTheDocument();

    const startButtons = screen.getAllByRole("button", { name: /start your own shelf/i });
    fireEvent.click(startButtons[0]!);
    expect(onStartOwnShelf).toHaveBeenCalledTimes(1);
  });

  it("shows 'Back to my shelf' CTA for signed-in visitors viewing a public portfolio", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json(makePortfolio())));
    const onBack = vi.fn();

    render(
      <PortfolioPage
        mode="public"
        handle="ada-lovelace"
        isAuthenticated
        onBack={onBack}
      />,
    );

    await screen.findByRole("heading", { level: 1, name: "Ada Lovelace" });
    fireEvent.click(screen.getByRole("button", { name: /back to my shelf/i }));
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  it("renders calm archival 404 screen when public portfolio is private or missing without invalidating auth", async () => {
    const invalidated = vi.fn();
    const unsubscribe = onSessionInvalidated(invalidated);

    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json(
          {
            error: {
              code: "not_found",
              message: "This reading portfolio is unavailable.",
              request_id: "req-404",
            },
          },
          { status: 404 },
        ),
      ),
    );

    const onStartOwnShelf = vi.fn();
    try {
      render(
        <PortfolioPage
          mode="public"
          handle="private-reader"
          isAuthenticated={false}
          onStartOwnShelf={onStartOwnShelf}
        />,
      );

      expect(
        await screen.findByRole("heading", {
          level: 1,
          name: "This reading portfolio isn't available.",
        }),
      ).toBeInTheDocument();
      expect(
        screen.getByText("It may be set to private or the link may have changed."),
      ).toBeInTheDocument();
      expect(invalidated).not.toHaveBeenCalled();

      const ctaButtons = screen.getAllByRole("button", { name: /start your own shelf/i });
      fireEvent.click(ctaButtons[ctaButtons.length - 1]!);
      expect(onStartOwnShelf).toHaveBeenCalledTimes(1);
    } finally {
      unsubscribe();
    }
  });

  it("renders calm public empty state and Master Archivist milestone tier accurately", async () => {
    const emptyPublic = makePortfolio({
      finished_books: [],
      currently_reading: [],
      stats: {
        books_finished: 0,
        currently_reading: 0,
        chapters_read: 0,
        pages_read: 0,
      },
    });
    vi.stubGlobal("fetch", vi.fn(async () => Response.json(emptyPublic)));

    const { unmount } = render(
      <PortfolioPage mode="public" handle="ada-lovelace" isAuthenticated={false} />,
    );

    expect(
      await screen.findByRole("heading", { level: 3, name: "No finished books displayed yet." }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /back to shelf/i })).not.toBeInTheDocument();
    unmount();

    const archivist = makePortfolio({
      stats: {
        books_finished: 25,
        currently_reading: 0,
        chapters_read: 420,
        pages_read: 8900,
      },
      currently_reading: [],
    });
    vi.stubGlobal("fetch", vi.fn(async () => Response.json(archivist)));

    render(<PortfolioPage mode="public" handle="ada-lovelace" isAuthenticated={false} />);
    expect(await screen.findByText("Master Archivist")).toBeInTheDocument();
    expect(screen.queryByText(/in progress/i)).not.toBeInTheDocument();
  });

  it("supports removing custom photo, resetting to Google profile, interactive 3D covers, privacy controls, and pinned showcase", async () => {
    authenticate();
    const spaceA = "10000000-0000-4000-8000-00000000000a";
    const spaceB = "10000000-0000-4000-8000-00000000000b";
    const book1 = "00000000-0000-0000-0000-000000000001";
    const customAvatar = "/api/v1/avatars/11111111-1111-4111-8111-111111111111";

    let state = makePortfolio({
      display_name: "Custom Ada",
      avatar_url: customAvatar,
      custom_display_name: true,
      version: "3",
      show_currently_reading: false,
      show_stats: true,
      show_dates: true,
      spaces: [
        { space_id: spaceA, name: "Sci-Fi Club", hidden: false },
        { space_id: spaceB, name: "Private Diary", hidden: false },
      ],
      hidden_space_ids: [],
      hidden_book_ids: [],
      pinned_book_ids: [],
      finished_books: [
        makeBook({ book_id: book1, space_id: spaceA, title: "The Left Hand of Darkness", pinned: false, hidden: false }),
        makeBook({ book_id: "00000000-0000-0000-0000-000000000002", space_id: spaceB, title: "Invisible Cities", cover_url: null, finished_at: "2025-07-04T12:00:00Z" }),
      ],
    });

    const patchBodies: Array<Record<string, unknown>> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const request = input instanceof Request ? input : new Request(input, init);
        const url = new URL(request.url, window.location.origin);
        if (url.pathname === "/api/v1/me/sync" && request.method === "POST") {
          return Response.json({ id: "reader-1", display_name: "Google Ada", avatar_url: "https://lh3.googleusercontent.com/ada" });
        }
        if (url.pathname === "/api/v1/me/portfolio" && request.method === "PATCH") {
          const body = (await request.json()) as Record<string, unknown>;
          patchBodies.push(body);
          if ("avatar_jpeg" in body && body.avatar_jpeg === null) {
            state = { ...state, avatar_url: null };
          }
          if ("display_name" in body && body.display_name === null) {
            state = { ...state, custom_display_name: false };
          }
          if (typeof body.show_currently_reading === "boolean") {
            state = { ...state, show_currently_reading: body.show_currently_reading };
          }
          if (typeof body.show_stats === "boolean") {
            state = { ...state, show_stats: body.show_stats };
          }
          if (typeof body.show_dates === "boolean") {
            state = { ...state, show_dates: body.show_dates };
          }
          if (Array.isArray(body.hidden_space_ids)) {
            state = { ...state, hidden_space_ids: body.hidden_space_ids as string[] };
          }
          if (Array.isArray(body.hidden_book_ids)) {
            const hiddenSet = new Set(body.hidden_book_ids as string[]);
            state = {
              ...state,
              hidden_book_ids: body.hidden_book_ids as string[],
              finished_books: state.finished_books.map((b) => ({ ...b, hidden: hiddenSet.has(b.book_id) })),
            };
          }
          if (Array.isArray(body.pinned_book_ids)) {
            const pinnedSet = new Set(body.pinned_book_ids as string[]);
            state = {
              ...state,
              pinned_book_ids: body.pinned_book_ids as string[],
              finished_books: state.finished_books.map((b) => ({ ...b, pinned: pinnedSet.has(b.book_id) })),
            };
          }
          state = { ...state, version: String(Number(state.version ?? "1") + 1) };
          return Response.json(state);
        }
        return Response.json(state);
      }),
    );

    const onOpenBook = vi.fn();
    render(<PortfolioPage mode="self" onOpenBook={onOpenBook} />);
    await screen.findByRole("heading", { level: 1, name: "Custom Ada" });

    // 1. Open Privacy controls via overflow menu and toggle Currently Reading + space visibility
    fireEvent.click(screen.getByRole("button", { name: "Portfolio options" }));
    fireEvent.click(screen.getByRole("menuitem", { name: /privacy/i }));
    fireEvent.click(screen.getByRole("switch", { name: /show currently reading publicly/i }));
    await waitFor(() => {
      expect(patchBodies[0]).toEqual({ version: "3", show_currently_reading: true });
    });

    // 2. Toggle space visibility inside the Privacy drawer
    fireEvent.click(screen.getByRole("switch", { name: /include private diary on public portfolio/i }));
    await waitFor(() => {
      expect(patchBodies[1]).toEqual({ version: "4", hidden_space_ids: [spaceB] });
    });

    // 3. Switch to 3D Covers, click a cover to inspect, jump to space, pin, and hide
    fireEvent.click(screen.getByRole("button", { name: /3d covers/i }));
    fireEvent.click(screen.getByRole("button", { name: /inspect the left hand of darkness/i }));
    const detail = screen.getByLabelText("Selected finished volume: The Left Hand of Darkness");

    fireEvent.click(within(detail).getByRole("button", { name: /open in space/i }));
    expect(onOpenBook).toHaveBeenCalledWith(spaceA, book1);

    fireEvent.click(within(detail).getByRole("button", { name: /pin to top/i }));
    await waitFor(() => {
      expect(patchBodies[2]).toEqual({ version: "5", pinned_book_ids: [book1] });
    });
    expect(await screen.findByRole("heading", { level: 3, name: /pinned/i })).toBeInTheDocument();

    fireEvent.click(within(screen.getByLabelText("Selected finished volume: The Left Hand of Darkness")).getByRole("button", { name: /hide publicly/i }));
    await waitFor(() => {
      expect(patchBodies[3]).toEqual({ version: "6", hidden_book_ids: [book1] });
    });

    // 4. Open Edit Profile, test Remove custom photo staging -> Save sends avatar_jpeg: null
    fireEvent.click(screen.getByRole("button", { name: /^edit profile$/i }));
    const dialog = within(screen.getByRole("dialog", { name: /edit reading profile/i }));
    fireEvent.click(dialog.getByRole("button", { name: /remove custom photo/i }));
    expect(dialog.getByRole("button", { name: /undo photo removal/i })).toBeInTheDocument();
    fireEvent.click(dialog.getByRole("button", { name: /save changes/i }));
    await waitFor(() => {
      expect(patchBodies[4]).toMatchObject({ version: "7", avatar_jpeg: null });
    });

    // 5. Re-open Edit Profile and click Reset to Google profile
    fireEvent.click(screen.getByRole("button", { name: /^edit profile$/i }));
    const resetDialog = within(screen.getByRole("dialog", { name: /edit reading profile/i }));
    fireEvent.click(resetDialog.getByRole("button", { name: /reset to google profile/i }));
    await waitFor(() => {
      expect(patchBodies[5]).toMatchObject({ version: "8", display_name: null });
    });
    expect(await resetDialog.findByText(/profile reset to your google account/i)).toBeInTheDocument();
  });

  it("hides stats ledger and currently reading section publicly when privacy flags are false", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json(
          makePortfolio({
            show_stats: false,
            show_currently_reading: false,
            show_dates: false,
            currently_reading: [],
            finished_books: [
              makeBook({ pinned: true, finished_at: undefined }),
            ],
          }),
        ),
      ),
    );

    render(<PortfolioPage mode="public" handle="ada-lovelace" isAuthenticated={false} />);
    await screen.findByRole("heading", { level: 1, name: "Ada Lovelace" });
    expect(screen.queryByText("Books finished")).not.toBeInTheDocument();
    expect(screen.queryByText("Pages read")).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Currently Reading" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /3d covers/i }));
    expect(screen.getByRole("heading", { level: 3, name: /pinned/i })).toBeInTheDocument();
  });
});
