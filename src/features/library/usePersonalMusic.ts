import { useCallback, useEffect, useRef, useState } from "react";
import { ALLOWED_AUDIO_HOSTS, sanitizeHttpsUrl, type MusicTrack } from "./musicCatalog";

export type PersonalMusicStatus = "idle" | "loading" | "playing" | "paused" | "error";

interface MusicPreferences {
  volume: number;
  muted: boolean;
}

const DEFAULT_PREFERENCES: MusicPreferences = { volume: 0.45, muted: false };

function preferencesKey(uid: string): string {
  return `shelf.personalMusic.${uid}`;
}

function readPreferences(uid: string): MusicPreferences {
  try {
    const parsed = JSON.parse(localStorage.getItem(preferencesKey(uid)) ?? "null") as {
      volume?: unknown;
      muted?: unknown;
    } | null;
    if (!parsed) return DEFAULT_PREFERENCES;
    const volume =
      typeof parsed.volume === "number" && Number.isFinite(parsed.volume)
        ? Math.min(1, Math.max(0, parsed.volume))
        : DEFAULT_PREFERENCES.volume;
    return {
      volume,
      muted: parsed.muted === true,
    };
  } catch {
    return DEFAULT_PREFERENCES;
  }
}

function playbackErrorMessage(element: HTMLAudioElement): string {
  const code = element.error?.code;
  if (code === 2) return "Network error while loading this audio. Check your connection or open the source page.";
  if (code === 3) return "Audio could not be decoded in this browser. Try another track or open the source page.";
  if (code === 4) return "This audio format or host is not supported in this browser. Try another track or open the source page.";
  return "Playback failed. Try again or open the source page.";
}

/**
 * Strictly personal, local-only music playback.
 * Never connects to WebRTC/voice, room radio, or presence signaling, and never autoplays.
 */
export function usePersonalMusic(uid: string, silent = false, enabled = true) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const activeTrackIdRef = useRef<string | null>(null);
  const silentRef = useRef(silent);
  silentRef.current = silent;
  const [preferences, setPreferences] = useState<MusicPreferences>(() => (enabled ? readPreferences(uid) : DEFAULT_PREFERENCES));
  const [currentTrack, setCurrentTrack] = useState<MusicTrack | null>(null);
  const [status, setStatus] = useState<PersonalMusicStatus>("idle");
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!enabled) return;
    setPreferences(readPreferences(uid));
  }, [uid, enabled]);

  useEffect(() => {
    if (!enabled) return;
    try {
      localStorage.setItem(preferencesKey(uid), JSON.stringify(preferences));
    } catch {
      /* Storage may be unavailable. */
    }
  }, [uid, preferences, enabled]);

  useEffect(() => {
    const el = audioRef.current;
    if (!el) return;
    el.volume = preferences.volume;
    el.muted = preferences.muted || silent;
  }, [preferences.volume, preferences.muted, silent]);

  const releaseElement = useCallback(() => {
    const el = audioRef.current;
    if (!el) return;
    el.pause();
    el.removeAttribute("src");
    try {
      el.load();
    } catch {
      /* Ignore media teardown errors in minimal environments. */
    }
  }, []);

  const ensureElement = useCallback(() => {
    if (audioRef.current) return audioRef.current;
    const el = new Audio();
    el.preload = "metadata";
    el.loop = false;
    el.autoplay = false;
    el.volume = preferences.volume;
    el.muted = preferences.muted || silentRef.current;

    el.addEventListener("loadstart", () => {
      if (activeTrackIdRef.current) setStatus("loading");
    });
    el.addEventListener("loadedmetadata", () => {
      if (!activeTrackIdRef.current) return;
      if (Number.isFinite(el.duration) && el.duration > 0) setDuration(el.duration);
    });
    el.addEventListener("durationchange", () => {
      if (!activeTrackIdRef.current) return;
      if (Number.isFinite(el.duration) && el.duration > 0) setDuration(el.duration);
    });
    el.addEventListener("timeupdate", () => {
      if (!activeTrackIdRef.current) return;
      if (Number.isFinite(el.currentTime) && el.currentTime >= 0) setCurrentTime(el.currentTime);
    });
    el.addEventListener("waiting", () => {
      if (activeTrackIdRef.current && !el.paused) setStatus("loading");
    });
    el.addEventListener("playing", () => {
      if (!activeTrackIdRef.current) return;
      setError("");
      setStatus("playing");
    });
    el.addEventListener("pause", () => {
      if (!activeTrackIdRef.current) return;
      setStatus((cur) => (cur === "error" ? cur : "paused"));
    });
    el.addEventListener("ended", () => {
      if (!activeTrackIdRef.current) return;
      setStatus("paused");
      setCurrentTime(0);
    });
    el.addEventListener("error", () => {
      if (!activeTrackIdRef.current) return;
      setStatus("error");
      setError(playbackErrorMessage(el));
    });

    audioRef.current = el;
    return el;
  }, [preferences.muted, preferences.volume]);

  const stop = useCallback(() => {
    activeTrackIdRef.current = null;
    releaseElement();
    setCurrentTrack(null);
    setStatus("idle");
    setCurrentTime(0);
    setDuration(0);
    setError("");
  }, [releaseElement]);

  // Reset active track on user switch or unmount (never leak audio across accounts).
  useEffect(() => {
    return () => {
      activeTrackIdRef.current = null;
      releaseElement();
      audioRef.current = null;
      setCurrentTrack(null);
      setStatus("idle");
      setCurrentTime(0);
      setDuration(0);
      setError("");
    };
  }, [uid, releaseElement]);

  const startPlayback = useCallback(async (el: HTMLAudioElement, trackId: string) => {
    try {
      await el.play();
      if (activeTrackIdRef.current === trackId) {
        setError("");
        setStatus("playing");
      }
    } catch (err) {
      if (activeTrackIdRef.current !== trackId) return;
      const name = err instanceof Error ? err.name : "";
      if (name === "AbortError") return;
      setStatus("error");
      setError(
        name === "NotAllowedError"
          ? "Browser blocked playback. Tap Play again to start listening."
          : el.error
            ? playbackErrorMessage(el)
            : "Couldn’t play this track in your browser. Try another track or open the source page.",
      );
    }
  }, []);

  const toggleTrack = useCallback(
    (track: MusicTrack) => {
      const safeAudioUrl = sanitizeHttpsUrl(track.audioUrl, ALLOWED_AUDIO_HOSTS);
      if (!safeAudioUrl) {
        setError("This track’s audio host is not on the trusted playback list. Open it on the source page instead.");
        setStatus("error");
        return;
      }

      if (activeTrackIdRef.current === track.id && audioRef.current) {
        const el = audioRef.current;
        if (!el.paused && status !== "error") {
          el.pause();
          setStatus("paused");
        } else {
          setError("");
          setStatus("loading");
          if (status === "error") el.src = safeAudioUrl;
          void startPlayback(el, track.id);
        }
        return;
      }

      const el = ensureElement();
      activeTrackIdRef.current = track.id;
      setCurrentTrack(track);
      setCurrentTime(0);
      setDuration(track.durationSeconds && track.durationSeconds > 0 ? track.durationSeconds : 0);
      setError("");
      setStatus("loading");

      el.volume = preferences.volume;
      el.muted = preferences.muted || silentRef.current;
      el.src = safeAudioUrl;
      void startPlayback(el, track.id);
    },
    [ensureElement, preferences.muted, preferences.volume, startPlayback, status],
  );

  const togglePlay = useCallback(() => {
    if (!currentTrack) return;
    toggleTrack(currentTrack);
  }, [currentTrack, toggleTrack]);

  const seek = useCallback(
    (nextTime: number) => {
      const el = audioRef.current;
      if (!el || !activeTrackIdRef.current || !Number.isFinite(nextTime)) return;
      const limit = Number.isFinite(el.duration) && el.duration > 0 ? el.duration : duration;
      const clamped = limit > 0 ? Math.min(limit, Math.max(0, nextTime)) : Math.max(0, nextTime);
      try {
        el.currentTime = clamped;
      } catch {
        /* Seeking before metadata finishes may throw in some engines. */
      }
      setCurrentTime(clamped);
    },
    [duration],
  );

  const setVolume = useCallback((nextVolume: number) => {
    if (!Number.isFinite(nextVolume)) return;
    const clamped = Math.min(1, Math.max(0, nextVolume));
    setPreferences((old) => ({
      volume: clamped,
      muted: clamped > 0 ? false : old.muted,
    }));
  }, []);

  const toggleMute = useCallback(() => {
    setPreferences((old) => ({ ...old, muted: !old.muted }));
  }, []);

  return {
    currentTrack,
    status,
    isPlaying: status === "playing",
    isLoading: status === "loading",
    currentTime,
    duration,
    volume: preferences.volume,
    muted: preferences.muted,
    roomMuted: silent,
    error,
    toggleTrack,
    togglePlay,
    seek,
    setVolume,
    toggleMute,
    stop,
  };
}

export type PersonalMusicController = ReturnType<typeof usePersonalMusic>;
