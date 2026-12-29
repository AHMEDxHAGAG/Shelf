import "./setup-jest-dom";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "../src/App";
import { clearAccessToken, confirmSession, setAccessToken } from "../src/api/client";
import type { components } from "../src/api/generated/schema";
import { AuthProvider } from "../src/auth";
import { ActivityPanel } from "../src/features/activity";
import { BookDetailDialog } from "../src/features/bookDetail";
import { LiveLibraryView as LibraryView, type LiveLibraryViewProps } from "../src/features/library/LiveLibraryView";
import { validateRoomManifest, type RoomManifest } from "../src/features/library/manifest";
import { useRoomAudio } from "../src/features/library/roomAudio";
import { canDeleteSpaceBooks } from "../src/features/trash";

type Book = components["schemas"]["Book"];
type Card = components["schemas"]["Card"];
type Edition = components["schemas"]["Edition"];
type Member = components["schemas"]["Member"];
type Space = components["schemas"]["Space"];

const rawManifest = JSON.parse(
  readFileSync(resolve(process.cwd(), "public/library/manifest.json"), "utf8"),
);
const realManifest: RoomManifest = validateRoomManifest(rawManifest);

let latestSceneCallbacks: {
  onReady?: () => void;
  onWalk?: () => void;
  onSelectBay?: (bayId: string | null) => void;
  onSelectBook?: (id: string, rect: null) => void;
} | null = null;

vi.mock("@/features/library/sceneController", () => ({
  LibrarySceneController: class {
    constructor(
      _host: HTMLElement,
      _manifest: RoomManifest,
      callbacks: {
        onReady?: () => void;
        onWalk?: () => void;
        onSelectBay?: (bayId: string | null) => void;
        onSelectBook?: (id: string, rect: null) => void;
      },
    ) {
      if (!document.createElement("canvas").getContext("webgl2")) throw new Error("WebGL unavailable");
      latestSceneCallbacks = callbacks;
      callbacks.onReady?.();
    }
    setDebugVisible() {}
    setPaused() {}
    setBottomInset() {}
    setReducedMotion() {}
    setCameraPerspective() {}
    setHighGraphics() {}
    adjustThirdPersonZoom() {}
    setFocusedBook() {}
    standUp() { return true; }
    updatePresence() {}
    updateCatalog() {}
    walkAround() { latestSceneCallbacks?.onWalk?.(); }
    setCarriedBook() {}
    getHeldBookRect() { return { left: 320, top: 260, width: 150, height: 210 }; }
    focusBook() {}
    focusBay() {}
    dispose() {}
  },
}));

function LiveLibraryView(props: Omit<LiveLibraryViewProps, "audio" | "canJoinVoice">) {
  const audio = useRoomAudio(props.presence, props.currentUserId, props.space.id);
  return <LibraryView {...props} audio={audio} canJoinVoice={props.presence.status === "live"} />;
}

const tokenFor = (sub: string) =>
  `hdr.${btoa(JSON.stringify({ sub, exp: Math.floor(Date.now() / 1000) + 600 })).replace(/=+$/, "")}.sig`;

function makeMember(id: string, name: string, overrides: Partial<Member["flags"]> = {}, isOwner = false): Member {
  return {
    profile: { id, display_name: name, avatar_url: null },
    is_owner: isOwner,
    flags: {
      can_add_books: false,
      can_edit_books: false,
      can_delete_books: false,
      can_invite: false,
      can_track_progress: true,
      ...overrides,
    },
    version: "1",
    joined_at: "2026-12-01T00:00:00Z",
    room_slot: 0,
  };
}

const editorWithoutDeleteFlag = makeMember("u-editor", "Elias Editor", {
  can_add_books: true,
  can_edit_books: true,
  can_delete_books: false,
});

const readerMember = makeMember("u-reader", "Rana Reader", {
  can_track_progress: true,
});

const viewerMember = makeMember("u-viewer", "Vera Viewer", {
  can_track_progress: false,
});

const baseBook: Book = {
  id: "b1",
  title: "Solaris",
  author: "Stanislaw Lem",
  description: "An oceanic planet.",
  ol_work_id: null,
  cover: null,
  version: "4",
  readers: [],
  editions: [
    {
      id: "e1",
      label: "Hardcover",
      isbn13: null,
      ol_edition_id: null,
      pages: 204,
      toc_source: "manual",
      version: "1",
      total: 1,
    },
  ],
};

const baseEdition: Edition = {
  ...baseBook.editions[0]!,
  chapters: [{ id: "c1", title: "Arrival", position: 0 }],
};

const baseCard: Card = {
  id: "b1",
  title: "Solaris",
  author: "Stanislaw Lem",
  cover: null,
  version: "4",
  has_chapters: true,
  readers: [],
  tags: [],
  series_name: null,
  series_number: null,
};

beforeEach(() => {
  confirmSession("u-editor", setAccessToken(tokenFor("u-editor"), "u-editor"));
});

afterEach(() => {
  cleanup();
  clearAccessToken();
  localStorage.clear();
  window.history.replaceState(null, "", "/");
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("canDeleteSpaceBooks", () => {
  it("grants delete access to owners, editors (without can_delete_books), and explicit deleters only", () => {
    expect(canDeleteSpaceBooks(null)).toBe(false);
    expect(canDeleteSpaceBooks(undefined)).toBe(false);
    expect(canDeleteSpaceBooks(readerMember)).toBe(false);
    expect(canDeleteSpaceBooks(viewerMember)).toBe(false);
    expect(canDeleteSpaceBooks(editorWithoutDeleteFlag)).toBe(true);
    expect(canDeleteSpaceBooks(makeMember("u-del", "Del", { can_delete_books: true }))).toBe(true);
    expect(canDeleteSpaceBooks(makeMember("u-own", "Own", {}, true))).toBe(true);
  });
});

describe("BookDetailDialog two-tier deletion", () => {
  it("hides both Move to Trash and Delete Permanently for non-Editors", () => {
    render(
      <BookDetailDialog
        open
        onClose={() => {}}
        spaceId="s1"
        book={baseBook}
        progress={{ readers: [], mine: null }}
        edition={baseEdition}
        membersById={{ "u-reader": readerMember }}
        currentUserId="u-reader"
        canTrackProgress
        canDeleteBooks={false}
      />,
    );

    expect(screen.queryByRole("button", { name: /move to trash/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /delete permanently/i })).toBeNull();
  });

  it("shows impact counts from 409 confirmation_required and purges after confirmation", async () => {
    const calls: Array<{ path: string; body: Record<string, unknown> }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const req = input as Request;
        const path = new URL(req.url).pathname;
        const body = (await req.json()) as Record<string, unknown>;
        calls.push({ path, body });
        if (calls.length === 1) {
          return Response.json(
            {
              error: {
                code: "confirmation_required",
                message: "Confirm permanent deletion",
                request_id: "req-purge-1",
                details: {
                  affected_count: 3,
                  affected_readers: 3,
                  editions_count: 2,
                  pdfs_count: 1,
                  digest: "digest-1",
                },
              },
            },
            { status: 409 },
          );
        }
        if (calls.length === 2) {
          // Simulate impact shifting between preview and confirmation.
          return Response.json(
            {
              error: {
                code: "confirmation_required",
                message: "Impact changed",
                request_id: "req-purge-2",
                details: {
                  affected_count: 4,
                  affected_readers: 4,
                  editions_count: 2,
                  pdfs_count: 2,
                  digest: "digest-2",
                },
              },
            },
            { status: 409 },
          );
        }
        return Response.json({
          deleted_book_id: "b1",
          title: "Solaris",
          author: "Stanislaw Lem",
          affected_readers: 4,
          editions_count: 2,
          pdfs_count: 2,
          was_trashed: false,
        });
      }),
    );

    const onPurged = vi.fn();
    render(
      <BookDetailDialog
        open
        onClose={() => {}}
        spaceId="s1"
        book={baseBook}
        progress={{ readers: [], mine: null }}
        edition={baseEdition}
        membersById={{ "u-editor": editorWithoutDeleteFlag }}
        currentUserId="u-editor"
        canTrackProgress
        canEditBooks
        canDeleteBooks
        onPurged={onPurged}
      />,
    );

    fireEvent.click(screen.getByText("Manage book"));
    expect(await screen.findByRole("button", { name: /^move to trash$/i })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /^delete permanently$/i }));

    const dialog = await screen.findByRole("dialog", { name: /delete permanently \(global\)\?/i });
    const impactRegion = await within(dialog).findByRole("region", { name: /permanent deletion impact/i });
    expect(impactRegion).toHaveTextContent("3");
    expect(impactRegion).toHaveTextContent("2");
    expect(impactRegion).toHaveTextContent("1");
    await waitFor(() => {
      expect(within(dialog).getByRole("button", { name: /^cancel$/i })).toHaveFocus();
    });

    // First confirmation encounters updated impact counts -> requires reviewing and confirming again.
    fireEvent.click(within(dialog).getByRole("button", { name: /^delete permanently$/i }));
    expect(await within(dialog).findByText(/impact changed since you opened this dialog/i)).toBeInTheDocument();
    expect(within(dialog).getByRole("region", { name: /permanent deletion impact/i })).toHaveTextContent("4");

    fireEvent.click(within(dialog).getByRole("button", { name: /^delete permanently$/i }));
    await waitFor(() => {
      expect(onPurged).toHaveBeenCalledWith(
        expect.objectContaining({ deleted_book_id: "b1", affected_readers: 4, pdfs_count: 2 }),
        "b1",
      );
    });
    expect(calls).toEqual([
      { path: "/api/v1/spaces/s1/books/b1/purge", body: { version: "4" } },
      { path: "/api/v1/spaces/s1/books/b1/purge", body: { version: "4", confirm_digest: "digest-1" } },
      { path: "/api/v1/spaces/s1/books/b1/purge", body: { version: "4", confirm_digest: "digest-2" } },
    ]);
  });
});

describe("LiveLibraryView bay and catalog two-tier delete menus", () => {
  function renderLibrary(canDeleteBooks: boolean, onBookTrashed = vi.fn(), onBookPurged = vi.fn()) {
    const space: Space = {
      id: "s1",
      name: "Circle",
      revision: "5",
      my_membership: canDeleteBooks ? editorWithoutDeleteFlag : readerMember,
      member_count: 2,
      max_members: 20,
    };
    const props: Omit<LiveLibraryViewProps, "audio" | "canJoinVoice"> = {
      space,
      currentUserId: canDeleteBooks ? "u-editor" : "u-reader",
      allBooks: [baseCard],
      filteredBooks: [baseCard],
      members: [editorWithoutDeleteFlag, readerMember],
      membersById: { "u-editor": editorWithoutDeleteFlag, "u-reader": readerMember },
      presence: {
        roster: [{ user_id: "u-editor", state: "browsing", slot: 0 }],
        onlineCount: 1,
        status: "live",
        myState: "browsing",
        manualReading: false,
        pdfReading: false,
        serverTime: "2026-12-26T00:00:00Z",
        startManualReading: vi.fn(),
        stopManualReading: vi.fn(),
        setPdfReadingActive: vi.fn(),
        retry: vi.fn(),
      },
      browsing: true,
      headingRef: { current: null },
      searchInputRef: { current: null },
      query: "",
      onQueryChange: vi.fn(),
      statusFilter: "all",
      onStatusFilterChange: vi.fn(),
      readerFilter: "all",
      onReaderFilterChange: vi.fn(),
      noChaptersOnly: false,
      onToggleNoChapters: vi.fn(),
      collectionFilter: "all",
      onCollectionFilterChange: vi.fn(),
      collections: [],
      tagFilter: "all",
      onTagFilterChange: vi.fn(),
      availableTags: [],
      sort: "recently_added",
      onSortChange: vi.fn(),
      hasFilters: false,
      resultSummary: "1 book",
      myProgressCounts: { all: 1, inProgress: 0, finished: 0 },
      onClearAllFilters: vi.fn(),
      canAddBooks: canDeleteBooks,
      canSeeInvites: false,
      canTransferCatalog: canDeleteBooks,
      canExportCatalog: canDeleteBooks,
      canDeleteBooks,
      isOwner: false,
      onBookTrashed,
      onBookPurged,
      trashCount: 0,
      hasActivityUnread: false,
      sound: false,
      reducedMotion: true,
      continueReading: null,
      onToggleSound: vi.fn(),
      onSelectBook: vi.fn(),
      onBookOpenSound: vi.fn(),
      onOpenAdd: vi.fn(),
      onOpenMembers: vi.fn(),
      onOpenInvites: vi.fn(),
      onOpenTrash: vi.fn(),
      onOpenActivity: vi.fn(),
      onOpenStudy: vi.fn(),
      onOpenCollections: vi.fn(),
      onOpenTransfer: vi.fn(),
      onOpenRename: vi.fn(),
      onOpenDeleteSpace: vi.fn(),
      onOpenShortcuts: vi.fn(),
      onOpenSpaceSwitcher: vi.fn(),
      onOpenPortfolio: vi.fn(),
      findOpenSignal: 0,
      lastClosedBookId: null,
      onRestoreHandled: vi.fn(),
    };
    return { ...render(<LiveLibraryView {...props} />), props, onBookTrashed, onBookPurged };
  }

  it("shows delete options in Shelf bay and Find list for Editor+, purges cleanly, and hides for non-Editors", async () => {
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({} as WebGL2RenderingContext);
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const rawUrl = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        const method = typeof input === "string" || input instanceof URL ? (init?.method ?? "GET") : input.method;
        const url = new URL(rawUrl, "http://localhost");
        if (url.pathname.includes("/library/manifest.json")) {
          return Response.json(realManifest);
        }
        if (url.pathname === "/api/v1/spaces/s1/books/b1/purge") {
          const body = (typeof input === "string" || input instanceof URL
            ? JSON.parse(String(init?.body ?? "{}"))
            : await input.json()) as { confirm_digest?: string };
          if (!body.confirm_digest) {
            return Response.json(
              {
                error: {
                  code: "confirmation_required",
                  message: "Confirm",
                  request_id: "r1",
                  details: { affected_count: 1, affected_readers: 1, editions_count: 1, pdfs_count: 0, digest: "d1" },
                },
              },
              { status: 409 },
            );
          }
          return Response.json({
            deleted_book_id: "b1",
            title: "Solaris",
            author: "Stanislaw Lem",
            affected_readers: 1,
            editions_count: 1,
            pdfs_count: 0,
            was_trashed: false,
          });
        }
        throw new Error(`Unexpected ${method} ${url.pathname}`);
      }),
    );

    const { onBookPurged, unmount } = renderLibrary(true);

    await waitFor(
      () => {
        expect(document.querySelector('[data-scene-ready="true"]')).not.toBeNull();
      },
      { timeout: 10000 },
    );

    // Open Shelf bay sheet and verify delete options button.
    act(() => latestSceneCallbacks?.onSelectBay?.("rear_bay_1"));
    const bayTrigger = await screen.findByRole("button", { name: "Delete options for Solaris" });
    fireEvent.click(bayTrigger);
    expect(await screen.findByRole("menuitem", { name: /move to trash/i })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: /delete permanently/i })).toBeInTheDocument();
    fireEvent.keyDown(document, { key: "Escape" });

    // Pick up book into hands, then purge from Find/catalog list -> clears held book cleanly.
    fireEvent.click(screen.getByRole("button", { name: "Find a book" }));
    fireEvent.click(await screen.findByRole("button", { name: "Open" }));
    expect(await screen.findByRole("region", { name: "Held book" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Find a book" }));
    const catalogTrigger = await screen.findByRole("button", { name: "Delete options for Solaris" });
    fireEvent.click(catalogTrigger);
    fireEvent.click(await screen.findByRole("menuitem", { name: /delete permanently/i }));

    const dialog = await screen.findByRole("dialog", { name: /delete permanently \(global\)\?/i });
    await within(dialog).findByRole("region", { name: /permanent deletion impact/i });
    fireEvent.click(within(dialog).getByRole("button", { name: /^delete permanently$/i }));

    await waitFor(() => expect(onBookPurged).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("region", { name: "Held book" })).toBeNull();

    unmount();

    // Non-Editor sees no delete options in either bay or catalog list.
    renderLibrary(false);
    await waitFor(
      () => {
        expect(document.querySelector('[data-scene-ready="true"]')).not.toBeNull();
      },
      { timeout: 10000 },
    );
    act(() => latestSceneCallbacks?.onSelectBay?.("rear_bay_1"));
    await screen.findByText("Solaris");
    expect(screen.queryByRole("button", { name: "Delete options for Solaris" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Find a book" }));
    expect(screen.queryByRole("button", { name: "Delete options for Solaris" })).toBeNull();
  });

  it("clears held book if removed remotely from allBooks", async () => {
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({} as WebGL2RenderingContext);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json(realManifest)),
    );
    const { rerender, props } = renderLibrary(true);
    await waitFor(
      () => {
        expect(document.querySelector('[data-scene-ready="true"]')).not.toBeNull();
      },
      { timeout: 10000 },
    );
    // First click opens the bay for the book; wait for the bay row, then second click picks it up into hands.
    act(() => latestSceneCallbacks?.onSelectBook?.("b1", null));
    await waitFor(() => {
      expect(document.querySelector('[data-bay-book="b1"]')).not.toBeNull();
    });
    act(() => latestSceneCallbacks?.onSelectBook?.("b1", null));
    expect(await screen.findByRole("region", { name: "Held book" })).toBeInTheDocument();

    rerender(<LiveLibraryView {...props} allBooks={[]} filteredBooks={[]} />);
    await waitFor(() => {
      expect(screen.queryByRole("region", { name: "Held book" })).toBeNull();
    });
  });
});

describe("ActivityPanel deletion events", () => {
  it("renders book_trashed and durable book_purged events without clickable dead links", async () => {
    const nowIso = new Date().toISOString();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({
          items: [
            {
              id: "2",
              space_id: "s1",
              kind: "book_purged",
              actor_id: "u-editor",
              actor_name: "Elias Editor",
              actor_avatar_url: null,
              book_id: null,
              book_title: null,
              book_author: null,
              payload: {
                deleted_book_id: "b1",
                title: "Solaris",
                author: "Stanislaw Lem",
                editions_count: 2,
                pdfs_count: 1,
                affected_readers: 3,
              },
              created_at: nowIso,
            },
            {
              id: "1",
              space_id: "s1",
              kind: "book_trashed",
              actor_id: "u-editor",
              actor_name: "Elias Editor",
              actor_avatar_url: null,
              book_id: "b2",
              book_title: "Fiasco",
              book_author: "Stanislaw Lem",
              payload: { title: "Fiasco", author: "Stanislaw Lem" },
              created_at: nowIso,
            },
          ],
          next_cursor: null,
        }),
      ),
    );

    const onSelectBook = vi.fn();
    render(<ActivityPanel spaceId="s1" onSelectBook={onSelectBook} />);
    await screen.findByText(/permanently deleted/i);
    expect(screen.getByText("Solaris")).toBeInTheDocument();
    expect(screen.getByText(/2 editions · 1 PDF · 3 readers/)).toBeInTheDocument();
    expect(screen.getByText(/moved/i)).toHaveTextContent(/moved Fiasco to trash/i);
    expect(screen.queryByRole("button", { name: "Solaris" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Fiasco" })).toBeNull();
    expect(onSelectBook).not.toHaveBeenCalled();
  });
});

describe("App Editor+ global delete access & optimistic removal", () => {
  it("grants Trash menu access and removes purged book immediately for an Editor without can_delete_books", async () => {
    window.history.replaceState(null, "", "/spaces/s1");
    vi.stubGlobal("CSS", { supports: () => true });
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    const space: Space = {
      id: "s1",
      name: "Editors Circle",
      revision: "1",
      my_membership: editorWithoutDeleteFlag,
    };
    let booksList: Card[] = [baseCard];
    let revision = "1";
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const rawUrl = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        const method = typeof input === "string" || input instanceof URL ? (init?.method ?? "GET") : input.method;
        const path = new URL(rawUrl, "http://localhost").pathname;
        if (path === "/api/auth/get-session") {
          return Response.json({ session: { userId: "u-editor" }, user: editorWithoutDeleteFlag.profile });
        }
        if (path === "/api/auth/token") return Response.json({ token: tokenFor("u-editor") });
        if (path === "/api/v1/me/sync") return Response.json(editorWithoutDeleteFlag.profile);
        if (path === "/api/v1/spaces") return Response.json([space]);
        if (path === "/api/v1/spaces/s1/members") return Response.json([editorWithoutDeleteFlag]);
        if (path === "/api/v1/spaces/s1/trash") return Response.json({ items: [], next_cursor: null, total_count: 0, revision });
        if (path === "/api/v1/spaces/s1/activity") return Response.json({ items: [], next_cursor: null });
        if (path === "/api/v1/spaces/s1/collections") return Response.json([]);
        if (path === "/api/v1/study/active") return Response.json({ session: null, share_study_time: false });
        if (path === "/library/manifest.json") return new Response(null, { status: 404 });
        if (/^\/api\/v1\/spaces\/s1\/presence/.test(path)) {
          return Response.json({ server_time: "2026-12-26T00:00:00Z", lease_ttl_seconds: 45, members: [] });
        }
        if (path === "/api/v1/spaces/s1/shelf") {
          return Response.json({ revision, books: booksList }, { headers: { ETag: `W/"${revision}"` } });
        }
        if (path === "/api/v1/spaces/s1/books/b1/purge") {
          const body = (typeof input === "string" || input instanceof URL
            ? JSON.parse(String(init?.body ?? "{}"))
            : await input.json()) as { confirm_digest?: string };
          if (!body.confirm_digest) {
            return Response.json(
              {
                error: {
                  code: "confirmation_required",
                  message: "Confirm",
                  request_id: "r1",
                  details: { affected_count: 0, affected_readers: 0, editions_count: 1, pdfs_count: 0, digest: "d-app" },
                },
              },
              { status: 409 },
            );
          }
          booksList = [];
          revision = "2";
          return Response.json({
            deleted_book_id: "b1",
            title: "Solaris",
            author: "Stanislaw Lem",
            affected_readers: 0,
            editions_count: 1,
            pdfs_count: 0,
            was_trashed: false,
          });
        }
        throw new Error(`Unexpected ${method} ${path}`);
      }),
    );

    render(
      <AuthProvider>
        <App />
      </AuthProvider>,
    );

    fireEvent.click(await screen.findByRole("button", { name: "Continue" }));
    const findBtn = await screen.findByRole("button", { name: "Find a book" }, { timeout: 5000 });
    fireEvent.click(findBtn);
    fireEvent.click(await screen.findByRole("button", { name: "Delete options for Solaris" }, { timeout: 5000 }));
    fireEvent.click(await screen.findByRole("menuitem", { name: /delete permanently/i }));
    const dialog = await screen.findByRole("dialog", { name: /delete permanently \(global\)\?/i });
    await within(dialog).findByRole("region", { name: /permanent deletion impact/i });
    fireEvent.click(within(dialog).getByRole("button", { name: /^delete permanently$/i }));

    await waitFor(() => {
      expect(screen.queryByRole("button", { name: "Delete options for Solaris" })).toBeNull();
    });

    // Editor without can_delete_books can still open Trash in More library tools.
    fireEvent.click(screen.getByRole("button", { name: /more library tools/i }));
    expect(await screen.findByRole("button", { name: /^trash$/i })).toBeInTheDocument();
  });
});
