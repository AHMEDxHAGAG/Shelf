import * as THREE from "three";
import type { BookPlacement } from "./layout";
import type { StandAnchor } from "./manifest";

// Local coordinates from art/reader/build.py, after GLB axis conversion.
const shoulder = new THREE.Vector3(-0.101, 0.951, 0.019);
const extendedArm = new THREE.Vector3(-0.249, 0.989, 0.504).sub(shoulder);
const mittenRadius = 0.056;

// Both sleeve meshes are authored in the reader's local frame. Their shared
// parent is at the feet, so compensate for the pitch about the shoulder line.
export function pitchReaderArms(arms: THREE.Object3D, pitch: number) {
  arms.rotation.x = pitch;
  arms.position.copy(shoulder).applyQuaternion(arms.quaternion).negate().add(shoulder);
}

export function standYaw(stand: StandAnchor) {
  return stand.facing_yaw + (stand.slot % 2 === 0 ? 0.28 : -0.28);
}

// Choose the closest reachable binding, keeping the reader's feet at the
// validated anchor. Aim above the board, just outside the spine surface.
export function reachTarget(stand: StandAnchor, books: readonly BookPlacement[]) {
  let best: THREE.Vector3 | null = null;
  let distance = 1.05;
  for (const book of books) {
    if (book.address.bayId !== stand.bay_id) continue;
    const point = new THREE.Vector3()
      .fromArray(book.center)
      .addScaledVector(new THREE.Vector3().fromArray(book.frontNormal), book.depth / 2 + mittenRadius);
    point.y = THREE.MathUtils.clamp(
      stand.floor_y + shoulder.y,
      book.baseCenter[1] + 0.072,
      book.baseCenter[1] + book.height - 0.072,
    );
    point
      .sub(new THREE.Vector3().fromArray(stand.position))
      .applyAxisAngle(new THREE.Vector3(0, 1, 0), -standYaw(stand));
    const arm = point.clone();
    arm.x = -Math.abs(arm.x);
    const length = arm.distanceTo(shoulder);
    if (point.z > 0 && length < distance) {
      distance = length;
      best = point;
    }
  }
  return best;
}

// Retarget the authored 0..45 clip around its shoulder. Only the arms
// are mirrored for opposite-side books, leaving the portrait upright.
export function bindReach(model: THREE.Object3D) {
  const rig = model.getObjectByName("ShelfReader");
  if (!rig) throw new Error("Missing ShelfReader rig");
  const arms = new THREE.Group();
  arms.name = "ReaderArms";
  const pivot = new THREE.Group();
  pivot.position.copy(shoulder);
  const offset = new THREE.Group();
  offset.position.copy(shoulder).negate();
  for (const node of [...rig.children]) {
    const name = node.userData.name ?? node.name;
    if (/^(Sleeve|Forearm|Elbow|Mitten)$/.test(name)) offset.add(node);
    if (/^(Sleeve|Forearm|Elbow|Mitten)\.001$/.test(name)) arms.add(node);
  }
  if (offset.children.length !== 4 || arms.children.length !== 4)
    throw new Error("Missing reader arm joints");
  pivot.add(offset);
  arms.add(pivot);
  rig.add(arms);
  const mitten = offset.getObjectByName("Mitten")!;
  const rotation = new THREE.Quaternion();
  return (point: THREE.Vector3 | undefined, seconds: number) => {
    arms.scale.x = point && point.x > 0 ? -1 : 1;
    pivot.quaternion.identity();
    pivot.scale.setScalar(1);
    mitten.scale.setScalar(1);
    if (!point) return;
    const direction = point.clone();
    direction.x *= arms.scale.x;
    direction.sub(shoulder);
    const frame = seconds * 30;
    const weight = THREE.MathUtils.smoothstep(frame, 12, 24) * (1 - THREE.MathUtils.smoothstep(frame, 34, 45));
    rotation.setFromUnitVectors(extendedArm.clone().normalize(), direction.clone().normalize());
    pivot.quaternion.slerp(rotation, weight);
    pivot.scale.setScalar(THREE.MathUtils.lerp(1, direction.length() / extendedArm.length(), weight));
    mitten.scale.setScalar(1 / pivot.scale.x);
  };
}
