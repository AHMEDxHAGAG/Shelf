import garden from "./garden.json";
import type { components } from "@/api/generated/schema";
import { GALLERY_Y, type RoomManifest, type SeatAnchor } from "./manifest";
import { whiteboardFootprint } from "./whiteboardStore";

export type RoomPose = components["schemas"]["RoomPose"];
export type Point = Pick<RoomPose, "x" | "z">;
type Footprint = [number, number, number, number]; // center x,z and full width,depth
export const movementKeys = new Set([
  "KeyW",
  "KeyA",
  "KeyS",
  "KeyD",
  "ArrowUp",
  "ArrowLeft",
  "ArrowDown",
  "ArrowRight",
]);

export function direction(keys: ReadonlySet<string>, yaw: number, stick?: Point) {
  const held = (a: string, b: string) => Number(keys.has(a) || keys.has(b));
  const right = stick?.x ?? held("KeyD", "ArrowRight") - held("KeyA", "ArrowLeft");
  const back = stick?.z ?? held("KeyS", "ArrowDown") - held("KeyW", "ArrowUp");
  const scale = Math.max(1, Math.hypot(right, back));
  return {
    x: (right * Math.cos(yaw) + back * Math.sin(yaw)) / scale,
    z: (back * Math.cos(yaw) - right * Math.sin(yaw)) / scale,
  };
}

export function zoneAt({ x, z }: Point): RoomPose["zone"] {
  return z > 7 || x > 14 ? "lounge" : z < 1.75 || x < 2.5 ? "stacks" : "desks";
}

export const floorY = (pose: RoomPose) => pose.stair !== undefined
  ? .012 + pose.stair * (GALLERY_Y - .012) : pose.zone === "gallery" ? GALLERY_Y : .012;
export const stairAxes = garden.stairs.axes;
const { bottom, top, apron, width } = garden.stairs;
export function landing(x: number, upper: boolean) {
  return { x, z: upper ? top - apron : bottom + apron };
}

// The camera and published poses follow the same line as Blender's tread centres.
export function stairPose(x: number, progress: number): RoomPose {
  const z = bottom + apron - progress * (bottom - top + 2 * apron);
  const stair = Math.max(0, Math.min(1, (bottom - z) / (bottom - top)));
  return { x, z, zone: stair < .5 ? "lounge" : "gallery", stair, yaw: 0 };
}

export function seatPose(seat: SeatAnchor): RoomPose {
  const [x, , z] = seat.position;
  return { x, z, yaw: seat.facing_yaw, seat: seat.slot, zone: seat.floor_y > 2 ? "gallery" : seat.kind === "windsor" ? "desks" : "lounge" };
}

const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.z - b.z);

// Ground floor in glTF metres. Fixed pieces follow art/library/scene.json.
// Desk/chair envelopes include both resting and pulled-back chair positions.
export class RoomWalk {
  private readonly lower: Footprint[] = [
    [7.86, 8.15, 2.32, 1.15],
    [2.96, 1.82, 0.76, 0.76],
    [10.21, 7.57, 0.76, 0.76],
    [7.55, 9.72, 2.37, 1.05],
    [7.54, 11.69, 0.9, 0.84],
    [16.44, 5.16, 0.81, 0.75],
    [3.16, 9.53, 0.92, 3.14],
    [13.435, 8.76, 0.87, 1.54],
    [8, 0.41, 0.38, 0.47],
    whiteboardFootprint(),
    ...stairAxes.map((x): Footprint => [x, (bottom + top) / 2, width + .3, bottom - top]),
  ];
  private upper = false;
  private readonly gallery: Footprint[] = [
    [6.73, -garden.shelfCenter, 11.35, .54],
    ...stairAxes.map((x): Footprint => [x, top / 2, width + .3, -top]),
    ...garden.desks.map(([x,z,w,d]): Footprint => [x!,z!,w!,d!]),
  ];
  get upstairs() { return this.upper; }
  get moving() { return this.path.length > 0; }
  private get obstacles() { return this.upper ? this.gallery : this.lower; }
  private path: Point[] = [];
  private selectedSeat?: SeatAnchor;
  private origin: Point;
  pose: RoomPose;

  constructor(
    private readonly room: RoomManifest,
    slot: number,
  ) {
    for (const [x,z,w,d] of garden.planters) {
      (z! < 0 ? this.gallery : this.lower).push([x!,z!,w!,d!]);
    }
    for (const [x,z,floor] of garden.salons) {
      (floor ? this.gallery : this.lower).push([x!,z!,1.1,1.1]);
    }
    for (const seat of room.seats) {
      const [x, , z] = seat.rest_position;
      if (seat.kind === "sofa") continue; // One shared footprint, including the arms.
      if (seat.kind === "wingback") (seat.floor_y > 2 ? this.gallery : this.lower).push([x, z, .94, .94]);
      else if (seat.floor_y > 2) this.gallery.push([x,z,.56,.56]);
      else {
        this.obstacles.push([x - 0.09 * seat.facing_dir[0], z, 0.66, 0.52]);
        if (seat.facing_dir[0] > 0) this.obstacles.push([x + 0.47, z, 0.84, 1.56]);
      }
    }
    const stand = room.stands.find((s) => s.slot === slot) ?? room.stands[0];
    // All members initially enter on the ground floor.
    this.origin = stand ? { x: stand.position[0], z: stand.level === "upper" ? 1.1 : stand.position[2] } : { x: 2, z: 1.1 };
    if (!this.free(this.origin)) this.origin = { x: 2, z: 1.1 };
    this.pose = { ...this.origin, zone: "stacks", yaw: stand?.facing_yaw ?? 0 };
  }

  free({ x, z }: Point) {
    return (
      x >= 0.8 && x <= 18.45 &&
      (this.upper ? z >= -6.02 && z <= -.18 : z >= 0.52 && z <= 12.87) &&
      !this.obstacles.some(
        ([cx, cz, w, d]) => Math.abs(x - cx) < w / 2 + 0.22 && Math.abs(z - cz) < d / 2 + 0.22,
      )
    );
  }

  spawnNear(point: Point, yaw: number, upper = false) {
    this.upper = upper;
    let spawn = point;
    if (!this.free(spawn)) {
      let closest = Infinity;
      for (let dx = -8; dx <= 8; dx++) {
        for (let dz = -8; dz <= 8; dz++) {
          const candidate = { x: point.x + dx * 0.2, z: point.z + dz * 0.2 };
          const d = Math.hypot(dx, dz);
          if (d < closest && this.free(candidate)) {
            closest = d;
            spawn = candidate;
          }
        }
      }
      if (!Number.isFinite(closest)) spawn = landing(13.34, upper);
    }
    this.cancel();
    this.pose = { x: spawn.x, z: spawn.z, yaw, zone: upper ? "gallery" : zoneAt(spawn) };
  }

  nearest(occupied: ReadonlySet<number>, desksOnly = false, range = 1.18) {
    if (
      this.selectedSeat &&
      (!desksOnly || this.selectedSeat.kind === "windsor") &&
      !occupied.has(this.selectedSeat.slot) &&
      (this.selectedSeat.kind !== "sofa" || this.pose.z >= 10.46) &&
      distance(this.pose, seatPose(this.selectedSeat)) < range
    ) {
      return this.selectedSeat;
    }
    let best: SeatAnchor | undefined;
    for (const seat of this.room.seats) {
      if ((seat.floor_y > 2) !== this.upper) continue;
      if (desksOnly && seat.kind !== "windsor") continue;
      if (seat.kind === "sofa" && this.pose.z < 10.46) continue;
      const d = distance(this.pose, seatPose(seat));
      if (!occupied.has(seat.slot) && d < range) {
        best = seat;
        range = d;
      }
    }
    return best;
  }

  sit(seat: SeatAnchor) {
    this.path = [];
    if (this.pose.seat === undefined) this.origin = this.pose;
    this.upper = seat.floor_y > 2;
    this.pose = seatPose(seat);
  }

  stand() {
    if (this.pose.seat === undefined) return;
    const seat = this.room.seats.find(s => s.slot === this.pose.seat);
    if (seat?.kind === "sofa") {
      this.spawnNear({ x: seat.position[0], z: 10.68 }, 0);
      return;
    }
    this.upper = this.origin.z < 0;
    this.pose = { ...this.origin, yaw: this.pose.yaw, zone: this.upper ? "gallery" : zoneAt(this.origin), seat: undefined };
  }

  cancel() {
    this.path = [];
    this.selectedSeat = undefined;
  }

  private clear(a: Point, b: Point) {
    if (!this.free(b)) return false;
    // Clip the segment against each padded rectangle. Sampling only the
    // endpoints can miss a corner between adjacent frames.
    const interval = (v: number, delta: number, center: number, radius: number) => {
      if (delta === 0) return Math.abs(v - center) < radius ? ([-Infinity, Infinity] as const) : null;
      const start = (center - v) / delta;
      const half = radius / Math.abs(delta);
      return [start - half, start + half] as const;
    };
    return !this.obstacles.some(([x, z, w, d]) => {
      const u = interval(a.x, b.x - a.x, x, w / 2 + 0.22);
      const v = interval(a.z, b.z - a.z, z, d / 2 + 0.22);
      return u && v && Math.max(0, u[0], v[0]) < Math.min(1, u[1], v[1]);
    });
  }

  // A furniture tap targets an approach, since its center is never walkable.
  // Prefer cells close to the goal and cap work even for disconnected areas.
  walkTo(goal: Point) {
    this.stand();
    this.path = [];
    this.selectedSeat = this.room.seats.find((seat) => (seat.floor_y > 2) === this.upper && distance(goal, seatPose(seat)) < 0.4);
    // Approach the sofa from the open front, never through its backrest.
    if (this.selectedSeat?.kind === "sofa") goal = { x: this.selectedSeat.position[0], z: 10.68 };
    const blocked = !this.free(goal);
    if (!blocked && this.clear(this.pose, goal)) {
      this.path.push(goal);
      return;
    }
    const queue: Point[] = [this.pose];
    const frontier = [0];
    const prev = [-1];
    const visited = new Set<number>();
    const score = [distance(this.pose, goal)];
    let best = 0;
    for (let n = 0; n < 1800 && frontier.length; n++) {
      const i = frontier.pop()!;
      const p = queue[i]!;
      const remaining = distance(p, goal);
      if (remaining < distance(queue[best]!, goal)) best = i;
      if (remaining < (blocked ? 0.7 : 0.11)) break;
      for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
        const q = { x: p.x + dx * 0.15, z: p.z + dz * 0.15 };
        const id = Math.round(q.x * 100) * 2000 + Math.round(q.z * 100);
        if (visited.has(id)) continue;
        visited.add(id);
        if (!this.free(q)) continue;
        const index = queue.push(q) - 1;
        prev.push(i);
        const priority = distance(q, goal);
        score.push(priority);
        let lo = 0, hi = frontier.length;
        while (lo < hi) {
          const mid = (lo + hi) >>> 1;
          if (score[frontier[mid]!]! > priority) lo = mid + 1;
          else hi = mid;
        }
        frontier.splice(lo, 0, index);
      }
    }
    const route: Point[] = [];
    for (let i = best; i > 0; i = prev[i]!) route.push(queue[i]!);
    let anchor: Point = this.pose;
    while (route.length) {
      const next = route.pop()!;
      if (route.length && this.clear(anchor, route[route.length - 1]!)) continue;
      this.path.push(next);
      anchor = next;
    }
    if (this.clear(anchor, goal)) this.path.push(goal);
  }

  advance(keys: ReadonlySet<string>, cameraYaw: number, dt: number, fast = false, stick?: Point): boolean {
    if (!keys.size && !stick && !this.path.length) return false;
    if (keys.size || stick) {
      this.cancel();
      this.stand();
    }
    const p = this.pose;
    const goal = this.path[0];
    const dir = direction(keys, cameraYaw, stick);
    const len = goal ? distance(p, goal) : 1;
    const step = Math.min(0.1, dt) * (fast && keys.size ? 4.1 : 2.35);
    const delta = goal ? Math.min(1, step / (len || 1)) : step;
    const dx = goal ? goal.x - p.x : dir.x;
    const dz = goal ? goal.z - p.z : dir.z;
    if (goal && len <= step) this.path.shift();
    const next = { x: p.x + dx * delta, z: p.z + dz * delta };
    if (!this.clear(p, next)) {
      if (goal) this.cancel();
      if (this.free({ x: next.x, z: p.z })) next.z = p.z;
      else if (this.free({ x: p.x, z: next.z })) next.x = p.x;
      else return false;
    }
    if (distance(next, p) < 0.00001) return false;
    this.pose = { ...next, yaw: Math.atan2(next.x - p.x, next.z - p.z), zone: this.upper ? "gallery" : zoneAt(next) };
    return true;
  }
}
