import garden from "./garden.json";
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
  kind: "windsor" | "wingback" | "sofa";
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
    stair_entrances: Vec3[];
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
  if (!Array.isArray(m.seats) || m.seats.length !== 36) {
    throw new Error(`Library manifest requires exactly 36 seats, got ${Array.isArray(m.seats) ? m.seats.length : 0}.`);
  }
  if (!Array.isArray(m.stands) || m.stands.length !== 36) {
    throw new Error(`Library manifest requires exactly 36 stands, got ${Array.isArray(m.stands) ? m.stands.length : 0}.`);
  }
  if (!m.cameras?.home || !m.assets?.room_glb || !m.assets?.reader_glb) {
    throw new Error("Library manifest is missing cameras or asset URLs.");
  }
  return m as RoomManifest;
}

// Blender exports the original 36 member anchors. Additional seats do not
// increase room membership or change anyone's assigned standing position.
export const deskOffsets: Record<string, [number, number]> = {
  R1: [-.25, 0], R2: [-.25, .38], R3: [0, 0], R4: [0, .38],
  R5: [.25, 0], R6: [.25, .38], R7: [.5, 0], R8: [.5, .38],
};

export function furnishRoom(room: RoomManifest): RoomManifest {
  const move = ([x,y,z]: Vec3, [dx,dz]: [number,number]): Vec3 => [x+dx, y, z+dz];
  const seats = room.seats.map(seat => {
    const offset = seat.desk_id && deskOffsets[seat.desk_id];
    if (!offset) return seat;
    return { ...seat, position: move(seat.position, offset), rest_position: move(seat.rest_position, offset),
      occupied_chair_position: move(seat.occupied_chair_position, offset), book_hold_point: move(seat.book_hold_point, offset) };
  });
  // S in art/library/scene.json faces +Z. The three crowned cushions are
  // 0.602 m wide with 12 mm seams. Sit forward on each pad so bent
  // knees clear the 0.525 m deep front rail.
  for (const i of [0, 1, 2]) {
    const x = 7.55 + (i - 1) * .614;
    const position: Vec3 = [x, .012, 10.01];
    const id = "S.cushion_" + (i + 1);
    seats.push({ id, node_name: id, slot: 36+i, kind: "sofa", desk_id: null,
      position, rest_position: position, occupied_chair_position: position,
      facing_yaw: 0, facing_dir: [0,0,1], floor_y: .012, seat_surface_y: .474,
      hip_lift_y: .032, knee_clearance: .24, book_hold_point: [x,.842,10.36],
      pull_back_m: 0, conflicting_props: [] });
  }
  const interactives = room.interactives.map(item => {
    const offset = deskOffsets[item.id.replace(/^desk_/, "")];
    if (!offset) return item;
    return { ...item, center: move(item.center, offset),
      bounds: { min: move(item.bounds.min, offset), max: move(item.bounds.max, offset) } };
  });
  return { ...room, seats, interactives, landmarks: { ...room.landmarks, desk_R1: move(room.landmarks.desk_R1, deskOffsets.R1!) } };
}

export async function loadRoomManifest(signal?: AbortSignal): Promise<RoomManifest> {
  if (cachedManifest) return cachedManifest;
  if (!inflightManifest) {
    inflightManifest = fetch(ROOM_MANIFEST_URL, { cache: "default" })
      .then(async (res) => {
        if (!res.ok) {
          throw new Error(`Could not load room manifest (HTTP ${res.status}).`);
        }
        const parsed = furnishRoom(validateRoomManifest(await res.json()));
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

export const GALLERY_Y = garden.galleryHeight + .008;
