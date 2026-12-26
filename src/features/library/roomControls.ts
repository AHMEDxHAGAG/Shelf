import * as THREE from "three";
import { hasKeyboardOverlay, isEditableTarget } from "@/features/shortcuts/useGlobalShortcuts";
import { RoomWalk, movementKeys, type Point, type RoomPose } from "./navigation";
import type { RoomManifest, SeatAnchor } from "./manifest";
import type { LibraryReaderManager } from "./readerManager";
import type { PresenceEntry } from "./useRoomPresence";

export interface Player {
  id: string;
  slot: number | null;
  reading: boolean;
  firstPerson: boolean;
  pdfReading?: boolean;
  carrying?: boolean;
  serverTime: string | null;
}

interface Actions {
  publish: (pose: RoomPose) => void;
  sync: () => void;
  bayFocused?: () => boolean;
  walkView: () => void;
  readView: (seat: SeatAnchor | null) => void;
  stand: () => void;
}

export class RoomControls {
  private player?: Player;
  private walk?: RoomWalk;
  private keys = new Set<string>();
  private blocked = false;
  private bubbles = new Map<string, HTMLDivElement>();
  private busy = new Set<number>();
  private pendingSpawn?: { point: Point; yaw: number };

  constructor(
    private host: HTMLElement,
    private room: RoomManifest,
    private readers: LibraryReaderManager,
    private actions: Actions,
  ) {
    window.addEventListener("keydown", this.down, true);
    window.addEventListener("keyup", this.up);
    window.addEventListener("blur", this.clear);
    document.addEventListener("focusin", this.focus);
    document.addEventListener("visibilitychange", this.clear);
  }

  private clear = () => {
    this.keys.clear();
    this.walk?.cancel();
  };
  private focus = (e: FocusEvent) => {
    if (isEditableTarget(e.target)) this.clear();
  };
  private up = (e: KeyboardEvent) => {
    this.keys.delete(e.code);
  };
  private down = (e: KeyboardEvent) => {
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
      (e.target instanceof Element && e.target.closest(".library-sheet:not([data-library-bay]), .library-chat-panel"))
    )
      return;
    if (e.code.startsWith("Arrow") && this.actions.bayFocused?.() &&
      e.target instanceof Element && e.target.closest("[data-bay-book], [data-library-bay]")) return;
    if (movementKeys.has(e.code)) {
      e.preventDefault();
      // Repeats from a held movement key must not pop us out of a chair
      // after E, or restart walking after closing chat or switching tabs.
      if (e.repeat) return;
      if (!this.keys.size) {
        if (this.walk.pose.seat !== undefined) this.useSeat();
        this.actions.walkView();
      }
      this.keys.add(e.code);
    } else if (
      !e.repeat &&
      (e.code === "KeyE" || (e.key === "Escape" && this.walk.pose.seat !== undefined))
    ) {
      if (this.useSeat()) e.preventDefault();
    }
  };

  pause(value: boolean) {
    this.blocked = value;
    if (value) this.clear();
  }

  private pickDeskSeat(currentSeat?: number): SeatAnchor {
    const current = currentSeat !== undefined
      ? this.room.seats.find((s) => s.slot === currentSeat)
      : undefined;
    if (current && current.kind === "windsor" && !this.busy.has(current.slot)) {
      return current;
    }
    return (
      this.room.seats.find((s) => s.kind === "windsor" && !this.busy.has(s.slot)) ??
      this.room.seats.find((s) => s.kind === "windsor") ??
      this.room.seats[0]!
    );
  }

  sync(player: Player, roster: PresenceEntry[]) {
    const prev = this.player;
    this.player = player;
    if (player.slot == null) this.walk = undefined;
    else if (prev?.id !== player.id || prev.slot !== player.slot) {
      this.walk = new RoomWalk(this.room, player.slot);
      if (this.pendingSpawn) {
        this.walk.spawnNear(this.pendingSpawn.point, this.pendingSpawn.yaw);
        this.pendingSpawn = undefined;
      }
      this.publishPose();
    }
    const walk = this.walk;
    const prevSeat = walk?.pose.seat;
    if (prev && prev.carrying !== player.carrying && walk) this.publishPose();
    this.busy.clear();
    for (const entry of roster) {
      if (entry.user_id === player.id) continue;
      const slot = entry.pose?.seat ?? (entry.state === "reading" ? entry.slot : null);
      if (slot != null) this.busy.add(slot);
    }
    const currentSeatObj = walk?.pose.seat !== undefined
      ? this.room.seats.find((s) => s.slot === walk.pose.seat)
      : undefined;
    const needDeskSeat =
      player.firstPerson &&
      (!currentSeatObj || currentSeatObj.kind !== "windsor");
    if (walk && (needDeskSeat || (player.reading && walk.pose.seat === undefined))) {
      this.clear();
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
    const seat = walk?.nearest(this.busy, true, Infinity);
    if (!walk || !seat) return undefined;
    return Math.atan2(seat.position[0] - walk.pose.x, seat.position[2] - walk.pose.z);
  }

  get canSit() {
    return this.walk?.pose.seat === undefined && Boolean(this.walk?.nearest(this.busy, this.player?.carrying));
  }

  spawnAtShelf(point: Point, yaw: number) {
    if (!this.walk) {
      this.pendingSpawn = { point, yaw };
      return;
    }
    this.clear();
    this.walk.spawnNear(point, yaw);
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
    const near = walk.nearest(this.busy, this.player?.carrying);
    if (walk.pose.seat !== undefined) {
      walk.stand();
      if (this.player?.reading) this.actions.stand();
    } else if (near) {
      this.actions.walkView();
      walk.sit(near);
    }
    else return false;
    this.keys.clear();
    this.publishPose();
    this.actions.sync();
    return true;
  }

  standUp(): boolean {
    const walk = this.walk;
    if (!walk || walk.pose.seat === undefined) return false;
    walk.stand();
    if (this.player?.reading) this.actions.stand();
    this.keys.clear();
    this.publishPose();
    this.actions.sync();
    return true;
  }

  tap(point: THREE.Vector3) {
    if (!this.walk || this.player?.firstPerson || this.blocked) return;
    if (this.walk.pose.seat !== undefined) this.useSeat();
    this.walk.walkTo(point);
    this.actions.walkView();
  }

  step(camera: THREE.Camera, dt: number) {
    if (!this.walk || !this.player || this.blocked || this.player.firstPerson) return;
    const forward = camera.getWorldDirection(new THREE.Vector3());
    if (!this.walk.advance(this.keys, Math.atan2(-forward.x, -forward.z), dt)) return;
    // A tap route can curve around furniture without rotating the camera.
    this.walk.pose.yaw = Math.atan2(forward.x, forward.z);
    this.readers.move(this.player.id, this.publishedPose(this.walk.pose));
    this.publishPose();
    return this.walk.pose;
  }

  project(camera: THREE.Camera) {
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
    const place = (el: HTMLElement, point: THREE.Vector3 | null, padTop = 84) => {
      point?.project(camera);
      el.hidden = !point || Math.abs(point.z) > 1 || Math.abs(point.x) > 1 || Math.abs(point.y) > 1;
      if (!point || el.hidden) return;
      const rawLeftPct = (point.x + 1) * 50;
      const rawTopPct = (1 - point.y) * 50;
      if (hostWidth > 0 && hostHeight > 0) {
        const halfW = Math.max(48, Math.min(el.offsetWidth / 2 + 12, hostWidth * 0.4));
        const pxX = Math.max(halfW, Math.min(hostWidth - halfW, (rawLeftPct / 100) * hostWidth));
        el.style.left = `${pxX}px`;
      } else {
        el.style.left = `${Math.max(12, Math.min(88, rawLeftPct))}%`;
      }
      el.style.top = clampY(el, rawTopPct, padTop);
    };
    for (const [id, el] of this.bubbles) place(el, this.readers.head(id), 128);
  }

  dispose() {
    for (const el of this.bubbles.values()) el.remove();
    window.removeEventListener("keydown", this.down, true);
    window.removeEventListener("keyup", this.up);
    window.removeEventListener("blur", this.clear);
    document.removeEventListener("focusin", this.focus);
    document.removeEventListener("visibilitychange", this.clear);
  }
}
