import "@testing-library/jest-dom/vitest";
import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { components } from "@/api/generated/schema";
import { buildLibraryCatalogLayout } from "@/features/library/layout";
import { validateRoomManifest, type RoomManifest } from "@/features/library/manifest";
import { LiveLibraryView } from "@/features/library/LiveLibraryView";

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

describe("Room manifest validation", () => {
  it("validates exported public/library/manifest.json with 20 seats, 20 stands, and 20 bays", () => {
    expect(realManifest.schema_version).toBe(1);
    expect(realManifest.coordinate_system).toBe("gltf_y_up");
    expect(realManifest.seats).toHaveLength(20);
    expect(realManifest.stands).toHaveLength(20);
    expect(realManifest.bays).toHaveLength(20);
    expect(realManifest.seats.filter((s) => s.kind === "windsor")).toHaveLength(16);
    expect(realManifest.seats.filter((s) => s.kind === "wingback")).toHaveLength(4);

    // Every slot 0..19 has a unique seat and a unique stand
    const seatSlots = new Set(realManifest.seats.map((s) => s.slot));
    const standSlots = new Set(realManifest.stands.map((s) => s.slot));
    expect(seatSlots.size).toBe(20);
    expect(standSlots.size).toBe(20);
  });
});

describe("buildLibraryCatalogLayout", () => {
  it("handles 0, 1, 2 books cleanly starting in the first lit lower bay at eye level", () => {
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
    expect(p1.address.rowIndex).toBe(3); // eye-level row fills first
    expect(p1.address.slotIndex).toBe(0);
    expect(one.byAddress.get(p1.address.addressKey)?.bookId).toBe("b-1");

    const two = buildLibraryCatalogLayout(
      [makeCard("b-1", "Dune"), makeCard("b-2", "Foundation")],
      realManifest,
    );
    expect(two.totalBooks).toBe(2);
    // Appending a book leaves b-1 in the exact same physical slot!
    expect(two.byBookId.get("b-1")?.address).toEqual(p1.address);
    const p2 = two.byBookId.get("b-2")!;
    expect(p2.address.bayId).toBe("rear_bay_1");
    expect(p2.address.rowIndex).toBe(3);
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

    // Last slot of first row
    const lastInRow0 = layout.byBookId.get(`book-${firstRowCap - 1}`)!;
    expect(lastInRow0.address.bayId).toBe("rear_bay_1");
    expect(lastInRow0.address.slotIndex).toBe(firstRowCap - 1);

    // First slot of next row
    const firstInRow1 = layout.byBookId.get(`book-${firstRowCap}`)!;
    expect(firstInRow1.address.bayId).toBe("rear_bay_1");
    expect(firstInRow1.address.rowIndex).toBe(2); // second eye-level row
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

  it("renders space name once, presence/member count, Find & People sheets, and Read here toggle", async () => {
    const startManualReading = vi.fn();
    const stopManualReading = vi.fn();
    const onSelectBook = vi.fn();
    const books = [makeCard("b1", "The Left Hand of Darkness", "Ursula K. Le Guin"), makeCard("b2", "Ficciones", "Jorge Luis Borges")];

    render(
      <LiveLibraryView
        space={hagagSpace}
        currentUserId="u1"
        allBooks={books}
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
          startManualReading,
          stopManualReading,
          setPdfReadingActive: vi.fn(),
          retry: vi.fn(),
        }}
        browsing
        indexView={false}
        onViewChange={vi.fn()}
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
        studyElapsedSeconds={0}
        studyRunning={false}
        hasActiveStudySession={false}
        sound={false}
        reducedMotion
        continueReading={null}
        onToggleSound={vi.fn()}
        onSelectBook={onSelectBook}
        onBookOpenSound={vi.fn()}
        onOpenAdd={vi.fn()}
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
        lastClosedBookId={null}
      />,
    );

    expect(screen.getByRole("heading", { name: "Hagag" })).toBeInTheDocument();
    expect(screen.getByText(/2 online · 3\/20 members/i)).toBeInTheDocument();

    // Open People sheet and click "Read here"
    fireEvent.click(screen.getByRole("button", { name: /People in library/i }));
    expect(screen.getByText(/In the room now \(2\)/i)).toBeInTheDocument();
    expect(screen.getByText(/Reading · seated/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Read here" }));
    expect(startManualReading).toHaveBeenCalledTimes(1);

    // Open Find sheet and open a book directly
    fireEvent.click(screen.getByRole("button", { name: "Find a book" }));
    expect(screen.getByText("The Left Hand of Darkness")).toBeInTheDocument();
    const openButtons = screen.getAllByRole("button", { name: "Open" });
    fireEvent.click(openButtons[0]!);
    expect(onSelectBook).toHaveBeenCalledWith("b1", undefined, false, null);
  });
});
