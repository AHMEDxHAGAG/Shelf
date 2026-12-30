import { MicrophonePicker, RoomCamera } from "./AudioControls";
import { MusicPanel } from "./MusicPanel";
import { useContext, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import {
  ArrowLeftRight, BookOpen, ChevronDown, ChevronRight, CloudRain, Headphones,
  Library, LoaderCircle, Mic, MicOff, Music2, Pause, Play, Radio, Search,
  Square, Users, Volume2, VolumeX, X,
} from "lucide-react";
import { Avatar, BookCover } from "@/ui";
import { ReaderDeskContext, type ReaderDesk } from "./deskTransition";
import { stations } from "./roomAudio";
import "./readerTools.css";

export function ReaderPopup({ title, onDismiss, children }: {
  title: string; onDismiss(): void; children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current!;
    const previous = document.activeElement;
    dialog.showModal();
    dialog.querySelector<HTMLInputElement>("input[type=search]")?.focus();
    return () => {
      dialog.close();
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
    };
  }, []);
  return createPortal(
    <dialog ref={ref} className="desk-popup" aria-label={title} aria-modal="true"
      onCancel={onDismiss} onPointerDown={e => { if (e.target === e.currentTarget) onDismiss(); }}
      onKeyDown={e => {
        e.stopPropagation();
        if (e.key === "Escape") { e.preventDefault(); onDismiss(); }
      }}>
      <div className="desk-popup-body">
        <div className="desk-popup-title">
          <h2>{title}</h2>
          <button type="button" aria-label={`Close ${title.toLowerCase()}`} onClick={onDismiss}><X size={18} /></button>
        </div>
        {children}
      </div>
    </dialog>, document.body,
  );
}

export function ShelfPicker({ bookId, onPick, children, disabled }: {
  bookId: string; onPick?: (id: string) => void; children?: ReactNode; disabled?: boolean;
}) {
  const desk = useContext(ReaderDeskContext);
  const [open, setOpen] = useState(false);
  if (!desk) return children ?? null;
  return (
    <>
      <button type="button" title="Switch book" aria-label="Switch book" aria-haspopup="dialog"
        className={children ? "desk-current" : "library-icon"} disabled={disabled}
        onClick={() => setOpen(true)}>
        {children ? <Library size={18} aria-hidden="true" /> : <ArrowLeftRight size={17} aria-hidden="true" />}
        {children}
        {children && <ChevronDown size={14} aria-hidden="true" />}
      </button>
      {open && <DeskBookPicker books={desk.books} userId={desk.userId} bookId={bookId}
        onDismiss={() => setOpen(false)}
        onPick={id => {
          setOpen(false);
          (onPick ?? desk.switchBook)(id);
        }} />}
    </>
  );
}

export function DeskBookPicker({ books: catalog, userId, bookId, onDismiss, onPick }: {
  books: ReaderDesk["books"];
  userId: string;
  bookId?: string;
  onDismiss(): void;
  onPick(id: string): void;
}) {
  const [query, setQuery] = useState("");
  const term = query.trim().toLocaleLowerCase();
  const books = term ? catalog.filter(book =>
    (book.title + " " + book.author).toLocaleLowerCase().includes(term)) : catalog;
  return (
    <ReaderPopup title={bookId ? "Switch book" : "Select a book"} onDismiss={onDismiss}>
      <label className="desk-filter">
        <Search size={16} />
        <input type="search" placeholder="Title or author" aria-label="Search shelf books" value={query}
          onChange={e => setQuery(e.target.value)}
          onKeyDown={e => {
            if (e.key === "Enter" && !e.nativeEvent.isComposing && books.length === 1 && books[0]!.id !== bookId) {
              e.preventDefault();
              onPick(books[0]!.id);
            }
          }} />
        <span role="status" aria-atomic="true">{books.length}<span className="sr-only"> matching books</span></span>
      </label>
      <div className="desk-results" key={term}>
        {books.map(book => {
          const current = book.id === bookId;
          const mine = book.readers.find(r => r.user_id === userId);
          return (
            <button key={book.id} type="button" disabled={current} aria-current={current || undefined}
              onClick={() => onPick(book.id)}>
              <BookCover id={book.id} title={book.title} cover={book.cover} decorative size="sm" />
              <span className="desk-caption">
                <strong dir="auto">{book.title}</strong>
                {book.author && <small dir="auto">{book.author}</small>}
              </span>
              {current ? <span className="desk-active"><BookOpen size={14} />Reading</span> :
                <span className="desk-next">{mine?.current_page ? `p. ${mine.current_page}` : ""}<ChevronRight size={14} /></span>}
            </button>
          );
        })}
        {!books.length && <p role="status">{term ? "No matching books" : "No books on this shelf"}</p>}
      </div>
    </ReaderPopup>
  );
}

function Level({ label, value, set, disabled }: {
  label: string; value: number; set(value: number): void; disabled?: boolean;
}) {
  const percent = Math.round(value * 100);
  return (
    <label className="desk-level">
      <input type="range" min={0} max={100} value={percent} disabled={disabled}
        aria-label={label} aria-valuetext={percent + "%"} onChange={e => set(e.currentTarget.valueAsNumber / 100)} />
      <span>{percent}%</span>
    </label>
  );
}

function Mixer({ desk, onOpenMusic }: { desk: ReaderDesk; onOpenMusic?: () => void }) {
  const { audio, music, ambience, roster, members, userId, canJoin } = desk;
  const peers = roster.filter(p => p.user_id !== userId && p.pose?.voice);
  const station = audio.loop
    ? (audio.loop instanceof File ? "Shared audio" : "Linked audio")
    : stations[audio.station];
  const lastRadioVolume = useRef(audio.volume > 0 ? audio.volume : 0.5);
  if (audio.volume > 0) lastRadioVolume.current = audio.volume;
  const radioMuted = audio.volume <= 0;
  const radioActive = Boolean(audio.loop) || audio.station !== "off";
  return (
    <div className="desk-mixer">
      {music && (
        <div className="desk-music-section">
          <div className="desk-output">
            <Music2 size={17} />
            <span className="desk-caption">
              <strong dir="auto">{music.currentTrack ? music.currentTrack.title : "Personal music"}</strong>
              <small dir="auto">
                {music.currentTrack
                  ? `${music.currentTrack.artist || "Personal track"}${audio.silent ? " · Sound muted" : music.muted ? " · Muted" : music.isPlaying ? " · Playing" : " · Paused"}`
                  : "Only you · Off"}
              </small>
            </span>
            {music.currentTrack && (
              <div className="desk-mini-controls">
                <button type="button"
                  aria-label={music.isPlaying ? "Pause personal music" : "Play personal music"}
                  aria-pressed={music.isPlaying}
                  onClick={music.togglePlay}>
                  {music.isLoading ? <LoaderCircle size={15} className="animate-spin" aria-hidden="true" />
                    : music.isPlaying ? <Pause size={15} aria-hidden="true" />
                    : <Play size={15} aria-hidden="true" />}
                </button>
                <button type="button" aria-label="Stop personal music" title="Stop and clear track"
                  onClick={music.stop}>
                  <Square size={13} aria-hidden="true" />
                </button>
                <button type="button"
                  aria-label={music.muted ? "Unmute personal music" : "Mute personal music"}
                  aria-pressed={music.muted}
                  onClick={music.toggleMute}>
                  {music.muted ? <VolumeX size={15} aria-hidden="true" /> : <Volume2 size={15} aria-hidden="true" />}
                </button>
              </div>
            )}
          </div>
          {music.currentTrack && (
            <div className="desk-music-volume">
              <Level label="Personal music volume" value={music.muted ? 0 : music.volume} set={music.setVolume} />
            </div>
          )}
          {onOpenMusic && (
            <button type="button" className="desk-browse-music" onClick={onOpenMusic}>
              {music.currentTrack ? "Change personal music" : "Browse personal music"}
            </button>
          )}
          {music.error && <p role="status">{music.error}</p>}
        </div>
      )}
      <div className="desk-output">
        <Radio size={17} />
        <span className="desk-caption"><strong>Radio</strong><small>{station}{radioActive && radioMuted ? " · Muted" : ""}</small></span>
        <Level label="Radio volume" value={audio.volume} set={audio.setVolume} />
        <button type="button" className="desk-icon-toggle"
          aria-label={radioMuted ? "Unmute radio" : "Mute radio"}
          aria-pressed={radioMuted}
          title={radioMuted ? "Unmute radio" : "Mute radio"}
          onClick={() => audio.setVolume(radioMuted ? lastRadioVolume.current : 0)}>
          {radioMuted ? <VolumeX size={16} aria-hidden="true" /> : <Volume2 size={16} aria-hidden="true" />}
        </button>
      </div>
      {ambience?.playing && (
        <div className="desk-output">
          <CloudRain size={17} />
          <span className="desk-caption"><strong>Ambience</strong><small>Rain, hearth &amp; pages · Only you</small></span>
          <button type="button" className="desk-inline-btn" onClick={ambience.toggle}>Pause</button>
        </div>
      )}
      <div className="desk-output">
        <Users size={17} />
        <span className="desk-caption"><strong>Voices</strong><small>{audio.voiceId ? `${audio.connected} connected` : "Disconnected"}</small></span>
        <Level label="Voice volume" value={audio.voices} set={audio.setVoices} />
      </div>
      {audio.voiceId && <MicrophonePicker audio={audio} />}
      <div className="desk-actions">
        <button type="button" aria-pressed={audio.silent} onClick={() => audio.setSilent(!audio.silent)}>
          {audio.silent ? <VolumeX size={16} /> : <Volume2 size={16} />}
          {audio.silent ? "Unmute sound" : "Mute sound"}
        </button>
        {audio.voiceId ? <>
          <button type="button" disabled={audio.rights?.mic===false||(audio.pending && !audio.mic)} aria-pressed={audio.mic} aria-label={audio.mic ? "Mute microphone" : "Unmute microphone"} onClick={audio.toggleMic}>
            {audio.mic ? <Mic size={16} /> : <MicOff size={16} />}
            {audio.pending && !audio.mic ? "Waiting…" : audio.mic ? "Mute mic" : "Unmute mic"}
          </button>
          <RoomCamera audio={audio} location="mixer" />
          <button type="button" onClick={audio.leave}>Leave voice</button>
        </> : <button type="button" disabled={!canJoin || audio.rights?.voice_blocked} onClick={audio.join}>Join voice</button>}
        {audio.near && !audio.loop && audio.station !== "off" && (
          <button type="button" onClick={() => void audio.tune("off")}>Turn radio off</button>
        )}
      </div>
      {audio.loop && <button type="button" className="desk-stop" onClick={() => void audio.playLoop(null)}>
        {audio.loop instanceof File ? "Stop sharing audio" : "Stop personal audio"}
      </button>}
      {audio.silent && audio.mic && <p role="status">Your microphone is still on.</p>}
      {audio.cameraError && <p role="status">{audio.cameraError}</p>}
      {audio.error && <p role="status">{audio.error}</p>}
      {!audio.voiceId && <p>Join with your mic off. Direct voice connections can share your network address.</p>}
      {audio.voiceId && peers.length > 0 && <div className="desk-people">
        <h3>In voice</h3>
        {peers.map(({ user_id: id, pose }) => {
          const profile = members[id]?.profile;
          const name = profile?.display_name || "Member";
          const muted = audio.muted.has(id);
          return (
            <div className="desk-output" key={id}>
              <Avatar name={name} avatarUrl={profile?.avatar_url} size="sm" />
              <span className="desk-caption"><strong dir="auto">{name}</strong><small>{muted ? "Muted for you" : pose?.mic ? "Mic on" : "Mic off"}</small></span>
              <Level label={`${name} volume`} value={audio.levels.get(id) ?? 1}
                set={value => audio.setLevel(id, value)} disabled={muted} />
              <button type="button" aria-pressed={muted} aria-label={`${muted ? "Unmute" : "Mute"} ${name}`}
                onClick={() => audio.toggleUser(id)}>{muted ? <VolumeX size={16} /> : <Volume2 size={16} />}</button>
            </div>
          );
        })}
      </div>}
    </div>
  );
}

function ReaderMusicDialog({ music, onDismiss }: {
  music: NonNullable<ReaderDesk["music"]>;
  onDismiss(): void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current!;
    const previous = document.activeElement;
    dialog.showModal();
    return () => {
      dialog.close();
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
    };
  }, []);
  return createPortal(
    <dialog ref={ref} className="desk-popup desk-music-popup" aria-label="Personal music" aria-modal="true"
      onCancel={onDismiss}
      onPointerDown={e => { if (e.target === e.currentTarget) onDismiss(); }}
      onKeyDown={e => {
        e.stopPropagation();
        if (e.key === "Escape") { e.preventDefault(); onDismiss(); }
      }}>
      <MusicPanel music={music} onClose={onDismiss} />
    </dialog>,
    document.body,
  );
}

export function ReaderAudio() {
  const desk = useContext(ReaderDeskContext);
  const [panel, setPanel] = useState<"closed" | "mixer" | "music">("closed");
  if (!desk) return null;
  const { audio, music, ambience } = desk;
  const musicPlaying = Boolean(music?.isPlaying && !music.muted && !audio.silent);
  const anyPlaying = musicPlaying || Boolean(ambience?.playing && !audio.silent);
  return (
    <div className="desk-audio">
      {music?.currentTrack && (
        <button type="button"
          className="desk-music-quick"
          data-playing={music.isPlaying && !music.muted && !audio.silent}
          aria-label={music.isPlaying ? "Pause personal music" : "Play personal music"}
          aria-pressed={music.isPlaying}
          title={`${music.isPlaying ? "Pause" : "Play"} ${music.currentTrack.title}`}
          onClick={music.togglePlay}>
          {music.isLoading ? <LoaderCircle size={15} className="animate-spin" aria-hidden="true" />
            : music.isPlaying ? <Pause size={15} aria-hidden="true" />
            : <Play size={15} aria-hidden="true" />}
        </button>
      )}
      <button type="button"
        className="desk-audio-trigger"
        title={anyPlaying ? "Room & music audio (playing)" : "Room audio"}
        aria-label={anyPlaying ? "Room audio, audio playing" : "Room audio"}
        aria-haspopup="dialog"
        onClick={() => { audio.unlock(); setPanel("mixer"); }}>
        {audio.silent ? <VolumeX size={17} /> : <Headphones size={17} />}
        {anyPlaying && <span className="desk-audio-dot" aria-hidden="true" />}
      </button>
      {audio.voiceId && audio.rights?.mic!==false && <button type="button" data-live={audio.mic} disabled={audio.pending && !audio.mic}
        aria-label={audio.mic ? "Mute microphone" : "Unmute microphone"}
        title={audio.mic ? "Mute microphone" : "Unmute microphone"} onClick={audio.toggleMic}>
        {audio.mic ? <Mic size={16} /> : <MicOff size={16} />}
      </button>}
      {(audio.camera || audio.cameraPending) && <RoomCamera audio={audio} location="reader" />}
      {panel === "mixer" && (
        <ReaderPopup title="Room audio" onDismiss={() => setPanel("closed")}>
          <Mixer desk={desk} onOpenMusic={music ? () => setPanel("music") : undefined} />
        </ReaderPopup>
      )}
      {panel === "music" && music && (
        <ReaderMusicDialog music={music} onDismiss={() => setPanel("mixer")} />
      )}
    </div>
  );
}
