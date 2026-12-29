import * as THREE from "three";
import { GALLERY_Y } from "./manifest";
import { floorY, type RoomPose } from "./navigation";
import { firstVisibleHit } from "./picking";

export type CameraPerspective = "third-person" | "first-person";

export const CAMERA_PERSPECTIVE_STORAGE_KEY = "shelf.cameraPerspective";

export const FIRST_PERSON_PITCH_MIN = -1.41;
export const FIRST_PERSON_PITCH_MAX = 1.18;
export const THIRD_PERSON_PITCH_MIN = -0.82;
export const THIRD_PERSON_PITCH_MAX = 0.34;
export const THIRD_PERSON_DEFAULT_PITCH = -0.24;

export const THIRD_PERSON_MIN_DISTANCE = 1.15;
export const THIRD_PERSON_MAX_DISTANCE = 4.0;
export const THIRD_PERSON_DEFAULT_DISTANCE_DESKTOP = 2.35;
export const THIRD_PERSON_DEFAULT_DISTANCE_MOBILE = 2.65;

const COLLISION_MIN_DISTANCE = 0.36;
const COLLISION_CLEARANCE = 0.24;
const WHISKER_RIGHT = 0.14;
const WHISKER_UP = 0.1;
const FOLLOW_PIVOT_RATE = 14;
const ARM_EXTEND_RATE = 6.5;
const AUTO_FOLLOW_DELAY_MS = 650;
const AUTO_FOLLOW_YAW_RATE = 2.2;
const TELEPORT_SNAP_DIST_SQ = 2.4 * 2.4;

export function loadSavedCameraPerspective(): CameraPerspective {
  try {
    const raw = localStorage.getItem(CAMERA_PERSPECTIVE_STORAGE_KEY);
    if (raw === "first-person" || raw === "third-person") return raw;
  } catch {
    // Ignore storage errors in restricted environments.
  }
  return "third-person";
}

export function saveCameraPerspective(perspective: CameraPerspective): void {
  try {
    localStorage.setItem(CAMERA_PERSPECTIVE_STORAGE_KEY, perspective);
  } catch {
    // Session-only preference when storage is unavailable.
  }
}

export function clampPitchForPerspective(pitch: number, perspective: CameraPerspective): number {
  return perspective === "third-person"
    ? THREE.MathUtils.clamp(pitch, THIRD_PERSON_PITCH_MIN, THIRD_PERSON_PITCH_MAX)
    : THREE.MathUtils.clamp(pitch, FIRST_PERSON_PITCH_MIN, FIRST_PERSON_PITCH_MAX);
}

export function defaultThirdPersonDistance(viewportWidth: number): number {
  return viewportWidth > 0 && viewportWidth < 768
    ? THIRD_PERSON_DEFAULT_DISTANCE_MOBILE
    : THIRD_PERSON_DEFAULT_DISTANCE_DESKTOP;
}

export function firstPersonEyePosition(
  pose: RoomPose,
  yaw: number,
  pitch: number,
  out = new THREE.Vector3(),
): THREE.Vector3 {
  out.set(pose.x, floorY(pose) + (pose.seat === undefined ? 1.638 : 1.278), pose.z);
  if (pose.seat === undefined) {
    const lean = 0.21 * THREE.MathUtils.smoothstep(-pitch, 0.76, 1.42);
    out.x -= Math.sin(yaw) * lean;
    out.z -= Math.cos(yaw) * lean;
  }
  return out;
}

export function clampThirdPersonCameraBounds(
  position: THREE.Vector3,
  pose: RoomPose,
): THREE.Vector3 {
  const baseFloor = floorY(pose);
  position.x = THREE.MathUtils.clamp(position.x, 0.52, 18.58);
  position.y = THREE.MathUtils.clamp(position.y, baseFloor + 0.34, 4.26);
  if (pose.zone === "gallery" && pose.stair === undefined) {
    position.y = Math.max(position.y, GALLERY_Y + 0.34);
    position.z = THREE.MathUtils.clamp(position.z, -6.18, 2.2);
  } else {
    position.z = THREE.MathUtils.clamp(position.z, pose.stair !== undefined ? -1.4 : 0.45, 12.92);
    if (pose.stair === undefined && position.z < 0.32) {
      position.y = Math.min(position.y, 2.02);
    }
  }
  return position;
}

export interface ThirdPersonUpdateParams {
  pose: RoomPose;
  yaw: number;
  pitch: number;
  dt: number;
  reducedMotion: boolean;
  colliders?: THREE.Object3D | null;
  immediate?: boolean;
}

export interface ThirdPersonCameraResult {
  position: THREE.Vector3;
  target: THREE.Vector3;
  fov: number;
  avatarOpacity: number;
  safeDistance: number;
  currentDistance: number;
  colliding: boolean;
}

/**
 * Collision-aware, frame-rate-independent third-person follow and orbit rig.
 * Uses exponential smoothing (1 - exp(-rate * dt)), asymmetric spring-arm
 * push-in / pull-out, multi-ray whisker occlusion checks, and room bounds clamping.
 */
export class ThirdPersonCameraRig {
  desiredDistance = THIRD_PERSON_DEFAULT_DISTANCE_DESKTOP;
  currentDistance = THIRD_PERSON_DEFAULT_DISTANCE_DESKTOP;
  lastManualOrbitTs = -Infinity;

  private readonly smoothedPivot = new THREE.Vector3();
  private hasPivot = false;
  private readonly raycaster = new THREE.Raycaster();

  // Reusable scratch vectors to avoid per-frame GC allocations.
  private readonly rawPivot = new THREE.Vector3();
  private readonly forward = new THREE.Vector3();
  private readonly back = new THREE.Vector3();
  private readonly right = new THREE.Vector3();
  private readonly camUp = new THREE.Vector3();
  private readonly shoulderPivot = new THREE.Vector3();
  private readonly probeOrigin = new THREE.Vector3();
  private readonly probeDir = new THREE.Vector3();
  private readonly outPosition = new THREE.Vector3();
  private readonly outTarget = new THREE.Vector3();

  private lastSafeDistance = THIRD_PERSON_DEFAULT_DISTANCE_DESKTOP;
  private lastColliding = false;
  private lastProbeKey = "";

  reset(pose?: RoomPose, viewportWidth = 1280) {
    this.hasPivot = false;
    this.lastProbeKey = "";
    this.desiredDistance = defaultThirdPersonDistance(viewportWidth);
    this.currentDistance = this.desiredDistance;
    this.lastSafeDistance = this.desiredDistance;
    this.lastColliding = false;
    if (pose) {
      this.smoothedPivot.set(pose.x, this.pivotY(pose), pose.z);
      this.hasPivot = true;
    }
  }

  markManualOrbit(now: number) {
    this.lastManualOrbitTs = now;
  }

  adjustDistance(delta: number) {
    this.desiredDistance = THREE.MathUtils.clamp(
      this.desiredDistance + delta,
      THIRD_PERSON_MIN_DISTANCE,
      THIRD_PERSON_MAX_DISTANCE,
    );
    this.lastProbeKey = "";
  }

  setDistance(distance: number) {
    this.desiredDistance = THREE.MathUtils.clamp(
      distance,
      THIRD_PERSON_MIN_DISTANCE,
      THIRD_PERSON_MAX_DISTANCE,
    );
    this.lastProbeKey = "";
  }

  /**
   * Gently steers orbit yaw behind a moving avatar (e.g. tap-to-walk paths)
   * when the user is not actively orbiting.
   */
  steerYawBehind(currentYaw: number, avatarFacingYaw: number, dt: number, now: number, reducedMotion: boolean): number {
    if (reducedMotion || now - this.lastManualOrbitTs < AUTO_FOLLOW_DELAY_MS) return currentYaw;
    const goalYaw = Math.atan2(-Math.sin(avatarFacingYaw), -Math.cos(avatarFacingYaw));
    const diff = Math.atan2(Math.sin(goalYaw - currentYaw), Math.cos(goalYaw - currentYaw));
    if (Math.abs(diff) < 0.002) return currentYaw;
    const alpha = 1 - Math.exp(-AUTO_FOLLOW_YAW_RATE * Math.min(0.1, Math.max(0, dt)));
    return currentYaw + diff * alpha;
  }

  invalidateCollisionCache() {
    this.lastProbeKey = "";
  }

  private pivotY(pose: RoomPose): number {
    return floorY(pose) + (pose.seat !== undefined ? 1.08 : 1.38);
  }

  private effectiveDesiredDistance(pose: RoomPose): number {
    if (pose.stair !== undefined) return Math.min(this.desiredDistance, 1.92);
    if (pose.seat !== undefined) return Math.min(this.desiredDistance, 2.15);
    return this.desiredDistance;
  }

  private measureCollisionDistance(
    origin: THREE.Vector3,
    backDir: THREE.Vector3,
    rightDir: THREE.Vector3,
    upDir: THREE.Vector3,
    maxDist: number,
    colliders: THREE.Object3D | null | undefined,
  ): { safeDistance: number; colliding: boolean } {
    if (!colliders) return { safeDistance: maxDist, colliding: false };
    const probeKey = `${origin.x.toFixed(3)},${origin.y.toFixed(3)},${origin.z.toFixed(3)}|${backDir.x.toFixed(3)},${backDir.y.toFixed(3)},${backDir.z.toFixed(3)}|${maxDist.toFixed(2)}`;
    if (probeKey === this.lastProbeKey) {
      return { safeDistance: this.lastSafeDistance, colliding: this.lastColliding };
    }
    this.lastProbeKey = probeKey;

    colliders.updateWorldMatrix(true, true);
    const probeLimit = maxDist + COLLISION_CLEARANCE;
    let nearestHit = Infinity;

    const offsets: readonly [number, number][] = [
      [0, 0],
      [WHISKER_RIGHT, 0],
      [-WHISKER_RIGHT, 0],
      [0, WHISKER_UP],
      [0, -WHISKER_UP],
    ];

    for (const [ox, oy] of offsets) {
      this.probeOrigin.copy(origin);
      this.probeDir
        .copy(backDir)
        .multiplyScalar(probeLimit)
        .addScaledVector(rightDir, ox)
        .addScaledVector(upDir, oy);
      const rayLength = this.probeDir.length();
      if (rayLength < 0.001) continue;
      this.probeDir.divideScalar(rayLength);

      this.raycaster.set(this.probeOrigin, this.probeDir);
      this.raycaster.near = 0.08;
      this.raycaster.far = rayLength;
      const hit = firstVisibleHit(this.raycaster.intersectObject(colliders, true), rayLength);
      if (hit && hit.distance < nearestHit) {
        nearestHit = hit.distance;
      }
    }

    if (Number.isFinite(nearestHit)) {
      const safe = THREE.MathUtils.clamp(nearestHit - COLLISION_CLEARANCE, COLLISION_MIN_DISTANCE, maxDist);
      this.lastSafeDistance = safe;
      this.lastColliding = safe < maxDist - 0.02;
    } else {
      this.lastSafeDistance = maxDist;
      this.lastColliding = false;
    }
    return { safeDistance: this.lastSafeDistance, colliding: this.lastColliding };
  }

  update(params: ThirdPersonUpdateParams): ThirdPersonCameraResult {
    const { pose, yaw, dt, reducedMotion, colliders, immediate = false } = params;
    const pitch = clampPitchForPerspective(params.pitch, "third-person");
    const stepDt = Math.min(0.1, Math.max(0, dt));

    this.rawPivot.set(pose.x, this.pivotY(pose), pose.z);
    if (!this.hasPivot || immediate || reducedMotion || this.smoothedPivot.distanceToSquared(this.rawPivot) > TELEPORT_SNAP_DIST_SQ) {
      this.smoothedPivot.copy(this.rawPivot);
      this.hasPivot = true;
    } else if (stepDt > 0) {
      const followAlpha = 1 - Math.exp(-FOLLOW_PIVOT_RATE * stepDt);
      // Lock the horizontal pivot to the avatar. Ease only height changes
      // (stairs and seat transitions) and the collision arm.
      this.smoothedPivot.x = this.rawPivot.x;
      this.smoothedPivot.z = this.rawPivot.z;
      this.smoothedPivot.y += (this.rawPivot.y - this.smoothedPivot.y) * followAlpha;
    }

    const flat = Math.cos(pitch);
    this.forward.set(-Math.sin(yaw) * flat, Math.sin(pitch), -Math.cos(yaw) * flat).normalize();
    this.back.copy(this.forward).negate();
    this.right.set(Math.cos(yaw), 0, -Math.sin(yaw)).normalize();
    this.camUp.crossVectors(this.right, this.forward).normalize();

    const targetArm = this.effectiveDesiredDistance(pose);
    const shoulderAmount = pose.seat === undefined && pose.stair === undefined
      ? 0.18 * THREE.MathUtils.smoothstep(this.currentDistance, 0.95, 1.9)
      : 0;

    // Check shoulder offset collision so the pivot never slides into a wall/bay.
    this.shoulderPivot.copy(this.smoothedPivot);
    if (shoulderAmount > 0.005) {
      let safeShoulder = shoulderAmount;
      if (colliders) {
        this.raycaster.set(this.smoothedPivot, this.right);
        this.raycaster.near = 0.05;
        this.raycaster.far = shoulderAmount + 0.16;
        const hit = firstVisibleHit(this.raycaster.intersectObject(colliders, true), shoulderAmount + 0.16);
        if (hit) safeShoulder = Math.max(0, hit.distance - 0.16);
      }
      this.shoulderPivot.addScaledVector(this.right, safeShoulder);
    }

    const { safeDistance, colliding } = this.measureCollisionDistance(
      this.shoulderPivot,
      this.back,
      this.right,
      this.camUp,
      targetArm,
      colliders,
    );

    if (immediate || reducedMotion || safeDistance <= this.currentDistance) {
      // Push in immediately on collision so camera never clips through walls/shelves.
      this.currentDistance = safeDistance;
    } else if (stepDt > 0) {
      const extendAlpha = 1 - Math.exp(-ARM_EXTEND_RATE * stepDt);
      this.currentDistance = THREE.MathUtils.lerp(this.currentDistance, safeDistance, extendAlpha);
      if (Math.abs(safeDistance - this.currentDistance) < 0.005) {
        this.currentDistance = safeDistance;
      }
    }

    this.outPosition.copy(this.shoulderPivot).addScaledVector(this.back, this.currentDistance);
    clampThirdPersonCameraBounds(this.outPosition, pose);

    const actualDistance = this.outPosition.distanceTo(this.shoulderPivot);
    this.outTarget
      .copy(this.shoulderPivot)
      .addScaledVector(this.forward, 1.25);

    const avatarOpacity = actualDistance < 0.78
      ? THREE.MathUtils.clamp((actualDistance - 0.42) / 0.36, 0, 1)
      : 1;

    return {
      position: this.outPosition,
      target: this.outTarget,
      fov: 58,
      avatarOpacity,
      safeDistance,
      currentDistance: actualDistance,
      colliding,
    };
  }

  /** Returns true when smooth follow or arm pull-out still needs another frame. */
  isSettling(pose: RoomPose): boolean {
    if (!this.hasPivot) return false;
    const dx = pose.x - this.smoothedPivot.x;
    const dy = this.pivotY(pose) - this.smoothedPivot.y;
    const dz = pose.z - this.smoothedPivot.z;
    if (dx * dx + dy * dy + dz * dz > 0.0001) return true;
    return Math.abs(this.lastSafeDistance - this.currentDistance) > 0.008;
  }
}
