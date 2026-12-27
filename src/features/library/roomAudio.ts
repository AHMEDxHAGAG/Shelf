import { microphoneInputs, openMicrophone } from "./microphone";
import { useCallback, useEffect, useRef, useState } from "react";
import { floorY, type RoomPose } from "./navigation";
import type { PresenceEntry, RoomPresenceValue, RoomRadio, VoiceLink } from "./useRoomPresence";

export const radioPoint = { x: 8.55, z: 7.81, zone: "lounge", yaw: 0 } satisfies RoomPose;
export const stations = { quiet: "Stillwater · felt piano", lofi: "After Hours · lo-fi", local: "Live · room audio", off: "Off" };
export function distance(a: RoomPose, b: RoomPose) {
  return Math.hypot(a.x - b.x, a.z - b.z, 1.7 * (floorY(a) - floorY(b)));
}

export function attenuation(d: number) {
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
  music?: Source;
  musicSink?: HTMLAudioElement;
  target: string;
  id: string;
  started: number;
  source?: Source;
  sink?: HTMLAudioElement;
  answered?: boolean;
};

async function gather(pc: RTCPeerConnection) {
  await pc.setLocalDescription();
  if (pc.iceGatheringState === "complete") return;
  await new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(timer);
      pc.removeEventListener("icegatheringstatechange", check);
      resolve();
    };
    const check = () => {
      if (pc.iceGatheringState === "complete") done();
    };
    const timer = window.setTimeout(done, 4000);
    pc.addEventListener("icegatheringstatechange", check);
  });
}

// Separate voice and file tracks per pair. Signalling uses the authenticated
// presence lease. Audio remains on the peer connections.
class VoiceRoom {
  peers = new Map<string, Peer>();
  id = crypto.randomUUID();
  track?: MediaStreamTrack;
  closed = false;
  private outbox = new Map<string, VoiceLink>();
  private timer?: number;
  constructor(
    private ctx: AudioContext,
    private self: string,
    private publish: NonNullable<RoomPresenceValue["command"]>,
    private report: (message: string) => void,
    private count: (n: number) => void,
  ) {}

  private notify() {
    this.count([...this.peers.values()].filter((p) => p.pc.connectionState === "connected").length);
  }

  music?: MediaStreamTrack;

  setMusic(track?: MediaStreamTrack) {
    this.music?.stop();
    this.music = track;
    for (const peer of this.peers.values())
      void peer.musicSender?.replaceTrack(track ?? null).catch(() => this.drop(peer));
  }

  setTrack(track?: MediaStreamTrack) {
    this.track?.stop();
    this.track = track;
    for (const peer of this.peers.values())
      void peer.sender?.replaceTrack(track ?? null).catch(() => this.drop(peer));
  }

  private drop(peer: Peer) {
    for (const [uid, p] of this.peers)
      if (peer === p) {
        this.peers.delete(uid);
        this.outbox.delete(uid);
        peer.pc.ontrack = null;
        peer.pc.onconnectionstatechange = null;
        peer.pc.close();
        if (peer.sink) peer.sink.srcObject = null;
        peer.source?.dispose();
        if (peer.musicSink) peer.musicSink.srcObject = null;
        peer.music?.dispose();
        this.notify();
      }
  }

  close() {
    this.closed = true;
    this.music?.stop();
    clearTimeout(this.timer);
    this.track?.stop();
    for (const p of this.peers.values()) this.drop(p);
  }

  mix(pose: RoomPose | null, roster: PresenceEntry[], muted: Set<string>, silent: boolean, listen: boolean, host: string | undefined, volume: number, voices: number, levels: ReadonlyMap<string, number>, reading: boolean) {
    for (const [uid, p] of this.peers) {
      const other = roster.find((m) => m.user_id === uid)?.pose;
      // Keep the connection while walking. Distance changes the mix, not the mic.
      const audible = listen && !silent && !muted.has(uid) && Boolean(other?.mic);
      p.music?.mix(0, uid === host && !silent && !muted.has(uid) ? volume : 0, reading);
      p.source?.mix(pose && other ? distance(pose, other) : Infinity, audible ? voices * (levels.get(uid) ?? 1) : 0, reading);
    }
  }

  sync(host: string | undefined, roster: PresenceEntry[], listen: boolean) {
    const keep = new Set<string>();
    for (const { user_id: uid, pose: other, link } of roster) {
      const target = other?.voice;
      if (uid === this.self || !other || !target || (!(listen && other.mic) && !this.track && !this.music && uid !== host))
        continue;
      keep.add(uid);
      const caller = this.self < uid;
      const incoming = link?.to === this.id && link.from === target ? link : undefined;
      let peer = this.peers.get(uid);
      if (
        peer &&
        (peer.target !== target ||
          (!caller && incoming?.type === "offer" && incoming.id !== peer.id) ||
          (Date.now() - peer.started > 25000 && peer.pc.connectionState !== "connected"))
      ) {
        this.drop(peer);
        peer = undefined;
      }
      if (!peer) {
        if (!caller && incoming?.type !== "offer") continue;
        const pc = new RTCPeerConnection({ iceServers: [{ urls: "stun:stun.l.google.com:19302" }] });
        const created: Peer = {
          pc,
          target,
          started: Date.now(),
          id: caller ? crypto.randomUUID() : incoming!.id,
        };
        this.peers.set(uid, created);
        pc.ontrack = ({ track, transceiver }) => {
          const music = transceiver === pc.getTransceivers()[1];
          const sourceKey = music ? "music" : "source";
          const sinkKey = music ? "musicSink" : "sink";
          created[sourceKey]?.dispose();
          const previous = created[sinkKey];
          if (previous) previous.srcObject = null;
          const stream = new MediaStream([track]);
          // Chromium requires an attached sink to feed remote streams into Web Audio.
          const sink = (created[sinkKey] = new Audio());
          sink.muted = true;
          sink.srcObject = stream;
          void sink.play().catch(() => {});
          void this.ctx.resume?.().catch(() => {});
          created[sourceKey] = new Source(this.ctx, this.ctx.createMediaStreamSource(stream));
        };
        pc.onconnectionstatechange = () => {
          if (pc.connectionState === "failed") this.failed(created);
          else {
            if (pc.connectionState === "connected") this.report("");
            this.notify();
          }
        };
        void this.connect(uid, created, caller ? undefined : incoming).catch(() => this.failed(created));
      } else if (caller && incoming?.type === "answer" && peer.id === incoming.id && !peer.answered) {
        peer.answered = true;
        const answering = peer;
        void peer.pc
          .setRemoteDescription({ type: "answer", sdp: incoming.sdp })
          .catch(() => this.failed(answering));
      }
    }
    for (const [uid, p] of this.peers) if (!keep.has(uid)) this.drop(p);
  }

  private failed(p: Peer) {
    if (this.closed || p.pc.signalingState === "closed") return;
    this.report("A voice connection failed. Retrying while in range.");
    this.drop(p);
  }

  private async connect(uid: string, peer: Peer, offer?: VoiceLink) {
    const { pc } = peer;
    if (offer) await pc.setRemoteDescription({ type: "offer", sdp: offer.sdp });
    const transceiver = offer ? pc.getTransceivers()[0]! : pc.addTransceiver("audio");
    transceiver.direction = "sendrecv";
    peer.sender = transceiver.sender;
    // Separate channels keep microphone privacy and spatial voice independent of the radio.
    const music = offer ? pc.getTransceivers()[1] : pc.addTransceiver("audio");
    if (music) {
      music.direction = "sendrecv";
      peer.musicSender = music.sender;
      if (this.music) await music.sender.replaceTrack(this.music);
    }
    if (this.track) await peer.sender.replaceTrack(this.track);
    await gather(pc);
    if (this.closed || this.peers.get(uid) !== peer) return;
    this.outbox.set(uid, {
      from: this.id,
      to: peer.target,
      id: peer.id,
      type: offer ? "answer" : "offer",
      sdp: pc.localDescription!.sdp,
    });
    if (!this.timer) this.timer = window.setTimeout(this.flush, 120);
  }
  private flush = async () => {
    if (this.closed) return;
    const batch = [...this.outbox].slice(0, 8);
    for (const [uid] of batch) this.outbox.delete(uid);
    if (batch.length && !(await this.publish({ links: Object.fromEntries(batch) })) && !this.closed) {
      this.report("Waiting for the voice connection…");
      for (const [uid, v] of batch) if (this.peers.get(uid)?.id === v.id) this.outbox.set(uid, v);
    }
    this.timer = !this.closed && this.outbox.size ? window.setTimeout(this.flush, 1200) : undefined;
  };
}

function readAudioPreferences(key: string) {
  const defaults = { input: "auto", joined: true, muted: new Set<string>(), silent: false, volume: 0.38,
    voices: 1, levels: new Map<string, number>() };
  const level = (value: unknown, fallback: number) =>
    typeof value === "number" && Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : fallback;
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? "null");
    if (!saved) return defaults;
    return {
      input: typeof saved.input === "string" && saved.input ? saved.input : "auto",
      joined: saved.joined !== false,
      muted: new Set<string>(
        Array.isArray(saved.muted) ? saved.muted.filter((id: unknown) => typeof id === "string") : [],
      ),
      silent: saved.silent === true,
      volume: level(saved.volume, defaults.volume),
      voices: level(saved.voices, 1),
      levels: new Map(Object.entries(saved.levels ?? {}).map(([id, value]) => [id, level(value, 1)])),
    };
  } catch {
    return defaults;
  }
}

export function useRoomAudio(presence: RoomPresenceValue, uid: string, space: string, hasSlot = true) {
  const ctx = useRef<AudioContext | null>(null);
  const voice = useRef<VoiceRoom | null>(null);
  const pose = useRef<RoomPose | null>(null);
  const radio = useRef<{ element: HTMLAudioElement; source: Source } | null>(null);
  const [voiceId, setVoiceId] = useState<string>();
  const [mic, setMic] = useState(false);
  const [pending, setPending] = useState(false);
  const [connected, setConnected] = useState(0);
  const preferencesKey = `shelf.room.audio.${uid}.${space}`;
  const [preferences, setPreferences] = useState(() => readAudioPreferences(preferencesKey));
  const { input, joined, muted, silent, volume, voices, levels } = preferences;
  const [pageActive, setPageActive] = useState(true);
  const [error, setError] = useState("");
  const [enabled, setEnabled] = useState(false);
  const [near, setNear] = useState(false);
  const [dial, setDial] = useState(false);
  const [loop, setLoop] = useState<File | string | null>(null);
  const shared = presence.radio?.station;
  const host = shared === "local" ? presence.radio?.host_user : undefined;
  const hosting = host === uid && !!voiceId && presence.radio?.host_voice === voiceId;
  const station: keyof typeof stations = shared === "local" || shared === "quiet" || shared === "lofi" ? shared : "off";
  const playing = !!loop || station !== "off";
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
    unlock();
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
    try {
      localStorage.setItem(preferencesKey, JSON.stringify({ input, joined, muted: [...muted], silent, volume, voices, levels: Object.fromEntries(levels) }));
    } catch {
      /* Storage may be unavailable. */
    }
  }, [preferencesKey, input, joined, muted, silent, volume, voices, levels]);

  useEffect(() => {
    if (presence.serverTime) offset.current = Date.parse(presence.serverTime) - Date.now();
  }, [presence.serverTime]);
  const locate = useCallback((next: RoomPose) => {
    pose.current = next;
    const close = next.zone === "lounge" && distance(next, radioPoint) <= 2.5;
    setNear(close);
    if (!close) setDial(false);
  }, []);
  const unlock = useCallback(() => {
    if (typeof AudioContext === "undefined") return;
    const context = (ctx.current ??= new AudioContext());
    void context
      .resume()
      .then(() => setEnabled(true))
      .catch(() => setError("Tap again to enable audio."));
  }, []);
  const disconnect = useCallback(() => {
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
      void ctx.current?.suspend();
      setEnabled(false);
    };
    const show = () => setPageActive(true);
    const resumeIfVisible = () => {
      // Do not tear down voice or suspend audio when switching tabs or programs.
      if (!document.hidden && ctx.current && ctx.current.state === "suspended") {
        unlock();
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
      void ctx.current?.close();
      ctx.current = null;
      setEnabled(false);
      setDial(false);
      setNear(false);
    };
  }, [uid, space, disconnect, unlock]);

  // Save the choice to listen, never permission or intent to transmit.
  useEffect(() => {
    if (!pageActive || (!joined && !host && !dial) || !hasSlot || presence.voiceLeaseValid === false) {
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
      const room = new VoiceRoom(ctx.current!, uid, presence.command, setError, setConnected);
      voice.current = room;
      setVoiceId(room.id);
    } catch {
      setError("Voice unavailable. Check your audio settings and try again.");
    }
  }, [pageActive, host, dial, joined, hasSlot, presence.voiceLeaseValid, presence.status, presence.command, uid, space, disconnect, unlock]);

  useEffect(() => {
    if (voiceId && presence.status === "live") voice.current?.sync(host, presence.roster, joined);
  }, [presence.status, presence.roster, voiceId, mic, host, joined, loop]);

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

  const micRequest = useRef(0);
  function leave() {
    setPreferences(old => ({ ...old, joined: false }));
    setError("");
    micRequest.current++;
    voice.current?.setTrack();
    setMic(false);
    setPending(false);
    if (!host) disconnect();
  }
  function join() {
    if (!hasSlot || presence.status !== "live") return;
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
    if (!mic) return startMic(input);
    micRequest.current++;
    voice.current?.setTrack();
    setMic(false);
    setPending(false);
    setError("");
  }
  async function startMic(id: string) {
    const room = voice.current;
    if (!room || !joined || pending) return;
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
    window.addEventListener("pointerdown", unlock, { once: true });
    window.addEventListener("keydown", unlock, { once: true });
    return () => {
      window.removeEventListener("pointerdown", unlock);
      window.removeEventListener("keydown", unlock);
    };
  }, [playing, voiceId, enabled, unlock]);
  useEffect(() => {
    if (loop instanceof File && !hosting) setLoop(null);
  }, [loop, hosting]);

  const tuned = loop ? undefined : presence.radio?.tuned_at;
  const channel = loop ? "personal" : station;
  useEffect(() => {
    if ((loop instanceof File && !hosting) || (!loop && channel === "local")) return;
    if (!playing || !ctx.current || !enabled || (!loop && !tuned)) return;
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
      broadcaster.sync(uid, presence.roster, joined);
    }
    radio.current = { element, source };
    element.loop = true;
    const align = () => {
      if (!tuned) return;
      const elapsed = (Date.now() + offset.current - Date.parse(tuned)) / 1000;
      if (element.duration > 0) element.currentTime = Math.max(0, elapsed) % element.duration;
    };
    element.addEventListener("loadedmetadata", align);
    const failed = () => {
      if (radio.current?.element !== element) return;
      setError(loop ? "Can’t play that audio. Choose a file or a link that allows cross-origin playback." : "Radio paused. Try tuning again.");
      if (broadcaster) void presence.command?.({station:"off"});
      if (loop) setLoop(null);
    };
    element.addEventListener("error", failed);
    void element.play().catch(failed);
    return () => {
      broadcaster?.setMusic();
      radio.current = null;
      source.dispose();
      element.removeEventListener("loadedmetadata", align);
      element.removeEventListener("error", failed);
      element.pause();
      element.removeAttribute("src");
      element.load();
      if (localURL) URL.revokeObjectURL(localURL);
    };
  }, [playing, channel, loop, enabled, tuned, space, hosting]);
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
    unlock();
    setError("");
    if (!near || !(await presence.command?.({ station: next })))
      setError("Move closer to the radio and try again.");
    else setLoop(null);
  }
  return {
    voiceId: joined ? voiceId : undefined,
    transportId: voiceId,
    mic,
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
