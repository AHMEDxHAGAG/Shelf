import { microphoneInputs, openMicrophone } from "./microphone";
import { useCallback, useEffect, useRef, useState } from "react";
import { floorY, type RoomPose } from "./navigation";
import { isVoiceMuted } from "@/features/members/presets";
import type { PresenceEntry, RoomPresenceValue, RoomRadio, VoiceLink } from "./useRoomPresence";

export const radioPoint = { x: 8.55, z: 7.81, zone: "lounge", yaw: 0 } satisfies RoomPose;
export const stations = { quiet: "Stillwater · felt piano", lofi: "After Hours · lo-fi", local: "Live · room audio", off: "Off" };
export function distance(a: RoomPose, b: RoomPose) {
  return Math.hypot(a.x - b.x, a.z - b.z, 1.7 * (floorY(a) - floorY(b)));
}

export function attenuation(d: number) {
  if (!Number.isFinite(d)) return 0;
  return Math.min(1, 2 / Math.max(2, d)) * Math.max(0, Math.min(1, (14 - d) / 6));
}

class Source {
  gain: GainNode;
  filter: BiquadFilterNode;
  private lastVolume = -1;
  private lastCutoff = -1;
  constructor(
    private ctx: AudioContext,
    private node: AudioNode,
  ) {
    this.gain = ctx.createGain();
    this.gain.gain.value = 0;
    this.filter = ctx.createBiquadFilter();
    node.connect(this.filter).connect(this.gain).connect(ctx.destination);
  }
  mix(d: number, level: number, clear = false) {
    const factor = attenuation(d);
    const volume = factor * level;
    // Keep spatial voice gain at the seat. Stop sweeping the low-pass filter
    // with remote footsteps while reading, even when the gain stays constant.
    const cutoff = clear ? this.ctx.sampleRate / 2 : 1600 + 15000 * factor;
    const now = this.ctx.currentTime;
    if (volume !== this.lastVolume) {
      this.lastVolume = volume;
      this.gain.gain.setTargetAtTime(volume, now, volume === 0 ? 0.004 : 0.055);
    }
    if (cutoff !== this.lastCutoff) {
      this.lastCutoff = cutoff;
      this.filter.frequency.setTargetAtTime(cutoff, now, 0.07);
    }
  }
  dispose() {
    this.node.disconnect();
    this.filter.disconnect();
    this.gain.disconnect();
  }
}

type Peer = {
  pc: RTCPeerConnection;
  sender?: RTCRtpSender;
  musicSender?: RTCRtpSender;
  cameraSender?: RTCRtpSender;
  remoteCamera?: MediaStreamTrack;
  senderChain?: Promise<void>;
  music?: Source;
  musicSink?: HTMLAudioElement;
  target: string;
  id: string;
  caller: boolean;
  started: number;
  everConnected?: boolean;
  disconnectedSince?: number;
  cancelGather?: () => void;
  source?: Source;
  sink?: HTMLAudioElement;
  answered?: boolean;
};

type MixState = {
  pose: RoomPose | null;
  roster: PresenceEntry[];
  muted: Set<string>;
  silent: boolean;
  listen: boolean;
  host: string | undefined;
  volume: number;
  voices: number;
  levels: ReadonlyMap<string, number>;
  reading: boolean;
};

type OutboxEntry = { link: VoiceLink; attempts: number; nextAt: number };

const INITIAL_CONNECT_TIMEOUT_MS = 25_000;
const DISCONNECTED_TIMEOUT_MS = 12_000;
const MAX_RETRY_BACKOFF_MS = 30_000;
const MAX_FLUSH_ATTEMPTS = 5;

function isNotAllowedError(err: unknown): boolean {
  return typeof err === "object" && err !== null && "name" in err && (err as { name?: unknown }).name === "NotAllowedError";
}

function isContextRunning(context: AudioContext): boolean {
  // Older/minimal test doubles omit AudioContext.state.
  return context.state === undefined || context.state === "running";
}

async function gather(pc: RTCPeerConnection, onCancel?: (cancel: () => void) => void) {
  await pc.setLocalDescription();
  if (pc.iceGatheringState === "complete" || pc.signalingState === "closed") return;
  await new Promise<void>((resolve) => {
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      pc.removeEventListener("icegatheringstatechange", check);
      onCancel?.(() => {});
      resolve();
    };
    const check = () => {
      if (pc.iceGatheringState === "complete" || pc.signalingState === "closed") done();
    };
    const timer = window.setTimeout(done, 4000);
    onCancel?.(done);
    pc.addEventListener("icegatheringstatechange", check);
  });
}

// Separate voice and file tracks per pair. Signalling uses the authenticated
// presence lease. Audio remains on the peer connections.
class VoiceRoom {
  peers = new Map<string, Peer>();
  id = crypto.randomUUID();
  track?: MediaStreamTrack;
  music?: MediaStreamTrack;
  camera?: MediaStreamTrack;
  closed = false;
  standingDown = false;
  private outbox = new Map<string, OutboxEntry>();
  private retryAfter = new Map<string, number>();
  private retryAttempts = new Map<string, number>();
  private failedOffers = new Map<string, string>();
  private sinkBlocked = false;
  private singleFlush = false;
  private timer?: number;
  private retryTimer?: number;
  private lastMix?: MixState;
  private lastSync?: { host: string | undefined; roster: PresenceEntry[]; listen: boolean; hasPose: boolean };
  constructor(
    private ctx: AudioContext,
    private self: string,
    private publish: NonNullable<RoomPresenceValue["command"]>,
    private report: (message: string) => void,
    private count: (n: number) => void,
    private onAutoplayBlocked: () => void,
    private onCameras: (tracks: ReadonlyMap<string, MediaStreamTrack>) => void,
  ) {}

  private notify() {
    this.count([...this.peers.values()].filter((p) => p.pc.connectionState === "connected").length);
  }

  private clearTransportErrorIfIdle() {
    if (this.retryAfter.size === 0 && !this.outbox.size && !this.standingDown) {
      this.report("");
    }
  }

  // A negotiated video receiver exists even with the camera off. Only
  // expose it while this exact endpoint advertises an active camera.
  private visibleCameras: ReadonlyMap<string, MediaStreamTrack> = new Map();

  private refreshCameras() {
    const tracks = new Map<string, MediaStreamTrack>();
    if (this.camera) tracks.set(this.self, this.camera);
    if (this.lastSync?.listen) {
      for (const { user_id, pose } of this.lastSync.roster) {
        if (!pose?.camera) continue;
        const peer = this.peers.get(user_id);
        if (peer?.remoteCamera && peer.target === pose.voice && !peer.disconnectedSince) {
          tracks.set(user_id, peer.remoteCamera);
        }
      }
    }
    if (tracks.size === this.visibleCameras.size &&
        Array.from(tracks).every(([id, track]) => this.visibleCameras.get(id) === track)) return;
    this.visibleCameras = tracks;
    this.onCameras(tracks);
  }

  setCamera(track?: MediaStreamTrack) {
    if (this.closed) {
      track?.stop();
      return;
    }
    if (track === this.camera) return;
    this.camera?.stop();
    this.camera = track;
    for (const [uid, peer] of this.peers) this.syncSender(uid, peer, "camera");
    this.refreshCameras();
  }

  private syncSender(uid: string, peer: Peer, kind: "voice" | "music" | "camera") {
    const sender = kind === "voice" ? peer.sender : kind === "camera" ? peer.cameraSender : peer.musicSender;
    if (!sender) return;
    const expected = kind === "voice" ? this.track : this[kind];
    peer.senderChain = (peer.senderChain ?? Promise.resolve())
      .then(async () => {
        if (this.closed || this.peers.get(uid) !== peer || peer.pc.signalingState === "closed") return;
        const current = kind === "voice" ? this.track : this[kind];
        if (current !== expected) return;
        await sender.replaceTrack(current ?? null);
      })
      .catch(() => {
        if (!this.closed && this.peers.get(uid) === peer && peer.pc.signalingState !== "closed") {
          this.failed(uid, peer);
        }
      });
  }

  setMusic(track?: MediaStreamTrack) {
    if (this.closed) {
      track?.stop();
      return;
    }
    if (track === this.music) return;
    this.music?.stop();
    this.music = track;
    for (const [uid, peer] of this.peers) this.syncSender(uid, peer, "music");
  }

  setTrack(track?: MediaStreamTrack) {
    if (this.closed) {
      track?.stop();
      return;
    }
    if (track === this.track) return;
    this.track?.stop();
    this.track = track;
    for (const [uid, peer] of this.peers) this.syncSender(uid, peer, "voice");
  }

  hasBlockedSink() {
    return this.sinkBlocked;
  }

  resumePlayback() {
    if (this.closed) return;
    for (const peer of this.peers.values()) {
      for (const sink of [peer.sink, peer.musicSink]) {
        if (sink && sink.paused && sink.srcObject) {
          void sink
            .play()
            .then(() => {
              if (!this.closed) this.sinkBlocked = false;
            })
            .catch((err) => {
              if (isNotAllowedError(err)) {
                this.sinkBlocked = true;
                this.onAutoplayBlocked();
              }
            });
        }
      }
    }
  }

  private resetRetry(uid: string) {
    this.retryAfter.delete(uid);
    this.retryAttempts.delete(uid);
    this.failedOffers.delete(uid);
  }

  private scheduleRetry(delayMs: number) {
    if (this.closed) return;
    if (this.retryTimer !== undefined) {
      clearTimeout(this.retryTimer);
      this.retryTimer = undefined;
    }
    this.retryTimer = window.setTimeout(() => {
      this.retryTimer = undefined;
      if (!this.closed && this.lastSync) {
        this.sync(this.lastSync.host, this.lastSync.roster, this.lastSync.listen, this.lastSync.hasPose);
      }
    }, Math.max(50, delayMs));
  }

  private scheduleFlush(delayMs: number) {
    if (this.closed || !this.outbox.size || this.timer !== undefined) return;
    this.timer = window.setTimeout(() => {
      this.timer = undefined;
      void this.flush();
    }, Math.max(0, delayMs));
  }

  private drop(peer: Peer) {
    for (const [uid, p] of this.peers) {
      if (peer !== p) continue;
      this.peers.delete(uid);
      this.outbox.delete(uid);
      peer.cancelGather?.();
      peer.cancelGather = undefined;
      peer.pc.ontrack = null;
      peer.pc.onconnectionstatechange = null;
      peer.pc.oniceconnectionstatechange = null;
      peer.pc.close();
      if (peer.remoteCamera && !this.closed) this.refreshCameras();
      if (peer.sink) {
        peer.sink.pause?.();
        peer.sink.srcObject = null;
      }
      peer.source?.dispose();
      if (peer.musicSink) {
        peer.musicSink.pause?.();
        peer.musicSink.srcObject = null;
      }
      peer.music?.dispose();
      if (!this.closed) this.notify();
    }
  }

  close() {
    this.closed = true;
    this.camera?.stop();
    this.camera = undefined;
    this.music?.stop();
    this.music = undefined;
    clearTimeout(this.timer);
    this.timer = undefined;
    clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
    this.track?.stop();
    this.track = undefined;
    for (const p of [...this.peers.values()]) this.drop(p);
    this.outbox.clear();
    this.retryAfter.clear();
    this.retryAttempts.clear();
    this.failedOffers.clear();
    this.sinkBlocked = false;
    this.singleFlush = false;
  }

  private applyMix(uid: string, p: Peer, state: MixState) {
    if (this.standingDown) {
      p.music?.mix(0, 0, state.reading);
      p.source?.mix(Infinity, 0, state.reading);
      return;
    }
    const other = state.roster.find((m) => m.user_id === uid)?.pose;
    // Keep the connection while walking. Distance changes the mix, not the mic.
    const audible = state.listen && !state.silent && !state.muted.has(uid) && Boolean(other?.mic);
    p.music?.mix(0, uid === state.host && !state.silent && !state.muted.has(uid) ? state.volume : 0, state.reading);
    p.source?.mix(
      state.pose && other ? distance(state.pose, other) : Infinity,
      audible ? state.voices * (state.levels.get(uid) ?? 1) : 0,
      state.reading,
    );
  }

  mix(pose: RoomPose | null, roster: PresenceEntry[], muted: Set<string>, silent: boolean, listen: boolean, host: string | undefined, volume: number, voices: number, levels: ReadonlyMap<string, number>, reading: boolean) {
    const state: MixState = { pose, roster, muted, silent, listen, host, volume, voices, levels, reading };
    this.lastMix = state;
    for (const [uid, p] of this.peers) this.applyMix(uid, p, state);
  }

  sync(host: string | undefined, roster: PresenceEntry[], listen: boolean, hasPose = true) {
    this.lastSync = { host, roster, listen, hasPose };
    const selfEntry = roster.find((m) => m.user_id === this.self);
    // When another active session for this member owns the published voice
    // endpoint, stand down to avoid double playback and dead offers.
    if (selfEntry?.pose?.voice && selfEntry.pose.voice !== this.id) {
      if (!this.standingDown) {
        this.standingDown = true;
        this.setCamera();
        this.report("Voice is active in another tab or device.");
        for (const p of [...this.peers.values()]) this.drop(p);
        this.outbox.clear();
        this.retryAfter.clear();
        this.retryAttempts.clear();
        this.failedOffers.clear();
        clearTimeout(this.timer);
        this.timer = undefined;
        clearTimeout(this.retryTimer);
        this.retryTimer = undefined;
      }
      return;
    }
    if (this.standingDown) {
      this.standingDown = false;
      this.report("");
    }

    const now = Date.now();
    const keep = new Set<string>();
    let earliestRetry: number | undefined;
    for (const { user_id: uid, pose: other, link } of roster) {
      const target = other?.voice;
      if (uid === this.self || !other || !target || (!(listen && (other.mic || other.camera)) && !this.track && !this.camera && !this.music && uid !== host)) {
        continue;
      }
      keep.add(uid);
      const caller = this.self < uid;
      const incoming = link?.to === this.id && link.from === target ? link : undefined;
      let peer = this.peers.get(uid);
      if (peer) {
        if (peer.target !== target) {
          this.resetRetry(uid);
          this.drop(peer);
          peer = undefined;
        } else if (!caller && incoming?.type === "offer" && incoming.id !== peer.id && incoming.id !== this.failedOffers.get(uid)) {
          this.resetRetry(uid);
          this.drop(peer);
          peer = undefined;
        } else if (!peer.everConnected && now - peer.started > INITIAL_CONNECT_TIMEOUT_MS) {
          this.failed(uid, peer);
          peer = undefined;
        } else if (peer.disconnectedSince !== undefined && now - peer.disconnectedSince > DISCONNECTED_TIMEOUT_MS) {
          this.failed(uid, peer);
          peer = undefined;
        }
      }
      if (!peer) {
        if (!hasPose) continue;
        if (!caller) {
          if (incoming?.type !== "offer") continue;
          if (incoming.id === this.failedOffers.get(uid)) continue;
          // A fresh offer from the caller resets previous retry backoff.
          this.retryAfter.delete(uid);
          this.retryAttempts.delete(uid);
        }
        const retryAt = this.retryAfter.get(uid) ?? 0;
        if (now < retryAt) {
          earliestRetry = earliestRetry === undefined ? retryAt : Math.min(earliestRetry, retryAt);
          continue;
        }
        const pc = new RTCPeerConnection({ iceServers: [{ urls: "stun:stun.l.google.com:19302" }] });
        const created: Peer = {
          pc,
          target,
          caller,
          started: now,
          id: caller ? crypto.randomUUID() : incoming!.id,
        };
        this.peers.set(uid, created);
        pc.ontrack = ({ track, transceiver }) => {
          if (this.closed || this.peers.get(uid) !== created) return;
          if (track.kind === "video") {
            created.remoteCamera = track;
            this.refreshCameras();
            return;
          }
          const music = transceiver === pc.getTransceivers()[1];
          const sourceKey = music ? "music" : "source";
          const sinkKey = music ? "musicSink" : "sink";
          created[sourceKey]?.dispose();
          const previous = created[sinkKey];
          if (previous) {
            previous.pause?.();
            previous.srcObject = null;
          }
          const stream = new MediaStream([track]);
          // Chromium requires an attached sink to feed remote streams into Web Audio.
          const sink = (created[sinkKey] = new Audio());
          sink.autoplay = true;
          sink.muted = true;
          sink.setAttribute?.("playsinline", "");
          sink.srcObject = stream;
          void sink
            .play()
            .then(() => {
              if (!this.closed) this.sinkBlocked = false;
            })
            .catch((err) => {
              if (isNotAllowedError(err)) {
                this.sinkBlocked = true;
                this.onAutoplayBlocked();
              }
            });
          if (!isContextRunning(this.ctx)) {
            this.onAutoplayBlocked();
            void this.ctx.resume?.().catch(() => {});
          }
          created[sourceKey] = new Source(this.ctx, this.ctx.createMediaStreamSource(stream));
          if (this.lastMix) this.applyMix(uid, created, this.lastMix);
        };
        const handleState = () => {
          if (this.closed || this.peers.get(uid) !== created) return;
          const state = pc.connectionState;
          if (state === "failed") {
            this.failed(uid, created);
          } else if (state === "connected") {
            created.everConnected = true;
            created.disconnectedSince = undefined;
            this.resetRetry(uid);
            this.clearTransportErrorIfIdle();
            this.notify();
          } else if (state === "disconnected") {
            created.disconnectedSince ??= Date.now();
            this.notify();
          } else {
            this.notify();
          }
        };
        pc.onconnectionstatechange = () => {
          handleState();
          if (created.remoteCamera && !this.closed) this.refreshCameras();
        };
        pc.oniceconnectionstatechange = () => {
          if (this.closed || this.peers.get(uid) !== created) return;
          if (pc.iceConnectionState === "failed") this.failed(uid, created);
          else if (pc.iceConnectionState === "disconnected") created.disconnectedSince ??= Date.now();
          else if (pc.iceConnectionState === "connected" || pc.iceConnectionState === "completed") {
            created.disconnectedSince = undefined;
          }
        };
        void this.connect(uid, created, caller ? undefined : incoming).catch(() => this.failed(uid, created));
      } else if (
        caller &&
        incoming?.type === "answer" &&
        peer.id === incoming.id &&
        !peer.answered &&
        peer.pc.signalingState === "have-local-offer"
      ) {
        peer.answered = true;
        const answering = peer;
        void peer.pc
          .setRemoteDescription({ type: "answer", sdp: incoming.sdp })
          .catch(() => this.failed(uid, answering));
      }
    }
    for (const [uid, p] of [...this.peers]) {
      if (!keep.has(uid)) {
        this.drop(p);
        this.resetRetry(uid);
      }
    }
    this.refreshCameras();
    for (const uid of [...this.retryAfter.keys()]) {
      if (!keep.has(uid)) this.resetRetry(uid);
    }
    if (earliestRetry !== undefined) {
      this.scheduleRetry(earliestRetry - now);
    } else if (this.peers.size === 0 && this.retryAfter.size === 0 && !this.outbox.size) {
      this.report("");
    }
  }

  private failed(uid: string, p: Peer) {
    if (this.closed || this.peers.get(uid) !== p) return;
    if (!p.caller) this.failedOffers.set(uid, p.id);
    const attempts = (this.retryAttempts.get(uid) ?? 0) + 1;
    const delay = Math.min(MAX_RETRY_BACKOFF_MS, 2000 * 2 ** (attempts - 1));
    this.retryAttempts.set(uid, attempts);
    this.retryAfter.set(uid, Date.now() + delay);
    this.report("A voice connection failed. Retrying while in range.");
    this.drop(p);
    this.scheduleRetry(delay);
  }

  private async connect(uid: string, peer: Peer, offer?: VoiceLink) {
    const { pc } = peer;
    const isStale = () => this.closed || this.peers.get(uid) !== peer || pc.signalingState === "closed";
    if (offer) await pc.setRemoteDescription({ type: "offer", sdp: offer.sdp });
    if (isStale()) return;
    const transceiver = offer ? pc.getTransceivers()[0]! : pc.addTransceiver("audio");
    transceiver.direction = "sendrecv";
    peer.sender = transceiver.sender;
    // Separate channels keep microphone privacy and spatial voice independent of the radio.
    const music = offer ? pc.getTransceivers()[1] : pc.addTransceiver("audio");
    if (music) {
      music.direction = "sendrecv";
      peer.musicSender = music.sender;
      if (this.music) this.syncSender(uid, peer, "music");
    }
    // Reserve the third channel before the offer so turning the camera on
    // during a conversation does not renegotiate or interrupt either audio track.
    const video = offer
      ? pc.getTransceivers().find(t => t.receiver?.track?.kind === "video")
      : pc.addTransceiver("video");
    if (video) {
      video.direction = "sendrecv";
      peer.cameraSender = video.sender;
      if (this.camera) this.syncSender(uid, peer, "camera");
    }
    if (this.track) this.syncSender(uid, peer, "voice");
    if (peer.senderChain) await peer.senderChain;
    if (isStale()) return;
    await gather(pc, (cancel) => { peer.cancelGather = cancel; });
    peer.cancelGather = undefined;
    if (isStale() || !pc.localDescription) return;
    this.outbox.set(uid, {
      link: {
        from: this.id,
        to: peer.target,
        id: peer.id,
        type: offer ? "answer" : "offer",
        sdp: pc.localDescription.sdp,
      },
      attempts: 0,
      nextAt: Date.now(),
    });
    this.scheduleFlush(120);
  }

  private flush = async () => {
    if (this.closed) return;
    const now = Date.now();
    const limit = this.singleFlush ? 1 : 8;
    const due = [...this.outbox].filter(([, item]) => item.nextAt <= now).slice(0, limit);
    if (!due.length) {
      const nextAt = [...this.outbox.values()].reduce((min, item) => Math.min(min, item.nextAt), Infinity);
      if (Number.isFinite(nextAt)) this.scheduleFlush(nextAt - now);
      else this.singleFlush = false;
      return;
    }
    for (const [uid] of due) this.outbox.delete(uid);
    const ok = await this.publish({ links: Object.fromEntries(due.map(([uid, item]) => [uid, item.link])) });
    if (this.closed) return;
    if (ok) {
      if (!this.outbox.size) this.singleFlush = false;
      this.clearTransportErrorIfIdle();
    } else if (due.length > 1) {
      // If a multi-peer batch failed, switch to single-item retries without
      // penalizing healthy peers so one rejected link cannot starve the rest.
      this.singleFlush = true;
      this.report("Waiting for the voice connection…");
      for (const [uid, item] of due) {
        const peer = this.peers.get(uid);
        if (peer && peer.id === item.link.id) {
          this.outbox.set(uid, { link: item.link, attempts: item.attempts, nextAt: Date.now() });
        }
      }
    } else {
      this.report("Waiting for the voice connection…");
      const [uid, item] = due[0]!;
      const peer = this.peers.get(uid);
      if (peer && peer.id === item.link.id) {
        const attempts = item.attempts + 1;
        if (attempts >= MAX_FLUSH_ATTEMPTS) {
          this.failed(uid, peer);
        } else {
          this.outbox.set(uid, {
            link: item.link,
            attempts,
            nextAt: Date.now() + Math.min(10_000, 1200 * 2 ** (attempts - 1)),
          });
        }
      }
    }
    const nextAt = [...this.outbox.values()].reduce((min, item) => Math.min(min, item.nextAt), Infinity);
    if (Number.isFinite(nextAt)) this.scheduleFlush(nextAt - Date.now());
  };
}

function readAudioPreferences(key: string) {
  const defaults = { input: "auto", joined: true, muted: new Set<string>(), silent: false, volume: 0.38,
    voices: 1, levels: new Map<string, number>() };
  const level = (value: unknown, fallback: number) =>
    typeof value === "number" && Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : fallback;
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? "null");
    if (!saved || typeof saved !== "object" || Array.isArray(saved)) return defaults;
    const rawLevels = saved.levels && typeof saved.levels === "object" && !Array.isArray(saved.levels)
      ? saved.levels
      : {};
    return {
      input: typeof saved.input === "string" && saved.input ? saved.input : "auto",
      joined: saved.joined !== false,
      muted: new Set<string>(
        Array.isArray(saved.muted) ? saved.muted.filter((id: unknown) => typeof id === "string") : [],
      ),
      silent: saved.silent === true,
      volume: level(saved.volume, defaults.volume),
      voices: level(saved.voices, 1),
      levels: new Map(Object.entries(rawLevels).map(([id, value]) => [id, level(value, 1)])),
    };
  } catch {
    return defaults;
  }
}

type AudioPreferences = ReturnType<typeof readAudioPreferences>;

export function useRoomAudio(presence: RoomPresenceValue, uid: string, space: string, hasSlot = true) {
  const ctx = useRef<AudioContext | null>(null);
  const ctxStateHandler = useRef<(() => void) | null>(null);
  const voice = useRef<VoiceRoom | null>(null);
  const pose = useRef<RoomPose | null>(null);
  const radio = useRef<{ element: HTMLAudioElement; source: Source; align: () => void } | null>(null);
  const radioBlocked = useRef(false);
  const radioPlaying = useRef(false);
  const [voiceId, setVoiceId] = useState<string>();
  const [mic, setMic] = useState(false);
  const cameraRequest = useRef(0);
  const [cameraPending, setCameraPending] = useState(false);
  const [cameraError, setCameraError] = useState("");
  const [cameraTracks, setCameraTracks] = useState<ReadonlyMap<string, MediaStreamTrack>>(() => new Map());
  const camera = cameraTracks.has(uid);
  const [pending, setPending] = useState(false);
  const [connected, setConnected] = useState(0);
  const preferencesKey = `shelf.room.audio.${uid}.${space}`;
  const [prefState, setPrefState] = useState<{ key: string; value: AudioPreferences }>(() => ({
    key: preferencesKey,
    value: readAudioPreferences(preferencesKey),
  }));
  useEffect(() => {
    setPrefState((current) =>
      current.key === preferencesKey ? current : { key: preferencesKey, value: readAudioPreferences(preferencesKey) },
    );
  }, [preferencesKey]);
  const preferences = prefState.key === preferencesKey ? prefState.value : readAudioPreferences(preferencesKey);
  const setPreferences = useCallback((updater: (old: AudioPreferences) => AudioPreferences) => {
    setPrefState((current) => {
      const base = current.key === preferencesKey ? current.value : readAudioPreferences(preferencesKey);
      return { key: preferencesKey, value: updater(base) };
    });
  }, [preferencesKey]);
  const { input, joined, muted, silent, volume, voices, levels } = preferences;
  const [pageActive, setPageActive] = useState(true);
  const [error, setError] = useState("");
  const [enabled, setEnabled] = useState(false);
  const [radioStarted, setRadioStarted] = useState(false);
  const [near, setNear] = useState(false);
  const [dial, setDial] = useState(false);
  const [loop, setLoop] = useState<File | string | null>(null);
  const voiceMuted = isVoiceMuted(presence.myRestrictions);
  const radioLocked = Boolean(presence.myRestrictions?.radio_locked);
  const voiceMutedUntil = presence.myRestrictions?.voice_muted_until ?? null;
  const voiceMutedForever = Boolean(presence.myRestrictions?.voice_muted_forever);
  const shared = presence.radio?.station;
  const host = shared === "local" ? presence.radio?.host_user : undefined;
  const hosting = host === uid && !!voiceId && presence.radio?.host_voice === voiceId;
  const station: keyof typeof stations = shared === "local" || shared === "quiet" || shared === "lofi" ? shared : "off";
  const playing = !!loop || station !== "off";
  const hasPose = presence.hasPose !== false;
  useEffect(() => { setLoop(null); }, [space, uid]);
  async function playLoop(input: File | string | null) {
    setError("");
    if (typeof input === "string") {
      let url: URL;
      try { url = new URL(input); } catch { setError("Paste a direct HTTPS audio link."); return; }
      if (url.protocol !== "https:" || url.username || url.password ||
          !/\.(mp3|wav|ogg|opus|aac|m4a|flac|webm)$/i.test(url.pathname)) {
        setError("Use a direct HTTPS audio file link, such as an MP3, or choose a file.");
        return;
      }
      input = url.href;
    }
    if (input !== null) unlock();
    if (input instanceof File) {
      if (!near || !voiceId || !(await presence.command?.({station:"local"}))) {
        setError("Stay near the radio with audio connected and try again.");
        return;
      }
    } else if (hosting && !(await presence.command?.({station:"off"}))) {
      setError("Couldn’t stop the shared station. Try again.");
      return;
    }
    setLoop(input);
  }
  const offset = useRef(0);
  useEffect(() => {
    if (prefState.key !== preferencesKey) return;
    try {
      localStorage.setItem(preferencesKey, JSON.stringify({ input, joined, muted: [...muted], silent, volume, voices, levels: Object.fromEntries(levels) }));
    } catch {
      /* Storage may be unavailable. */
    }
  }, [prefState.key, preferencesKey, input, joined, muted, silent, volume, voices, levels]);

  useEffect(() => {
    if (presence.serverTime) offset.current = Date.parse(presence.serverTime) - Date.now();
  }, [presence.serverTime]);
  const locate = useCallback((next: RoomPose) => {
    pose.current = next;
    const close = next.zone === "lounge" && distance(next, radioPoint) <= 2.5;
    setNear(close);
    if (!close) setDial(false);
  }, []);
  const handleAutoplayBlocked = useCallback(() => {
    setEnabled(false);
    setError((cur) => cur || "Tap to enable audio.");
  }, []);
  const resumeRadio = useCallback((force = false) => {
    const activeRadio = radio.current;
    if (!activeRadio || !activeRadio.element.paused) return;
    if (!force && !radioBlocked.current) return;
    if (radioPlaying.current) return;
    radioPlaying.current = true;
    void activeRadio.element
      .play()
      .then(() => {
        if (radio.current !== activeRadio) return;
        radioBlocked.current = false;
        activeRadio.align();
        if ((!ctx.current || isContextRunning(ctx.current)) && !voice.current?.hasBlockedSink()) {
          setEnabled(true);
          setError((cur) => (cur === "Tap to enable audio." || cur === "Tap again to enable audio." ? "" : cur));
        }
      })
      .catch((err) => {
        if (radio.current !== activeRadio) return;
        if (isNotAllowedError(err)) {
          radioBlocked.current = true;
          handleAutoplayBlocked();
        }
      })
      .finally(() => {
        if (radio.current === activeRadio) radioPlaying.current = false;
      });
  }, [handleAutoplayBlocked]);
  const unlock = useCallback(() => {
    if (typeof AudioContext === "undefined") return;
    if (!ctx.current || ctx.current.state === "closed") {
      const created = new AudioContext();
      ctx.current = created;
      const onStateChange = () => {
        if (ctx.current !== created) return;
        if (isContextRunning(created)) {
          voice.current?.resumePlayback();
          resumeRadio();
          if (!radioBlocked.current && !voice.current?.hasBlockedSink()) {
            setEnabled(true);
            setError((cur) => (cur === "Tap to enable audio." || cur === "Tap again to enable audio." ? "" : cur));
          }
        } else if (created.state === "suspended" || (created.state as string) === "interrupted") {
          setEnabled(false);
        }
      };
      ctxStateHandler.current = onStateChange;
      created.addEventListener?.("statechange", onStateChange);
    }
    const context = ctx.current;
    voice.current?.resumePlayback();
    resumeRadio();
    void context
      .resume()
      .then(() => {
        if (ctx.current !== context) return;
        if (isContextRunning(context)) {
          voice.current?.resumePlayback();
          resumeRadio();
          if (!radioBlocked.current && !voice.current?.hasBlockedSink()) {
            setEnabled(true);
            setError((cur) => (cur === "Tap to enable audio." || cur === "Tap again to enable audio." ? "" : cur));
          }
        } else {
          setEnabled(false);
        }
      })
      .catch(() => setError("Tap again to enable audio."));
  }, [resumeRadio]);
  const disconnect = useCallback(() => {
    cameraRequest.current++;
    setCameraPending(false);
    setCameraError("");
    setCameraTracks(new Map());
    voice.current?.close();
    voice.current = null;
    setVoiceId(undefined);
    setMic(false);
    setPending(false);
    setConnected(0);
  }, []);
  useEffect(() => {
    const hide = () => {
      setPageActive(false);
      disconnect();
      setRadioStarted(false);
      void ctx.current?.suspend();
      setEnabled(false);
    };
    const show = () => setPageActive(true);
    const resumeIfVisible = () => {
      // Do not tear down voice or suspend audio when switching tabs or programs.
      if (!document.hidden && ctx.current) {
        if (ctx.current.state === "suspended" || (ctx.current.state as string) === "interrupted") {
          unlock();
        } else {
          voice.current?.resumePlayback();
          resumeRadio(true);
        }
      }
    };
    document.addEventListener("visibilitychange", resumeIfVisible);
    window.addEventListener("pagehide", hide);
    window.addEventListener("pageshow", show);
    return () => {
      document.removeEventListener("visibilitychange", resumeIfVisible);
      window.removeEventListener("pagehide", hide);
      window.removeEventListener("pageshow", show);
      disconnect();
      const currentCtx = ctx.current;
      if (currentCtx && ctxStateHandler.current) {
        currentCtx.removeEventListener?.("statechange", ctxStateHandler.current);
      }
      ctxStateHandler.current = null;
      void currentCtx?.close();
      ctx.current = null;
      pose.current = null;
      radioBlocked.current = false;
      setRadioStarted(false);
      setEnabled(false);
      setDial(false);
      setNear(false);
    };
  }, [uid, space, disconnect, unlock, resumeRadio]);

  // Save the choice to listen, never permission or intent to transmit.
  useEffect(() => {
    if (!pageActive || (!joined && !host && !dial) || !hasSlot || presence.voiceLeaseValid === false || voiceMuted) {
      if (voice.current) disconnect();
      return;
    }
    if (presence.status !== "live") return;
    if (voice.current || !presence.command) return;
    if (!window.RTCPeerConnection || !window.AudioContext || !crypto.randomUUID) {
      setError("Voice requires a secure browser with WebRTC support.");
      return;
    }
    try {
      unlock();
      const room = new VoiceRoom(ctx.current!, uid, presence.command, setError, setConnected, handleAutoplayBlocked, setCameraTracks);
      voice.current = room;
      setVoiceId(room.id);
    } catch {
      setError("Voice unavailable. Check your audio settings and try again.");
    }
  }, [pageActive, host, dial, joined, hasSlot, presence.voiceLeaseValid, presence.status, presence.command, uid, space, voiceMuted, disconnect, unlock, handleAutoplayBlocked]);

  useEffect(() => {
    if (voiceId && presence.status === "live") voice.current?.sync(host, presence.roster, joined, hasPose);
  }, [presence.status, presence.roster, voiceId, mic, camera, host, joined, loop, hasPose]);

  const [inputs, setInputs] = useState<Awaited<ReturnType<typeof microphoneInputs>>>([]);
  useEffect(() => {
    if (!voiceId) return;
    let active = true;
    const refresh = () => void microphoneInputs().then(list => { if (active) setInputs(list); });
    refresh();
    const devices = navigator.mediaDevices;
    devices?.addEventListener?.("devicechange", refresh);
    return () => {
      active = false;
      devices?.removeEventListener?.("devicechange", refresh);
    };
  }, [voiceId]);

  const stopCamera = useCallback(() => {
    cameraRequest.current++;
    setCameraPending(false);
    setCameraError("");
    voice.current?.setCamera();
  }, []);

  async function toggleCamera() {
    const room = voice.current;
    if (cameraPending || room?.camera) return stopCamera();
    if (!room || !joined || room.closed || !hasSlot || presence.voiceLeaseValid === false) return;
    if (room.standingDown) {
      setCameraError("Voice is active in another tab. Open the camera there.");
      return;
    }
    const request = ++cameraRequest.current;
    const valid = () => request === cameraRequest.current && voice.current === room && !room.closed;
    setCameraPending(true);
    setCameraError("");
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: {
          facingMode: "user",
          width: { ideal: 320 }, height: { ideal: 320 },
          frameRate: { ideal: 12, max: 15 },
        },
      });
      const track = stream.getVideoTracks()[0];
      if (!valid() || room.standingDown || !track || track.readyState === "ended") {
        stream.getTracks().forEach(t => t.stop());
        if (valid()) setCameraError("Camera unavailable. Check the device and try again.");
        return;
      }
      track.onended = () => {
        if (!valid() || room.camera !== track) return;
        stopCamera();
        setCameraError("Camera disconnected. Your profile picture is back.");
      };
      room.setCamera(track);
    } catch (error) {
      if (valid()) setCameraError(isNotAllowedError(error)
        ? "Camera access denied. Allow camera access in your browser to try again."
        : "Camera unavailable. Check the device and try again.");
    } finally {
      if (valid()) setCameraPending(false);
    }
  }

  const micRequest = useRef(0);
  function leave() {
    stopCamera();
    setPreferences(old => ({ ...old, joined: false }));
    setError("");
    micRequest.current++;
    voice.current?.setTrack();
    setMic(false);
    setPending(false);
    if (!host) disconnect();
  }
  function join() {
    if (!hasSlot || presence.status !== "live" || voiceMuted) return;
    setError("");
    setPreferences(old => ({ ...old, joined: true }));
    unlock();
  }
  function selectInput(id: string) {
    if (pending || id === input) return;
    if (mic) void startMic(id);
    else setPreferences(old => ({ ...old, input: id }));
  }
  async function toggleMic() {
    if (voiceMuted) return;
    if (!mic) return startMic(input);
    micRequest.current++;
    voice.current?.setTrack();
    setMic(false);
    setPending(false);
    setError("");
  }
  async function startMic(id: string) {
    const room = voice.current;
    if (!room || !joined || pending || voiceMuted) return;
    const request = ++micRequest.current;
    setError("");
    setPending(true);
    const valid = () => !room.closed && request === micRequest.current;
    try {
      const track = await openMicrophone(id, valid, setInputs);
      if (!track) return;
      if (!valid()) { track.stop(); return; }
      if (track.readyState === "ended") throw new Error("Microphone disconnected");
      track.onended = () => {
        if (room.track === track) {
          room.setTrack();
          setMic(false);
        }
      };
      room.setTrack(track);
      setPreferences(old => ({ ...old, input: id }));
      setMic(true);
    } catch {
      if (!room.closed && request === micRequest.current) setError(room.track ? "Couldn’t switch inputs. Your previous microphone is still on." : "Microphone unavailable. Check site permission or choose another input.");
    } finally {
      if (!room.closed && request === micRequest.current) setPending(false);
    }
  }
  useEffect(() => {
    if ((!voiceId && !playing) || enabled) return;
    window.addEventListener("pointerdown", unlock);
    window.addEventListener("click", unlock);
    window.addEventListener("keydown", unlock);
    window.addEventListener("touchend", unlock);
    return () => {
      window.removeEventListener("pointerdown", unlock);
      window.removeEventListener("click", unlock);
      window.removeEventListener("keydown", unlock);
      window.removeEventListener("touchend", unlock);
    };
  }, [playing, voiceId, enabled, unlock]);
  useEffect(() => {
    if (loop instanceof File && !hosting) setLoop(null);
  }, [loop, hosting]);

  const tuned = loop ? undefined : presence.radio?.tuned_at;
  const channel = loop ? "personal" : station;
  const radioReady = enabled || radioStarted;
  useEffect(() => {
    if (!playing || !pageActive) {
      setRadioStarted(false);
    } else if (enabled) {
      setRadioStarted(true);
    }
  }, [playing, pageActive, enabled]);
  useEffect(() => {
    if ((loop instanceof File && !hosting) || (!loop && channel === "local")) return;
    if (!playing || !ctx.current || !radioReady || (!loop && !tuned)) return;
    const localURL = loop instanceof File ? URL.createObjectURL(loop) : null;
    const element = new Audio();
    if (typeof loop === "string") element.crossOrigin = "anonymous";
    element.src = localURL ?? (typeof loop === "string" ? loop : "/library/radio/" + channel + ".mp3");
    const node = ctx.current.createMediaElementSource(element);
    const source = new Source(ctx.current, node);
    const broadcaster = loop instanceof File ? voice.current : null;
    if (broadcaster) {
      const stream = ctx.current.createMediaStreamDestination();
      node.connect(stream);
      broadcaster.setMusic(stream.stream.getAudioTracks()[0]);
      broadcaster.sync(uid, presence.roster, joined, hasPose);
    }
    const align = () => {
      if (!tuned) return;
      const elapsed = (Date.now() + offset.current - Date.parse(tuned)) / 1000;
      if (element.duration > 0) element.currentTime = Math.max(0, elapsed) % element.duration;
    };
    radioBlocked.current = false;
    radioPlaying.current = true;
    radio.current = { element, source, align };
    element.loop = true;
    element.addEventListener("loadedmetadata", align);
    const failed = (err?: unknown) => {
      if (radio.current?.element !== element) return;
      radioPlaying.current = false;
      // Preserve the station and broadcast when the browser only blocked autoplay.
      if (isNotAllowedError(err)) {
        radioBlocked.current = true;
        handleAutoplayBlocked();
        return;
      }
      setError(loop ? "Can’t play that audio. Choose a file or a link that allows cross-origin playback." : "Radio paused. Try tuning again.");
      if (broadcaster) void presence.command?.({station:"off"});
      if (loop) setLoop(null);
    };
    element.addEventListener("error", failed);
    void element
      .play()
      .then(() => {
        if (radio.current?.element === element) radioPlaying.current = false;
      })
      .catch(failed);
    return () => {
      broadcaster?.setMusic();
      radioBlocked.current = false;
      radioPlaying.current = false;
      radio.current = null;
      source.dispose();
      element.removeEventListener("loadedmetadata", align);
      element.removeEventListener("error", failed);
      element.pause();
      element.removeAttribute("src");
      element.load();
      if (localURL) URL.revokeObjectURL(localURL);
    };
  }, [playing, channel, loop, radioReady, tuned, space, hosting, handleAutoplayBlocked]);
  useEffect(() => {
    if (!voiceId && !playing) return;
    const reading = !!presence.pdfReading;
    const mix = () => {
      voice.current?.mix(pose.current, presence.roster, muted, silent, joined, host, loop ? 0 : volume, voices, levels, reading);
      // A local loop and the reader radio use the listener's volume directly,
      // including when the library renderer is paused or no pose is available.
      const location = pose.current;
      const direct = reading || !!loop;
      const d = direct ? 0 : location ? distance(location, radioPoint) : Infinity;
      radio.current?.source.mix(d, silent ? 0 : volume, direct);
    };
    mix();
    if (!playing && !voice.current?.peers.size) return;
    const timer = window.setInterval(mix, 100);
    return () => clearInterval(timer);
  }, [presence.roster, presence.pdfReading, voiceId, muted, silent, volume, voices, levels, playing, channel, loop, enabled, connected, host, joined]);

  function toggleUser(id: string) {
    setPreferences((old) => {
      const muted = new Set(old.muted);
      if (!muted.delete(id)) muted.add(id);
      return { ...old, muted };
    });
  }
  async function tune(next: RoomRadio["station"]) {
    if (radioLocked) {
      setError("You are locked from changing the room radio.");
      return;
    }
    unlock();
    setError("");
    if (!near || !(await presence.command?.({ station: next })))
      setError("Move closer to the radio and try again.");
    else setLoop(null);
  }
  return {
    voiceId: joined ? voiceId : undefined,
    transportId: voiceId,
    voiceMuted,
    voiceMutedUntil,
    voiceMutedForever,
    radioLocked,
    mic,
    camera, cameraPending, cameraError, cameraTracks, toggleCamera,
    connected,
    pending,
    muted,
    toggleUser,
    silent,
    setSilent: (silent: boolean) => setPreferences((old) => ({ ...old, silent })),
    join,
    leave,
    toggleMic,
    input, inputs, selectInput, activeInput: mic ? voice.current?.track?.label : undefined,
    error,
    locate,
    station,
    loop,
    playLoop,
    volume,
    voices,
    levels,
    setVoices: (voices: number) => setPreferences(old => ({ ...old, voices })),
    setLevel: (id: string, value: number) => setPreferences(old => {
      const levels = new Map(old.levels);
      if (value === 1) levels.delete(id);
      else levels.set(id, value);
      return { ...old, levels };
    }),
    setVolume: (volume: number) => setPreferences((old) => ({ ...old, volume })),
    near,
    dial,
    setDial,
    tune,
    unlock,
    enabled,
  };
}
