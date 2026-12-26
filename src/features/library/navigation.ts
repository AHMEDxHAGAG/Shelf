import type { components } from "@/api/generated/schema";
import { GALLERY_Y, type RoomManifest, type SeatAnchor } from "./manifest";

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

export function direction(keys: ReadonlySet<string>, yaw: number) {
  const held = (a: string, b: string) => Number(keys.has(a) || keys.has(b));
  const right = held("KeyD", "ArrowRight") - held("KeyA", "ArrowLeft");
  const back = held("KeyS", "ArrowDown") - held("KeyW", "ArrowUp");
  const scale = Math.hypot(right, back) || 1;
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
export const stairAxes = [13.34, 15.42];
export function landing(x: number, upper: boolean) {
  return { x, z: upper ? -1.32 : 1.96 };
}

// Follow the authored tread angles (Blender XY becomes glTF X,-Z). The
// two short level segments connect the rail openings to the walkable floor.
export function stairPose(axis: number, progress: number): RoomPose {
  const t = Math.max(0, Math.min(1, (progress - .18) / .64));
  const main = axis === stairAxes[0];
  const angle = Math.PI * (2 * t - (main ? 1.5 : 1));
  const centerZ = main ? .45 : .48;
  const onFlight = { x: axis + .7 * Math.cos(angle), z: centerZ - .7 * Math.sin(angle) };
  const end = landing(axis, t === 1);
  const blend = t === 0 ? 1 - progress / .18 : t === 1 ? (progress - .82) / .18 : 0;
  const approach = t === 0 ? .84 * Math.sin(Math.PI * blend) : 0;
  const x = onFlight.x + (end.x - onFlight.x) * blend + (main ? approach : -approach * .42);
  const z = onFlight.z + (end.z - onFlight.z) * blend;
  return { x, z, zone: t < .5 ? "lounge" : "gallery", stair: t, yaw: 0 };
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
    [15.48, 4.22, 0.81, 0.75],
    [3.16, 9.53, 0.92, 3.14],
    [13.435, 8.76, 0.87, 1.54],
    [8, 0.41, 0.38, 0.47],
    [13.34, 0.45, 2.16, 2.16],
    [15.42, .48, 2.16, 2.16],
  ];
  private upper = false;
  private readonly gallery: Footprint[] = [
    [6.0, -3.62, 11.9, 5.98], // back stacks
    [13.34, .45, 1.78, 2.16],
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
    for (const seat of room.seats) {
      const [x, , z] = seat.rest_position;
      if (seat.floor_y > 2) this.gallery.push([x,z,.56,.56]);
      else if (seat.kind === "wingback") this.obstacles.push([x, z, 0.88, 0.88]);
      else {
        this.obstacles.push([x - 0.09 * seat.facing_dir[0], z, 0.66, 0.52]);
        if (seat.facing_dir[0] > 0) this.obstacles.push([x + 0.47, z, 0.84, 1.56]);
      }
    }
    const stand = room.stands.find((s) => s.slot === slot)!;
    // All members initially enter on the ground floor.
    this.origin = { x: stand.position[0], z: stand.level === "upper" ? 1.1 : stand.position[2] };
    if (!this.free(this.origin)) this.origin = { x: 2, z: 1.1 };
    this.pose = { ...this.origin, zone: "stacks", yaw: stand.facing_yaw };
  }

  free({ x, z }: Point) {
    return (
      x >= 0.8 && x <= 18.45 &&
      (this.upper ? z >= -6.02 && z <= -0.07 : z >= 0.52 && z <= 12.87) &&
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
      distance(this.pose, seatPose(this.selectedSeat)) < range
    ) {
      return this.selectedSeat;
    }
    let best: SeatAnchor | undefined;
    for (const seat of this.room.seats) {
      if ((seat.floor_y > 2) !== this.upper) continue;
      if (desksOnly && seat.kind !== "windsor") continue;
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

  // Flood a small grid only on taps, then cut straight, collision-free segments.
  // A chair tap resolves to the closest reachable approach point.
  walkTo(goal: Point) {
    this.stand();
    this.path = [];
    this.selectedSeat = this.room.seats.find((seat) => (seat.floor_y > 2) === this.upper && distance(goal, seatPose(seat)) < 0.4);
    if (this.clear(this.pose, goal)) {
      this.path.push(goal);
      return;
    }
    const queue: Point[] = [this.pose];
    const prev = [-1];
    const visited = new Set<number>();
    let best = 0;
    for (let i = 0; i < queue.length; i++) {
      const p = queue[i]!;
      if (distance(p, goal) < distance(queue[best]!, goal)) best = i;
      if (distance(p, goal) < 0.11) break;
      for (const [dx, dz] of [
        [1, 0],
        [-1, 0],
        [0, 1],
        [0, -1],
      ] as const) {
        const q = { x: p.x + dx * 0.15, z: p.z + dz * 0.15 };
        const id = Math.round(q.x * 100) * 2000 + Math.round(q.z * 100);
        if (visited.has(id)) continue;
        visited.add(id);
        if (!this.free(q)) continue;
        queue.push(q);
        prev.push(i);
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

  advance(keys: ReadonlySet<string>, cameraYaw: number, dt: number): boolean {
    if (!keys.size && !this.path.length) return false;
    if (keys.size) {
      this.cancel();
      this.stand();
    }
    const p = this.pose;
    const goal = this.path[0];
    const dir = direction(keys, cameraYaw);
    const len = goal ? distance(p, goal) : 1;
    const step = Math.min(0.1, dt) * 2.35;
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
