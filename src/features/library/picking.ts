import * as THREE from "three";

/** Raycaster intentionally ignores Object3D.visible, including hidden ancestors. */
export function isWorldVisible(object: THREE.Object3D): boolean {
  for (let node: THREE.Object3D | null = object; node; node = node.parent) {
    if (!node.visible) return false;
  }
  if (object instanceof THREE.Mesh) {
    const materials = Array.isArray(object.material) ? object.material : [object.material];
    return materials.some((m) => m.visible && (!m.transparent || m.opacity > 0.02));
  }
  return true;
}

export function firstVisibleHit(hits: THREE.Intersection[], maxDistance = Infinity): THREE.Intersection | null {
  return hits.find((hit) => hit.distance <= maxDistance + 0.002 && isWorldVisible(hit.object)) ?? null;
}

/** Room geometry blocks through-wall interaction just as it blocks rendered pixels. */
export function roomOcclusionDistance(raycaster: THREE.Raycaster, room: THREE.Object3D): number {
  room.updateWorldMatrix(true, true);
  return firstVisibleHit(raycaster.intersectObject(room, true))?.distance ?? Infinity;
}
