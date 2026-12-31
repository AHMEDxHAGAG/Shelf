import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, api } from "@/api/client";
import { RadioDial, RoomMic } from "@/features/library/AudioControls";
import { attenuation, radioPoint, useRoomAudio } from "@/features/library/roomAudio";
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

  it("slows down only while alone, then resumes fast polls without delaying the heartbeat", async () => {
    vi.useFakeTimers();
    vi.spyOn(Math, "random").mockReturnValue(0);
    const members = [{ user_id: "me", state: "browsing", slot: 0 }];
    const response = { data: { members, server_time: "now", lease_ttl_seconds: 45 } } as never;
    const put = vi.spyOn(api, "PUT").mockResolvedValue(response);
    const get = vi.spyOn(api, "GET").mockResolvedValue(response);
    vi.spyOn(api, "DELETE").mockResolvedValue(response);
    renderHook(() => useRoomPresence({ spaceId: "solo", userId: "me", enabled: true }));
    const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
    await tick(0);
    await tick(3300);
    expect(get).toHaveBeenCalledTimes(2);
    await tick(2999);
    expect(get).toHaveBeenCalledTimes(2);
    members.push({ user_id: "visitor", state: "browsing", slot: 1 });
    await tick(1);
    expect(get).toHaveBeenCalledTimes(3);
    await tick(1650);
    expect(get).toHaveBeenCalledTimes(4);
    await tick(7050);
    expect(put).toHaveBeenCalledTimes(2);
  });

  function cameraClient(getUserMedia: ReturnType<typeof vi.fn>) {
    vi.stubGlobal("navigator", { mediaDevices: { getUserMedia } });
    vi.stubGlobal("RTCPeerConnection", class {});
    vi.stubGlobal("AudioContext", class {
      state = "running";
      resume = async () => {};
      close = async () => {};
    });
    const presence = {
      roster: [], onlineCount: 1, status: "live", myState: "browsing", manualReading: false,
      pdfReading: false, serverTime: null, startManualReading: vi.fn(), stopManualReading: vi.fn(),
      setPdfReadingActive: vi.fn(), retry: vi.fn(), command: vi.fn(async () => true),
    } satisfies RoomPresenceValue;
    return renderHook(({ valid }) => useRoomAudio({ ...presence, voiceLeaseValid: valid },
      "me", "camera-test"), { initialProps: { valid: true } });
  }

  it("keeps the camera opt-in, handles denial and restores the portrait when the device ends", async () => {
    const track = { stop: vi.fn(), readyState: "live", onended: null as (() => void) | null };
    const getUserMedia = vi.fn().mockRejectedValueOnce(new DOMException("Denied", "NotAllowedError"))
      .mockResolvedValue({ getVideoTracks: () => [track] });
    const { result, rerender } = cameraClient(getUserMedia);
    expect(getUserMedia).not.toHaveBeenCalled();
    await act(() => result.current.toggleCamera());
    expect(result.current.camera).toBe(false);
    expect(result.current.cameraError).toMatch(/access denied/i);
    await act(() => result.current.toggleCamera());
    expect(getUserMedia).toHaveBeenCalledWith({ audio: false, video: expect.any(Object) });
    expect(result.current.cameraTracks.get("me")).toBe(track);
    expect(result.current.mic).toBe(false);
    expect(result.current.cameraError).toBe("");
    act(() => track.onended?.());
    expect(result.current.cameraTracks.size).toBe(0);
    expect(track.stop).toHaveBeenCalledOnce();
    await act(() => result.current.toggleCamera());
    rerender({ valid: false });
    expect(result.current.camera).toBe(false);
    expect(track.stop).toHaveBeenCalledTimes(2);
  });

  it("discards a camera permission response after cancellation or leaving the room", async () => {
    let allow!: () => void;
    const stop = vi.fn();
    const getUserMedia = vi.fn(() => new Promise(resolve => {
      allow = () => resolve({ getVideoTracks: () => [{stop}], getTracks: () => [{stop}] });
    }));
    const { result, unmount } = cameraClient(getUserMedia);
    let pending!: Promise<void>;
    act(() => { pending = result.current.toggleCamera(); });
    expect(result.current.cameraPending).toBe(true);
    await act(() => result.current.toggleCamera());
    await act(async () => { allow(); await pending; });
    expect(stop).toHaveBeenCalledOnce();
    expect(result.current.cameraTracks.size).toBe(0);
    act(() => { pending = result.current.toggleCamera(); });
    unmount();
    allow();
    await pending;
    expect(stop).toHaveBeenCalledTimes(2);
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
      rights: undefined,
      voiceId: undefined,
      camera: false, cameraPending: false, cameraError: "", cameraTracks: new Map(), toggleCamera: vi.fn(),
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

  it("keeps autoplay listeners armed until AudioContext runs and recovers blocked radio without stopping broadcasts", async () => {
    const state = { current: "suspended" };
    const ctxListeners = new Set<() => void>();
    const resume = vi.fn(async () => {});
    const mediaListeners = new Map<string, Set<(err?: unknown) => void>>();
    let allowMediaPlay = false;
    const media = Object.assign(document.createElement("audio"), {
      play: vi.fn(async () => {
        if (!allowMediaPlay) {
          throw Object.assign(new Error("Autoplay blocked"), { name: "NotAllowedError" });
        }
      }),
      pause: vi.fn(),
      load: vi.fn(),
      addEventListener: vi.fn((type: string, fn: (err?: unknown) => void) => {
        let set = mediaListeners.get(type);
        if (!set) mediaListeners.set(type, (set = new Set()));
        set.add(fn);
      }),
      removeEventListener: vi.fn((type: string, fn: (err?: unknown) => void) => {
        mediaListeners.get(type)?.delete(fn);
      }),
    });
    vi.stubGlobal("Audio", class { constructor() { return media; } });
    const node = () => ({
      connect: vi.fn(() => node()),
      disconnect: vi.fn(),
      gain: { value: 0, setTargetAtTime: vi.fn() },
      frequency: { setTargetAtTime: vi.fn() },
    });
    vi.stubGlobal(
      "AudioContext",
      class {
        get state() {
          return state.current;
        }
        sampleRate = 48000;
        currentTime = 0;
        resume = resume;
        suspend = vi.fn(async () => {});
        close = vi.fn(async () => {});
        addEventListener = vi.fn((type: string, fn: () => void) => {
          if (type === "statechange") ctxListeners.add(fn);
        });
        removeEventListener = vi.fn((type: string, fn: () => void) => {
          if (type === "statechange") ctxListeners.delete(fn);
        });
        createMediaElementSource = node;
        createMediaStreamDestination = () => ({ stream: { getAudioTracks: () => [{ stop: vi.fn() }] } });
        createGain = node;
        createBiquadFilter = node;
      },
    );
    vi.stubGlobal("RTCPeerConnection", class {});

    const command = vi.fn<NonNullable<RoomPresenceValue["command"]>>(async () => true);
    const presence: RoomPresenceValue = {
      roster: [],
      onlineCount: 1,
      status: "live",
      voiceLeaseValid: true,
      hasPose: true,
      myState: "browsing",
      manualReading: false,
      pdfReading: false,
      serverTime: new Date().toISOString(),
      radio: { station: "lofi", tuned_at: new Date().toISOString() },
      startManualReading: vi.fn(),
      stopManualReading: vi.fn(),
      setPdfReadingActive: vi.fn(),
      command,
      retry: vi.fn(),
    };
    const hook = renderHook(() => useRoomAudio(presence, "autoplay-u", "autoplay-s"));
    try {
      // Initial mount unlock ran without a user gesture, so state stays suspended.
      await act(async () => { await Promise.resolve(); });
      expect(hook.result.current.enabled).toBe(false);
      expect(media.play).not.toHaveBeenCalled();

      // First gesture resolves while still suspended -> must keep listeners armed.
      await act(async () => {
        fireEvent.pointerDown(window);
        await Promise.resolve();
      });
      expect(hook.result.current.enabled).toBe(false);

      // Next gesture actually starts AudioContext, while radio element still hits NotAllowedError.
      await act(async () => {
        state.current = "running";
        fireEvent.pointerDown(window);
        await Promise.resolve();
      });
      expect(media.play).toHaveBeenCalledTimes(1);
      expect(hook.result.current.enabled).toBe(false);
      expect(hook.result.current.error).toBe("Tap to enable audio.");
      expect(hook.result.current.station).toBe("lofi");
      expect(command).not.toHaveBeenCalled();

      // Subsequent gesture replays the blocked radio element synchronously and clears the prompt.
      allowMediaPlay = true;
      await act(async () => {
        fireEvent.pointerDown(window);
        await Promise.resolve();
      });
      expect(media.play).toHaveBeenCalledTimes(2);
      expect(hook.result.current.enabled).toBe(true);
      expect(hook.result.current.error).toBe("");

      // Transient suspension flips enabled=false without tearing down the radio element.
      await act(async () => {
        state.current = "interrupted";
        for (const fn of ctxListeners) fn();
        await Promise.resolve();
      });
      expect(hook.result.current.enabled).toBe(false);
      expect(media.pause).not.toHaveBeenCalled();
    } finally {
      hook.unmount();
      localStorage.removeItem("shelf.room.audio.autoplay-u.autoplay-s");
    }
  });

  it("preserves a live file broadcast when element.play hits NotAllowedError", async () => {
    const media = Object.assign(document.createElement("audio"), {
      play: vi.fn(async () => {
        throw Object.assign(new Error("Autoplay blocked"), { name: "NotAllowedError" });
      }),
      pause: vi.fn(),
      load: vi.fn(),
    });
    vi.stubGlobal("Audio", class { constructor() { return media; } });
    vi.stubGlobal("URL", Object.assign(URL, {
      createObjectURL: vi.fn(() => "blob:test-audio"),
      revokeObjectURL: vi.fn(),
    }));
    const node = () => ({
      connect: vi.fn(() => node()),
      disconnect: vi.fn(),
      gain: { value: 0, setTargetAtTime: vi.fn() },
      frequency: { setTargetAtTime: vi.fn() },
    });
    vi.stubGlobal("AudioContext", class {
      state = "running";
      sampleRate = 48000;
      currentTime = 0;
      resume = vi.fn(async () => {});
      close = vi.fn(async () => {});
      createMediaElementSource = node;
      createMediaStreamDestination = () => ({ stream: { getAudioTracks: () => [{ stop: vi.fn() }] } });
      createGain = node;
      createBiquadFilter = node;
    });
    vi.stubGlobal("RTCPeerConnection", class {});

    const command = vi.fn<NonNullable<RoomPresenceValue["command"]>>(async () => true);
    const basePresence: RoomPresenceValue = {
      roster: [],
      onlineCount: 1,
      status: "live",
      voiceLeaseValid: true,
      hasPose: true,
      myState: "browsing",
      manualReading: false,
      pdfReading: false,
      serverTime: new Date().toISOString(),
      startManualReading: vi.fn(),
      stopManualReading: vi.fn(),
      setPdfReadingActive: vi.fn(),
      command,
      retry: vi.fn(),
    };
    const hook = renderHook(
      ({ radio }: { radio?: RoomPresenceValue["radio"] }) =>
        useRoomAudio({ ...basePresence, radio }, "host-u", "host-s"),
      { initialProps: { radio: undefined as RoomPresenceValue["radio"] } },
    );
    try {
      act(() => {
        hook.result.current.locate(radioPoint);
      });
      const hostVoice = hook.result.current.transportId!;
      hook.rerender({
        radio: { station: "local", host_user: "host-u", host_voice: hostVoice, tuned_at: new Date().toISOString() },
      });
      const file = new File([new Uint8Array([1, 2, 3])], "clip.wav", { type: "audio/wav" });
      await act(async () => {
        await hook.result.current.playLoop(file);
        await Promise.resolve();
      });
      expect(hook.result.current.loop).toBe(file);
      expect(hook.result.current.error).toBe("Tap to enable audio.");
      expect(command).toHaveBeenCalledTimes(1);
      expect(command).toHaveBeenCalledWith({ station: "local" });
    } finally {
      hook.unmount();
      localStorage.removeItem("shelf.room.audio.host-u.host-s");
    }
  });

  it("orders pose before signaling, ignores chat 429s, skips stripped broadcasts in voice, recovers 409, and guards stale GETs", async () => {
    vi.useFakeTimers();
    const channels: Array<{ onmessage?: (event: MessageEvent) => void; postMessage: ReturnType<typeof vi.fn>; close: ReturnType<typeof vi.fn> }> = [];
    vi.stubGlobal(
      "BroadcastChannel",
      class {
        onmessage?: (event: MessageEvent) => void;
        postMessage = vi.fn();
        close = vi.fn();
        constructor() {
          channels.push(this);
        }
      },
    );

    const makeSnap = (members: RoomPresenceValue["roster"]) => ({
      data: { members, server_time: "2026-12-27T00:00:00Z", lease_ttl_seconds: 45 },
      response: new Response(null, { status: 200 }),
    });
    const rateLimited = (retryAfter: string) =>
      new ApiError(
        new Response(null, { status: 429, headers: { "Retry-After": retryAfter } }),
        { code: "rate_limited", message: "Slow down", request_id: "r1" },
      );
    const staleError = () =>
      new ApiError(
        new Response(null, { status: 409 }),
        { code: "stale_version", message: "Session changed", request_id: "r2", details: { current_version: "1" } },
      );

    const put = vi.spyOn(api, "PUT").mockResolvedValue(makeSnap([]) as never);
    const del = vi.spyOn(api, "DELETE").mockResolvedValue({ response: new Response(null, { status: 204 }) } as never);
    const get = vi.spyOn(api, "GET").mockResolvedValue(makeSnap([]) as never);
    const pose = { x: 4, z: 5, yaw: 0, zone: "desks" as const };
    const link = { from: "voice_session_0001", to: "peer_voice_00001", id: "offer_id_0000001", type: "offer" as const, sdp: "v=0\r\n" };

    const { result, unmount } = renderHook(() => useRoomPresence({ spaceId: "sp-order", enabled: true }));
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(put).toHaveBeenCalledTimes(1);
    expect(result.current.hasPose).toBe(false);

    // Signaling before pose must be rejected locally without hitting the server.
    let sent = true;
    await act(async () => {
      sent = await result.current.command!({ links: { peer: link } });
    });
    expect(sent).toBe(false);
    expect(put).toHaveBeenCalledTimes(1);

    // Share voice before pose, then first pose publishes immediately (no 850ms wait).
    act(() => {
      result.current.share!({ voice: "voice_session_0001", mic: true });
    });
    expect(put).toHaveBeenCalledTimes(1);
    await act(async () => {
      result.current.updatePose!(pose);
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(result.current.hasPose).toBe(true);
    expect(put).toHaveBeenCalledTimes(2);
    expect(put.mock.calls[1]?.[1]).toMatchObject({
      body: { pose: { x: 4, z: 5, voice: "voice_session_0001", mic: true } },
    });

    // Mismatched link.from is filtered locally without sending a doomed 422.
    await act(async () => {
      sent = await result.current.command!({ links: { peer: { ...link, from: "stale_voice_0001" } } });
    });
    expect(sent).toBe(false);
    expect(put).toHaveBeenCalledTimes(2);

    // Chat 429 cooldown must not block subsequent voice signaling PUTs.
    put.mockRejectedValueOnce(rateLimited("3")).mockResolvedValueOnce(makeSnap([
      { user_id: "peer", state: "browsing", slot: 1, link },
    ]) as never);
    await act(async () => {
      const ok = await result.current.sendMessage!("hello");
      expect(ok).toBe(false);
    });
    await act(async () => {
      sent = await result.current.command!({ links: { peer: link } });
    });
    expect(sent).toBe(true);
    expect(result.current.roster[0]?.link).toEqual(link);

    // Link-stripped BroadcastChannel snapshots are ignored while voice is active.
    act(() => {
      channels[0]?.onmessage?.({
        data: {
          type: "snapshot",
          sender: "other-tab",
          snapshot: { server_time: "2026-12-27T00:00:01Z", lease_ttl_seconds: 45, members: [{ user_id: "peer", state: "browsing", slot: 1 }] },
          at: Date.now(),
        },
      } as MessageEvent);
    });
    expect(result.current.roster[0]?.link).toEqual(link);

    // A 409 stale_version rotates cleanly to a fresh session ID.
    const oldSession = (put.mock.calls[0]?.[1] as unknown as { params: { path: { sessionId: string } } }).params.path.sessionId;
    put.mockRejectedValueOnce(staleError()).mockResolvedValueOnce(makeSnap([]) as never);
    await act(async () => {
      await result.current.command!({ links: { peer: link } });
      await vi.advanceTimersByTimeAsync(1);
    });
    const newSession = (put.mock.calls.at(-1)?.[1] as unknown as { params: { path: { sessionId: string } } }).params.path.sessionId;
    expect(newSession).not.toBe(oldSession);

    // A GET started before an accepted PUT is discarded; one started before a failed PUT is accepted.
    let resolveStaleGet!: (v: unknown) => void;
    get.mockImplementationOnce(() => new Promise((r) => { resolveStaleGet = r; }) as never);
    await act(async () => { await vi.advanceTimersByTimeAsync(2200); });
    put.mockResolvedValueOnce(makeSnap([{ user_id: "fresh", state: "browsing", slot: 2 }]) as never);
    await act(async () => { await result.current.command!({ links: { peer: link } }); });
    await act(async () => { resolveStaleGet(makeSnap([{ user_id: "stale", state: "browsing", slot: 3 }])); });
    expect(result.current.roster.map((m) => m.user_id)).toEqual(["fresh"]);

    unmount();
    expect(del).toHaveBeenCalled();
  });

  it("gates offers on hasPose, stands down on multi-tab takeover, backs off retries, isolates batch failures, and keeps space prefs separate", async () => {
    vi.useFakeTimers();
    const createdPcs: FakePC[] = [];
    class FakePC {
      connectionState = "new";
      iceConnectionState = "new";
      signalingState = "stable";
      iceGatheringState = "complete";
      localDescription: { sdp: string } | null = null;
      ontrack: ((e: unknown) => void) | null = null;
      onconnectionstatechange: (() => void) | null = null;
      oniceconnectionstatechange: (() => void) | null = null;
      setRemoteDescription = vi.fn(async () => { this.signalingState = "have-remote-offer"; });
      setLocalDescription = vi.fn(async () => {
        this.signalingState = this.signalingState === "have-remote-offer" ? "stable" : "have-local-offer";
        this.localDescription = { sdp: "v=0\r\nfake-sdp" };
      });
      addTransceiver = vi.fn(() => ({ direction: "sendrecv", sender: { replaceTrack: vi.fn(async () => {}) } }));
      getTransceivers = vi.fn(() => [
        { direction: "sendrecv", sender: { replaceTrack: vi.fn(async () => {}) } },
        { direction: "sendrecv", sender: { replaceTrack: vi.fn(async () => {}) } },
      ]);
      addEventListener = vi.fn();
      removeEventListener = vi.fn();
      close = vi.fn(() => { this.signalingState = "closed"; });
      constructor() { createdPcs.push(this); }
    }
    vi.stubGlobal("RTCPeerConnection", FakePC);
    vi.stubGlobal("MediaStream", class { constructor(public tracks: unknown[]) {} });
    vi.stubGlobal("Audio", class {
      autoplay = false;
      muted = false;
      paused = false;
      srcObject: unknown = null;
      setAttribute = vi.fn();
      play = vi.fn(async () => {});
      pause = vi.fn();
    });
    const gainCalls: Array<unknown[]> = [];
    const node = () => ({
      connect: vi.fn(() => node()),
      disconnect: vi.fn(),
      gain: { value: 0, setTargetAtTime: (...args: unknown[]) => gainCalls.push(args) },
      frequency: { setTargetAtTime: vi.fn() },
    });
    vi.stubGlobal("AudioContext", class {
      state = "running";
      sampleRate = 48000;
      currentTime = 0;
      resume = vi.fn(async () => {});
      close = vi.fn(async () => {});
      createMediaStreamSource = node;
      createGain = node;
      createBiquadFilter = node;
    });

    // Save distinct preferences for space A and space B and corrupt levels on space B.
    localStorage.setItem("shelf.room.audio.me.space-a", JSON.stringify({ volume: 0.2, voices: 0.5 }));
    localStorage.setItem("shelf.room.audio.me.space-b", JSON.stringify({ volume: 0.8, voices: 0.9, levels: "broken" }));

    const command = vi.fn<NonNullable<RoomPresenceValue["command"]>>(async () => true);
    const makePresence = (overrides: Partial<RoomPresenceValue>): RoomPresenceValue => ({
      roster: [],
      onlineCount: 1,
      status: "live",
      voiceLeaseValid: true,
      hasPose: false,
      myState: "browsing",
      manualReading: false,
      pdfReading: false,
      serverTime: null,
      startManualReading: vi.fn(),
      stopManualReading: vi.fn(),
      setPdfReadingActive: vi.fn(),
      command,
      retry: vi.fn(),
      ...overrides,
    });

    const hook = renderHook(
      ({ presence, space }: { presence: RoomPresenceValue; space: string }) =>
        useRoomAudio(presence, "me", space),
      {
        initialProps: {
          space: "space-a",
          presence: makePresence({
            hasPose: false,
            roster: [{ user_id: "z-peer", state: "browsing", slot: 1, pose: { x: 4, z: 5, yaw: 0, zone: "desks", voice: "peer_voice_00001", mic: true } }],
          }),
        },
      },
    );
    try {
      // No RTCPeerConnection created while hasPose is false.
      expect(createdPcs).toHaveLength(0);

      // Switching space prop without unmount preserves space-b's saved prefs and handles corrupted levels.
      hook.rerender({
        space: "space-b",
        presence: makePresence({ hasPose: true, roster: [] }),
      });
      expect(hook.result.current.volume).toBe(0.8);
      expect(hook.result.current.voices).toBe(0.9);
      expect(hook.result.current.levels.size).toBe(0);
      expect(JSON.parse(localStorage.getItem("shelf.room.audio.me.space-a")!).volume).toBe(0.2);

      // Multi-tab takeover: if self entry advertises a different voice ID, stand down cleanly.
      const myVoice = hook.result.current.transportId!;
      hook.rerender({
        space: "space-b",
        presence: makePresence({
          hasPose: true,
          roster: [
            { user_id: "me", state: "browsing", slot: 0, pose: { x: 4, z: 5, yaw: 0, zone: "desks", voice: "other_tab_voice1" } },
            { user_id: "z-peer", state: "browsing", slot: 1, pose: { x: 4, z: 5, yaw: 0, zone: "desks", voice: "peer_voice_00001", mic: true } },
          ],
        }),
      });
      expect(createdPcs).toHaveLength(0);
      expect(hook.result.current.error).toMatch(/another tab or device/i);

      // Once our tab owns voice, connect and verify retry backoff on failure.
      hook.rerender({
        space: "space-b",
        presence: makePresence({
          hasPose: true,
          roster: [
            { user_id: "me", state: "browsing", slot: 0, pose: { x: 4, z: 5, yaw: 0, zone: "desks", voice: myVoice } },
            { user_id: "z-peer", state: "browsing", slot: 1, pose: { x: 4, z: 5, yaw: 0, zone: "desks", voice: "peer_voice_00001", mic: true } },
          ],
        }),
      });
      expect(createdPcs).toHaveLength(1);
      const firstPc = createdPcs[0]!;

      // Incoming remote track immediately applies spatial mix before waiting 100ms.
      act(() => {
        hook.result.current.locate({ x: 4, z: 5, yaw: 0, zone: "desks" });
        firstPc.ontrack?.({ track: {}, transceiver: firstPc.getTransceivers()[0] });
      });
      expect(gainCalls.length).toBeGreaterThan(0);

      // Simulate connection failure -> backs off 2s before retrying even when roster updates.
      act(() => {
        firstPc.connectionState = "failed";
        firstPc.onconnectionstatechange?.();
      });
      expect(hook.result.current.error).toMatch(/connection failed/i);
      hook.rerender({
        space: "space-b",
        presence: makePresence({
          hasPose: true,
          roster: [
            { user_id: "me", state: "browsing", slot: 0, pose: { x: 4, z: 5, yaw: 0, zone: "desks", voice: myVoice } },
            { user_id: "z-peer", state: "browsing", slot: 1, pose: { x: 4, z: 5, yaw: 0, zone: "desks", voice: "peer_voice_00001", mic: true } },
          ],
        }),
      });
      expect(createdPcs).toHaveLength(1);
      await act(async () => { await vi.advanceTimersByTimeAsync(2050); });
      expect(createdPcs).toHaveLength(2);

      // Brief disconnection on an established call does not tear it down immediately.
      const secondPc = createdPcs[1]!;
      act(() => {
        secondPc.connectionState = "connected";
        secondPc.onconnectionstatechange?.();
      });
      act(() => {
        secondPc.connectionState = "disconnected";
        secondPc.onconnectionstatechange?.();
      });
      await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
      expect(secondPc.close).not.toHaveBeenCalled();
      act(() => {
        secondPc.connectionState = "connected";
        secondPc.onconnectionstatechange?.();
      });
      expect(secondPc.close).not.toHaveBeenCalled();

      // Multi-peer signaling batch failure splits into single-item attempts so healthy peer still succeeds.
      command.mockReset();
      command.mockResolvedValueOnce(false).mockResolvedValueOnce(true).mockResolvedValueOnce(false);
      hook.rerender({
        space: "space-b",
        presence: makePresence({
          hasPose: true,
          roster: [
            { user_id: "me", state: "browsing", slot: 0, pose: { x: 4, z: 5, yaw: 0, zone: "desks", voice: myVoice } },
            { user_id: "z-peer-a", state: "browsing", slot: 1, pose: { x: 4, z: 5, yaw: 0, zone: "desks", voice: "peer_voice_00002", mic: true } },
            { user_id: "z-peer-b", state: "browsing", slot: 2, pose: { x: 4, z: 5, yaw: 0, zone: "desks", voice: "peer_voice_00003", mic: true } },
          ],
        }),
      });
      await act(async () => { await vi.advanceTimersByTimeAsync(300); });
      expect(Object.keys(command.mock.calls[0]?.[0]?.links ?? {})).toHaveLength(2);
      expect(Object.keys(command.mock.calls[1]?.[0]?.links ?? {})).toHaveLength(1);

      expect(attenuation(NaN)).toBe(0);
      expect(attenuation(Infinity)).toBe(0);
    } finally {
      hook.unmount();
      localStorage.removeItem("shelf.room.audio.me.space-a");
      localStorage.removeItem("shelf.room.audio.me.space-b");
    }
  });

  it("ignores repeated stale failed offers on the callee until the caller sends a new offer id", async () => {
    vi.useFakeTimers();
    const createdPcs: FakePC[] = [];
    class FakePC {
      connectionState = "new";
      iceConnectionState = "new";
      signalingState = "stable";
      iceGatheringState = "complete";
      localDescription: { sdp: string } | null = null;
      ontrack: ((e: unknown) => void) | null = null;
      onconnectionstatechange: (() => void) | null = null;
      oniceconnectionstatechange: (() => void) | null = null;
      setRemoteDescription = vi.fn(async () => { this.signalingState = "have-remote-offer"; });
      setLocalDescription = vi.fn(async () => {
        this.signalingState = "stable";
        this.localDescription = { sdp: "v=0\r\nanswer" };
      });
      addTransceiver = vi.fn();
      getTransceivers = vi.fn(() => [
        { direction: "sendrecv", sender: { replaceTrack: vi.fn(async () => {}) } },
        { direction: "sendrecv", sender: { replaceTrack: vi.fn(async () => {}) } },
      ]);
      addEventListener = vi.fn();
      removeEventListener = vi.fn();
      close = vi.fn(() => { this.signalingState = "closed"; });
      constructor() { createdPcs.push(this); }
    }
    vi.stubGlobal("RTCPeerConnection", FakePC);
    vi.stubGlobal("AudioContext", class {
      state = "running";
      sampleRate = 48000;
      currentTime = 0;
      resume = vi.fn(async () => {});
      close = vi.fn(async () => {});
    });

    const command = vi.fn<NonNullable<RoomPresenceValue["command"]>>(async () => true);
    const makePresence = (roster: RoomPresenceValue["roster"]): RoomPresenceValue => ({
      roster,
      onlineCount: roster.length,
      status: "live",
      voiceLeaseValid: true,
      hasPose: true,
      myState: "browsing",
      manualReading: false,
      pdfReading: false,
      serverTime: null,
      startManualReading: vi.fn(),
      stopManualReading: vi.fn(),
      setPdfReadingActive: vi.fn(),
      command,
      retry: vi.fn(),
    });
    const hook = renderHook(
      ({ roster }: { roster: RoomPresenceValue["roster"] }) =>
        useRoomAudio(makePresence(roster), "z-callee", "stale-offer-space"),
      { initialProps: { roster: [] as RoomPresenceValue["roster"] } },
    );
    try {
      const myVoice = hook.result.current.transportId!;
      const callerEntry = (offerId: string) => [
        {
          user_id: "a-caller",
          state: "browsing" as const,
          slot: 0,
          pose: { x: 4, z: 5, yaw: 0, zone: "desks" as const, voice: "caller_voice_001", mic: true },
          link: { from: "caller_voice_001", to: myVoice, id: offerId, type: "offer" as const, sdp: "v=0\r\noffer" },
        },
      ];
      hook.rerender({ roster: callerEntry("offer_id_0000001") });
      expect(createdPcs).toHaveLength(1);
      act(() => {
        createdPcs[0]!.connectionState = "failed";
        createdPcs[0]!.onconnectionstatechange?.();
      });
      await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
      hook.rerender({ roster: callerEntry("offer_id_0000001") });
      expect(createdPcs).toHaveLength(1);

      // Fresh offer ID immediately resets backoff and connects.
      hook.rerender({ roster: callerEntry("offer_id_0000002") });
      expect(createdPcs).toHaveLength(2);
    } finally {
      hook.unmount();
      localStorage.removeItem("shelf.room.audio.z-callee.stale-offer-space");
    }
  });
});
