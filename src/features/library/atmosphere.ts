import * as THREE from "three";
import type { CameraSpec, SeatAnchor } from "./manifest";

export function atmosphere(scene: THREE.Scene) {
  const canvas = document.createElement("canvas");
  canvas.width = 512;
  canvas.height = 256;
  const ctx = canvas.getContext("2d")!;
  const sky = ctx.createLinearGradient(0, 0, 0, 256);
  sky.addColorStop(0, "#181411");
  sky.addColorStop(0.55, "#3a2c21");
  sky.addColorStop(1, "#14100d");
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, 512, 256);
  const studio = document.createElement("canvas");
  studio.width = 512;
  studio.height = 256;
  const light = studio.getContext("2d")!;
  light.drawImage(canvas, 0, 0);
  light.fillStyle = "#f3dcc0";
  light.fillRect(0, 0, 512, 72);
  for (const x of [36, 70, 104, 352, 386]) light.fillRect(x, 80, 28, 59);
  const environment = new THREE.CanvasTexture(studio);
  environment.colorSpace = THREE.SRGBColorSpace;
  environment.mapping = THREE.EquirectangularReflectionMapping;
  scene.environment = environment;
  scene.environmentIntensity = 0.65;
  return () => environment.dispose();
}

export function interior(lens: THREE.Vector3) {
  lens.x = THREE.MathUtils.clamp(lens.x, 0.72, 18.42);
  lens.y = THREE.MathUtils.clamp(lens.y, 0.38, 5.1);
  if (lens.y > 2.22 && lens.z < .2) return lens;
  lens.z = THREE.MathUtils.clamp(lens.z, 0.68, 12.84);
  if (lens.z < 1.7 && Math.abs(lens.x - 13.34) < 1.26) lens.z = 1.7;
  return lens;
}

export function readingCamera(seat: SeatAnchor): CameraSpec {
  const [x, , z] = seat.position;
  const [dx, , dz] = seat.facing_dir;
  return {
    id: "reading",
    type: "persp",
    label: "Reading seat",
    position: [x, seat.floor_y + 1.278, z],
    target: [x + dx * 0.69, seat.floor_y + (seat.desk_id ? .918 : .76), z + dz * 0.69],
    fov: 58,
  };
}

export function deskBookCamera(seat: SeatAnchor, aspect: number): CameraSpec {
  const [x, , z] = seat.position;
  const [dx, , dz] = seat.facing_dir;
  const lap = !seat.desk_id;
  const center = lap ? .29 : .495;
  const surface = seat.floor_y + (lap ? .655 : .768);
  return {
    id: "desk-book",
    type: "persp",
    label: "Reading book",
    // Fit the 42 cm spread with room for the binding on narrow screens.
    position: [x + dx * (center - .065), surface + Math.min(1.35, Math.max(0.55, 0.62 / aspect)), z + dz * (center - .065)],
    target: [x + dx * center, surface, z + dz * center],
    fov: 48,
  };
}
