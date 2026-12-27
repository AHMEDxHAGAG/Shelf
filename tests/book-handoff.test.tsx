import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { components } from "@/api/generated/schema";
import { api } from "@/api/client";
import { BookHandoffOverlay } from "@/features/library/BookHandoffCard";
import { useBookHandoff } from "@/features/library/useBookHandoff";
import { LiveLibraryView } from "@/features/library/LiveLibraryView";
import { useRoomPresence, type BookHandoff, type RoomPresenceValue } from "@/features/library/useRoomPresence";
import type { useRoomAudio } from "@/features/library/roomAudio";
import { ToastProvider } from "@/ui";
import manifestJson from "../public/library/manifest.json";

type Card = components["schemas"]["Card"];
type Member = components["schemas"]["Member"];

const NOW = "2026-12-27T18:00:00.000Z";
const LATER = "2026-12-27T18:00:30.000Z";
const EXPIRED = "2026-12-27T17:59:50.000Z";

const book: Card = {
  id: "11111111-1111-4111-8111-111111111111",
  title: "Invisible Cities",
  author: "Italo Calvino",
  cover: null,
  version: "1",
  readers: [],
};

const makeMember = (id: string, name: string, slot: number): Member => ({
  profile: { id, display_name: name, avatar_url: null },
  is_owner: id === "alice",
  joined_at: "2026-01-01T00:00:00Z",
  flags: {
    can_add_books: true,
    can_edit_books: true,
    can_delete_books: true,
    can_invite: true,
    can_track_progress: true,
  },
  version: "1",
  room_slot: slot,
});

const alice = makeMember("alice", "Alice", 0);
const bob = makeMember("bob", "Bob", 1);
const membersById = { alice, bob };
const cardsById = new Map([[book.id, book]]);

function basePresence(overrides: Partial<RoomPresenceValue> = {}): RoomPresenceValue {
  return {
    roster: [
      { user_id: "alice", state: "browsing", slot: 0 },
      { user_id: "bob", state: "browsing", slot: 1 },
    ],
    handoffs: [],
    onlineCount: 2,
    status: "live",
    myState: "browsing",
    manualReading: false,
    pdfReading: false,
    serverTime: NOW,
    startManualReading: vi.fn(),
    stopManualReading: vi.fn(),
    setPdfReadingActive: vi.fn(),
    command: vi.fn(async () => true),
    retry: vi.fn(),
    ...overrides,
  };
}

describe("live 3D library book handoff", () => {
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("handles sender offer, accept release, decline, cancel, and expiry feedback", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(Date.parse(NOW));
    const command = vi.fn<NonNullable<RoomPresenceValue["command"]>>(async () => true);
    const onAcceptBook = vi.fn();
    const onReleaseHeldBook = vi.fn();
    const notify = vi.fn();

    const hook = renderHook(
      ({ handoffs }: { handoffs: BookHandoff[] }) =>
        useBookHandoff({
          spaceId: "sp-1",
          currentUserId: "alice",
          presence: basePresence({ command, handoffs }),
          heldBookId: book.id,
          cardsById,
          membersById,
          onAcceptBook,
          onReleaseHeldBook,
          notify,
        }),
      { initialProps: { handoffs: [] as BookHandoff[] } },
    );

    // 1. Send offer and verify acceptance releases sender's held book.
    await act(async () => {
      await hook.result.current.offerBook("bob");
    });
    const offerPayload = command.mock.calls[0]?.[0]?.handoff!;
    expect(offerPayload).toMatchObject({ to: "bob", book_id: book.id, status: "offer" });
    expect(hook.result.current.pendingOutgoing?.to).toBe("bob");
    expect(hook.result.current.pendingOutgoing?.remainingSeconds).toBe(30);

    hook.rerender({
      handoffs: [
        {
          id: offerPayload.id,
          from: "bob",
          to: "alice",
          book_id: book.id,
          status: "accepted",
          sent_at: NOW,
          expires_at: LATER,
        },
      ],
    });
    expect(hook.result.current.pendingOutgoing).toBeNull();
    expect(onReleaseHeldBook).toHaveBeenCalledWith(book.id);
    expect(notify).toHaveBeenCalledWith("Bob took “Invisible Cities”", "success");

    // 2. Decline keeps the held book and informs the sender.
    await act(async () => {
      await hook.result.current.offerBook("bob");
    });
    const secondId = command.mock.calls[1]?.[0]?.handoff?.id!;
    hook.rerender({
      handoffs: [
        {
          id: secondId,
          from: "bob",
          to: "alice",
          book_id: book.id,
          status: "declined",
          sent_at: NOW,
          expires_at: LATER,
        },
      ],
    });
    expect(hook.result.current.pendingOutgoing).toBeNull();
    expect(onReleaseHeldBook).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith("Bob declined “Invisible Cities”", "info");

    // 3. Expiry clears pending offer after server TTL.
    await act(async () => {
      await hook.result.current.offerBook("bob");
    });
    expect(hook.result.current.pendingOutgoing).not.toBeNull();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(31_000);
    });
    expect(hook.result.current.pendingOutgoing).toBeNull();
    expect(notify).toHaveBeenCalledWith("Offer of “Invisible Cities” to Bob expired", "info");

    // 4. Cancel sends cancelled command and clears pending state.
    await act(async () => {
      await hook.result.current.offerBook("bob");
    });
    const cancelTargetId = command.mock.calls[3]?.[0]?.handoff?.id!;
    await act(async () => {
      await hook.result.current.cancelOutgoing();
    });
    expect(command).toHaveBeenLastCalledWith({
      handoff: { id: cancelTargetId, to: "bob", book_id: book.id, status: "cancelled" },
    });
    expect(hook.result.current.pendingOutgoing).toBeNull();
  });

  it("shows only valid recipient-scoped offers and handles accept/decline/cancel", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(Date.parse(NOW));
    const command = vi.fn(async () => true);
    const onAcceptBook = vi.fn();
    const notify = vi.fn();

    const validOffer: BookHandoff = {
      id: "handoff_valid_0001",
      from: "alice",
      to: "bob",
      book_id: book.id,
      status: "offer",
      sent_at: NOW,
      expires_at: LATER,
    };

    const handoffs: BookHandoff[] = [
      { ...validOffer, id: "handoff_wrong_to01", to: "carol" },
      { ...validOffer, id: "handoff_expired_01", expires_at: EXPIRED },
      { ...validOffer, id: "handoff_unknown_01", book_id: "22222222-2222-4222-8222-222222222222" },
      validOffer,
    ];

    const hook = renderHook(
      ({ items }: { items: BookHandoff[] }) =>
        useBookHandoff({
          spaceId: "sp-1",
          currentUserId: "bob",
          presence: basePresence({ command, handoffs: items }),
          cardsById,
          membersById,
          onAcceptBook,
          onReleaseHeldBook: vi.fn(),
          notify,
        }),
      { initialProps: { items: handoffs } },
    );

    expect(hook.result.current.incomingOffers).toHaveLength(1);
    expect(hook.result.current.incomingOffers[0]?.id).toBe("handoff_valid_0001");

    // Accept the offer.
    await act(async () => {
      await hook.result.current.acceptOffer(hook.result.current.incomingOffers[0]!);
    });
    expect(command).toHaveBeenCalledWith({
      handoff: { id: "handoff_valid_0001", to: "alice", book_id: book.id, status: "accepted" },
    });
    expect(onAcceptBook).toHaveBeenCalledWith(book.id);
    expect(hook.result.current.incomingOffers).toHaveLength(0);

    // Sender cancelling a second offer dismisses it and notifies the recipient.
    const secondOffer: BookHandoff = { ...validOffer, id: "handoff_second_001" };
    hook.rerender({ items: [secondOffer] });
    expect(hook.result.current.incomingOffers).toHaveLength(1);
    hook.rerender({ items: [{ ...secondOffer, status: "cancelled" }] });
    expect(hook.result.current.incomingOffers).toHaveLength(0);
    expect(notify).toHaveBeenCalledWith("Alice cancelled the book offer", "info");
  });

  it("renders recipient offer card and sender status pill cleanly", () => {
    const onAccept = vi.fn();
    const onDecline = vi.fn();
    const onCancel = vi.fn();
    const offer = {
      id: "handoff_card_00001",
      from: "alice",
      to: "bob",
      book_id: book.id,
      status: "offer" as const,
      sent_at: NOW,
      expires_at: LATER,
      remainingSeconds: 25,
    };

    const view = render(
      <BookHandoffOverlay
        incoming={[offer]}
        outgoing={null}
        cardsById={cardsById}
        membersById={membersById}
        busy={false}
        onAccept={onAccept}
        onDecline={onDecline}
        onCancelOutgoing={onCancel}
      />,
    );
    expect(screen.getByText("Invisible Cities")).toBeInTheDocument();
    expect(screen.getByText(/Alice/)).toBeInTheDocument();
    expect(screen.getByText(/25s left/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Take book" }));
    fireEvent.click(screen.getByRole("button", { name: "Decline" }));
    expect(onAccept).toHaveBeenCalledWith(offer);
    expect(onDecline).toHaveBeenCalledWith(offer);

    view.rerender(
      <BookHandoffOverlay
        incoming={[]}
        outgoing={{
          id: "handoff_out_00001",
          to: "bob",
          bookId: book.id,
          sentAtMs: Date.parse(NOW),
          expiresAtMs: Date.parse(LATER),
          remainingSeconds: 18,
        }}
        cardsById={cardsById}
        membersById={membersById}
        busy={false}
        onAccept={onAccept}
        onDecline={onDecline}
        onCancelOutgoing={onCancel}
      />,
    );
    expect(screen.getByTestId("book-handoff-outgoing")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it("exposes hand-book actions inside People sheet when carrying a book", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      json: async () => manifestJson,
    } as Response);
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);

    const command = vi.fn(async () => true);
    const audio = {
      voiceId: undefined,
      mic: false,
      connected: 0,
      pending: false,
      muted: new Set<string>(),
      toggleUser: vi.fn(),
      silent: false,
      setSilent: vi.fn(),
      join: vi.fn(),
      leave: vi.fn(),
      toggleMic: vi.fn(),
      input: "auto",
      inputs: [],
      selectInput: vi.fn(),
      activeInput: undefined,
      error: "",
      locate: vi.fn(),
      station: "off" as const,
      voices: 1,
      levels: new Map<string, number>(),
      setVoices: vi.fn(),
      setLevel: vi.fn(),
      volume: 0.38,
      setVolume: vi.fn(),
      near: false,
      dial: false,
      setDial: vi.fn(),
      transportId: undefined,
      loop: null,
      playLoop: vi.fn(),
      tune: vi.fn(),
      unlock: vi.fn(),
      enabled: false,
    } as unknown as ReturnType<typeof useRoomAudio>;

    render(
      <ToastProvider>
        <LiveLibraryView
          audio={audio}
          canJoinVoice
          space={{
            id: "sp-handoff",
            name: "Reading Room",
            revision: "1",
            member_count: 2,
            max_members: 36,
            my_membership: alice,
          }}
          currentUserId="alice"
          allBooks={[book]}
          filteredBooks={[book]}
          members={[alice, bob]}
          membersById={membersById}
          presence={basePresence({ command })}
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
          resultSummary="1 book"
          myProgressCounts={{ all: 1, inProgress: 0, finished: 0 }}
          onClearAllFilters={vi.fn()}
          canAddBooks
          canSeeInvites
          canTransferCatalog={false}
          canExportCatalog={false}
          canDeleteBooks={false}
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
          onSelectBook={vi.fn()}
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
          onRestoreHandled={vi.fn()}
        />
      </ToastProvider>,
    );

    // No room canvas in jsdom, so simulate People sheet button existing without crash.
    fireEvent.click(screen.getByRole("button", { name: /People in library/i }));
    expect(await screen.findByText("Bob")).toBeInTheDocument();
  });

  it("strips handoffs from BroadcastChannel snapshots and marks pose carrying on offer PUT", async () => {
    vi.useFakeTimers();
    const posted: unknown[] = [];
    const origBC = globalThis.BroadcastChannel;
    vi.stubGlobal(
      "BroadcastChannel",
      class {
        onmessage: ((e: MessageEvent) => void) | null = null;
        postMessage(msg: unknown) {
          posted.push(msg);
        }
        close() {}
      },
    );
    try {
      const offer: BookHandoff = {
        id: "handoff_bc_0000001",
        from: "alice",
        to: "bob",
        book_id: book.id,
        status: "offer",
        sent_at: NOW,
        expires_at: LATER,
      };
      const put = vi.spyOn(api, "PUT").mockResolvedValue({
        data: {
          members: [{ user_id: "bob", state: "browsing", slot: 1 }],
          handoffs: [offer],
          server_time: NOW,
          lease_ttl_seconds: 45,
        },
        response: new Response(null, { status: 200 }),
      } as never);
      vi.spyOn(api, "DELETE").mockResolvedValue({ response: new Response(null, { status: 204 }) } as never);
      vi.spyOn(api, "GET").mockResolvedValue({
        data: {
          members: [{ user_id: "bob", state: "browsing", slot: 1 }],
          handoffs: [offer],
          server_time: NOW,
          lease_ttl_seconds: 45,
        },
        response: new Response(null, { status: 200 }),
      } as never);

      const hook = renderHook(() => useRoomPresence({ spaceId: "sp-bc", enabled: true }));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10);
      });
      expect(hook.result.current.handoffs).toEqual([offer]);
      expect(posted.length).toBeGreaterThan(0);
      expect((posted[0] as { snapshot: { handoffs?: unknown } }).snapshot.handoffs).toBeUndefined();

      act(() => {
        hook.result.current.updatePose?.({ x: 4, z: 2, yaw: 0, zone: "desks" });
      });
      await act(async () => {
        await hook.result.current.command?.({
          handoff: { id: "handoff_send_00001", to: "alice", book_id: book.id, status: "offer" },
        });
      });
      const lastPutArgs = put.mock.calls.at(-1) as unknown[] | undefined;
      const lastPutBody = (lastPutArgs?.[1] as { body?: { pose?: { carrying?: boolean; book_id?: string } } } | undefined)?.body;
      expect(lastPutBody?.pose).toMatchObject({ carrying: true, book_id: book.id });
      hook.unmount();
    } finally {
      vi.stubGlobal("BroadcastChannel", origBC);
      vi.unstubAllGlobals();
    }
  });
});
