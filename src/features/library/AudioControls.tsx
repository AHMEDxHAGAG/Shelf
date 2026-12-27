import {
  Check,
  Headphones,
  LoaderCircle,
  Mic,
  MicOff,
  Power,
  Radio,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import { stations, type useRoomAudio } from "./roomAudio";
type Audio = ReturnType<typeof useRoomAudio>;

export function RoomMic({
  audio,
  canJoin,
  compact = false,
  showError = true,
}: {
  audio: Audio;
  canJoin: boolean;
  compact?: boolean;
  showError?: boolean;
}) {
  const label = audio.pending
    ? "Waiting for microphone permission"
    : audio.voiceId
      ? audio.mic
        ? "Mute microphone"
        : "Unmute microphone"
      : "Join voice";
  return (
    <div className="room-mic">
      <button
        type="button"
        className="library-pill-btn room-mic-button"
        disabled={audio.pending || (!audio.voiceId && !canJoin)}
        onClick={audio.voiceId ? audio.toggleMic : audio.join}
        aria-label={label}
        data-mic-live={audio.mic}
        title={audio.voiceId ? label : "Join voice (speakers on, mic off)"}
      >
        {audio.pending ? (
          <LoaderCircle size={17} className="animate-spin" aria-hidden="true" />
        ) : audio.mic ? (
          <Mic size={17} aria-hidden="true" />
        ) : audio.voiceId ? (
          <MicOff size={17} aria-hidden="true" />
        ) : (
          <>
            <Headphones size={17} aria-hidden="true" />
            {!compact && <span className="room-join-label">Join voice</span>}
          </>
        )}
      </button>
      {audio.voiceId && !compact && (
        <button
          type="button"
          className="library-icon"
          onClick={() => audio.setSilent(!audio.silent)}
          aria-pressed={audio.silent}
          aria-label={audio.silent ? "Unmute speakers" : "Mute speakers"}
          title={audio.silent ? "Unmute speakers" : "Mute speakers"}
        >
          {audio.silent ? <VolumeX size={16} aria-hidden="true" /> : <Volume2 size={16} aria-hidden="true" />}
        </button>
      )}
      {audio.error && showError && (
        <p role="status" className="room-mic-error">
          {audio.error}
        </p>
      )}
    </div>
  );
}

export function RoomSoundPanel({ audio }: { audio: Audio }) {
  const muteLabel = audio.silent ? "Unmute library" : "Mute library";
  return (
    <section className="room-sound" aria-label="Library audio">
      <div className="room-sound-heading">
        <h3 className="flex min-w-0 items-center gap-2 text-sm font-semibold">
          <Headphones size={16} className="shrink-0" aria-hidden="true" /> Proximity voice
        </h3>
        {audio.voiceId && (
          <button type="button" className="room-voice-join" onClick={audio.leave}>
            Leave voice
          </button>
        )}
      </div>
      <p role="status" className="mt-1 text-xs leading-relaxed text-muted">
        {audio.voiceId
          ? `${audio.connected} connected · Speakers ${audio.silent ? "muted" : "on"} · ${audio.mic ? "Mic on, even in other tabs" : "Mic muted"}. Direct connections can share your network address.`
          : "Nearby voices are louder. Speakers start on by default. Your mic starts muted. Direct connections can share your network address."}
      </p>
      {audio.error && (
        <p role="status" className="mt-2 text-xs text-ink">
          {audio.error}
        </p>
      )}
      <div className="room-sound-playback">
        <div className="flex min-w-0 items-center gap-2">
          <Radio size={15} className="shrink-0 text-muted" aria-hidden="true" />
          <span>{typeof audio.loop === "string" ? "Personal loop" : audio.station === "off" ? "Radio off" : stations[audio.station]}</span>
        </div>
        <input
          className="room-radio-volume"
          aria-label="Radio volume"
          type="range"
          min="0"
          max="1"
          step=".01"
          value={audio.volume}
          onChange={(e) => {
            audio.unlock();
            audio.setVolume(e.target.valueAsNumber);
          }}
        />
        <button
          type="button"
          className="library-icon"
          onClick={() => audio.setSilent(!audio.silent)}
          aria-label={muteLabel}
          title={muteLabel}
        >
          {audio.silent ? <VolumeX size={16} /> : <Volume2 size={16} />}
        </button>
      </div>
      {audio.loop instanceof File && (
        <button className="text-xs text-accent" onClick={() => audio.playLoop(null)}>Stop sharing audio</button>
      )}
      {audio.silent && (
        <p className="text-xs text-accent">Playback muted.{audio.mic && " Your mic is on."}</p>
      )}
    </section>
  );
}

export function RadioDial({ audio }: { audio: Audio }) {
  return (
    <section className="room-dial library-plaque" aria-label="Globe radio">
      <div className="flex items-center gap-2">
        <Radio size={18} className="text-accent" />
        <h2 className="flex-1 font-serif text-lg font-semibold">Globe radio</h2>
        <button className="library-icon" aria-label="Close radio" onClick={() => audio.setDial(false)}>
          <X size={16} />
        </button>
      </div>
      <p className="mb-3 text-xs text-muted">Changes the station for everyone in this room.</p>
      {(["quiet", "lofi", "off"] as const).map((key, i) => (
        <button
          key={key}
          type="button"
          aria-pressed={key === audio.station}
          onClick={() => audio.tune(key)}
          className="flex w-full items-center gap-3 rounded-lg px-2 py-2.5 text-left text-sm hover:bg-white/5 aria-pressed:bg-accent/15 aria-pressed:text-accent"
        >
          {key === "off" ? (
            <Power size={14} />
          ) : (
            <span className="font-mono text-xs text-muted">0{i + 1}</span>
          )}
          <span className="flex-1">{stations[key]}</span>
          {audio.station === key && <Check size={14} />}
        </button>
      ))}
      <div className="mt-3 border-t border-line pt-3">
        <div className="mb-1 flex items-center justify-between text-sm font-medium">
          {audio.loop instanceof File ? "Sharing with everyone" : audio.station === "local" ? "Live room audio" : "Play audio"}
          {audio.loop && <button className="text-accent" onClick={() => audio.playLoop(null)}>Stop loop</button>}
        </div>
        <p className="mb-2 text-xs text-muted">Files play for everyone in this space. Links play only for you.</p>
        {audio.loop ? <p className="truncate text-sm text-accent">{typeof audio.loop === "string" ? "Looping linked audio" : audio.loop.name}</p> :
          <form className="flex flex-wrap gap-2" onSubmit={e => {
            e.preventDefault();
            audio.playLoop(String(new FormData(e.currentTarget).get("track")).trim());
          }}>
            <input className="min-w-0 flex-1 rounded-lg border border-line bg-canvas px-2 text-sm" type="url" name="track" aria-label="Audio link" placeholder="Direct MP3 link" required />
            <button className="rounded-lg bg-accent px-3 py-2 text-sm text-canvas">Loop</button>
            <label className="w-full cursor-pointer rounded text-xs text-accent focus-within:ring">Share audio file with everyone
              <input type="file" accept="audio/*" className="sr-only" onChange={e => {
                const file = e.target.files?.[0];
                e.target.value = "";
                if (file) void audio.playLoop(file);
              }} />
            </label>
          </form>}
      </div>
      <label className="mt-3 flex items-center gap-3 border-t border-line pt-3 text-xs">
        Your volume
        <input
          className="min-w-0 flex-1 accent-emerald-400"
          type="range"
          min="0"
          max="1"
          step=".01"
          value={audio.volume}
          onChange={(e) => {
            audio.unlock();
            audio.setVolume(e.target.valueAsNumber);
          }}
        />
      </label>
      {audio.silent && (
        <button className="mt-2 text-xs text-accent" onClick={() => audio.setSilent(false)}>
          Unmute library
        </button>
      )}
      {audio.error && (
        <p role="status" className="mt-2 text-xs">
          {audio.error}
        </p>
      )}
    </section>
  );
}
