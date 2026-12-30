import { useEffect, useRef, useState } from "react";
import { moods, type Mood } from "./roomMood";

const labels = ["Rain on glass", "Hearth", "Turning pages"];
export function localGain(level: number, silent: boolean, voice: boolean) {
  return silent ? 0 : (level / 100) * (voice ? 0.23 : 1);
}
function mixer() {
  const context = new AudioContext();
  const gains = labels.map((_, layer) => {
    const gain = context.createGain();
    gain.gain.value = 0;
    gain.connect(context.destination);
    const source = context.createBufferSource();
    const rate = 22050;
    const buffer = context.createBuffer(1, rate * (11 + layer), rate);
    const samples = buffer.getChannelData(0);
    let low = 0,
      crackle = 0;
    for (let i = 0; i < samples.length; i++) {
      const noise = Math.random() * 2 - 1;
      low = 0.984 * low + 0.016 * noise;
      if (Math.random() < 0.0004) crackle = Math.random();
      crackle *= 0.989;
      const sec = i / rate;
      const turn =
        Math.max(0, 1 - Math.abs(sec - 3) * 3) +
        0.58 * Math.max(0, 1 - Math.abs(sec - 9) * 5);
      const fade = Math.min(1, i / 500, (samples.length - i - 1) / 500);
      samples[i] =
        fade *
        (layer === 0
          ? (low + 0.12 * noise) * 0.45
          : layer === 1
            ? low * 0.65 + noise * crackle * 0.45
            : turn * (noise * 0.08 + low * 0.6));
    }
    source.buffer = buffer;
    source.loop = true;
    source.connect(gain);
    source.start();
    return gain;
  });
  return { context, gains };
}
export function useAtmosphere(user: string, silent: boolean, voice: boolean, enabled = true) {
  const key = "shelf.atmosphere." + user;
  function readPrefs() {
    let mood: Mood = moods[0],
      levels = [30, 18, 15];
    if (!enabled) return { mood, levels };
    try {
      const saved = JSON.parse(localStorage.getItem(key) ?? "{}");
      if (moods.includes(saved.mood)) mood = saved.mood;
      if (
        Array.isArray(saved.levels) &&
        saved.levels.length === 3 &&
        saved.levels.every(
          (n: number) => Number.isFinite(n) && n >= 0 && n <= 100,
        )
      )
        levels = saved.levels;
    } catch {
      /* defaults */
    }
    return { mood, levels };
  }
  const [account, change] = useState(key);
  const [prefs, set] = useState(readPrefs);
  const sound = useRef<ReturnType<typeof mixer> | null>(null);
  const [on, play] = useState(false);
  const [error, fail] = useState(false);
  if (account !== key) {
    change(key);
    set(readPrefs());
    play(false);
    fail(false);
  }
  useEffect(
    () => () => {
      void sound.current?.context.close();
      sound.current = null;
    },
    [key],
  );
  useEffect(() => {
    if (!enabled) return;
    try {
      localStorage.setItem(key, JSON.stringify(prefs));
    } catch {
      /* browser storage optional */
    }
    const m = sound.current;
    m?.gains.forEach((g, i) =>
      g.gain.setTargetAtTime(
        localGain(prefs.levels[i]!, silent || !on, voice),
        m.context.currentTime,
        0.05,
      ),
    );
  }, [key, prefs, silent, on, voice, enabled]);
  async function toggle() {
    try {
      if (on) {
        play(false);
        await sound.current?.context.suspend();
        return;
      }
      sound.current ??= mixer();
      await sound.current.context.resume();
      play(true);
      fail(false);
    } catch {
      fail(true);
    }
  }
  const controls = (
    <details className="px-2 py-1 text-sm">
      <summary>Atmosphere · {prefs.mood}</summary>
      <fieldset className="grid grid-cols-2 gap-1 py-2">
        <legend className="text-xs text-muted">Room lighting · only you</legend>
        {moods.map((mood) => (
          <button
            key={mood}
            type="button"
            className="min-h-11 rounded-lg px-2 text-xs aria-pressed:bg-accent/15 aria-pressed:text-accent"
            aria-pressed={prefs.mood === mood}
            onClick={() => set({ ...prefs, mood })}
          >
            {mood}
          </button>
        ))}
      </fieldset>
      <button
        type="button"
        onClick={toggle}
        aria-pressed={on}
        className="min-h-10 text-accent"
      >
        {on ? "Pause ambience" : "Play ambience"}
      </button>
      {labels.map((label, i) => (
        <label
          key={label}
          className="grid grid-cols-[7rem_1fr_2rem] items-center gap-2 py-2 text-xs"
        >
          {label}
          <input
            type="range"
            className="min-w-0 w-full accent-emerald-600"
            value={prefs.levels[i]}
            onChange={(e) =>
              set({
                ...prefs,
                levels: prefs.levels.map((n, j) =>
                  i === j ? Number(e.target.value) : n,
                ),
              })
            }
          />
          {prefs.levels[i]}%
        </label>
      ))}
      <p role="status" className="text-xs text-muted">
        {error
          ? "Audio unavailable"
          : silent
            ? "Library muted"
            : voice
              ? "Quieter during voice chat"
              : "Only you can hear these sounds."}
      </p>
    </details>
  );
  return { mood: prefs.mood, controls, playing: on, toggle };
}
