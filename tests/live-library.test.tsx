import { useState } from "react";
import "@testing-library/jest-dom/vitest";
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { act, cleanup, renderHook, render, screen, fireEvent, waitFor } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { components } from "@/api/generated/schema";
import { ApiError, api } from "@/api/client";
import { MoveBookDialog } from "@/features/library/MoveBookDialog";
import { buildLibraryCatalogLayout } from "@/features/library/layout";
import { validateRoomManifest, type RoomManifest } from "@/features/library/manifest";
import { LiveLibraryView as LibraryView, type LiveLibraryViewProps } from "@/features/library/LiveLibraryView";
import { useRoomAudio } from "@/features/library/roomAudio";
import { useRoomPresence, type RoomPresenceValue } from "@/features/library/useRoomPresence";

function LiveLibraryView(props: Omit<LiveLibraryViewProps, "audio" | "canJoinVoice">) {
  const audio = useRoomAudio(props.presence, props.currentUserId, props.space.id);
  return <LibraryView {...props} audio={audio} canJoinVoice={props.presence.status === "live"} />;
}

let latestSceneCallbacks: { onSelectBook?: (id: string, rect: null) => void; onPose?: (pose: { x: number; z: number; yaw: number; zone: "stacks" | "desks" | "lounge"; seat?: number }) => void } | null = null;
const standUpSpy = vi.fn(() => true);
const focusBaySpy = vi.fn();
const focusBookSpy = vi.fn();

// Exercise the real HUD/reader boundary without needing WebGL in jsdom.
vi.mock("@/features/library/sceneController", () => ({
  LibrarySceneController: class {
    constructor(_host: HTMLElement, _manifest: RoomManifest, private callbacks: { onReady: () => void; onWalk?: () => void; onPose?: (pose: { x: number; z: number; yaw: number; zone: "stacks" | "desks" | "lounge"; seat?: number }) => void }) {
      if (!document.createElement("canvas").getContext("webgl2")) throw new Error("WebGL unavailable");
      latestSceneCallbacks = callbacks;
      callbacks.onReady();
    }
    setDebugVisible() {}
    setPaused() {}
    setBottomInset() {}
    setReducedMotion() {}
    setCameraPerspective() {}
    setGraphicsTier() {}
    adjustThirdPersonZoom() {}
    setFocusedBook() {}
    standUp() { return standUpSpy(); }
    updatePresence() {}
    updateCatalog() {}
    walkAround() { this.callbacks.onWalk?.(); }
    setCarriedBook() {}
    getHeldBookRect() { return { left: 320, top: 260, width: 150, height: 210 }; }
    focusBook = focusBookSpy;
    focusBay = focusBaySpy;
    dispose() {}
  },
}));

type Card = components["schemas"]["Card"];
type Space = components["schemas"]["Space"];
type Member = components["schemas"]["Member"];

const rawManifest = JSON.parse(
  readFileSync(resolve(process.cwd(), "public/library/manifest.json"), "utf8"),
);
const realManifest: RoomManifest = validateRoomManifest(rawManifest);

function makeCard(id: string, title: string, author = "Test Author"): Card {
  return {
    id,
    title,
    author,
    cover: null,
    version: "1",
    has_chapters: true,
    readers: [],
    tags: [],
    series_name: null,
    series_number: null,
  };
}

describe("Manual shelf order", () => {
  afterEach(() => { cleanup(); vi.restoreAllMocks(); });
  it("saves row order, moves across bays and restores persisted positions after reload", async () => {
    const cards = ["Alpha", "Beta", "Gamma"].map(title => makeCard(title, title));
    const layout = buildLibraryCatalogLayout(cards, realManifest);
    const put = vi.spyOn(api, "PUT").mockResolvedValue({ data: undefined } as never);
    const moved = vi.fn();
    const props = { layout, manifest: realManifest, book: layout.byBookId.get("Gamma")!,
      spaceId: "space", revision: "7", close: vi.fn(), refresh: vi.fn(), moved };
    const dialog = render(<MoveBookDialog {...props} />);
    fireEvent.change(screen.getByLabelText("Position"), {target: {value: "0"}});
    fireEvent.click(screen.getByRole("button", {name: "Move book"}));
    await waitFor(() => expect(moved).toHaveBeenCalledOnce());
    const row = props.book.address.rowId;
    expect(put.mock.calls[0]?.[1]).toMatchObject({body: {revision: "7", section: 0,
      rows: {[row]: ["Gamma","Alpha","Beta"]}}});
    const saved = cards.map(c => ({ ...c, shelf_bay_id: props.book.address.bayId, shelf_row_id: row,
      shelf_section: 0, shelf_position: ["Gamma","Alpha","Beta"].indexOf(c.id) }));
    const restored = buildLibraryCatalogLayout([...saved, makeCard("New","New")], realManifest);
    expect(restored.placements.map(p => p.bookId)).toEqual(["Gamma","Alpha","Beta","New"]);
    dialog.unmount();
    render(<MoveBookDialog {...props} />);
    fireEvent.change(screen.getByLabelText("Bay"), {target: {value: "west_bay_2"}});
    fireEvent.click(screen.getByRole("button", {name: /^Row 3, /}));
    fireEvent.click(screen.getByRole("button", {name: "Move book"}));
    await waitFor(() => expect(moved).toHaveBeenCalledTimes(2));
    expect(put.mock.calls[1]?.[1]).toMatchObject({body: {rows: {
      [row]: ["Alpha","Beta"], west_bay_2_r2: ["Gamma"],
    }}});
  });

  it("allows reordering a full row but blocks adding a book to one", () => {
    const cards = Array.from({length: 36}, (_, i) => makeCard(String(i), String(i)));
    const layout = buildLibraryCatalogLayout(cards, realManifest);
    render(<MoveBookDialog book={layout.placements[0]!} manifest={realManifest} layout={layout}
      spaceId="s" revision="1" close={vi.fn()} refresh={vi.fn()} moved={vi.fn()} />);
    fireEvent.change(screen.getByLabelText("Position"), {target: {value: "17"}});
    expect(screen.getByRole("button", {name: "Move book"})).toBeEnabled();
    fireEvent.click(screen.getByRole("button", {name: "Row 2, full"}));
    expect(screen.getByRole("button", {name: "Move book"})).toBeDisabled();
  });
});

describe("Room manifest validation", () => {
  it("validates exported public/library/manifest.json with 36 seats, 36 stands, and 20 bays", () => {
    expect(realManifest.schema_version).toBe(1);
    expect(realManifest.coordinate_system).toBe("gltf_y_up");
    expect(realManifest.seats).toHaveLength(36);
    expect(realManifest.stands).toHaveLength(36);
    expect(realManifest.bays).toHaveLength(20);
    expect(realManifest.seats.filter((s) => s.kind === "windsor")).toHaveLength(24);
    expect(realManifest.seats.filter((s) => s.kind === "wingback")).toHaveLength(12);

    // Every slot 0..35 has a unique seat and a unique stand
    const seatSlots = new Set(realManifest.seats.map((s) => s.slot));
    const standSlots = new Set(realManifest.stands.map((s) => s.slot));
    expect(seatSlots.size).toBe(36);
    expect(standSlots.size).toBe(36);
  });
});

describe("buildLibraryCatalogLayout", () => {
  it("reserves rows, spills to the next bay and keeps automatic slots unique", () => {
    const bay = realManifest.bays.find(b => b.id === "rear_bay_4")!;
    const capacity = bay.rows.reduce((n, row) => n + row.nominal_capacity, 0);
    const targeted = Array.from({ length: capacity }, (_, i) => ({
      ...makeCard("target-" + i, "Volume"), shelf_bay_id: bay.id,
    }));
    const reserved = { ...makeCard("explicit", "Pinned"), shelf_bay_id: bay.id, shelf_row_id: bay.rows[0]!.id };
    const layout = buildLibraryCatalogLayout([makeCard("legacy", "Legacy"), ...targeted, reserved], realManifest);
    expect(layout.byBookId.get("explicit")?.address).toMatchObject({ rowId: reserved.shelf_row_id, slotIndex: 0 });
    expect(layout.byBookId.get("legacy")?.address.bayId).toBe("rear_bay_1");
    expect(layout.byBookId.get("target-" + (capacity - 1))?.address.bayId).toBe("rear_bay_5");
    expect(layout.byAddress.size).toBe(capacity + 2);
  });
  it("fills an explicitly selected lower row before spilling into another row", () => {
    const bay = realManifest.bays[1]!;
    const row = bay.rows[2]!;
    const cards = Array.from({ length: row.nominal_capacity + 1 }, (_, i) => ({
      ...makeCard(String(i), "Volume"), shelf_bay_id: bay.id, shelf_row_id: row.id,
    }));
    const layout = buildLibraryCatalogLayout(cards, realManifest);
    cards.slice(0, -1).forEach((card, slotIndex) => {
      expect(layout.byBookId.get(card.id)?.address).toMatchObject({ bayId: bay.id, rowId: row.id, slotIndex });
    });
    const overflow = layout.byBookId.get(cards.at(-1)!.id)!.address;
    expect(overflow.bayId).toBe(bay.id);
    expect(overflow.rowId).not.toBe(row.id);
  });

  it("handles 0, 1, 2 books cleanly filling Row 1 sequentially with portrait hardcover proportions", () => {
    const empty = buildLibraryCatalogLayout([], realManifest);
    expect(empty.totalBooks).toBe(0);
    expect(empty.sectionsCount).toBe(1);
    expect(empty.placements).toHaveLength(0);
    expect(empty.firstOccupiedBayId).toBe("rear_bay_1");

    const one = buildLibraryCatalogLayout([makeCard("b-1", "Dune")], realManifest);
    expect(one.totalBooks).toBe(1);
    const p1 = one.byBookId.get("b-1")!;
    expect(p1.address.section).toBe(0);
    expect(p1.address.bayId).toBe("rear_bay_1");
    expect(p1.address.rowIndex).toBe(4); // Row 1 (topmost shelf) fills first sequentially
    expect(p1.address.slotIndex).toBe(0);
    expect(p1.depth / p1.height).toBeLessThanOrEqual(0.72);
    expect(one.byAddress.get(p1.address.addressKey)?.bookId).toBe("b-1");

    const two = buildLibraryCatalogLayout(
      [makeCard("b-1", "Dune"), makeCard("b-2", "Foundation")],
      realManifest,
    );
    expect(two.totalBooks).toBe(2);
    // Appending a book leaves b-1 in the exact same physical slot and places b-2 beside it on Row 1!
    expect(two.byBookId.get("b-1")?.address).toEqual(p1.address);
    const p2 = two.byBookId.get("b-2")!;
    expect(p2.address.bayId).toBe("rear_bay_1");
    expect(p2.address.rowIndex).toBe(4);
    expect(p2.address.slotIndex).toBe(1);
  });

  it("handles last slot of row, next row, next bay, last available slot, and capacity + 1 overflow", () => {
    const firstBay = realManifest.bays[0]!;
    const firstRowCap = firstBay.rows[0]!.nominal_capacity;
    const firstBayCap = firstBay.nominal_capacity;
    const totalRoomCap = realManifest.slot_summary.total_nominal_slots;

    const books = Array.from({ length: totalRoomCap + 1 }, (_, i) =>
      makeCard(`book-${i}`, `Volume ${i + 1}`),
    );
    const layout = buildLibraryCatalogLayout(books, realManifest);

    expect(layout.slotsPerSection).toBe(totalRoomCap);
    expect(layout.sectionsCount).toBe(2);
    expect(layout.byBookId.size).toBe(totalRoomCap + 1);
    expect(layout.byAddress.size).toBe(totalRoomCap + 1);

    // Last slot of Row 1 (filled sequentially before spilling to Row 2)
    const lastInRow0 = layout.byBookId.get(`book-${firstRowCap - 1}`)!;
    expect(lastInRow0.address.bayId).toBe("rear_bay_1");
    expect(lastInRow0.address.rowIndex).toBe(4);
    expect(lastInRow0.address.slotIndex).toBe(firstRowCap - 1);

    // First slot of Row 2 after Row 1 is full
    const firstInRow1 = layout.byBookId.get(`book-${firstRowCap}`)!;
    expect(firstInRow1.address.bayId).toBe("rear_bay_1");
    expect(firstInRow1.address.rowIndex).toBe(3);
    expect(firstInRow1.address.slotIndex).toBe(0);

    // First slot of next bay
    const firstInBay2 = layout.byBookId.get(`book-${firstBayCap}`)!;
    expect(firstInBay2.address.bayId).toBe("rear_bay_2");
    expect(firstInBay2.address.slotIndex).toBe(0);

    // Last available slot in section 0
    const lastInSection0 = layout.byBookId.get(`book-${totalRoomCap - 1}`)!;
    expect(lastInSection0.address.section).toBe(0);

    // Capacity + 1 wraps cleanly to section 1, bay 1, slot 0
    const overflowBook = layout.byBookId.get(`book-${totalRoomCap}`)!;
    expect(overflowBook.address.section).toBe(1);
    expect(overflowBook.address.bayId).toBe("rear_bay_1");
    expect(overflowBook.address.slotIndex).toBe(0);
    expect(layout.sectionRange(0)).toEqual({ startIndex: 0, endIndex: totalRoomCap, count: totalRoomCap });
    expect(layout.sectionRange(1)).toEqual({ startIndex: totalRoomCap, endIndex: totalRoomCap + 1, count: 1 });
  });

  it("keeps physical positions identical across metadata edits and repeated polls", () => {
    const initial = [makeCard("id-a", "Original Title"), makeCard("id-b", "Second Book")];
    const edited = [makeCard("id-a", "Renamed Title With Cover", "New Author"), makeCard("id-b", "Second Book")];

    const l1 = buildLibraryCatalogLayout(initial, realManifest);
    const l2 = buildLibraryCatalogLayout(edited, realManifest);

    expect(l2.byBookId.get("id-a")?.address).toEqual(l1.byBookId.get("id-a")?.address);
    expect(l2.byBookId.get("id-a")?.baseCenter).toEqual(l1.byBookId.get("id-a")?.baseCenter);
    expect(l2.byBookId.get("id-b")?.address).toEqual(l1.byBookId.get("id-b")?.address);
  });
});

describe("LiveLibraryView HUD, sheets, capacity, and fallback", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });
  beforeEach(() => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (String(url).includes("/library/manifest.json")) {
          return new Response(JSON.stringify(realManifest), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        return new Response("not found", { status: 404 });
      }),
    );
  });

  const ownerMember: Member = {
    profile: { id: "u1", display_name: "Ahmed", avatar_url: null },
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
    room_slot: 0,
  };

  const friendMember: Member = {
    profile: { id: "u2", display_name: "Sara", avatar_url: null },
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
    room_slot: 1,
  };

  const hagagSpace: Space = {
    id: "space-hagag",
    name: "Hagag",
    revision: "5",
    my_membership: ownerMember,
    member_count: 3,
    max_members: 20,
  };

  it("opens the shelf panel, keeps chat open after send, and opens a carried book only after sitting", async () => {
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({} as WebGL2RenderingContext);
    const sendMessage = vi.fn().mockResolvedValue(true);
    const startManualReading = vi.fn();
    const stopManualReading = vi.fn();
    const onSelectBook = vi.fn();
    const onLaunch = vi.fn();
    const openAdd = vi.fn();
    const books = [makeCard("b1", "The Left Hand of Darkness", "Ursula K. Le Guin"), makeCard("b2", "Ficciones", "Jorge Luis Borges")];

    function Workspace({ catalog }: { catalog: Card[] }) {
      const [reading, setReading] = useState<string | null>(null);
      const [closed, setClosed] = useState<string | null>(null);
      const [resetTick, setResetTick] = useState(0);
      return <>
        <button onClick={() => setClosed("b1")}>Return from book</button>
        <button onClick={() => { setResetTick((t) => t + 1); setReading(null); }}>Shelf logo</button>
        <LiveLibraryView
          readingBookId={reading}
          onStandUp={() => setReading(null)}
          panelResetTick={resetTick}
          readingPanel={reading && (
            <div className="library-desk-sheet">
              <button type="button" onClick={() => setReading(null)}>Stand up</button>
              <button onClick={() => setReading("b2")}>Change book at desk</button>
              <span>Chapter controls for {reading}</span>
            </div>
          )}
          space={hagagSpace}
          currentUserId="u1"
          allBooks={catalog}
          filteredBooks={books}
          members={[ownerMember, friendMember]}
          membersById={{ u1: ownerMember, u2: friendMember }}
          presence={{
            roster: [
              { user_id: "u1", state: "browsing", slot: 0 },
              { user_id: "u2", state: "reading", slot: 1 },
            ],
            onlineCount: 2,
            status: "live",
            myState: "browsing",
            manualReading: false,
            pdfReading: false,
            serverTime: "2026-12-26T00:00:00Z",
            sendMessage,
            startManualReading,
            stopManualReading,
            setPdfReadingActive: vi.fn(),
            retry: vi.fn(),
          }}
          browsing={!reading}
          headingRef={{ current: null }}
          searchInputRef={{ current: null }}
          query=""
          onQueryChange={vi.fn()}
          statusFilter="all"
          onStatusFilterChange={vi.fn()}
          readerFilter="all"
          onReaderFilterChange={vi.fn()}
          noChaptersOnly={false}
          onToggleNoChapters={vi.fn()}
          collectionFilter="all"
          onCollectionFilterChange={vi.fn()}
          collections={[]}
          tagFilter="all"
          onTagFilterChange={vi.fn()}
          availableTags={[]}
          sort="recently_added"
          onSortChange={vi.fn()}
          hasFilters={false}
          resultSummary="2 books"
          myProgressCounts={{ all: 2, inProgress: 0, finished: 0 }}
          onClearAllFilters={vi.fn()}
          canAddBooks
          canSeeInvites
          canTransferCatalog
          canExportCatalog
          canDeleteBooks
          isOwner
          trashCount={0}
          hasActivityUnread={false}
          sound={false}
          reducedMotion={false}
          continueReading={{
            book: books[0]!,
            reader: {
              user_id: "u1",
              edition_id: "e1",
              done: 2,
              total: 10,
              percent: 20,
              current_chapter_id: "ch-3",
            },
            meta: "Ch. 3 · 20%",
          }}
          onToggleSound={vi.fn()}
          onSelectBook={(id, _origin, _replace, resumeTarget) => {
            onLaunch(_origin);
            onSelectBook(id, resumeTarget);
            setReading(id);
          }}
          onBookOpenSound={vi.fn()}
          onOpenAdd={openAdd}
          onOpenMembers={vi.fn()}
          onOpenInvites={vi.fn()}
          onOpenTrash={vi.fn()}
          onOpenActivity={vi.fn()}
          onOpenStudy={vi.fn()}
          onOpenCollections={vi.fn()}
          onOpenTransfer={vi.fn()}
          onOpenRename={vi.fn()}
          onOpenDeleteSpace={vi.fn()}
          onOpenShortcuts={vi.fn()}
          onOpenSpaceSwitcher={vi.fn()}
          onOpenPortfolio={vi.fn()}
          findOpenSignal={0}
          lastClosedBookId={closed}
          onRestoreHandled={() => setClosed(null)}
        />
      </>;
    }
    localStorage.removeItem("shelf.guide.v2.u1");
    const view = render(<Workspace catalog={books} />);
    fireEvent.click(await screen.findByText("Skip guide"));
    expect(localStorage.getItem("shelf.guide.v2.u1")).toBe("seen");
    fireEvent.click(screen.getByRole("button", {name: "Open library guide"}));
    fireEvent.click(screen.getByRole("button", {name: "Together"}));
    fireEvent.click(screen.getByRole("button", {name: "Enter the library"}));
    await screen.findByRole("button", { name: /Focus North Stacks.*Bay 1/i }, { timeout: 5000 });
    const chatButton = await screen.findByRole("button", { name: "Chat in this library" });
    expect(chatButton.closest(".library-hud-bottom-right")).not.toBeNull();
    expect(chatButton.closest(".library-hud-top")).toBeNull();
    fireEvent.click(chatButton);
    const message = screen.getByRole("textbox", { name: "Message the room" });
    fireEvent.change(message, { target: { value: "Hello" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(sendMessage).toHaveBeenCalledWith("Hello");
    await waitFor(() => expect(message).toHaveValue(""));
    fireEvent.change(message, { target: { value: "Next" } });
    expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
    expect(await screen.findByRole("region", { name: "Room chat" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Minimize chat" }));
    fireEvent.click(screen.getByText("Return from book"));
    await screen.findByRole("button", { name: /Focus North Stacks.*Bay 1/i });
    expect(screen.getByRole("button", { name: "Minimize shelf" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Row 3, 0 books" }));
    expect(screen.getByText("Row 3 is empty")).toBeInTheDocument();
    expect(document.querySelector("[data-bay-book]")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Row 1, 2 books" }));
    const firstBook = document.querySelector<HTMLButtonElement>('[data-bay-book="b1"]')!;
    act(() => firstBook.focus());
    expect(document.activeElement).toHaveAttribute("data-bay-book", "b1");
    fireEvent.keyDown(firstBook, { key: "ArrowRight", code: "ArrowRight" });
    expect(document.activeElement).toHaveAttribute("data-bay-book", "b2");
    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown", code: "ArrowDown" });
    fireEvent.click(screen.getByRole("button", { name: "Add volume" }));
    expect(openAdd).toHaveBeenCalledWith(expect.objectContaining({ rowId: "rear_bay_1_r3" }));
    fireEvent.keyDown(document.activeElement!, { key: "ArrowUp", code: "ArrowUp" });
    expect(document.activeElement).toHaveAttribute("data-bay-book", "b1");
    fireEvent.click(screen.getByRole("button", { name: /Next bay/i }));
    fireEvent.click(screen.getByRole("button", { name: "Add volume" }));
    expect(openAdd).toHaveBeenCalledWith({
      id: "rear_bay_2",
      label: "North Stacks · Bay 2 · Row 1",
      rowId: "rear_bay_2_r4",
    });
    view.rerender(<Workspace catalog={[...books, makeCard("b3", "Remote addition")]} />);
    expect(screen.getByRole("button", { name: /Focus North Stacks.*Bay 2/i })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Minimize shelf" }));
    expect(screen.queryByRole("button", { name: "Next bay" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Focus North Stacks.*Bay 2/i }));
    expect(screen.getByRole("button", { name: "Next bay" })).toBeInTheDocument();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("button", { name: "Next bay" })).toBeNull();

    expect(screen.getByRole("heading", { name: "Hagag" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /2 online, 3 of 20 members/i })).toBeInTheDocument();

    // Open People sheet and click "Read here"
    fireEvent.click(screen.getByRole("button", { name: /People in library/i }));
    expect(screen.getByText(/In the room now \(2\)/i)).toBeInTheDocument();
    expect(screen.getByText(/Reading · seated/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Walk in room" }));
    expect(startManualReading).not.toHaveBeenCalled();

    // A world-space click from the aisle must browse before it picks up.
    act(() => latestSceneCallbacks?.onSelectBook?.("b1", null));
    expect(document.querySelector('[data-bay-book="b1"]')).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Held book" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Minimize shelf" }));
    act(() => latestSceneCallbacks?.onSelectBook?.("b1", null));
    expect(screen.getByRole("button", { name: "Minimize shelf" })).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Held book" })).toBeNull();
    act(() => latestSceneCallbacks?.onSelectBook?.("b1", null));
    expect(screen.getByRole("region", { name: "Held book" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", {name:"Put book back"}));

    // Find remains an explicit pickup action.
    fireEvent.click(screen.getByRole("button", { name: "Find a book" }));
    expect(screen.getByText("The Left Hand of Darkness")).toBeInTheDocument();
    const openButtons = screen.getAllByRole("button", { name: "Open" });
    fireEvent.click(openButtons[0]!);
    expect(onSelectBook).not.toHaveBeenCalled();
    expect(screen.getByRole("region", { name: "Held book" })).toBeInTheDocument();
    const seatPose = { x: 4.3, z: 2.8, yaw: 0, zone: "desks" as const, seat: 0 };
    act(() => latestSceneCallbacks?.onPose?.(seatPose));
    expect(onSelectBook).toHaveBeenCalledWith("b1", null);
    expect(onLaunch).toHaveBeenCalledWith(expect.objectContaining({
      fromHands: true, rect: { left: 320, top: 260, width: 150, height: 210 },
    }));
    expect(screen.getByTestId("library-desk-overlay")).toBeInTheDocument();
    expect(screen.getByText("Chapter controls for b1")).toBeInTheDocument();
    const seatedCanvas = screen.getByTestId("live-library-canvas-host");
    standUpSpy.mockClear();
    fireEvent.click(screen.getByText("Change book at desk"));
    expect(screen.getByText("Chapter controls for b2")).toBeInTheDocument();
    expect(screen.getByTestId("live-library-canvas-host")).toBe(seatedCanvas);
    expect(standUpSpy).not.toHaveBeenCalled();
    expect(stopManualReading).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: /Book details/i })).toBeNull();
    expect(screen.getByTestId("live-library-canvas-host")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Chat in this library" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Stand up" }));
    expect(stopManualReading).toHaveBeenCalledTimes(1);

    act(() => latestSceneCallbacks?.onPose?.({ ...seatPose, seat: undefined }));
    fireEvent.click(screen.getByRole("button", { name: "Put book back" }));
    // Resume reading keeps the current chapter when the player sits.
    fireEvent.click(screen.getByRole("button", { name: /Resume reading/i }));
    act(() => latestSceneCallbacks?.onPose?.(seatPose));
    expect(onSelectBook).toHaveBeenLastCalledWith("b1", { bookId: "b1", chapterId: "ch-3" });
    expect(screen.getByTestId("library-desk-overlay")).toBeInTheDocument();

    // Clicking the Shelf logo (panelResetTick) exits cleanly and stops manual reading
    fireEvent.click(screen.getByText("Shelf logo"));
    expect(screen.queryByTestId("library-desk-overlay")).toBeNull();
    expect(stopManualReading).toHaveBeenCalledTimes(2);

    fireEvent.click(screen.getByRole("button", { name: "Put book back" }));
    // Browsing from a chair should not switch to a shelf camera (#217).
    standUpSpy.mockClear();
    act(() => {
      latestSceneCallbacks?.onPose?.({ x: 4.3, z: 2.8, yaw: 0, zone: "desks", seat: 0 });
    });
    expect(screen.getByTestId("library-seated-prompt")).toBeInTheDocument();
    expect(screen.getByText("Select a book to start reading")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", {name: "Look around"}));
    expect(screen.getByText("Drag to look around")).toBeInTheDocument();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(standUpSpy).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText(/Study status/), { target: { value: "Building a compiler" } });
    fireEvent.click(screen.getByRole("button", { name: "Share status" }));
    expect(screen.queryByTestId("library-seated-prompt")).toBeNull();
    expect(standUpSpy).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Edit status" }));
    expect(screen.getByLabelText(/Study status/)).toHaveValue("Building a compiler");
    fireEvent.click(screen.getByRole("button", { name: "Clear" }));
    expect(screen.getByLabelText(/Study status/)).toHaveValue("");
    focusBaySpy.mockClear();
    focusBookSpy.mockClear();
    fireEvent.click(screen.getByText("Return from book"));
    expect(focusBookSpy).not.toHaveBeenCalled();
    expect(screen.getByTestId("library-seated-prompt")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Find a book" }));
    fireEvent.click(screen.getByRole("button", { name: "Locate Ficciones on shelf" }));
    fireEvent.click(screen.getByRole("button", { name: "Next bay" }));
    fireEvent.click(screen.getByRole("button", { name: "Minimize shelf" }));
    expect(screen.getByTestId("library-seated-prompt")).toBeInTheDocument();
    // jsdom has no native modal lifecycle.
    const create = document.createElement.bind(document);
    vi.spyOn(document, "createElement").mockImplementation(((tag: string) => {
      const el = create(tag);
      if (tag === "dialog") Object.assign(el, {
        showModal: () => el.setAttribute("open", ""),
        close: () => el.removeAttribute("open"),
      });
      return el;
    }) as typeof document.createElement);
    const choose = screen.getByRole("button", { name: "Select a book" });
    choose.focus();
    fireEvent.click(choose);
    const search = screen.getByRole("searchbox", { name: "Search shelf books" });
    expect(search).toHaveFocus();
    fireEvent.keyDown(search, { key: "Escape" });
    expect(choose).toHaveFocus();
    fireEvent.click(choose);
    const query = screen.getByRole("searchbox", { name: "Search shelf books" });
    fireEvent.change(query, { target: { value: "borges" } });
    onSelectBook.mockClear();
    fireEvent.keyDown(query, { key: "Enter" });
    expect(onSelectBook).toHaveBeenCalledExactlyOnceWith("b2", null);
    expect(onLaunch).toHaveBeenLastCalledWith(undefined);
    expect(screen.getByText("Chapter controls for b2")).toBeInTheDocument();
    expect(screen.getByTestId("live-library-canvas-host")).toBe(seatedCanvas);
    expect(screen.queryByRole("dialog", { name: "Select a book" })).toBeNull();

    // A visible spine still uses its first click to browse, then opens at the desk.
    fireEvent.click(screen.getByRole("button", { name: "Stand up" }));
    act(() => latestSceneCallbacks?.onPose?.({ ...seatPose, seat: undefined }));
    fireEvent.click(screen.getByRole("button", { name: "Put book back" }));
    act(() => latestSceneCallbacks?.onPose?.(seatPose));
    onSelectBook.mockClear();
    act(() => latestSceneCallbacks?.onSelectBook?.("b1", null));
    expect(document.querySelector('[data-bay-book="b1"]')).toBeInTheDocument();
    expect(onSelectBook).not.toHaveBeenCalled();
    act(() => latestSceneCallbacks?.onSelectBook?.("b1", null));
    expect(onSelectBook).toHaveBeenCalledExactlyOnceWith("b1", null);
    expect(screen.getByText("Chapter controls for b1")).toBeInTheDocument();
    expect(standUpSpy).not.toHaveBeenCalled();
    expect(focusBaySpy).not.toHaveBeenCalled();
    expect(focusBookSpy).not.toHaveBeenCalled();
  });

  it("uses design tokens and valid loaded font weights in library.css and shelf3d.css (#169)", () => {
    const libraryCss = readFileSync(resolve(process.cwd(), "src/features/library/library.css"), "utf8");
    const shelf3dCss = readFileSync(resolve(process.cwd(), "src/features/shelf/shelf3d.css"), "utf8");
    expect(libraryCss).not.toMatch(/#b89452/i);
    expect(libraryCss).not.toMatch(/\.library-space-name\b/);
    expect(libraryCss).not.toMatch(/font-weight:\s*(550|650)\b/);
    expect(shelf3dCss).not.toMatch(/\b(550|650)\b/);
    expect(libraryCss).toContain("--library-radius-control: 0.5rem");
    expect(libraryCss).toContain("--library-radius-surface: 0.75rem");
  });

  it("shows empty-room fallback when WebGL is unavailable and offers catalog search", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      json: async () => rawManifest,
    } as Response);
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);

    render(
      <LiveLibraryView
        space={{
          id: "sp-1",
          name: "Hagag",
          revision: "1",
          member_count: 1,
          max_members: 20,
          my_membership: {
            profile: { id: "u1", display_name: "Ahmed", avatar_url: null },
            is_owner: true,
            joined_at: "2026-01-01T00:00:00Z",
            flags: {
              can_add_books: true,
              can_edit_books: true,
              can_delete_books: true,
              can_invite: true,
              can_track_progress: true,
            },
            version: "1",
            room_slot: 0,
          },
        }}
        currentUserId="u1"
        allBooks={[]}
        filteredBooks={[]}
        members={[]}
        membersById={{}}
        presence={{
          roster: [],
          onlineCount: 0,
          status: "live",
          myState: "browsing",
          manualReading: false,
          pdfReading: false,
          serverTime: "2026-12-26T00:00:00Z",
          startManualReading: vi.fn(),
          stopManualReading: vi.fn(),
          setPdfReadingActive: vi.fn(),
          retry: vi.fn(),
        }}
        browsing
        headingRef={{ current: null }}
        searchInputRef={{ current: null }}
        query=""
        onQueryChange={vi.fn()}
        statusFilter="all"
        onStatusFilterChange={vi.fn()}
        readerFilter="all"
        onReaderFilterChange={vi.fn()}
        noChaptersOnly={false}
        onToggleNoChapters={vi.fn()}
        collectionFilter="all"
        onCollectionFilterChange={vi.fn()}
        collections={[]}
        tagFilter="all"
        onTagFilterChange={vi.fn()}
        availableTags={[]}
        sort="recently_added"
        onSortChange={vi.fn()}
        hasFilters={false}
        resultSummary="0 books"
        myProgressCounts={{ all: 0, inProgress: 0, finished: 0 }}
        onClearAllFilters={vi.fn()}
        canAddBooks
        canSeeInvites
        canTransferCatalog
        canExportCatalog
        canDeleteBooks
        isOwner
        trashCount={0}
        hasActivityUnread={false}
        sound={false}
        reducedMotion
        continueReading={null}
        onSelectBook={vi.fn()}
        onBookOpenSound={vi.fn()}
        onOpenAdd={vi.fn()}
        onOpenMembers={vi.fn()}
        onOpenInvites={vi.fn()}
        onOpenActivity={vi.fn()}
        onOpenStudy={vi.fn()}
        onOpenTrash={vi.fn()}
        onOpenCollections={vi.fn()}
        onOpenTransfer={vi.fn()}
        onOpenRename={vi.fn()}
        onOpenDeleteSpace={vi.fn()}
        onOpenShortcuts={vi.fn()}
        onOpenSpaceSwitcher={vi.fn()}
        onOpenPortfolio={vi.fn()}
        onToggleSound={vi.fn()}
        findOpenSignal={0}
        lastClosedBookId={null}
        onRestoreHandled={vi.fn()}
      />,
    );

    await waitFor(
      () => {
        expect(screen.getByText(/Interactive 3D room unavailable/i)).toBeInTheDocument();
      },
      { timeout: 5000 },
    );
    expect(screen.getByRole("button", { name: /Retry library/i })).toBeInTheDocument();
    const browse = screen.getByRole("button", { name: "Browse catalog" });
    fireEvent.click(browse);
    expect(screen.getByRole("searchbox", { name: "Search shelf" })).toHaveFocus();
    fireEvent.click(screen.getByRole("button", { name: "Close panel" }));
    await waitFor(() => expect(browse).toHaveFocus());
  });
});

describe("useRoomPresence", () => {
  const response = { data: { members: [], server_time: "now", lease_ttl_seconds: 45 } } as never;
  const failure = (status: number) => new ApiError(
    new Response(null, { status, headers: { "Retry-After": "7" } }),
    { code: "unexpected_response", message: "Presence failed" },
  );
  const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  const pose = { x: 4, z: 5, yaw: 0, zone: "stacks" as const };

  it.each([401, 403, 404])("stops all activity after a terminal %i poll", async status => {
    vi.useFakeTimers();
    const put = vi.spyOn(api, "PUT").mockResolvedValue(response);
    const get = vi.spyOn(api, "GET").mockRejectedValue(failure(status));
    const denied = vi.fn();
    const { result } = renderHook(() => useRoomPresence({ spaceId: "s", enabled: true, onUnauthorizedSpace: denied }));
    await advance(3000);
    act(() => result.current.updatePose?.(pose));
    fireEvent(window, new Event("online"));
    await advance(60000);
    expect(get).toHaveBeenCalledOnce();
    expect(put).toHaveBeenCalledOnce();
    expect(result.current.status).toBe("unavailable");
    expect(denied).toHaveBeenCalledTimes(status === 401 ? 0 : 1);
  });

  it.each(["space_full", "room_permission_denied"] as const)("recovers from %s without losing membership", async code => {
    vi.useFakeTimers();
    const status = code === "space_full" ? 409 : 403;
    const error = new ApiError(new Response(null, { status }), { code, message: code, request_id: "test" });
    vi.spyOn(api, "GET").mockResolvedValue(response);
    vi.spyOn(api, "PUT").mockRejectedValueOnce(error).mockResolvedValue(response);
    const { result } = renderHook(() => useRoomPresence({ spaceId: "s", enabled: true }));
    await advance(1);
    expect(result.current.roomFull).toBe(code === "space_full");
    expect(result.current.voiceLeaseValid).toBe(false);
    await advance(5100);
    expect(result.current.roomFull).toBe(false);
    expect(result.current.voiceLeaseValid).toBe(true);
  });

  it("stops heartbeats and polling after membership loss on PUT", async () => {
    vi.useFakeTimers();
    const put = vi.spyOn(api, "PUT").mockResolvedValueOnce(response).mockRejectedValue(failure(403));
    const get = vi.spyOn(api, "GET").mockResolvedValue(response);
    renderHook(() => useRoomPresence({ spaceId: "s", enabled: true }));
    await advance(16000);
    const count = get.mock.calls.length;
    await advance(60000);
    expect(get).toHaveBeenCalledTimes(count);
    expect(put).toHaveBeenCalledTimes(2);
  });

  it("backs off pose updates and retries the latest sample without losing live status", async () => {
    vi.useFakeTimers();
    vi.spyOn(api, "DELETE").mockResolvedValue(response);
    vi.spyOn(api, "GET").mockResolvedValue(response);
    const put = vi.spyOn(api, "PUT").mockResolvedValueOnce(response).mockRejectedValueOnce(failure(429)).mockResolvedValue(response);
    const { result } = renderHook(() => useRoomPresence({ spaceId: "s", enabled: true }));
    await advance(1);
    result.current.updatePose?.(pose);
    await advance(850);
    result.current.updatePose?.({ ...pose, x: 7 });
    await advance(6999);
    expect(result.current.status).toBe("live");
    expect(put).toHaveBeenCalledTimes(2);
    await advance(1);
    expect(put).toHaveBeenCalledTimes(3);
    expect(put.mock.calls[2]?.[1]).toMatchObject({ body: { pose: { x: 7 } } });
  });

  it("keeps voice on a tab switch and an isolated failed heartbeat, then stops on removal", async () => {
    vi.useFakeTimers();
    const remove = vi.spyOn(api, "DELETE").mockResolvedValue(response);
    vi.spyOn(api, "GET").mockResolvedValue(response);
    const put = vi.spyOn(api, "PUT").mockResolvedValueOnce(response)
      .mockRejectedValueOnce(failure(503)).mockRejectedValueOnce(failure(403));
    const { result } = renderHook(() => useRoomPresence({ spaceId: "s", enabled: true }));
    await advance(1);
    act(() => result.current.share?.({ voice: "voice-session", mic: true }));
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    fireEvent(document, new Event("visibilitychange"));
    expect(remove).not.toHaveBeenCalled();
    await advance(15000);
    expect(put).toHaveBeenCalledTimes(2);
    expect(result.current.status).toBe("live");
    expect(result.current.voiceLeaseValid).toBe(true);
    await advance(15000);
    expect(result.current.status).toBe("unavailable");
    expect(result.current.voiceLeaseValid).toBe(false);
  });

  it("expires the local voice lease even when other roster reads still succeed", async () => {
    vi.useFakeTimers();
    vi.spyOn(api, "DELETE").mockResolvedValue(response);
    vi.spyOn(api, "GET").mockResolvedValue(response);
    vi.spyOn(api, "PUT").mockResolvedValueOnce(response).mockRejectedValue(failure(503));
    const { result } = renderHook(() => useRoomPresence({ spaceId: "s", enabled: true }));
    await advance(1);
    act(() => result.current.share?.({ voice: "voice-session", mic: true }));
    await advance(44000);
    expect(result.current.voiceLeaseValid).toBe(true);
    await advance(1000);
    expect(result.current.voiceLeaseValid).toBe(false);
  });

  it("aborts pre-hide movement and ignores late responses from an old session", async () => {
    vi.useFakeTimers();
    vi.spyOn(api, "DELETE").mockResolvedValue(response);
    let rejectOld!: (reason?: unknown) => void;
    const oldPromise = new Promise<never>((_resolve, reject) => {
      rejectOld = reject;
    });
    const put = vi.spyOn(api, "PUT").mockResolvedValueOnce(response).mockReturnValueOnce(oldPromise).mockResolvedValue(response);
    const { result } = renderHook(() => useRoomPresence({ spaceId: "s", enabled: true }));
    await advance(1);
    result.current.updatePose?.(pose);
    await advance(850);
    fireEvent(window, new Event("pagehide"));
    const secondCallInit = put.mock.calls[1]?.[1] as { signal?: AbortSignal } | undefined;
    expect(secondCallInit?.signal?.aborted).toBe(true);
    fireEvent(window, new Event("pageshow"));
    await advance(1);
    result.current.updatePose?.(pose);
    rejectOld(failure(403));
    await advance(100);
    result.current.updatePose?.({ ...pose, x: 9 });
    await advance(850);
    expect(put).toHaveBeenCalledTimes(4);
    expect(result.current.status).toBe("live");
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  function PresenceHarness({ spaceId }: { spaceId: string }) {
    const p = useRoomPresence({ spaceId, enabled: true });
    return (
      <div>
        <span data-testid="state">{p.myState}</span>
        <span data-testid="count">{p.onlineCount}</span>
        <button type="button" onClick={p.startManualReading}>start</button>
        <button type="button" onClick={p.stopManualReading}>stop</button>
      </div>
    );
  }

  it("heartbeats browsing on join, transitions to reading with monotonic seq, and releases on unmount", async () => {
    const sessions: string[] = [];
    const seqs: number[] = [];
    const states: string[] = [];
    const putSpy = vi.spyOn(api, "PUT").mockImplementation(async (_path, init) => {
      const body = (init as { body?: { state: string; seq: number } } | undefined)?.body;
      if (body) {
        sessions.push((init as { params: { path: { sessionId: string } } }).params.path.sessionId);
        seqs.push(body.seq);
        states.push(body.state);
      }
      return {
        data: {
          server_time: "2026-12-26T00:00:00Z",
          lease_ttl_seconds: 45,
          members: [
            {
              user_id: "u1",
              state: (body?.state ?? "browsing") as "browsing" | "reading",
              slot: 0,
            },
          ],
        },
        response: new Response(null, { status: 200 }),
      } as never;
    });
    const deleteSpy = vi.spyOn(api, "DELETE").mockResolvedValue({
      response: new Response(null, { status: 204 }),
    } as never);
    vi.spyOn(api, "GET").mockResolvedValue({
      data: { server_time: "2026-12-26T00:00:00Z", lease_ttl_seconds: 45, members: [] },
      response: new Response(null, { status: 200 }),
    } as never);

    const { unmount } = render(<PresenceHarness spaceId="sp-pres" />);
    await waitFor(() => {
      expect(putSpy).toHaveBeenCalledTimes(1);
    });
    expect(states[0]).toBe("browsing");

    fireEvent.click(screen.getByRole("button", { name: "start" }));
    await waitFor(() => {
      expect(putSpy).toHaveBeenCalledTimes(2);
    });
    expect(states[1]).toBe("reading");
    expect(seqs[1]!).toBeGreaterThan(seqs[0]!);

    fireEvent.click(screen.getByRole("button", { name: "stop" }));
    await waitFor(() => {
      expect(putSpy).toHaveBeenCalledTimes(3);
    });
    expect(states[2]).toBe("browsing");
    expect(seqs[2]!).toBeGreaterThan(seqs[1]!);

    fireEvent(window, new Event("pagehide"));
    fireEvent(window, new Event("pageshow"));
    await waitFor(() => expect(putSpy).toHaveBeenCalledTimes(4));
    expect(sessions[3]).not.toBe(sessions[0]);
    unmount();
    expect(deleteSpy).toHaveBeenCalledTimes(2);
    expect(deleteSpy.mock.calls[0]?.[1]).toMatchObject({ keepalive: true });
  });
});


it("keeps a live microphone and playback settings on entering and leaving a PDF", async () => {
  const track = { stop: vi.fn(), onended: null };
  const getUserMedia = vi.fn(async () => ({ getAudioTracks: () => [track] }));
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia } });
  vi.stubGlobal("RTCPeerConnection", class {});
  vi.stubGlobal("AudioContext", class {
    resume = vi.fn(async () => {});
    close = vi.fn(async () => {});
  });
  const presence: RoomPresenceValue = {
    roster: [], onlineCount: 1, status: "live", myState: "browsing",
    manualReading: false, pdfReading: false, serverTime: null,
    startManualReading: vi.fn(), stopManualReading: vi.fn(), setPdfReadingActive: vi.fn(),
    retry: vi.fn(), command: vi.fn(async () => true),
  };
  const useAudio = (pdfReading: boolean) =>
    useRoomAudio({ ...presence, pdfReading }, "voice-test-reader", "voice-test-space");

  try {
    const room = renderHook(useAudio, { initialProps: false });
    expect(room.result.current.mic).toBe(false);
    const id = room.result.current.voiceId;
    expect(id).toBeDefined();
    expect(getUserMedia).not.toHaveBeenCalled();

    await act(async () => { await room.result.current.toggleMic(); });
    act(() => {
      room.result.current.setSilent(true);
      room.result.current.setVolume(0.67);
      room.result.current.toggleUser("other-reader");
    });
    for (const pdfReading of [true, false]) {
      room.rerender(pdfReading);
      expect(room.result.current).toMatchObject({ voiceId: id, mic: true, silent: true, volume: 0.67 });
      expect(room.result.current.muted).toEqual(new Set(["other-reader"]));
      expect(track.stop).not.toHaveBeenCalled();
      expect(getUserMedia).toHaveBeenCalledTimes(1);
    }
    vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    fireEvent(document, new Event("visibilitychange"));
    expect(room.result.current).toMatchObject({ voiceId: id, mic: true });
    expect(track.stop).not.toHaveBeenCalled();
    vi.restoreAllMocks();
    act(() => { room.result.current.leave(); });
    room.rerender(true);
    expect(room.result.current.voiceId).toBeUndefined();
    expect(track.stop).toHaveBeenCalledTimes(1);
    room.unmount();

    const reopened = renderHook(useAudio, { initialProps: false });
    expect(reopened.result.current).toMatchObject({ voiceId: undefined, mic: false, silent: true, volume: 0.67 });
    expect(reopened.result.current.muted).toEqual(new Set(["other-reader"]));
    act(() => { reopened.result.current.join(); });
    expect(reopened.result.current.voiceId).toBeDefined();
    expect(reopened.result.current.mic).toBe(false);
    expect(getUserMedia).toHaveBeenCalledTimes(1);
    reopened.unmount();
    const fresh = renderHook(useAudio, { initialProps: false });
    expect(fresh.result.current.voiceId).toBeDefined();
    expect(fresh.result.current.mic).toBe(false);
    fresh.unmount();
  } finally {
    cleanup();
    localStorage.removeItem("shelf.room.audio.voice-test-reader.voice-test-space");
    vi.unstubAllGlobals();
  }
});
