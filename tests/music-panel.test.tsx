import "./setup-jest-dom";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RoomSoundPanel, RadioDial } from "@/features/library/AudioControls";
import { MusicMiniPlayer, MusicPanel } from "@/features/library/MusicPanel";
import { ReaderAudio } from "@/features/library/ReaderTools";
import { ReaderDeskContext, type ReaderDesk } from "@/features/library/deskTransition";
import { MusicSearchError, resetMusicCatalogCache, type MusicTrack } from "@/features/library/musicCatalog";
import { RoomControls } from "@/features/library/roomControls";
import { usePersonalMusic } from "@/features/library/usePersonalMusic";
import { useGlobalShortcuts } from "@/features/shortcuts/useGlobalShortcuts";
import { validateRoomManifest } from "@/features/library/manifest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const realManifest = validateRoomManifest(
  JSON.parse(readFileSync(resolve(process.cwd(), "public/library/manifest.json"), "utf8")),
);

const sampleTrack: MusicTrack = {
  id: "openverse:t1",
  title: "Autumn Wind",
  artist: "Epikton",
  sourceName: "Jamendo via Openverse",
  sourceUrl: "https://www.jamendo.com/track/2037895",
  licenseLabel: "CC BY-NC-ND 3.0",
  licenseUrl: "https://creativecommons.org/licenses/by-nc-nd/3.0/",
  audioUrl: "https://prod-1.storage.jamendo.com/?trackid=2037895&format=mp32",
  thumbnailUrl: "https://api.openverse.org/v1/audio/t1/thumb/",
  durationSeconds: 199,
  provider: "openverse",
  mimeHint: "audio/mpeg",
};

function makeMockAudio() {
  const listeners = new Map<string, Set<() => void>>();
  let _src = "";
  const element = {
    preload: "",
    loop: false,
    autoplay: false,
    volume: 1,
    muted: false,
    paused: true,
    currentTime: 0,
    duration: 199,
    error: null as { code: number } | null,
    get src() {
      return _src;
    },
    set src(value: string) {
      _src = value;
      element.currentTime = 0;
    },
    removeAttribute(name: string) {
      if (name === "src") _src = "";
    },
    hasAttribute(name: string) {
      return name === "src" && Boolean(_src);
    },
    addEventListener(event: string, fn: () => void) {
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event)!.add(fn);
    },
    emit(event: string) {
      for (const fn of listeners.get(event) ?? []) fn();
    },
    play: vi.fn(async () => {
      element.paused = false;
      element.emit("playing");
    }),
    pause: vi.fn(() => {
      element.paused = true;
      element.emit("pause");
    }),
    load: vi.fn(),
  };
  return element;
}

describe("usePersonalMusic (local-only, no autoplay, no WebRTC broadcast)", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  it("never autoplays or creates WebRTC/AudioContext graphs, supports play/pause/seek/volume/mute/stop", async () => {
    const mockEl = makeMockAudio();
    const audioCtor = vi.fn(function () {
      return mockEl;
    });
    const rtcSpy = vi.fn(function () {
      return {};
    });
    vi.stubGlobal("Audio", audioCtor);
    vi.stubGlobal("RTCPeerConnection", rtcSpy);

    const { result, unmount } = renderHook(() => usePersonalMusic("u-music-1"));
    expect(audioCtor).not.toHaveBeenCalled();
    expect(rtcSpy).not.toHaveBeenCalled();
    expect(result.current.status).toBe("idle");
    expect(result.current.isPlaying).toBe(false);

    await act(async () => {
      result.current.toggleTrack(sampleTrack);
    });
    expect(rtcSpy).not.toHaveBeenCalled();
    expect(mockEl.autoplay).toBe(false);
    expect(mockEl.loop).toBe(false);
    expect(mockEl.src).toBe(sampleTrack.audioUrl);
    expect(result.current.isPlaying).toBe(true);

    act(() => {
      result.current.seek(62);
    });
    expect(mockEl.currentTime).toBe(62);
    expect(result.current.currentTime).toBe(62);

    act(() => {
      result.current.setVolume(0.25);
    });
    expect(mockEl.volume).toBe(0.25);
    expect(JSON.parse(localStorage.getItem("shelf.personalMusic.u-music-1") ?? "{}")).toEqual({
      volume: 0.25,
      muted: false,
    });

    act(() => {
      result.current.toggleMute();
    });
    expect(mockEl.muted).toBe(true);

    act(() => {
      result.current.togglePlay();
    });
    expect(mockEl.pause).toHaveBeenCalledTimes(1);
    expect(result.current.status).toBe("paused");

    act(() => {
      result.current.stop();
    });
    expect(mockEl.hasAttribute("src")).toBe(false);
    expect(result.current.currentTrack).toBeNull();
    expect(result.current.status).toBe("idle");

    unmount();
  });

  it("rejects untrusted audio hosts and handles playback errors cleanly", async () => {
    const mockEl = makeMockAudio();
    vi.stubGlobal(
      "Audio",
      vi.fn(function () {
        return mockEl;
      }),
    );

    const { result } = renderHook(() => usePersonalMusic("u-music-err"));
    await act(async () => {
      result.current.toggleTrack({
        ...sampleTrack,
        id: "evil:1",
        audioUrl: "https://untrusted.example.org/song.mp3",
      });
    });
    expect(result.current.status).toBe("error");
    expect(result.current.error).toMatch(/trusted playback list/i);
    expect(mockEl.src).toBe("");

    mockEl.play.mockRejectedValueOnce(Object.assign(new Error("blocked"), { name: "NotAllowedError" }));
    await act(async () => {
      result.current.toggleTrack(sampleTrack);
    });
    expect(result.current.status).toBe("error");
    expect(result.current.error).toMatch(/blocked playback/i);

    // Retry re-assigns src and succeeds
    await act(async () => {
      result.current.togglePlay();
    });
    expect(result.current.status).toBe("playing");
    expect(result.current.error).toBe("");

    act(() => {
      mockEl.error = { code: 4 };
      mockEl.emit("error");
    });
    expect(result.current.status).toBe("error");
    expect(result.current.error).toMatch(/not supported/i);
  });

  it("stops and resets playback when switching users", async () => {
    const mockEl = makeMockAudio();
    vi.stubGlobal(
      "Audio",
      vi.fn(function () {
        return mockEl;
      }),
    );

    const { result, rerender } = renderHook(({ uid }: { uid: string }) => usePersonalMusic(uid), {
      initialProps: { uid: "u-a" },
    });
    await act(async () => {
      result.current.toggleTrack(sampleTrack);
    });
    expect(result.current.currentTrack?.id).toBe(sampleTrack.id);

    rerender({ uid: "u-b" });
    expect(mockEl.pause).toHaveBeenCalled();
    expect(mockEl.hasAttribute("src")).toBe(false);
    expect(result.current.currentTrack).toBeNull();
  });
});

describe("MusicPanel UI, external YouTube Music link, and shortcut isolation", () => {
  afterEach(() => {
    cleanup();
    resetMusicCatalogCache();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  it("searches via shortcut, displays explicit attribution/license links, plays/seeks/changes volume, and separates YouTube Music", async () => {
    const mockEl = makeMockAudio();
    vi.stubGlobal(
      "Audio",
      vi.fn(function () {
        return mockEl;
      }),
    );
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            results: [
              {
                id: "t1",
                title: "Autumn Wind",
                creator: "Epikton",
                source: "jamendo",
                license: "by-nc-nd",
                license_version: "3.0",
                license_url: "https://creativecommons.org/licenses/by-nc-nd/3.0/",
                foreign_landing_url: "https://www.jamendo.com/track/2037895",
                url: "https://prod-1.storage.jamendo.com/?trackid=2037895&format=mp32",
                thumbnail: "https://api.openverse.org/v1/audio/t1/thumb/",
                duration: 199000,
                filetype: "mp32",
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      ),
    );

    const onClose = vi.fn();
    function Harness() {
      const music = usePersonalMusic("u-ui");
      return (
        <>
          <MusicPanel music={music} onClose={onClose} />
          <MusicMiniPlayer music={music} onExpand={vi.fn()} />
        </>
      );
    }

    render(<Harness />);
    expect(screen.getByText(/Only you hear this/i)).toBeInTheDocument();
    for (const label of ["Anime", "Soundtrack", "Lo-fi", "Piano", "Ambient", "Jazz", "Classical"]) {
      expect(screen.getByRole("button", { name: label })).toBeInTheDocument();
    }

    fireEvent.click(screen.getByRole("button", { name: "Lo-fi" }));
    expect(await screen.findByText("Autumn Wind")).toBeInTheDocument();
    expect(screen.getByText("Epikton")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Jamendo via Openverse/i })).toHaveAttribute(
      "href",
      "https://www.jamendo.com/track/2037895",
    );
    expect(screen.getByRole("link", { name: /Jamendo via Openverse/i })).toHaveAttribute(
      "rel",
      "noopener noreferrer",
    );
    expect(screen.getByRole("link", { name: /CC BY-NC-ND 3\.0/i })).toHaveAttribute(
      "href",
      "https://creativecommons.org/licenses/by-nc-nd/3.0/",
    );
    // No autoplay after search
    expect(mockEl.play).not.toHaveBeenCalled();

    // Start playback explicitly
    fireEvent.click(screen.getByRole("button", { name: "Play Autumn Wind by Epikton" }));
    await waitFor(() => expect(screen.getByRole("region", { name: "Now playing" })).toBeInTheDocument());
    expect(mockEl.play).toHaveBeenCalledTimes(1);

    fireEvent.change(screen.getByRole("slider", { name: "Seek" }), { target: { value: "75" } });
    expect(mockEl.currentTime).toBe(75);
    fireEvent.change(screen.getByRole("slider", { name: "Music volume" }), { target: { value: "0.2" } });
    expect(mockEl.volume).toBe(0.2);

    const ytLink = screen.getByRole("link", { name: /Search “lo-fi” on YouTube Music/i });
    expect(ytLink).toHaveAttribute("href", "https://music.youtube.com/search?q=lo-fi");
    expect(ytLink).toHaveAttribute("target", "_blank");
    expect(ytLink).toHaveAttribute("rel", "noopener noreferrer");

    fireEvent.click(screen.getByRole("button", { name: "Close music panel" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("emphasizes the external YouTube Music link when free catalogs return no results and supports retry on errors", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ detail: "limit" }), { status: 429 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: { code: "cirrussearch-too-busy-error", info: "Busy" } }), { status: 200 }),
      )
      .mockResolvedValueOnce(new Response(JSON.stringify({ result_count: 0, results: [] }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ query: {} }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    function Harness() {
      const music = usePersonalMusic("u-empty");
      return <MusicPanel music={music} onClose={vi.fn()} />;
    }

    render(<Harness />);
    const input = screen.getByRole("searchbox", { name: "Search free music" });
    fireEvent.change(input, { target: { value: "Unravel Tokyo Ghoul" } });
    fireEvent.submit(input.closest("form")!);

    expect(await screen.findByText(/Catalog search is busy/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();

    resetMusicCatalogCache();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("No free tracks found")).toBeInTheDocument();
    const externalCard = screen.getByRole("region", { name: "External search on YouTube Music" });
    expect(externalCard).toHaveAttribute("data-emphasized", "true");
    expect(screen.getByRole("link", { name: /Search “Unravel Tokyo Ghoul” on YouTube Music/i })).toHaveAttribute(
      "href",
      "https://music.youtube.com/search?q=Unravel+Tokyo+Ghoul",
    );
    expect(MusicSearchError).toBeDefined();
  });

  it("keeps Music panel and mini-player input separate from avatar movement and global shortcuts", () => {
    const onFocusSearch = vi.fn();
    const onToggleHelp = vi.fn();
    const host = document.createElement("div");
    const controls = new RoomControls(
      host,
      realManifest,
      { move: vi.fn(), head: () => null } as never,
      {
        publish: vi.fn(),
        sync: vi.fn(),
        walkView: vi.fn(),
        readView: vi.fn(),
        stand: vi.fn(),
      },
    );
    controls.sync(
      { id: "u1", slot: 0, reading: false, firstPerson: false, serverTime: null },
      [],
    );

    const sheet = document.createElement("aside");
    sheet.className = "library-sheet";
    sheet.dataset.sheet = "music";
    const searchInput = document.createElement("input");
    searchInput.type = "search";
    const sheetBtn = document.createElement("button");
    sheet.append(searchInput, sheetBtn);

    const mini = document.createElement("section");
    mini.className = "library-music-mini";
    const miniBtn = document.createElement("button");
    mini.append(miniBtn);
    document.body.append(sheet, mini);

    renderHook(() =>
      useGlobalShortcuts({ enabled: true, browsing: true, onFocusSearch, onToggleHelp }),
    );

    try {
      for (const target of [searchInput, sheetBtn, miniBtn]) {
        for (const key of ["w", "a", "s", "d", "ArrowUp", "e", " "]) {
          target.dispatchEvent(new KeyboardEvent("keydown", { key, code: key === " " ? "Space" : "Key" + key.toUpperCase(), bubbles: true, cancelable: true }));
        }
      }
      expect(controls.hasMovementInput).toBe(false);

      // Global shortcuts must ignore keys while music sheet is open
      sheetBtn.dispatchEvent(new KeyboardEvent("keydown", { key: "/", bubbles: true, cancelable: true }));
      sheetBtn.dispatchEvent(new KeyboardEvent("keydown", { key: "?", bubbles: true, cancelable: true }));
      sheetBtn.dispatchEvent(new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true, cancelable: true }));
      expect(onFocusSearch).not.toHaveBeenCalled();
      expect(onToggleHelp).not.toHaveBeenCalled();
    } finally {
      controls.dispose();
      sheet.remove();
      mini.remove();
    }
  });

  it("exposes optional personal music entry points on RoomSoundPanel and RadioDial", () => {
    const onOpenMusic = vi.fn();
    const audio = {
      station: "off" as const,
      volume: 0.4,
      silent: false,
      mic: false,
      connected: 0,
      pending: false,
      error: "",
      voiceId: undefined,
      loop: null,
      tune: vi.fn(),
      playLoop: vi.fn(),
      setVolume: vi.fn(),
      setSilent: vi.fn(),
      setDial: vi.fn(),
      unlock: vi.fn(),
      join: vi.fn(),
      leave: vi.fn(),
      toggleMic: vi.fn(),
      inputs: [],
      input: "auto",
      selectInput: vi.fn(),
    } as unknown as Parameters<typeof RoomSoundPanel>[0]["audio"];

    render(
      <>
        <RoomSoundPanel audio={audio} onOpenMusic={onOpenMusic} />
        <RadioDial audio={audio} onOpenMusic={onOpenMusic} />
      </>,
    );
    fireEvent.click(screen.getByRole("button", { name: /Open personal music/i }));
    fireEvent.click(screen.getByRole("button", { name: /Search free personal music/i }));
    expect(onOpenMusic).toHaveBeenCalledTimes(2);
  });

  it("mutes personal music when room audio is silenced without losing personal mute preference", async () => {
    const mockEl = makeMockAudio();
    vi.stubGlobal("Audio", vi.fn(function () { return mockEl; }));

    const { result, rerender } = renderHook(
      ({ silent }: { silent: boolean }) => usePersonalMusic("u-music-silent", silent),
      { initialProps: { silent: false } },
    );

    await act(async () => {
      result.current.toggleTrack(sampleTrack);
    });
    expect(mockEl.muted).toBe(false);
    expect(result.current.roomMuted).toBe(false);

    rerender({ silent: true });
    expect(mockEl.muted).toBe(true);
    expect(result.current.muted).toBe(false);
    expect(result.current.roomMuted).toBe(true);

    rerender({ silent: false });
    expect(mockEl.muted).toBe(false);

    act(() => { result.current.toggleMute(); });
    expect(mockEl.muted).toBe(true);
    rerender({ silent: true });
    rerender({ silent: false });
    expect(mockEl.muted).toBe(true);
  });

  it("controls personal music, radio mute, and ambience directly inside the book reader", () => {
    const originalShowModal = HTMLDialogElement.prototype.showModal;
    const originalClose = HTMLDialogElement.prototype.close;
    HTMLDialogElement.prototype.showModal = function showModal() {
      this.setAttribute("open", "");
    };
    HTMLDialogElement.prototype.close = function close() {
      this.removeAttribute("open");
    };
    try {
    const setVolume = vi.fn();
    const tune = vi.fn();
    const togglePlay = vi.fn();
    const stop = vi.fn();
    const toggleMute = vi.fn();
    const setMusicVolume = vi.fn();
    const toggleAmbience = vi.fn();
    const unlock = vi.fn();

    const makeDesk = (volume: number): ReaderDesk => ({
      audio: {
        station: "lofi",
        volume,
        voices: 1,
        silent: false,
        mic: false,
        connected: 0,
        pending: false,
        error: "",
        voiceId: undefined,
        loop: null,
        near: true,
        muted: new Set<string>(),
        levels: new Map<string, number>(),
        tune,
        playLoop: vi.fn(),
        setVolume,
        setVoices: vi.fn(),
        setLevel: vi.fn(),
        setSilent: vi.fn(),
        setDial: vi.fn(),
        unlock,
        join: vi.fn(),
        leave: vi.fn(),
        toggleMic: vi.fn(),
        toggleUser: vi.fn(),
        inputs: [],
        input: "auto",
        selectInput: vi.fn(),
      } as unknown as ReaderDesk["audio"],
      music: {
        currentTrack: sampleTrack,
        status: "playing",
        isPlaying: true,
        isLoading: false,
        currentTime: 10,
        duration: 199,
        volume: 0.45,
        muted: false,
        roomMuted: false,
        error: "",
        toggleTrack: vi.fn(),
        togglePlay,
        seek: vi.fn(),
        setVolume: setMusicVolume,
        toggleMute,
        stop,
      },
      ambience: { playing: true, toggle: toggleAmbience },
      canJoin: true,
      userId: "u1",
      roster: [],
      members: {},
      books: [],
      switchBook: vi.fn(),
      opening: false,
      finishSwitch: vi.fn(),
    });

    const { rerender } = render(
      <ReaderDeskContext.Provider value={makeDesk(0.6)}>
        <ReaderAudio />
      </ReaderDeskContext.Provider>,
    );

    // Quick pause right in the reader header
    fireEvent.click(screen.getByRole("button", { name: "Pause personal music" }));
    expect(togglePlay).toHaveBeenCalledTimes(1);

    // Open Room audio mixer inside the reader
    fireEvent.click(screen.getByRole("button", { name: "Room audio, audio playing" }));
    expect(unlock).toHaveBeenCalled();
    expect(screen.getByText("Autumn Wind")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Stop personal music" }));
    expect(stop).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "Mute personal music" }));
    expect(toggleMute).toHaveBeenCalledTimes(1);

    fireEvent.change(screen.getByLabelText("Personal music volume"), { target: { value: "25" } });
    expect(setMusicVolume).toHaveBeenCalledWith(0.25);

    // Quick radio mute and unmute restoring previous volume
    fireEvent.click(screen.getByRole("button", { name: "Mute radio" }));
    expect(setVolume).toHaveBeenCalledWith(0);

    rerender(
      <ReaderDeskContext.Provider value={makeDesk(0)}>
        <ReaderAudio />
      </ReaderDeskContext.Provider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Unmute radio" }));
    expect(setVolume).toHaveBeenLastCalledWith(0.6);

    // Turn radio off when near the globe radio
    fireEvent.click(screen.getByRole("button", { name: "Turn radio off" }));
    expect(tune).toHaveBeenCalledWith("off");

    // Pause active ambience
    fireEvent.click(screen.getByRole("button", { name: "Pause" }));
    expect(toggleAmbience).toHaveBeenCalledTimes(1);

    // Open full MusicPanel inside the reader and return to mixer
    fireEvent.click(screen.getByRole("button", { name: "Change personal music" }));
    expect(screen.getByRole("dialog", { name: "Personal music" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Close music panel" }));
    expect(screen.getByRole("dialog", { name: "Room audio" })).toBeInTheDocument();
    cleanup();
    } finally {
      HTMLDialogElement.prototype.showModal = originalShowModal;
      HTMLDialogElement.prototype.close = originalClose;
    }
  });
});
