import { useCallback, useEffect, useRef, useState, type FormEvent, type RefObject } from "react";
import {
  AlertCircle,
  ExternalLink,
  Headphones,
  LoaderCircle,
  Music2,
  Pause,
  Play,
  RotateCcw,
  Search,
  Square,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import {
  ALLOWED_THUMB_HOSTS,
  MUSIC_SHORTCUTS,
  MusicSearchError,
  buildYoutubeMusicSearchUrl,
  formatTrackTime,
  isAnimeQuery,
  normalizeMusicQuery,
  sanitizeHttpsUrl,
  searchOpenMusic,
  type MusicSearchField,
  type MusicSearchResult,
  type MusicShortcut,
  type MusicTrack,
} from "./musicCatalog";
import type { PersonalMusicController } from "./usePersonalMusic";
import "./musicPanel.css";

const SEARCH_FIELDS: readonly { value: MusicSearchField; label: string }[] = [
  { value: "all", label: "All" },
  { value: "title", label: "Title" },
  { value: "artist", label: "Artist" },
  { value: "genre", label: "Genre" },
];

function TrackArtwork({
  track,
  playing,
  size = "md",
}: {
  track: MusicTrack;
  playing?: boolean;
  size?: "sm" | "md" | "lg";
}) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const safeThumb = sanitizeHttpsUrl(track.thumbnailUrl, ALLOWED_THUMB_HOSTS);
  const showImage = Boolean(safeThumb && failedUrl !== safeThumb);

  return (
    <span className={`music-artwork music-artwork-${size}`} data-playing={playing ? "true" : "false"} aria-hidden="true">
      {showImage ? (
        <img
          src={safeThumb!}
          alt=""
          loading="lazy"
          referrerPolicy="no-referrer"
          onError={() => setFailedUrl(safeThumb)}
        />
      ) : (
        <Music2 size={size === "sm" ? 15 : size === "lg" ? 22 : 18} />
      )}
      {playing && (
        <span className="music-eq">
          <span />
          <span />
          <span />
        </span>
      )}
    </span>
  );
}

function LicenseBadge({ track }: { track: MusicTrack }) {
  if (track.licenseUrl) {
    return (
      <a
        href={track.licenseUrl}
        target="_blank"
        rel="noopener noreferrer"
        className="music-meta-link"
        title={`License: ${track.licenseLabel}`}
      >
        <span>{track.licenseLabel}</span>
        <ExternalLink size={10} aria-hidden="true" />
      </a>
    );
  }
  return <span className="music-meta-plain">{track.licenseLabel}</span>;
}

export interface MusicPanelProps {
  music: PersonalMusicController;
  onClose: () => void;
  panelRef?: RefObject<HTMLElement | null>;
}

export function MusicPanel({ music, onClose, panelRef }: MusicPanelProps) {
  const [queryInput, setQueryInput] = useState("");
  const [field, setField] = useState<MusicSearchField>("all");
  const [activeShortcutId, setActiveShortcutId] = useState<string | null>(null);
  const [activeQuery, setActiveQuery] = useState("");
  const [activeField, setActiveField] = useState<MusicSearchField>("all");
  const [searching, setSearching] = useState(false);
  const [result, setResult] = useState<MusicSearchResult | null>(null);
  const [searchError, setSearchError] = useState<MusicSearchError | null>(null);
  const [scrubValue, setScrubValue] = useState<number | null>(null);
  const requestIdRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus({ preventScroll: true });
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const runSearch = useCallback(
    async (rawQuery: string, searchField: MusicSearchField, shortcutId?: string) => {
      const cleaned = normalizeMusicQuery(rawQuery);
      if (!cleaned) {
        setSearchError(new MusicSearchError("invalid", "Enter a title, artist, or genre to search."));
        setResult(null);
        return;
      }

      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      const reqId = ++requestIdRef.current;

      setActiveQuery(cleaned);
      setActiveField(searchField);
      setActiveShortcutId(shortcutId ?? null);
      setSearching(true);
      setSearchError(null);

      try {
        const next = await searchOpenMusic({
          query: cleaned,
          field: searchField,
          shortcutId,
          signal: controller.signal,
        });
        if (controller.signal.aborted || reqId !== requestIdRef.current) return;
        setResult(next);
      } catch (err) {
        if (controller.signal.aborted || reqId !== requestIdRef.current) return;
        setResult(null);
        setSearchError(
          err instanceof MusicSearchError
            ? err
            : new MusicSearchError("network", "Couldn’t search open music catalogs right now. Try again."),
        );
      } finally {
        if (!controller.signal.aborted && reqId === requestIdRef.current) {
          setSearching(false);
        }
      }
    },
    [],
  );

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void runSearch(queryInput, field);
  };

  const handleShortcut = (shortcut: MusicShortcut) => {
    setQueryInput(shortcut.query);
    setField(shortcut.field);
    void runSearch(shortcut.query, shortcut.field, shortcut.id);
  };

  const handleRetry = () => {
    const retryQuery = activeQuery || queryInput;
    if (!retryQuery.trim()) return;
    void runSearch(retryQuery, activeField, activeShortcutId ?? undefined);
  };

  const currentTrack = music.currentTrack;
  const seekMax = music.duration > 0 ? music.duration : 0;
  const displayedTime = scrubValue !== null ? scrubValue : Math.min(music.currentTime, seekMax || music.currentTime);
  const volumePercent = Math.round((music.muted ? 0 : music.volume) * 100);

  const externalQuery = normalizeMusicQuery(activeQuery || queryInput) || "anime soundtrack";
  const youtubeMusicUrl = result?.youtubeMusicUrl ?? buildYoutubeMusicSearchUrl(externalQuery);
  const emphasizeExternal =
    isAnimeQuery(activeQuery || queryInput) ||
    activeShortcutId === "anime" ||
    (result !== null && result.tracks.length === 0);

  return (
    <aside
      ref={panelRef}
      id="library-accessible-catalog"
      data-sheet="music"
      aria-label="Personal music"
      className="library-plaque library-sheet music-sheet"
    >
      <div className="library-sheet-header music-header">
        <div className="flex min-w-0 items-center gap-2.5">
          <span className="music-header-icon" aria-hidden="true">
            <Headphones size={16} />
          </span>
          <div className="min-w-0">
            <h2 className="truncate font-serif text-base font-semibold text-ink">Personal music</h2>
            <p className="music-privacy-note">Only you hear this · never shared with voice or radio</p>
          </div>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close music panel"
          className="library-icon shrink-0 text-muted hover:text-ink"
        >
          <X size={16} aria-hidden="true" />
        </button>
      </div>

      <div className="library-sheet-body music-body">
        {/* Now-playing personal listening deck */}
        {currentTrack && (
          <section className="music-player-card" aria-label="Now playing">
            <div className="music-player-top">
              <TrackArtwork track={currentTrack} playing={music.isPlaying} size="lg" />
              <div className="min-w-0 flex-1">
                <p dir="auto" className="truncate font-serif text-[0.95rem] font-semibold leading-snug text-ink">
                  {currentTrack.title}
                </p>
                <p dir="auto" className="truncate text-xs text-muted">
                  {currentTrack.artist}
                </p>
                <div className="music-meta-row">
                  <a
                    href={currentTrack.sourceUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="music-meta-link"
                    title={`Source: ${currentTrack.sourceName}`}
                  >
                    <span>{currentTrack.sourceName}</span>
                    <ExternalLink size={10} aria-hidden="true" />
                  </a>
                  <span aria-hidden="true" className="music-meta-sep">·</span>
                  <LicenseBadge track={currentTrack} />
                </div>
              </div>
              <div className="music-player-actions">
                <button
                  type="button"
                  className="music-play-primary"
                  onClick={music.togglePlay}
                  aria-label={music.isPlaying ? `Pause ${currentTrack.title}` : `Play ${currentTrack.title}`}
                  aria-pressed={music.isPlaying}
                >
                  {music.isLoading ? (
                    <LoaderCircle size={16} className="animate-spin" aria-hidden="true" />
                  ) : music.isPlaying ? (
                    <Pause size={16} aria-hidden="true" />
                  ) : (
                    <Play size={16} aria-hidden="true" />
                  )}
                </button>
                <button
                  type="button"
                  className="library-icon music-stop-btn"
                  onClick={music.stop}
                  aria-label="Stop music"
                  title="Stop and clear track"
                >
                  <Square size={12} aria-hidden="true" />
                </button>
              </div>
            </div>

            <div className="music-seek-row">
              <span className="music-time tabular-nums">{formatTrackTime(displayedTime)}</span>
              <input
                type="range"
                className="music-range"
                aria-label="Seek"
                min={0}
                max={seekMax > 0 ? seekMax : 100}
                step={0.1}
                disabled={seekMax <= 0}
                value={seekMax > 0 ? Math.min(seekMax, displayedTime) : 0}
                aria-valuetext={`${formatTrackTime(displayedTime)} of ${formatTrackTime(seekMax > 0 ? seekMax : null)}`}
                onChange={(e) => {
                  const val = e.currentTarget.valueAsNumber;
                  setScrubValue(val);
                  music.seek(val);
                }}
                onPointerUp={() => setScrubValue(null)}
                onPointerCancel={() => setScrubValue(null)}
                onKeyUp={() => setScrubValue(null)}
                onBlur={() => setScrubValue(null)}
              />
              <span className="music-time tabular-nums text-right">
                {formatTrackTime(seekMax > 0 ? seekMax : null)}
              </span>
            </div>

            <div className="music-volume-row">
              <button
                type="button"
                className="library-icon music-mute-btn"
                onClick={music.toggleMute}
                aria-pressed={music.muted}
                aria-label={music.muted ? "Unmute music" : "Mute music"}
                title={music.muted ? "Unmute music" : "Mute music"}
              >
                {music.muted || music.volume === 0 ? (
                  <VolumeX size={15} aria-hidden="true" />
                ) : (
                  <Volume2 size={15} aria-hidden="true" />
                )}
              </button>
              <input
                type="range"
                className="music-range music-volume-slider"
                aria-label="Music volume"
                min={0}
                max={1}
                step={0.01}
                value={music.muted ? 0 : music.volume}
                aria-valuetext={`${volumePercent}%`}
                onChange={(e) => music.setVolume(e.currentTarget.valueAsNumber)}
              />
              <span className="music-volume-pct tabular-nums">{volumePercent}%</span>
            </div>

            {music.roomMuted && (
              <p role="status" className="text-xs text-muted">
                Room audio is muted — unmute it to hear playback.
              </p>
            )}

            {music.error && (
              <div className="music-inline-error" role="alert">
                <AlertCircle size={14} className="shrink-0" aria-hidden="true" />
                <div className="min-w-0 flex-1">
                  <p>{music.error}</p>
                  <a
                    href={currentTrack.sourceUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="music-error-link"
                  >
                    Open track on {currentTrack.sourceName} <ExternalLink size={11} aria-hidden="true" />
                  </a>
                </div>
              </div>
            )}
          </section>
        )}

        {/* Search form & field selector */}
        <form className="music-search-form" onSubmit={handleSubmit} role="search" aria-label="Search free music">
          <div className="music-search-row">
            <select
              className="music-field-select"
              aria-label="Search by"
              value={field}
              onChange={(e) => setField(e.currentTarget.value as MusicSearchField)}
            >
              {SEARCH_FIELDS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
            <label className="music-search-input-wrap">
              <Search size={14} className="shrink-0 text-muted" aria-hidden="true" />
              <input
                ref={inputRef}
                type="search"
                aria-label="Search free music"
                placeholder="Title, artist, genre, or mood…"
                value={queryInput}
                maxLength={120}
                onChange={(e) => setQueryInput(e.currentTarget.value)}
              />
              {queryInput && (
                <button
                  type="button"
                  className="music-clear-btn"
                  aria-label="Clear music search"
                  onClick={() => {
                    setQueryInput("");
                    setActiveShortcutId(null);
                    inputRef.current?.focus();
                  }}
                >
                  <X size={13} aria-hidden="true" />
                </button>
              )}
            </label>
            <button type="submit" className="music-search-submit" disabled={!queryInput.trim() || searching}>
              {searching ? <LoaderCircle size={14} className="animate-spin" aria-hidden="true" /> : "Search"}
            </button>
          </div>
        </form>

        {/* Genre / mood shortcuts */}
        <div className="music-shortcuts" role="group" aria-label="Music shortcuts">
          {MUSIC_SHORTCUTS.map((shortcut) => {
            const pressed = activeShortcutId === shortcut.id;
            return (
              <button
                key={shortcut.id}
                type="button"
                aria-pressed={pressed}
                className="music-chip"
                onClick={() => handleShortcut(shortcut)}
              >
                {shortcut.label}
              </button>
            );
          })}
        </div>

        {/* Provider / fallback status notice */}
        {result?.notice && !searching && !searchError && (
          <div className="music-notice" role="status" aria-live="polite">
            <AlertCircle size={14} className="shrink-0 text-[var(--shelf-warning-text)]" aria-hidden="true" />
            <span>{result.notice}</span>
          </div>
        )}

        {/* Results / loading / error / empty states */}
        <div className="music-results-area" aria-live="polite">
          {searching ? (
            <div className="music-state-card" role="status">
              <LoaderCircle size={20} className="animate-spin text-accent" aria-hidden="true" />
              <p className="text-sm font-medium text-ink">Searching open music catalogs…</p>
              <p className="text-xs text-muted">Checking Openverse with Wikimedia Commons fallback.</p>
            </div>
          ) : searchError ? (
            <div className="music-state-card music-state-error" role="alert">
              <AlertCircle size={20} className="text-[var(--shelf-warning-text)]" aria-hidden="true" />
              <p className="text-sm font-medium text-ink">
                {searchError.kind === "rate_limited"
                  ? "Free catalog limit reached"
                  : searchError.kind === "busy"
                    ? "Catalog search is busy"
                    : searchError.kind === "invalid"
                      ? "Enter a search query"
                      : "Search temporarily unavailable"}
              </p>
              <p className="text-xs leading-relaxed text-muted">{searchError.message}</p>
              {searchError.kind !== "invalid" && (
                <button type="button" className="music-retry-btn" onClick={handleRetry}>
                  <RotateCcw size={13} aria-hidden="true" />
                  <span>Try again</span>
                </button>
              )}
            </div>
          ) : result && result.tracks.length === 0 ? (
            <div className="music-state-card" role="status">
              <Music2 size={20} className="text-muted" aria-hidden="true" />
              <p className="text-sm font-medium text-ink">No free tracks found</p>
              <p className="text-xs leading-relaxed text-muted">
                No openly licensed matches for <strong className="text-ink">“{activeQuery}”</strong>.
                Try a broader genre shortcut or search YouTube Music below.
              </p>
            </div>
          ) : result && result.tracks.length > 0 ? (
            <div className="space-y-2">
              <div className="music-results-header">
                <span className="tabular-nums">
                  {result.tracks.length} {result.tracks.length === 1 ? "track" : "tracks"} ·{" "}
                  {result.provider === "openverse" ? "Openverse" : "Wikimedia Commons"}
                </span>
                {result.cached && <span className="music-cached-pill">Cached</span>}
              </div>
              <ul className="music-track-list" aria-label="Free music results">
                {result.tracks.map((track) => {
                  const isCurrent = currentTrack?.id === track.id;
                  const isPlaying = isCurrent && music.isPlaying;
                  const isLoading = isCurrent && music.isLoading;
                  const hasError = isCurrent && music.status === "error";
                  return (
                    <li
                      key={track.id}
                      className="music-track-item"
                      data-active={isCurrent ? "true" : "false"}
                    >
                      <button
                        type="button"
                        className="music-track-play"
                        onClick={() => music.toggleTrack(track)}
                        aria-pressed={isPlaying}
                        aria-label={
                          isPlaying
                            ? `Pause ${track.title} by ${track.artist}`
                            : `Play ${track.title} by ${track.artist}`
                        }
                      >
                        <TrackArtwork track={track} playing={isPlaying} size="md" />
                        <span className="music-track-play-badge" aria-hidden="true">
                          {isLoading ? (
                            <LoaderCircle size={14} className="animate-spin" />
                          ) : isPlaying ? (
                            <Pause size={14} />
                          ) : hasError ? (
                            <AlertCircle size={14} />
                          ) : (
                            <Play size={14} />
                          )}
                        </span>
                      </button>

                      <div className="min-w-0 flex-1">
                        <p dir="auto" className="truncate font-serif text-sm font-medium leading-snug text-ink">
                          {track.title}
                        </p>
                        <p dir="auto" className="truncate text-xs text-muted">
                          {track.artist}
                        </p>
                        <div className="music-meta-row">
                          <a
                            href={track.sourceUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="music-meta-link"
                          >
                            <span>{track.sourceName}</span>
                            <ExternalLink size={10} aria-hidden="true" />
                          </a>
                          <span aria-hidden="true" className="music-meta-sep">·</span>
                          <LicenseBadge track={track} />
                          {track.durationSeconds !== null && (
                            <>
                              <span aria-hidden="true" className="music-meta-sep">·</span>
                              <span className="music-meta-plain tabular-nums">
                                {formatTrackTime(track.durationSeconds)}
                              </span>
                            </>
                          )}
                        </div>
                      </div>
                    </li>
                  );
                })}
              </ul>
            </div>
          ) : (
            <div className="music-state-card music-state-idle">
              <Headphones size={22} className="text-accent" aria-hidden="true" />
              <p className="font-serif text-sm font-medium text-ink">Study with open music</p>
              <p className="text-xs leading-relaxed text-muted">
                Pick a shortcut or search by title, artist, or genre. Tracks come from Openverse and
                Wikimedia Commons with full source and license links. Nothing autoplays.
              </p>
            </div>
          )}
        </div>

        {/* Clearly separated external search for commercial anime / copyrighted tracks */}
        <section
          className="music-external-card"
          data-emphasized={emphasizeExternal ? "true" : "false"}
          aria-label="External search on YouTube Music"
        >
          <div className="music-external-heading">
            <span className="music-external-tag">External search</span>
            <h3 className="text-xs font-semibold text-ink">Commercial anime tracks &amp; OSTs</h3>
          </div>
          <p className="text-[11px] leading-relaxed text-muted">
            Licensed anime openings, endings, and commercial soundtracks aren’t available in free
            open catalogs. Open YouTube Music in a separate tab to listen there.
          </p>
          <a
            href={youtubeMusicUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="music-external-link"
          >
            <span>Search “{externalQuery}” on YouTube Music</span>
            <ExternalLink size={12} className="shrink-0" aria-hidden="true" />
          </a>
        </section>
      </div>
    </aside>
  );
}

export interface MusicMiniPlayerProps {
  music: PersonalMusicController;
  onExpand: () => void;
}

export function MusicMiniPlayer({ music, onExpand }: MusicMiniPlayerProps) {
  const track = music.currentTrack;
  if (!track) return null;

  return (
    <section className="library-plaque library-music-mini" aria-label="Personal music player">
      <button
        type="button"
        className="music-mini-play"
        onClick={music.togglePlay}
        aria-pressed={music.isPlaying}
        aria-label={music.isPlaying ? `Pause ${track.title}` : `Play ${track.title}`}
      >
        {music.isLoading ? (
          <LoaderCircle size={14} className="animate-spin" aria-hidden="true" />
        ) : music.isPlaying ? (
          <Pause size={14} aria-hidden="true" />
        ) : (
          <Play size={14} aria-hidden="true" />
        )}
      </button>
      <button
        type="button"
        className="music-mini-info"
        onClick={onExpand}
        aria-label={`Open personal music panel: ${track.title} by ${track.artist}`}
      >
        <span dir="auto" className="block truncate font-serif text-xs font-semibold text-ink">
          {track.title}
        </span>
        <span dir="auto" className="block truncate text-[11px] text-muted">
          {track.artist} · Personal
        </span>
      </button>
      <button
        type="button"
        className="library-icon music-mini-stop"
        onClick={music.stop}
        aria-label="Stop music"
        title="Stop music"
      >
        <X size={14} aria-hidden="true" />
      </button>
    </section>
  );
}
