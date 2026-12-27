import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/api/client";
import { RadioDial, RoomMic } from "@/features/library/AudioControls";
import { useRoomAudio } from "@/features/library/roomAudio";
import { useRoomPresence, type RoomPresenceValue } from "@/features/library/useRoomPresence";
import { LiveLibraryView } from "@/features/library/LiveLibraryView";
import { ToastProvider } from "@/ui";
import manifestJson from "../public/library/manifest.json";

describe("tab/program switch resilience and speaker-default voice", () => {
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
    Object.defineProperty(document, "hidden", { value: false, configurable: true });
  });

  it("keeps room presence connected across tab/app visibility switches and refreshes on return", async () => {
    vi.useFakeTimers();
    const response = {
      data: { members: [], server_time: "2026-12-27T00:00:00Z", lease_ttl_seconds: 45 },
      response: new Response(null, { status: 200 }),
    } as never;
    const put = vi.spyOn(api, "PUT").mockResolvedValue(response);
    const del = vi.spyOn(api, "DELETE").mockResolvedValue(response);
    vi.spyOn(api, "GET").mockResolvedValue(response);

    renderHook(() => useRoomPresence({ spaceId: "sp-vis", enabled: true }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10);
    });
    expect(put).toHaveBeenCalledTimes(1);

    // Switch tab / Alt-Tab away
    Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
    Object.defineProperty(document, "hidden", { value: true, configurable: true });
    fireEvent(document, new Event("visibilitychange"));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10);
    });
    expect(del).not.toHaveBeenCalled();

    // Heartbeat continues renewing the server lease while hidden
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15_100);
    });
    expect(put).toHaveBeenCalledTimes(2);
    expect(del).not.toHaveBeenCalled();

    // Return to tab — immediately refreshes lease/roster
    Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
    Object.defineProperty(document, "hidden", { value: false, configurable: true });
    fireEvent(document, new Event("visibilitychange"));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10);
    });
    expect(put).toHaveBeenCalledTimes(3);
    expect(del).not.toHaveBeenCalled();
  });

  it("keeps voice and mic active across visibility changes and brief presence blips, with speakers on by default", async () => {
    const track = { stop: vi.fn(), onended: null };
    const getUserMedia = vi.fn(async () => ({ getAudioTracks: () => [track] }));
    const resume = vi.fn(async () => {});
    const suspend = vi.fn(async () => {});
    const ctxState = { current: "running" };
    vi.stubGlobal("navigator", { mediaDevices: { getUserMedia } });
    vi.stubGlobal("RTCPeerConnection", class {});
    vi.stubGlobal(
      "AudioContext",
      class {
        get state() {
          return ctxState.current;
        }
        resume = resume;
        suspend = suspend;
        close = vi.fn(async () => {});
      },
    );

    const basePresence: RoomPresenceValue = {
      roster: [],
      onlineCount: 1,
      status: "live",
      myState: "browsing",
      manualReading: false,
      pdfReading: false,
      serverTime: null,
      startManualReading: vi.fn(),
      stopManualReading: vi.fn(),
      setPdfReadingActive: vi.fn(),
      retry: vi.fn(),
      command: vi.fn(async () => true),
    };

    const hook = renderHook(
      ({ status, voiceLeaseValid }: Pick<RoomPresenceValue, "status" | "voiceLeaseValid">) =>
        useRoomAudio({ ...basePresence, status, voiceLeaseValid }, "u-vis", "sp-vis-audio"),
      { initialProps: { status: "live", voiceLeaseValid: true } as Pick<RoomPresenceValue, "status" | "voiceLeaseValid"> },
    );
    try {
      await act(async () => {
        hook.result.current.join();
      });
      const id = hook.result.current.voiceId;
      expect(id).toBeDefined();
      expect(hook.result.current.silent).toBe(false);
      expect(hook.result.current.mic).toBe(false);

      await act(async () => {
        await hook.result.current.toggleMic();
      });
      expect(hook.result.current.mic).toBe(true);

      // Hide tab / switch program
      ctxState.current = "suspended";
      Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
      Object.defineProperty(document, "hidden", { value: true, configurable: true });
      fireEvent(document, new Event("visibilitychange"));
      expect(hook.result.current.voiceId).toBe(id);
      expect(hook.result.current.mic).toBe(true);
      expect(track.stop).not.toHaveBeenCalled();
      expect(suspend).not.toHaveBeenCalled();

      // Transient network blip does not drop the voice call
      hook.rerender({ status: "unavailable" });
      expect(hook.result.current.voiceId).toBe(id);
      expect(hook.result.current.mic).toBe(true);
      expect(track.stop).not.toHaveBeenCalled();

      // Return to tab resumes AudioContext if browser paused it
      Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
      Object.defineProperty(document, "hidden", { value: false, configurable: true });
      fireEvent(document, new Event("visibilitychange"));
      expect(resume).toHaveBeenCalled();

      hook.rerender({ status: "live", voiceLeaseValid: false });
      expect(track.stop).toHaveBeenCalledTimes(1);
      expect(hook.result.current.voiceId).toBeUndefined();
      expect(hook.result.current.mic).toBe(false);
    } finally {
      hook.unmount();
      localStorage.removeItem("shelf.room.audio.u-vis.sp-vis-audio");
    }
  });

  it("remembers the personal radio and voice mix independently for each space", () => {
    const presence = { status: "unavailable", roster: [] } as unknown as RoomPresenceValue;
    const open = (space: string) => renderHook(() => useRoomAudio(presence, "mixer", space));
    const first = open("desk-a");
    act(() => {
      first.result.current.setVoices(0.7);
      first.result.current.setLevel("peer", 0.3);
      first.result.current.setVolume(0.15);
    });
    first.unmount();
    const second = open("desk-b");
    expect(second.result.current.voices).toBe(1);
    expect(second.result.current.levels.size).toBe(0);
    second.unmount();
    const back = open("desk-a");
    expect(back.result.current.voices).toBe(0.7);
    expect(back.result.current.levels.get("peer")).toBe(0.3);
    expect(back.result.current.volume).toBe(0.15);
    back.unmount();
    for (const id of ["desk-a", "desk-b"]) localStorage.removeItem("shelf.room.audio.mixer." + id);
  });

  it("renders a speakers mute toggle next to the mic button once voice is joined", () => {
    const setSilent = vi.fn();
    const toggleMic = vi.fn();
    const audio = {
      voiceId: "v-1",
      mic: false,
      pending: false,
      silent: false,
      error: "",
      join: vi.fn(),
      toggleMic,
      setSilent,
    } as unknown as ReturnType<typeof useRoomAudio>;

    render(<RoomMic audio={audio} canJoin />);
    const micBtn = screen.getByRole("button", { name: "Unmute microphone" });
    const spkBtn = screen.getByRole("button", { name: "Mute speakers" });
    fireEvent.click(micBtn);
    fireEvent.click(spkBtn);
    expect(toggleMic).toHaveBeenCalledTimes(1);
    expect(setSilent).toHaveBeenCalledWith(true);
  });

  it("toasts when another member joins after the initial presence snapshot", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      json: async () => manifestJson,
    } as Response);
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);

    const makeMember = (id: string, name: string) => ({
      profile: { id, display_name: name, avatar_url: null },
      is_owner: id === "u1",
      joined_at: "2026-01-01T00:00:00Z",
      flags: {
        can_add_books: true,
        can_edit_books: true,
        can_delete_books: true,
        can_invite: true,
        can_track_progress: true,
      },
      version: "1",
      room_slot: id === "u1" ? 0 : 1,
    });
    const m1 = makeMember("u1", "Ahmed");
    const m2 = makeMember("u2", "Nadia");
    const membersById = { u1: m1, u2: m2 };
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
      input: "auto", inputs: [], selectInput: vi.fn(), activeInput: undefined,
      error: "",
      locate: vi.fn(),
      station: "off" as const,
      voices: 1, levels: new Map<string, number>(), setVoices: vi.fn(), setLevel: vi.fn(),
      volume: 0.38,
      setVolume: vi.fn(),
      near: false,
      dial: false,
      setDial: vi.fn(),
      transportId: undefined, loop: null, playLoop: vi.fn(),
      tune: vi.fn(),
      unlock: vi.fn(),
      enabled: false,
    };

    const viewProps = (roster: RoomPresenceValue["roster"]) => ({
      audio,
      canJoinVoice: true,
      space: {
        id: "sp-toast",
        name: "Hagag",
        revision: "1",
        member_count: 2,
        max_members: 36,
        my_membership: m1,
      },
      currentUserId: "u1",
      allBooks: [],
      filteredBooks: [],
      members: [m1, m2],
      membersById,
      presence: {
        roster,
        onlineCount: roster.length,
        status: "live" as const,
        myState: "browsing" as const,
        manualReading: false,
        pdfReading: false,
        serverTime: "2026-12-27T00:00:00Z",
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
      statusFilter: "all" as const,
      onStatusFilterChange: vi.fn(),
      readerFilter: "all" as const,
      onReaderFilterChange: vi.fn(),
      noChaptersOnly: false,
      onToggleNoChapters: vi.fn(),
      collectionFilter: "all",
      onCollectionFilterChange: vi.fn(),
      collections: [],
      tagFilter: "all",
      onTagFilterChange: vi.fn(),
      availableTags: [],
      sort: "recently_added" as const,
      onSortChange: vi.fn(),
      hasFilters: false,
      resultSummary: "0 books",
      myProgressCounts: { all: 0, inProgress: 0, finished: 0 },
      onClearAllFilters: vi.fn(),
      canAddBooks: true,
      canSeeInvites: true,
      canTransferCatalog: false,
      canExportCatalog: false,
      canDeleteBooks: false,
      isOwner: true,
      trashCount: 0,
      hasActivityUnread: false,
      studyElapsedSeconds: 0,
      studyRunning: false,
      hasActiveStudySession: false,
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
    });

    const view = render(
      <ToastProvider>
        <LiveLibraryView {...viewProps([{ user_id: "u1", state: "browsing", slot: 0 }])} />
      </ToastProvider>,
    );
    expect(screen.queryByText(/joined the library/i)).toBeNull();

    view.rerender(
      <ToastProvider>
        <LiveLibraryView
          {...viewProps([
            { user_id: "u1", state: "browsing", slot: 0 },
            { user_id: "u2", state: "browsing", slot: 1 },
          ])}
        />
      </ToastProvider>,
    );
    expect(await screen.findByText("Nadia joined the library")).toBeInTheDocument();
  });

  it("rejects page URLs, loops a direct audio source and releases it on stop", async () => {
    const media = Object.assign(document.createElement("audio"), {
      play: vi.fn(async () => {}), pause: vi.fn(), load: vi.fn(),
    });
    vi.stubGlobal("Audio", class { constructor() { return media; } });
    const gain = vi.fn();
    const cutoff = vi.fn();
    const node = () => ({
      connect: vi.fn(() => node()), disconnect: vi.fn(), gain: {value: 0, setTargetAtTime: gain},
      frequency: {setTargetAtTime: cutoff},
    });
    vi.stubGlobal("AudioContext", class {
      resume = vi.fn(async () => {});
      close = vi.fn(async () => {});
      sampleRate = 48000;
      currentTime = 0;
      createMediaElementSource = node;
      createGain = node;
      createBiquadFilter = node;
    });
    const presence = { roster: [], status: "live", command: vi.fn() } as unknown as RoomPresenceValue;
    const hook = renderHook((pdfReading: boolean) => useRoomAudio({ ...presence, pdfReading }, "local", "music", false), { initialProps: false });
    await act(async () => hook.result.current.playLoop("https://example.org/watch?v=1"));
    expect(hook.result.current.loop).toBeNull();
    expect(hook.result.current.error).toMatch(/direct HTTPS/);
    await act(async () => hook.result.current.playLoop("https://example.org/mine.mp3"));
    expect(media.loop).toBe(true);
    expect(media.crossOrigin).toBe("anonymous");
    expect(gain).toHaveBeenCalledWith(0.38, 0, 0.055);
    expect(cutoff).toHaveBeenCalledWith(24000, 0, 0.07);
    hook.rerender(true);
    act(() => hook.result.current.setSilent(true));
    expect(gain).toHaveBeenLastCalledWith(0, 0, 0.004);
    expect(media.play).toHaveBeenCalledOnce();
    await act(async () => hook.result.current.playLoop(null));
    expect(media.pause).toHaveBeenCalledOnce();
    expect(media.hasAttribute("src")).toBe(false);
    expect(presence.command).not.toHaveBeenCalled();

    presence.radio = { station: "quiet", tuned_at: new Date().toISOString() };
    act(() => {
      hook.result.current.locate({ x: 0, z: 0, yaw: 0, zone: "desks" });
      hook.result.current.setSilent(false);
    });
    expect(gain).toHaveBeenLastCalledWith(0.38, 0, 0.055);
    hook.rerender(false);
    expect(cutoff.mock.lastCall![0]).toBeLessThan(16000);
    expect(gain.mock.lastCall![0]).toBeLessThan(0.38);
    hook.rerender(true);
    expect(cutoff).toHaveBeenLastCalledWith(24000, 0, 0.07);
    expect(gain).toHaveBeenLastCalledWith(0.38, 0, 0.055);
    expect(media.play).toHaveBeenCalledTimes(2);
  });

  it("keeps personal loops separate from room stations", () => {
    const tune = vi.fn();
    const audio = {
      station: "off" as const,
      volume: 0.38,
      silent: false,
      error: "",
      tune, playLoop: vi.fn(),
      setVolume: vi.fn(),
      setSilent: vi.fn(),
      setDial: vi.fn(),
      unlock: vi.fn(),
    } as unknown as ReturnType<typeof useRoomAudio>;

    render(<RadioDial audio={audio} />);
    expect(screen.queryByText("X song")).toBeNull();
    fireEvent.change(screen.getByLabelText("Audio link"), {target:{value:"https://example.org/mine.mp3"}});
    fireEvent.click(screen.getByRole("button",{name:"Loop"}));
    expect(audio.playLoop).toHaveBeenCalledWith("https://example.org/mine.mp3");
    expect(tune).not.toHaveBeenCalled();
  });
});
