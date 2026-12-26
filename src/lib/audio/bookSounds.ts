/**
 * Optional procedural Web Audio bookshelf sounds.
 * Adapted from MIT-licensed `beui-bookshelf` (https://beui.dev/components/motion/bookshelf).
 *
 * Defaults to OFF, stays silent whenever `prefers-reduced-motion: reduce` is active,
 * and handles browser autoplay suspension or missing Web Audio APIs without throwing.
 */

type AudioContextCtor = typeof AudioContext;

const MASTER_GAIN = 0.2;
// Rate limit spine taps so quick sweeps stay textured instead of buzzing.
const MIN_TAP_GAP = 0.045; // seconds
// Timing offsets matching book pull/push animations.
const LAND_AT = 0.2;
const SEAT_AT = 0.22;

type Output = {
  master: GainNode;
  white: AudioBuffer;
  friction: AudioBuffer;
};

let sharedContext: AudioContext | null = null;
let sharedMaster: GainNode | null = null;
let activeUsers = 0;

const noiseBuffers = new WeakMap<AudioContext, Omit<Output, "master">>();
const playerGains = new WeakMap<AudioContext, GainNode>();

export function prefersReducedMotion(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return false;
  }
  try {
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  } catch {
    return false;
  }
}

function retainSharedContext(): () => void {
  activeUsers += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    activeUsers = Math.max(0, activeUsers - 1);
    if (activeUsers === 0 && sharedContext) {
      const ctx = sharedContext;
      sharedContext = null;
      sharedMaster = null;
      try {
        void ctx.close?.()?.catch?.(() => undefined);
      } catch {
        // Ignore close errors during teardown.
      }
    }
  };
}

function getSharedAudioContext(): AudioContext | null {
  if (typeof window === "undefined") return null;

  if (!sharedContext) {
    const Ctor =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext?: AudioContextCtor }).webkitAudioContext;
    if (!Ctor) return null;
    try {
      sharedContext = new Ctor();
    } catch {
      return null;
    }
  }

  if (sharedContext.state === "suspended") {
    try {
      void sharedContext.resume?.()?.catch?.(() => undefined);
    } catch {
      // Ignore autoplay rejection; next user gesture can retry.
    }
  }

  return sharedContext;
}

function getMasterGain(ctx: AudioContext): GainNode {
  if (!sharedMaster || sharedMaster.context !== ctx) {
    sharedMaster = ctx.createGain();
    sharedMaster.gain.value = 1;
    sharedMaster.connect(ctx.destination);
  }
  let gain = playerGains.get(ctx);
  if (!gain) {
    gain = ctx.createGain();
    gain.gain.value = MASTER_GAIN;
    gain.connect(sharedMaster);
    playerGains.set(ctx, gain);
  }
  return gain;
}

function createWhiteNoise(ctx: AudioContext, seconds: number): AudioBuffer {
  const length = Math.ceil(ctx.sampleRate * seconds);
  const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < length; i += 1) {
    data[i] = Math.random() * 2 - 1;
  }
  return buffer;
}

/**
 * Stick-slip grained noise resembling cloth sliding across wood when filtered.
 */
function createFrictionNoise(ctx: AudioContext, seconds: number): AudioBuffer {
  const length = Math.ceil(ctx.sampleRate * seconds);
  const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
  const data = buffer.getChannelData(0);
  const grain = Math.max(1, Math.round(ctx.sampleRate * 0.003));
  let target = 0.6;
  let amp = 0.6;
  for (let i = 0; i < length; i += 1) {
    if (i % grain === 0) {
      target = Math.random() < 0.06 ? 1.5 : 0.3 + Math.random() * 0.7;
    }
    amp += (target - amp) * 0.02;
    data[i] = (Math.random() * 2 - 1) * amp;
  }
  return buffer;
}

function ensureOutput(): { ctx: AudioContext } & Output | null {
  const ctx = getSharedAudioContext();
  if (!ctx) return null;
  try {
    let noise = noiseBuffers.get(ctx);
    if (!noise) {
      noise = {
        white: createWhiteNoise(ctx, 0.5),
        friction: createFrictionNoise(ctx, 0.6),
      };
      noiseBuffers.set(ctx, noise);
    }
    return {
      ctx,
      master: getMasterGain(ctx),
      ...noise,
    };
  } catch {
    return null;
  }
}

function burst(
  ctx: AudioContext,
  out: Output,
  buffer: AudioBuffer,
  at: number,
  {
    type,
    frequency,
    to,
    q = 0.8,
    attack,
    decay,
    gain,
  }: {
    type: BiquadFilterType;
    frequency: number;
    to?: number;
    q?: number;
    attack: number;
    decay: number;
    gain: number;
  },
) {
  const peakAt = at + attack;
  const end = peakAt + decay * 1.6;
  const source = ctx.createBufferSource();
  source.buffer = buffer;
  const filter = ctx.createBiquadFilter();
  filter.type = type;
  filter.Q.value = q;
  filter.frequency.setValueAtTime(frequency, at);
  if (to !== undefined) filter.frequency.exponentialRampToValueAtTime(to, peakAt + decay);
  const env = ctx.createGain();
  env.gain.setValueAtTime(0, at);
  env.gain.linearRampToValueAtTime(gain, peakAt);
  env.gain.setTargetAtTime(0, peakAt, decay / 3);
  source.connect(filter).connect(env).connect(out.master);
  const offset = Math.random() * Math.max(0, buffer.duration - (end - at) - 0.01);
  source.start(at, offset);
  source.stop(end + 0.02);
  source.onended = () => env.disconnect();
}

function body(
  ctx: AudioContext,
  out: Output,
  at: number,
  { frequency, decay, gain }: { frequency: number; decay: number; gain: number },
) {
  const osc = ctx.createOscillator();
  const env = ctx.createGain();
  osc.type = "sine";
  osc.frequency.setValueAtTime(frequency, at);
  osc.frequency.exponentialRampToValueAtTime(frequency * 0.88, at + decay);
  env.gain.setValueAtTime(0.0001, at);
  env.gain.exponentialRampToValueAtTime(gain, at + 0.003);
  env.gain.exponentialRampToValueAtTime(0.0001, at + decay);
  osc.connect(env).connect(out.master);
  osc.start(at);
  osc.stop(at + decay + 0.02);
  osc.onended = () => env.disconnect();
}

export interface BookSoundsOptions {
  /** Opt-in flag. Defaults to false (silent). */
  enabled?: boolean;
}

export interface BookSounds {
  /** Unlock audio context from a user gesture when enabled and motion is allowed. */
  prepare: () => void;
  /** Book sliding off the shelf and opening toward the viewer. */
  pull: () => void;
  /** Book sliding back onto the shelf and seating. */
  push: () => void;
  /** Subtle spine hover/tap sound. */
  tap: () => void;
  footstep: (soft: boolean) => void;
  /** Enable or disable procedural sounds at runtime. */
  setEnabled: (enabled: boolean) => void;
  /** Returns whether sounds are currently opted in. */
  isEnabled: () => boolean;
  /** Release retained AudioContext reference. */
  dispose: () => void;
}

/**
 * Creates a lazily initialized bookshelf sound controller.
 * Silent by default and always silent when `prefers-reduced-motion: reduce` matches.
 */
export function createBookSounds(options: BookSoundsOptions = {}): BookSounds {
  const release = retainSharedContext();
  let enabled = options.enabled ?? false;
  let disposed = false;
  let lastTap = Number.NEGATIVE_INFINITY;

  const live = () => {
    if (disposed || !enabled || prefersReducedMotion()) return null;
    return ensureOutput();
  };

  return {
    prepare() {
      live();
    },
    footstep(soft) {
      const out = live();
      // Never enqueue steps on a frozen audio clock. Otherwise an autoplay
      // unlock can play the entire walk after the player has already stopped.
      if (!out || out.ctx.state !== "running" || document.hidden) return;
      try {
        const { ctx } = out;
        const at = ctx.currentTime;
        const pitch = .94 + Math.random() * .12;
        body(ctx, out, at, { frequency: 104 * pitch, decay: .115, gain: soft ? .13 : .23 });
        burst(ctx, out, out.white, at, { type: "lowpass", frequency: (soft ? 520 : 1480) * pitch,
          to: 195, attack: .004, decay: .079, gain: .57 });
        burst(ctx, out, out.friction, at + .055, { type: "bandpass", frequency: soft ? 540 : 900,
          to: 310, attack: .016, decay: .09, gain: .17 });
      } catch { /* Movement must work without an audio device. */ }
    },
    pull() {
      const out = live();
      if (!out) return;
      try {
        const { ctx } = out;
        const now = ctx.currentTime;
        burst(ctx, out, out.white, now, {
          type: "highpass",
          frequency: 3200,
          attack: 0.001,
          decay: 0.012,
          gain: 0.3,
        });
        burst(ctx, out, out.friction, now + 0.008, {
          type: "bandpass",
          frequency: 850,
          to: 2000,
          q: 0.7,
          attack: 0.05,
          decay: 0.17,
          gain: 0.75,
        });
        burst(ctx, out, out.white, now + LAND_AT, {
          type: "lowpass",
          frequency: 1100,
          q: 0.5,
          attack: 0.002,
          decay: 0.06,
          gain: 0.45,
        });
        body(ctx, out, now + LAND_AT, { frequency: 190, decay: 0.07, gain: 0.22 });
      } catch {
        // Never disrupt UI interactions on Web Audio errors.
      }
    },
    push() {
      const out = live();
      if (!out) return;
      try {
        const { ctx } = out;
        const now = ctx.currentTime;
        burst(ctx, out, out.friction, now, {
          type: "bandpass",
          frequency: 1800,
          to: 750,
          q: 0.7,
          attack: 0.04,
          decay: 0.17,
          gain: 0.65,
        });
        burst(ctx, out, out.white, now + SEAT_AT, {
          type: "highpass",
          frequency: 2200,
          attack: 0.001,
          decay: 0.01,
          gain: 0.35,
        });
        burst(ctx, out, out.white, now + SEAT_AT, {
          type: "lowpass",
          frequency: 600,
          q: 0.6,
          attack: 0.002,
          decay: 0.08,
          gain: 0.75,
        });
        body(ctx, out, now + SEAT_AT, { frequency: 115, decay: 0.09, gain: 0.4 });
      } catch {
        // Never disrupt UI interactions on Web Audio errors.
      }
    },
    tap() {
      const out = live();
      if (!out) return;
      try {
        const { ctx } = out;
        const now = ctx.currentTime;
        if (now - lastTap < MIN_TAP_GAP) return;
        lastTap = now;
        burst(ctx, out, out.friction, now, {
          type: "bandpass",
          frequency: 2600 + Math.random() * 900,
          to: 1800,
          attack: 0.004,
          decay: 0.04,
          gain: 0.3,
        });
      } catch {
        // Never disrupt UI interactions on Web Audio errors.
      }
    },
    setEnabled(next: boolean) {
      enabled = next;
    },
    isEnabled() {
      return enabled;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      release();
    },
  };
}
