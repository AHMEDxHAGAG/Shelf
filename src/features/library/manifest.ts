export type Vec3 = [number, number, number];

export interface Bounds3 {
  min: Vec3;
  max: Vec3;
}

export interface ShelfRowManifest {
  id: string;
  row_index: number;
  fill_order: number;
  start: Vec3;
  end: Vec3;
  front_normal: Vec3;
  run_dir: Vec3;
  usable_width: number;
  usable_depth: number;
  clear_height: number;
  base_elevation: number;
  nominal_capacity: number;
}

export interface ShelfBayManifest {
  id: string;
  label: string;
  zone: "lower_rear" | "west_wall" | "upper_gallery";
  level: "lower" | "upper";
  axis: "X" | "Y";
  fill_order: number;
  obstructed_by_rail: boolean;
  bounds: Bounds3;
  front_normal: Vec3;
  camera: {
    position: Vec3;
    target: Vec3;
    fov: number;
  };
  rows: ShelfRowManifest[];
  nominal_capacity: number;
}

export interface SeatAnchor {
  id: string;
  slot: number;
  kind: "windsor" | "wingback";
  desk_id: string | null;
  node_name: string;
  rest_position: Vec3;
  occupied_chair_position: Vec3;
  position: Vec3;
  facing_yaw: number;
  facing_dir: Vec3;
  floor_y: number;
  seat_surface_y: number;
  hip_lift_y: number;
  knee_clearance: number;
  book_hold_point: Vec3;
  pull_back_m: number;
  conflicting_props: string[];
}

export interface StandAnchor {
  id: string;
  slot: number;
  bay_id: string;
  level: "lower" | "upper";
  position: Vec3;
  facing_yaw: number;
  facing_dir: Vec3;
  floor_y: number;
  reach_target: Vec3;
}

export interface InteractiveVolume {
  id: string;
  action: "spaces" | "search" | "study";
  label: string;
  node_name: string;
  center: Vec3;
  bounds: Bounds3;
}

export interface CameraSpec {
  id: string;
  label: string;
  type: "ortho" | "persp";
  position: Vec3;
  target: Vec3;
  ortho_width?: number;
  fov?: number;
  lens_mm?: number;
  reference?: string;
}

export interface RoomManifest {
  schema_version: number;
  units: string;
  coordinate_system: "gltf_y_up";
  source_master: string;
  assets: {
    room_glb: string;
    reader_glb: string;
    poster: string;
  };
  room_bounds: Bounds3;
  landmarks: {
    stained_glass_center: Vec3;
    spiral_stair_axis: Vec3;
    desk_R1: Vec3;
    wingback_H4: Vec3;
    globe_center: Vec3;
    sconces: Record<string, Vec3>;
  };
  cameras: {
    home: CameraSpec;
    detail: CameraSpec;
    eye_level: CameraSpec;
    presets: CameraSpec[];
  };
  bays: ShelfBayManifest[];
  seats: SeatAnchor[];
  stands: StandAnchor[];
  interactives: InteractiveVolume[];
  slot_summary: {
    nominal_pitch_m: number;
    total_bays: number;
    total_rows: number;
    total_nominal_slots: number;
    rejected_spans: Array<{ id: string; reason: string }>;
  };
}

export const ROOM_MANIFEST_URL = "/library/manifest.json";
export const ROOM_POSTER_URL = "/library/poster.webp";

let cachedManifest: RoomManifest | null = null;
let inflightManifest: Promise<RoomManifest> | null = null;

export function validateRoomManifest(raw: unknown): RoomManifest {
  if (!raw || typeof raw !== "object") {
    throw new Error("Library room manifest is missing or malformed.");
  }
  const m = raw as Partial<RoomManifest>;
  if (m.schema_version !== 1 || m.coordinate_system !== "gltf_y_up") {
    throw new Error(`Unsupported library manifest schema: ${String(m.schema_version)}`);
  }
  if (!Array.isArray(m.bays) || m.bays.length === 0) {
    throw new Error("Library manifest contains no shelf bays.");
  }
  if (!Array.isArray(m.seats) || m.seats.length !== 20) {
    throw new Error(`Library manifest requires exactly 20 seats, got ${Array.isArray(m.seats) ? m.seats.length : 0}.`);
  }
  if (!Array.isArray(m.stands) || m.stands.length !== 20) {
    throw new Error(`Library manifest requires exactly 20 stands, got ${Array.isArray(m.stands) ? m.stands.length : 0}.`);
  }
  if (!m.cameras?.home || !m.assets?.room_glb || !m.assets?.reader_glb) {
    throw new Error("Library manifest is missing cameras or asset URLs.");
  }
  return m as RoomManifest;
}

export async function loadRoomManifest(signal?: AbortSignal): Promise<RoomManifest> {
  if (cachedManifest) return cachedManifest;
  if (!inflightManifest) {
    inflightManifest = fetch(ROOM_MANIFEST_URL, { cache: "default" })
      .then(async (res) => {
        if (!res.ok) {
          throw new Error(`Could not load room manifest (HTTP ${res.status}).`);
        }
        const parsed = withGallery(validateRoomManifest(await res.json()));
        cachedManifest = parsed;
        return parsed;
      })
      .finally(() => {
        inflightManifest = null;
      });
  }
  if (!signal) return inflightManifest;
  return new Promise<RoomManifest>((resolve, reject) => {
    const onAbort = () => reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
    if (signal.aborted) {
      onAbort();
      return;
    }
    signal.addEventListener("abort", onAbort, { once: true });
    inflightManifest!
      .then(resolve, reject)
      .finally(() => signal.removeEventListener("abort", onAbort));
  });
}

export function clearCachedManifestForTests() {
  cachedManifest = null;
  inflightManifest = null;
}


// Each extra seat gets a matching member slot and a distinct standing anchor.
export const GALLERY_Y = 2.228;
export function withGallery(room: RoomManifest): RoomManifest {
  const source = room.seats.find(seat => seat.node_name === "R1.chair_L");
  if (!source || room.seats.some(s => s.slot >= 20)) return room;
  const row = [14.85, 15.85, 16.95, 17.95];
  const seats = [...row, ...row].map((x, i): SeatAnchor => {
    const z = i < 4 ? -4.66 : -2.24;
    const yaw = (i < 4 ? 0 : Math.PI) + (1.5 - i % 4) * .12;
    const dx = Math.sin(yaw), dz = Math.cos(yaw);
    const rest: Vec3 = [x, GALLERY_Y, z];
    return {
      ...source, id: 'Gallery' + i, node_name: 'GalleryChair' + i, slot: 20 + i,
      desk_id: null, floor_y: GALLERY_Y, rest_position: rest, occupied_chair_position: rest,
      position: [x + .02 * dx, GALLERY_Y, z + .02 * dz], facing_yaw: Math.atan2(dx, dz), facing_dir: [dx, 0, dz],
      seat_surface_y: GALLERY_Y + .43, book_hold_point: [x + .37 * dx, GALLERY_Y + .8, z + .37 * dz],
      conflicting_props: [], pull_back_m: 0,
    };
  });
  const stands = seats.map((seat, i): StandAnchor => ({
    ...room.stands[12 + i]!, id: "gallery_stand_" + i, slot: seat.slot, level: "upper",
    position: [13.6 + i * .62, GALLERY_Y, -1.08], floor_y: GALLERY_Y,
    facing_yaw: 0, facing_dir: [0, 0, 1], reach_target: [13.6 + i * .62, GALLERY_Y + 1, -.6],
  }));
  return { ...room, seats: [...room.seats, ...seats], stands: [...room.stands, ...stands] };
}
