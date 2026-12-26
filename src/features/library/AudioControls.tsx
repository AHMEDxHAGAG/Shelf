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
  openPeople,
  peopleOpen,
}: {
  audio: Audio;
  openPeople: () => void;
  peopleOpen: boolean;
}) {
  const label = audio.pending
    ? "Waiting for microphone permission"
    : audio.voiceId
      ? audio.mic
        ? "Mute microphone"
        : "Unmute microphone"
      : "Voice settings";
  return (
    <div className="room-mic">
      <button
        type="button"
        className="library-pill-btn room-mic-button"
        disabled={audio.pending}
        onClick={audio.voiceId ? audio.toggleMic : openPeople}
        aria-label={label}
        aria-expanded={audio.voiceId ? undefined : peopleOpen}
        data-mic-live={audio.mic}
        title={label}
      >
        {audio.pending ? (
          <LoaderCircle size={17} className="animate-spin" aria-hidden="true" />
        ) : audio.mic ? (
          <Mic size={17} aria-hidden="true" />
        ) : (
          <MicOff size={17} aria-hidden="true" />
        )}
      </button>
      {audio.voiceId && audio.error && !peopleOpen && (
        <p role="status" className="room-mic-error">
          {audio.error}
        </p>
      )}
    </div>
  );
}

export function RoomSoundPanel({ audio, live }: { audio: Audio; live: boolean }) {
  const muteLabel = audio.silent ? "Unmute library" : "Mute library";
  return (
    <section className="room-sound" aria-label="Library audio">
      <div className="room-sound-heading">
        <h3 className="flex min-w-0 items-center gap-2 text-sm font-semibold">
          <Headphones size={16} className="shrink-0" aria-hidden="true" /> Proximity voice
        </h3>
        <button
          type="button"
          className="room-voice-join"
          disabled={!live && !audio.voiceId}
          onClick={audio.voiceId ? audio.leave : audio.join}
        >
          {audio.voiceId ? "Leave voice" : "Join voice"}
        </button>
      </div>
      <p role="status" className="mt-1 text-xs leading-relaxed text-muted">
        {audio.voiceId
          ? `${audio.connected} connected nearby · ${audio.mic ? "Mic on" : "Mic muted"}. Use the mic in the top bar.`
          : "Join muted. Direct voice connections can share your network address."}
      </p>
      {audio.error && (
        <p role="status" className="mt-2 text-xs text-ink">
          {audio.error}
        </p>
      )}
      <div className="room-sound-playback">
        <div className="flex min-w-0 items-center gap-2">
          <Radio size={15} className="shrink-0 text-muted" aria-hidden="true" />
          <span>{audio.station === "off" ? "Radio off" : stations[audio.station]}</span>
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
