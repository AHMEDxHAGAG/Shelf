import { Check, Headphones, Mic, MicOff, Power, Radio, Volume2, VolumeX, X } from "lucide-react";
import { stations, type useRoomAudio } from "./roomAudio";
type Audio = ReturnType<typeof useRoomAudio>;

export function VoiceButtons({ audio }: { audio: Audio }) {
  return (
    <>
      {audio.voiceId && (
        <button
          type="button"
          disabled={audio.pending}
          onClick={audio.toggleMic}
          aria-label={audio.mic ? "Mute microphone" : "Unmute microphone"}
          title={audio.mic ? "Mute microphone" : "Unmute microphone"}
          className={"library-icon " + (audio.mic ? "bg-accent text-on-accent" : "")}
        >
          {audio.mic ? <Mic size={16} /> : <MicOff size={16} />}
        </button>
      )}
      <button
        type="button"
        className="library-icon"
        onClick={() => audio.setSilent(!audio.silent)}
        aria-label={audio.silent ? "Unmute library" : "Mute library"}
        title={audio.silent ? "Unmute library" : "Mute library"}
      >
        {audio.silent ? <VolumeX size={16} /> : <Volume2 size={16} />}
      </button>
    </>
  );
}

export function RoomSoundPanel({ audio, live }: { audio: Audio; live: boolean }) {
  return (
    <section className="room-sound" aria-label="Library audio">
      <div className="flex items-center justify-between gap-1">
        <h3 className="flex items-center gap-2 text-sm font-semibold">
          <Headphones size={16} /> Proximity voice
        </h3>
        <div className="flex items-center gap-1">
          <VoiceButtons audio={audio} />
          <button
            className="rounded-lg bg-accent/15 px-3 py-2 text-xs font-semibold text-accent"
            disabled={!live}
            onClick={audio.voiceId ? audio.leave : audio.join}
          >
            {audio.voiceId ? "Leave" : "Join voice"}
          </button>
        </div>
      </div>
      <p className="mt-1 text-xs leading-relaxed text-muted">
        {audio.voiceId
          ? audio.pending
            ? "Waiting for microphone permission…"
            : (audio.mic ? "Mic live" : "Mic muted") +
              " · " +
              audio.connected +
              " connected nearby. Opening a PDF or leaving the tab disconnects voice."
          : "Join muted. Nearby members hear you when you unmute. Direct connections can share your network address."}
      </p>
      {audio.silent && (
        <p className="mt-1 text-xs text-accent">
          Voices and radio muted for you.{audio.mic && " Your mic is still live."}
        </p>
      )}
      <div className="mt-3 flex items-center gap-2 border-t border-line pt-2 text-xs">
        <Radio size={15} />
        <span className="flex-1">
          {stations[audio.station] === "Off" ? "Globe radio · off" : stations[audio.station]}
        </span>
        <input
          className="w-20 accent-emerald-400"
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
      </div>
      {audio.error && (
        <p role="status" className="mt-2 text-xs text-ink">
          {audio.error}
        </p>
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
