import {radioPoint,distance} from "./roomAudio";
import * as THREE from "three";
import type { ActionKey } from "./actionKey";
import { hasKeyboardOverlay, isEditableTarget } from "@/features/shortcuts/useGlobalShortcuts";
import { RoomWalk, landing, stairAxes, stairPose, movementKeys, type Point, type RoomPose } from "./navigation";
import type { RoomManifest, SeatAnchor } from "./manifest";
import type { LibraryReaderManager } from "./readerManager";
import type { PresenceEntry } from "./useRoomPresence";
import { WHITEBOARD_PLACEMENT, whiteboardStandPoint } from "./whiteboardStore";

export interface Player {
  id: string;
  slot: number | null;
  reading: boolean;
  firstPerson: boolean;
  looking?: boolean;
  pdfReading?: boolean;
  carrying?: boolean;
  serverTime: string | null;
}

export type RoomAction = "Tune radio" | "Use whiteboard" | "Sit" | "Sit on sofa" | "Open shelf" | "Go upstairs" | "Go downstairs" | "Finish climb";


interface Actions {
  guestMode?: boolean;
  radio?: () => void;
  whiteboard?: () => void;
  shelf?: (id: string) => void;
  actionKey?: () => ActionKey;
  orientView?: (yaw: number, pitch: number) => void;
  publish: (pose: RoomPose) => void;
  sync: () => void;
  bayFocused?: () => boolean;
  isThirdPerson?: () => boolean;
  walkView: (faceAisle?: boolean) => void;
  climb?: (x: number, upper: boolean) => void;
  footstep?: (soft: boolean) => void;
  readView: (seat: SeatAnchor | null) => void;
  stand: () => void;
}

function movementKey(e: KeyboardEvent): string {
  if (e.key.startsWith("Arrow")) return e.key;
  if (e.code) return e.code;
  const lower = e.key.toLowerCase();
  if (lower === "w" || lower === "a" || lower === "s" || lower === "d") {
    return "Key" + lower.toUpperCase();
  }
  return "";
}

function isModifierKey(key: string): boolean {
  return key === "Meta" || key === "Control" || key === "Alt";
}

export class RoomControls {
  private player?: Player;
  private walk?: RoomWalk;
  private keys = new Set<string>();
  private stick?: Point;
  private blocked = false;
  private bubbles = new Map<string, HTMLDivElement>();
  private typingBubbles = new Map<string, HTMLDivElement>();
  private typingTimers = new Map<string, number>();
  otherPoses: RoomPose[] = [];
  private busy = new Set<number>();
  private pendingSpawn?: { point: Point; yaw: number; upper: boolean };
  private stairTarget?: number;
  private approachingRadio = false;
  private approachingWhiteboard = false;
  private fast = false;
  private stride = 0;
  private autoSeat?: SeatAnchor;
  private flight?: { axis: number; progress: number; ascending: boolean; start: Point };
  get climbing() { return Boolean(this.flight); }

  stop() { this.clear(); }

  constructor(
    private host: HTMLElement,
    private room: RoomManifest,
    private readers: LibraryReaderManager,
    private actions: Actions,
  ) {
    window.addEventListener("keydown", this.down, true);
    window.addEventListener("keyup", this.up, true);
    window.addEventListener("blur", this.clear);
    window.addEventListener("contextmenu", this.clear);
    window.addEventListener("pagehide", this.clear);
    document.addEventListener("focusin", this.focus);
    document.addEventListener("visibilitychange", this.clear);
  }

  private clear = () => {
    this.stick = undefined;
    this.fast = false;
    this.keys.clear();
    this.approachingRadio = false;
    this.approachingWhiteboard = false;
    this.stairTarget = undefined;
    this.walk?.cancel();
    this.autoSeat = undefined;
    this.stride = 0;
  };
  private focus = (e: FocusEvent) => {
    if (isEditableTarget(e.target)) this.clear();
  };
  private up = (e: KeyboardEvent) => {
    if (e.key === "Shift" || e.code.startsWith("Shift")) this.fast = false;
    if (isModifierKey(e.key)) {
      this.keys.clear();
      return;
    }
    const normalized = movementKey(e);
    if (normalized) this.keys.delete(normalized);
    if (e.code) this.keys.delete(e.code);
    if (e.key) this.keys.delete(e.key);
    if (e.key.length === 1) this.keys.delete("Key" + e.key.toUpperCase());
  };
  private down = (e: KeyboardEvent) => {
    if (e.key === "Shift" || e.code.startsWith("Shift")) this.fast = true;
    if (isModifierKey(e.key) && this.keys.size) {
      this.keys.clear();
      return;
    }
    const code = movementKey(e);
    if (
      !this.walk ||
      this.blocked ||
      this.player?.firstPerson ||
      e.defaultPrevented ||
      e.altKey ||
      e.metaKey ||
      e.ctrlKey ||
      e.isComposing ||
      isEditableTarget(e.target) ||
      hasKeyboardOverlay(false) ||
      (this.walk.pose.seat !== undefined && document.querySelector(".library-sheet")) ||
      (e.target instanceof Element && e.target.closest('.library-sheet:not([data-library-bay], [data-sheet="people"]), .library-chat-panel, .library-emote-panel, .library-music-mini, .library-music-mini'))
    )
      return;
    if (code.startsWith("Arrow") && this.actions.bayFocused?.() &&
      e.target instanceof Element && e.target.closest("[data-bay-book], [data-row]")) return;
    if (movementKeys.has(code)) {
      if (e.shiftKey) this.fast = true;
      e.preventDefault();
      // Repeats from a held movement key must not pop us out of a chair
      // after E, or restart walking after closing chat or switching tabs.
      if (e.repeat) return;
      this.stick = undefined;
      if (!this.keys.size) {
        if (this.walk.pose.seat !== undefined) this.useSeat();
        this.actions.walkView(true);
      }
      // Cancel immediately, even if a quick tap ends before the next frame.
      this.walk.cancel();
      this.approachingRadio = false;
      this.approachingWhiteboard = false;
      this.autoSeat = undefined;
      this.stairTarget = undefined;
      this.keys.add(code);
    } else if (
      !e.repeat &&
      (e.code === "Key" + (this.actions.actionKey?.() ?? "E") || (e.key === "Escape" && this.walk.pose.seat !== undefined))
    ) {
      if (this.interact()) e.preventDefault();
    }
  };

  get nearbyShelves() {
    if (!this.walk || this.flight) return [];
    const { x, z } = this.walk.pose;
    const upper = this.walk.upstairs;
    return this.room.bays.filter(b => (b.level === "upper") === upper).map(bay => {
      const { min, max } = bay.bounds;
      const bx = bay.axis === "X" ? (min[0] + max[0]) / 2 : max[0];
      const bz = bay.axis === "X" ? max[2] : (min[2] + max[2]) / 2;
      return { bay, x: bx, z: bz, distance: Math.hypot(bx - x, bz - z) };
    }).filter(b => b.distance < 7).sort((a,b) => a.distance - b.distance);
  }

  get action(): RoomAction | null {
    if (this.flight) return "Finish climb";
    if (!this.walk || this.walk.pose.seat !== undefined) return null;
    if (this.nearStairs !== undefined) return this.walk.upstairs ? "Go downstairs" : "Go upstairs";
    if (!this.actions.guestMode && this.walk.pose.zone === "lounge" && distance(this.walk.pose,radioPoint) <= 2.5) return "Tune radio";
    if (!this.actions.guestMode && !this.walk.upstairs && Math.hypot(this.walk.pose.x - WHITEBOARD_PLACEMENT.x, this.walk.pose.z - WHITEBOARD_PLACEMENT.z) <= WHITEBOARD_PLACEMENT.interactRange) {
      return "Use whiteboard";
    }
    const near = this.walk.nearest(this.busy);
    if (near) return near.kind === "sofa" ? "Sit on sofa" : "Sit";
    const shelf = this.nearbyShelves[0];
    return shelf && shelf.distance <= 1.68 ? "Open shelf" : null;
  }

  openRadio() {
    if (!this.walk || this.blocked || this.flight) return;
    if (this.action === "Tune radio") { this.clear(); this.actions.radio?.(); }
    else {
      this.tap(new THREE.Vector3(radioPoint.x, .01, 7.15));
      this.approachingRadio = this.walk.moving;
    }
  }

  openWhiteboard() {
    if (!this.walk || this.blocked || this.flight) return;
    if (this.action === "Use whiteboard" || this.walk.upstairs) {
      this.clear();
      this.actions.whiteboard?.();
    } else {
      const stand = whiteboardStandPoint();
      this.tap(new THREE.Vector3(stand.x, WHITEBOARD_PLACEMENT.y, stand.z));
      this.approachingWhiteboard = this.walk.moving;
    }
  }

  openShelf(id: string) {
    this.clear();
    this.actions.shelf?.(id);
  }

  interact() {
    if (this.blocked || this.player?.firstPerson) return false;
    if (this.flight) {
      this.finishFlight(this.flight.axis, this.flight.ascending);
    } else if (this.nearStairs !== undefined) {
      this.takeStairs(this.nearStairs);
    } else if (this.action === "Tune radio") {
      this.openRadio();
    } else if (this.action === "Use whiteboard") {
      this.openWhiteboard();
    } else if (this.action === "Open shelf") {
      this.openShelf(this.nearbyShelves[0]!.bay.id);
    } else return this.useSeat();
    return true;
  }

  pause(value: boolean) {
    this.blocked = value;
    if (value) this.clear();
  }

  private pickDeskSeat(currentSeat?: number): SeatAnchor {
    const current = currentSeat !== undefined
      ? this.room.seats.find((s) => s.slot === currentSeat)
      : undefined;
    if (current && !this.busy.has(current.slot)) {
      return current;
    }
    return (
      this.room.seats.find((s) => s.kind === "windsor" && !this.busy.has(s.slot)) ??
      this.room.seats.find((s) => !this.busy.has(s.slot)) ??
      this.room.seats[0]!
    );
  }

  sync(player: Player, roster: PresenceEntry[]) {
    const prev = this.player;
    this.player = player;
    if (player.slot == null) { this.clear(); this.flight = undefined; this.walk = undefined; }
    else if (prev?.id !== player.id || prev.slot !== player.slot) {
      this.clear();
      this.flight = undefined;
      this.walk = new RoomWalk(this.room, player.slot);
      if (this.pendingSpawn) {
        this.walk.spawnNear(this.pendingSpawn.point, this.pendingSpawn.yaw, this.pendingSpawn.upper);
        this.pendingSpawn = undefined;
      }
      this.publishPose();
    }
    const walk = this.walk;
    const prevSeat = walk?.pose.seat;
    if (prev && prev.carrying !== player.carrying && walk) this.publishPose();
    this.busy.clear();
    this.otherPoses = [];
    for (const entry of roster) {
      if (entry.user_id === player.id) continue;
      if (entry.pose) this.otherPoses.push(entry.pose);
      const slot = entry.pose?.seat ?? (entry.state === "reading" ? entry.slot : null);
      if (slot != null) this.busy.add(slot);
    }
    const currentSeatObj = walk?.pose.seat !== undefined
      ? this.room.seats.find((s) => s.slot === walk.pose.seat)
      : undefined;
    const needDeskSeat =
      player.firstPerson &&
      !currentSeatObj;
    if (walk && (needDeskSeat || (player.reading && walk.pose.seat === undefined))) {
      this.clear();
      this.flight = undefined;
      const seat = player.firstPerson
        ? this.pickDeskSeat(walk.pose.seat)
        : (currentSeatObj && !this.busy.has(currentSeatObj.slot)
            ? currentSeatObj
            : this.pickDeskSeat(walk.pose.seat));
      walk.sit(seat);
      this.publishPose();
    } else if (walk && !player.reading && prev?.reading) {
      walk.stand();
      this.publishPose();
    }
    // When two clients claim the same chair before a poll, the lower
    // member slot wins. Follow the resolved seat in first person as well.
    const claimed = walk?.pose.seat;
    const lostSeat =
      claimed !== undefined &&
      roster.some(
        (entry) =>
          entry.user_id !== player.id &&
          entry.slot != null &&
          player.slot != null &&
          entry.slot < player.slot &&
          entry.pose?.seat === claimed,
      );
    if (walk && lostSeat) {
      walk.stand();
      const alternate = player.firstPerson
        ? this.pickDeskSeat()
        : (this.room.seats.find((seat) => !this.busy.has(seat.slot)) ?? this.pickDeskSeat());
      if (player.reading) walk.sit(alternate);
      this.publishPose();
    }
    const seatMovedInFirstPerson =
      player.firstPerson && Boolean(prev?.firstPerson) && walk?.pose.seat !== prevSeat;
    if (
      player.firstPerson !== Boolean(prev?.firstPerson) ||
      (lostSeat && player.firstPerson) ||
      seatMovedInFirstPerson
    ) {
      this.clear();
      const seated = this.room.seats.find(seat => seat.slot === walk?.pose.seat);
      this.actions.readView(player.firstPerson ? seated ?? this.pickDeskSeat() : null);
    }
    const active = new Set<string>();
    for (const entry of roster) {
      if (!entry.message || !entry.message_until || entry.state === "reading" || entry.user_id === player.id || player.firstPerson) continue;
      const ms = Date.parse(entry.message_until) - Date.parse(player.serverTime ?? "");
      if (!(ms > 0)) continue;
      active.add(entry.user_id);
      const old = this.bubbles.get(entry.user_id);
      if (old?.dataset.until === entry.message_until) continue;
      old?.remove();
      const bubble = document.createElement("div");
      bubble.className = "library-speech";
      bubble.setAttribute("role", "status");
      bubble.dir = "auto";
      bubble.dataset.until = entry.message_until;
      bubble.textContent = entry.message;
      bubble.style.animationDuration = Math.min(10000, ms) + "ms";
      this.host.append(bubble);
      this.bubbles.set(entry.user_id, bubble);
    }
    for (const [id, el] of this.bubbles)
      if (!active.has(id)) {
        el.remove();
        this.bubbles.delete(id);
      }
    const activeTyping = new Set<string>();
    const serverNow = Date.parse(player.serverTime ?? "");
    for (const entry of roster) {
      if (!entry.typing_until || entry.state === "reading" || entry.user_id === player.id || player.firstPerson) continue;
      const ms = Date.parse(entry.typing_until) - serverNow;
      if (!(ms > 0)) continue;
      activeTyping.add(entry.user_id);
      const old = this.typingBubbles.get(entry.user_id);
      if (old?.dataset.until === entry.typing_until) continue;
      this.clearTyping(entry.user_id);
      const indicator = document.createElement("div");
      indicator.className = "library-typing";
      indicator.setAttribute("role", "status");
      indicator.dataset.until = entry.typing_until;
      indicator.dataset.userId = entry.user_id;
      const label = document.createElement("span");
      label.className = "sr-only";
      label.textContent = "Typing";
      indicator.append(label);
      for (let i = 0; i < 3; i++) {
        const dot = document.createElement("span");
        dot.className = "library-typing-dot";
        dot.setAttribute("aria-hidden", "true");
        indicator.append(dot);
      }
      this.host.append(indicator);
      this.typingBubbles.set(entry.user_id, indicator);
      const timer = window.setTimeout(() => this.clearTyping(entry.user_id), Math.min(10000, ms));
      this.typingTimers.set(entry.user_id, timer);
    }
    for (const id of [...this.typingBubbles.keys()]) {
      if (!activeTyping.has(id)) this.clearTyping(id);
    }
    // Never feed delayed server samples back into the local controls.
    return roster.map((e) =>
      e.user_id === player.id && walk
        ? { ...e, pose: this.publishedPose(walk.pose), state: player.reading ? ("reading" as const) : ("browsing" as const) }
        : e,
    );
  }

  turn(yaw: number) {
    if (!this.walk || !this.player || this.walk.pose.seat !== undefined || this.walk.pose.yaw === yaw) return;
    this.walk.pose = { ...this.walk.pose, yaw };
    this.readers.move(this.player.id, this.publishedPose(this.walk.pose));
    this.publishPose();
  }

  get pose() { return this.walk?.pose; }

  get deskBearing() {
    const walk = this.walk;
    const seat = walk?.nearest(this.busy, false, Infinity);
    if (!walk || !seat) return undefined;
    return Math.atan2(seat.position[0] - walk.pose.x, seat.position[2] - walk.pose.z);
  }

  get canSit() {
    return this.walk?.pose.seat === undefined && Boolean(this.walk?.nearest(this.busy));
  }

  get availableSeats() {
    return this.room.seats.filter(s => !this.busy.has(s.slot) && (s.floor_y > 2) === this.walk?.upstairs);
  }

  get nearStairs() {
    const walk = this.walk;
    if (!walk || walk.pose.seat !== undefined) return;
    return stairAxes.find(x => Math.hypot(x - walk.pose.x, landing(x, walk.upstairs).z - walk.pose.z) < 1);
  }

  takeStairs(x: number) {
    const walk = this.walk;
    if (!walk || this.blocked || this.player?.firstPerson || !stairAxes.includes(x)) return;
    this.clear();
    walk.stand();
    this.actions.walkView();
    if (this.flight) {
      this.finishFlight(this.flight.axis, this.flight.ascending);
      return;
    }
    if (this.nearStairs !== x) {
      this.stairTarget = x;
      walk.walkTo(landing(x, walk.upstairs));
      return;
    }
    this.finishFlight(x, !walk.upstairs);
  }

  private finishFlight(x: number, upper: boolean) {
    this.flight = undefined;
    this.spawnAtShelf(landing(x, upper), upper ? Math.PI / 2 : 0, upper);
    this.actions.climb?.(x, upper);
    this.actions.sync();
  }

  spawnAtShelf(point: Point, yaw: number, upper = false) {
    if (!this.walk) {
      this.pendingSpawn = { point, yaw, upper };
      return;
    }
    this.clear();
    this.flight = undefined;
    this.walk.spawnNear(point, yaw, upper);
    this.readers.move(this.player!.id, this.publishedPose(this.walk.pose));
    this.publishPose();
  }

  private publishedPose(pose: RoomPose): RoomPose {
    return this.player?.carrying && pose.seat === undefined ? { ...pose, carrying: true } : pose;
  }

  private publishPose() {
    if (this.walk) this.actions.publish(this.publishedPose(this.walk.pose));
  }

  useSeat() {
    const walk = this.walk;
    if (!walk || this.blocked || this.player?.firstPerson) return false;
    const near = walk.nearest(this.busy);
    if (walk.pose.seat !== undefined) {
      walk.stand();
      if (this.player?.reading) this.actions.stand();
    } else if (near) {
      this.actions.walkView();
      walk.sit(near);
    }
    else return false;
    this.clear();
    this.publishPose();
    this.actions.sync();
    return true;
  }

  standUp(): boolean {
    const walk = this.walk;
    if (!walk || walk.pose.seat === undefined) return false;
    walk.stand();
    if (this.player?.reading) this.actions.stand();
    this.clear();
    this.publishPose();
    this.actions.sync();
    return true;
  }

  chooseChair(seat: SeatAnchor) {
    if (this.flight || this.busy.has(seat.slot) || !this.walk || this.blocked || this.player?.firstPerson) return;
    this.clear();
    this.tap(new THREE.Vector3(...seat.position));
    this.autoSeat = seat;
  }

  tap(point: THREE.Vector3) {
    if (!this.walk || this.player?.firstPerson || this.blocked || this.flight) return;
    // A tap replaces any pending route, even if every cushion is taken.
    this.clear();
    if (!this.walk.upstairs && point.y > .2 && point.y < 1 && Math.abs(point.x - 7.55) < 1.19 && Math.abs(point.z - 9.72) < .53) {
      const sofa = this.availableSeats.filter(s => s.kind === "sofa")
        .sort((a,b) => Math.abs(a.position[0] - point.x) - Math.abs(b.position[0] - point.x))[0];
      if (!sofa) return;
      if (this.walk.pose.seat !== undefined) this.useSeat();
      this.autoSeat = sofa;
      this.walk.walkTo({ x: sofa.position[0], z: sofa.position[2] });
    } else {
      if (this.walk.pose.seat !== undefined) this.useSeat();
      this.walk.walkTo(point);
    }
    this.actions.walkView();
  }

  setStick(x: number, z: number) {
    if ((!x && !z) || !Number.isFinite(x) || !Number.isFinite(z)) {
      this.stick = undefined;
      return;
    }
    if (!this.walk || this.blocked || this.player?.firstPerson || this.walk.pose.seat !== undefined ||
        hasKeyboardOverlay(false) || isEditableTarget(document.activeElement)) {
      this.stick = undefined;
      return;
    }
    if (!this.stick) {
      this.clear();
      this.actions.walkView(true);
    }
    this.stick = { x, z };
  }

  get hasMovementInput() {
    return !!this.stick || this.keys.size > 0 || !!this.walk?.moving;
  }

  get isAutoPathing() {
    return Boolean(this.walk?.moving) && this.keys.size === 0;
  }

  step(camera: THREE.Camera, dt: number) {
    if (!this.walk || !this.player || this.blocked || this.player.firstPerson) return;
    if (this.approachingRadio && !this.walk.moving) {
      this.approachingRadio = false;
      if (this.action === "Tune radio" && !this.keys.size) {
        const { x, z } = this.walk.pose;
        this.walk.pose.yaw = Math.atan2(radioPoint.x - x, radioPoint.z - z);
        this.actions.orientView?.(this.walk.pose.yaw, -.73);
        this.publishPose();
        return this.walk.pose;
      }
    }
    if (this.approachingWhiteboard && !this.walk.moving) {
      this.approachingWhiteboard = false;
      if (!this.keys.size && Math.hypot(this.walk.pose.x - WHITEBOARD_PLACEMENT.x, this.walk.pose.z - WHITEBOARD_PLACEMENT.z) <= WHITEBOARD_PLACEMENT.interactRange + 0.4) {
        const stand = whiteboardStandPoint();
        this.walk.pose.yaw = stand.yaw;
        this.actions.orientView?.(stand.yaw, -0.14);
        this.publishPose();
        this.actions.whiteboard?.();
        return this.walk.pose;
      }
    }
    if (this.autoSeat && !this.walk.moving) {
      const seat = this.autoSeat;
      this.autoSeat = undefined;
      if (this.walk.nearest(this.busy)?.slot === seat.slot) this.useSeat();
      return;
    }
    if (this.keys.size) {
      this.stairTarget = undefined;
      this.approachingRadio = false;
      this.approachingWhiteboard = false;
    }
    if (this.stairTarget !== undefined && !this.walk.moving) {
      const target = this.stairTarget;
      this.stairTarget = undefined;
      if (this.nearStairs === target) this.takeStairs(target);
      return;
    }
    if (!this.hasMovementInput) return;
    const before = this.walk.pose;
    const forward = camera.getWorldDirection(new THREE.Vector3());
    const input = this.stick ? -this.stick.z : Number(this.keys.has("KeyW") || this.keys.has("ArrowUp")) -
      Number(this.keys.has("KeyS") || this.keys.has("ArrowDown"));
    const axis = this.nearStairs;
    // Walk into the landing facing the flight. W follows the treads. S backs
    // out along exactly the same steps, and releasing both keys stops in place.
    if (!this.flight && axis !== undefined && input > 0 &&
        Math.abs(before.z - landing(axis, this.walk.upstairs).z) < .47 &&
        Math.abs(before.x - axis) < .8 && (this.walk.upstairs ? forward.z : -forward.z) > .55) {
      const ascending = !this.walk.upstairs;
      this.flight = { axis, ascending, progress: ascending ? 0 : 1, start: before };
      this.walk.cancel();
    }
    if (this.flight) {
      if (!input) return;
      const f = this.flight;
      const sign = f.ascending ? 1 : -1;
      f.progress = THREE.MathUtils.clamp(f.progress + input * sign * Math.min(dt, .1) / 4.2, 0, 1);
      const p = stairPose(f.axis, f.progress);
      const blend = Math.max(0, 1 - (f.ascending ? f.progress : 1 - f.progress) / .18);
      const entry = landing(f.axis, !f.ascending);
      p.x += (f.start.x - entry.x) * blend;
      p.z += (f.start.z - entry.z) * blend;
      p.yaw = f.ascending ? Math.PI : 0;
      if (f.progress === 0 || f.progress === 1) {
        const upper = f.progress === 1;
        this.flight = undefined;
        this.walk.spawnNear(landing(f.axis, upper), p.yaw, upper);
      } else this.walk.pose = p;
      this.actions.orientView?.(p.yaw, f.ascending ? -.15 : -.47);
    } else if (!this.walk.advance(this.keys, Math.atan2(-forward.x, -forward.z), dt, this.fast, this.stick)) return;
    const { x, z, zone } = this.walk.pose;
    this.stride += Math.hypot(x - before.x, z - before.z);
    if (this.stride >= .72) {
      this.stride %= .72;
      this.actions.footstep?.(zone !== "gallery" && ((z < 1.14 && x < 12) ||
        (z > 1.76 && z < 6.1 && x > 2.8 && x < 13) || (z > 8.8 && x > 4.8 && x < 10.5) ||
        Math.hypot(x - 16.42, z - 5.24) < 2.08));
    }
    // In first-person, align avatar yaw to camera look; in third-person, let
    // the avatar naturally face its movement direction from RoomWalk.advance.
    if (!this.flight && before.stair === undefined && !this.actions.isThirdPerson?.()) {
      this.walk.pose.yaw = Math.atan2(forward.x, forward.z);
    }
    this.readers.move(this.player.id, this.publishedPose(this.walk.pose));
    this.publishPose();
    return this.walk.pose;
  }

  private clearTyping(userId: string) {
    const timer = this.typingTimers.get(userId);
    if (timer !== undefined) {
      window.clearTimeout(timer);
      this.typingTimers.delete(userId);
    }
    const el = this.typingBubbles.get(userId);
    if (el) {
      el.remove();
      this.typingBubbles.delete(userId);
    }
  }

  project(camera: THREE.Camera) {
    if (!this.bubbles.size && !this.typingBubbles.size) return;
    const hostWidth = this.host.clientWidth;
    const hostHeight = this.host.clientHeight;
    const clampY = (el: HTMLElement, rawTopPct: number, padTop: number) => {
      if (hostHeight > 0) {
        const elHeight = Math.max(36, el.offsetHeight + 16);
        const minTop = Math.min(hostHeight - 40, Math.max(padTop, elHeight + 56));
        const maxTop = Math.max(minTop, hostHeight - 72);
        return `${Math.max(minTop, Math.min(maxTop, (rawTopPct / 100) * hostHeight))}px`;
      }
      return `${Math.max(16, Math.min(84, rawTopPct))}%`;
    };
    const place = (el: HTMLElement, point: THREE.Vector3 | null, padTop = 84, extraOffsetPx = 0) => {
      point?.project(camera);
      const hidden = !point || Math.abs(point.z) > 1 || Math.abs(point.x) > 1 || Math.abs(point.y) > 1;
      if (hidden !== el.hidden) el.hidden = hidden;
      if (!point || el.hidden) return;
      const rawLeftPct = (point.x + 1) * 50;
      const rawTopPct = (1 - point.y) * 50;
      if (hostWidth > 0 && hostHeight > 0) {
        const halfW = Math.max(48, Math.min(el.offsetWidth / 2 + 12, hostWidth * 0.4));
        const pxX = Math.max(halfW, Math.min(hostWidth - halfW, (rawLeftPct / 100) * hostWidth));
        const adjustedTopPct = extraOffsetPx ? rawTopPct - (extraOffsetPx / hostHeight) * 100 : rawTopPct;
        el.style.translate = `${pxX}px ${clampY(el, adjustedTopPct, padTop)}`;
        el.style.left = el.style.top = "0px";
        return;
      } else {
        el.style.left = `${Math.max(12, Math.min(88, rawLeftPct))}%`;
      }
      el.style.top = clampY(el, rawTopPct, padTop);
    };
    for (const [id, el] of this.bubbles) place(el, this.readers.head(id), 128);
    for (const [id, el] of this.typingBubbles) {
      const bubble = this.bubbles.get(id);
      const lift = bubble && !bubble.hidden ? Math.max(40, bubble.offsetHeight + 10) : 0;
      el.dataset.aboveBubble = lift > 0 ? "true" : "false";
      place(el, this.readers.head(id), 128, lift);
    }
  }

  dispose() {
    for (const el of this.bubbles.values()) el.remove();
    for (const id of [...this.typingBubbles.keys()]) this.clearTyping(id);
    window.removeEventListener("keydown", this.down, true);
    window.removeEventListener("keyup", this.up, true);
    window.removeEventListener("blur", this.clear);
    window.removeEventListener("contextmenu", this.clear);
    window.removeEventListener("pagehide", this.clear);
    document.removeEventListener("focusin", this.focus);
    document.removeEventListener("visibilitychange", this.clear);
  }
}
