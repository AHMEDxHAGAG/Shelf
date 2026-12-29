import {radioPoint, distance as range} from "./roomAudio";
import * as THREE from "three";
import { stairAxes, landing } from "./navigation";
import type { RoomControls } from "./roomControls";
import type { BookPlacement } from "./layout";
import { WHITEBOARD_PLACEMENT } from "./whiteboardStore";

// A small set of projected HTML controls keeps the touch area larger than the
// glyph, without adding a render pass or a text texture for every chair.
const icons = {
  radio: "M3 7H21V20H3ZM4 7L18 2M17 14A3 3 0 1 1 11 14A3 3 0 1 1 17 14M6 11H8M6 15H8",
  whiteboard: "M3 4H21V16H3ZM8 16L6 20M16 16L18 20M7 9H13M7 12H16",
  shelf: "M3 4H7V20H3ZM9 4H13V20H9ZM15 6L18 5L22 19L19 20ZM2 21H22",
  chair: "M5 12V5Q5 3 7 3H17Q19 3 19 5V12M4 12H20V16H4ZM6 16V21M18 16V21",
  book: "M12 6Q8 3 2 4V18Q8 17 12 20Q16 17 22 18V4Q16 3 12 6V20",
  stairs: "M2 20H9V14H15V8H22M4 11L11 4M4 4H11V11",
};

export class RoomHints {
  private buttons: HTMLButtonElement[] = [];
  constructor(private host: HTMLElement) {}

  update(
    camera: THREE.Camera,
    controls: RoomControls,
    walking: boolean,
    books: BookPlacement[],
    pick: (book: BookPlacement) => void,
    hidden: boolean,
    guestMode = false,
    solo = false,
  ) {
    const { clientWidth: width, clientHeight: height } = this.host;
    const placed: THREE.Vector3[] = [];
    const pose = controls.pose;
    const add = (kind: keyof typeof icons, point: THREE.Vector3, label: string, act: () => void) => {
      point.project(camera);
      if (Math.abs(point.x) > 0.92 || Math.abs(point.y) > 0.83 || Math.abs(point.z) > 1) return;
      if (
        placed.some(
          (p) =>
            Math.hypot((p.x - point.x) * width, (p.y - point.y) * height) <
            96,
        )
      )
        return;
      const i = placed.push(point) - 1;
      let btn = this.buttons[i];
      if (!btn) {
        btn = document.createElement("button");
        btn.type = "button";
        btn.className = "library-marker";
        this.host.append(btn);
        this.buttons.push(btn);
      }
      if (btn.dataset.kind !== kind) {
        btn.dataset.kind = kind;
        btn.innerHTML = `<svg aria-hidden="true" viewBox="0 0 24 24"><path d="${icons[kind]}"/></svg>`;
      }
      if (btn.hidden) btn.hidden = false;
      btn.style.transform = `translate3d(${(point.x+1)*width/2}px,${(1-point.y)*height/2}px,0) translate(-50%,-50%)`;
      if (btn.title !== label) {
        btn.setAttribute("aria-label", label);
        btn.title = label;
      }
      btn.onclick = act;
    };
    if (!hidden && walking && pose && pose.seat === undefined && !controls.climbing) {
      const upper = pose.zone === "gallery";
      if (!guestMode && !solo && !upper && range(pose,radioPoint)<6) {
        add("radio",new THREE.Vector3(radioPoint.x,1.25,radioPoint.z),controls.action==="Tune radio"?"Open radio":"Walk to radio",()=>controls.openRadio());
      }
      if (!guestMode && !solo && !upper && Math.hypot(pose.x - WHITEBOARD_PLACEMENT.x, pose.z - WHITEBOARD_PLACEMENT.z) < 8) {
        add(
          "whiteboard",
          new THREE.Vector3(WHITEBOARD_PLACEMENT.x, WHITEBOARD_PLACEMENT.y + 1.85 * WHITEBOARD_PLACEMENT.scale, WHITEBOARD_PLACEMENT.z),
          controls.action === "Use whiteboard" ? "Open whiteboard" : "Walk to whiteboard",
          () => controls.openWhiteboard(),
        );
      }
      for (const x of stairAxes) {
        if (Math.hypot(x - pose.x, pose.z) > 8) continue;
        add(
          "stairs",
          new THREE.Vector3(x, upper ? 3.12 : 1.22, landing(x, upper).z),
          upper ? "Go downstairs" : "Go upstairs",
          () => controls.takeStairs(x),
        );
      }
      const distance = (p: number[]) => Math.hypot(p[0]! - pose.x, p[2]! - pose.z);
      // Project only markers with a clear sightline past the two tall
      // lecterns and other players. No triangle raycasts on walking frames.
      const blocked = (x: number, z: number) => {
        const dx = x - pose.x,
          dz = z - pose.z;
        const behind = (cx: number, cz: number, radius: number) => {
          const t = ((cx - pose.x) * dx + (cz - pose.z) * dz) / (dx * dx + dz * dz);
          return t > 0.04 && t < 0.96 && Math.hypot(pose.x + dx * t - cx, pose.z + dz * t - cz) < radius;
        };
        return (
          (!upper && (behind(2.96, 1.82, 0.42) || behind(10.21, 7.57, 0.42))) ||
          controls.otherPoses.some((p) => (p.zone === "gallery") === upper && behind(p.x, p.z, 0.25))
        );
      };
      let shelfCount = 0;
      if (!guestMode) {
        for (const { bay, x, z } of controls.nearbyShelves) {
          if (shelfCount >= 2) break;
          if (blocked(x,z)) continue;
          const n = placed.length;
          add("shelf", new THREE.Vector3(x, bay.bounds.max[1] - .45, z), "Open " + bay.label,
            () => controls.openShelf(bay.id));
          if (placed.length > n) shelfCount++;
        }
      }
      const chairs = controls.availableSeats.sort((a, b) => distance(a.position) - distance(b.position));
      let count = 0;
      let sofaMarked = false;
      for (const seat of chairs) {
        if (count === 2 || distance(seat.position) > 4.8) break;
        if (sofaMarked && seat.kind === "sofa") continue;
        const point = new THREE.Vector3(...seat.position);
        if (blocked(point.x, point.z)) continue;
        const n = placed.length;
        add("chair", point.clone().setY(seat.seat_surface_y + 0.61), seat.kind === "sofa" ? "Sit on sofa, cushion " + (seat.slot - 35) : "Sit in chair " + (seat.slot + 1), () =>
          controls.chooseChair(seat),
        );
        if (placed.length > n) {
          count++;
          if (seat.kind === "sofa") sofaMarked = true;
        }
      }
    } else if (!hidden && !walking && books.length) {
      const middle = books[Math.floor(books.length / 2)]!;
      const point = new THREE.Vector3(...middle.center);
      point.y = Math.max(...books.map((p) => p.center[1] + p.height / 2)) + 0.033;
      add("book", point, "Pick up " + middle.card.title, () => pick(middle));
    }
    for (let i = placed.length; i < this.buttons.length; i++) if (!this.buttons[i]!.hidden) this.buttons[i]!.hidden = true;
  }

  dispose() {
    for (const btn of this.buttons) btn.remove();
  }
}
