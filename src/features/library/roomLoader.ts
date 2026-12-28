import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { MeshoptDecoder } from "three/examples/jsm/libs/meshopt_decoder.module.js";

import * as THREE from "three";
import { deskOffsets } from "./manifest";

// The GLB retains the chair and loose-book parents, but batches the desk
// frames, tops and lamps by finish. Move those vertices once before caching
// the room. Decode into float positions so offsets cannot overflow the GLB's
// normalized short coordinates or alter shared interleaved normals.
export function openDeskAisles(room: THREE.Group) {
  room.updateMatrixWorld(true);
  const desks = Object.entries(deskOffsets).flatMap(([id, [dx,dz]]) => {
    const parent = room.getObjectByName(id);
    if (!parent || (!dx && !dz)) return [];
    const { x, z } = parent.position;
    parent.position.x += dx;
    parent.position.z += dz;
    return [{ x, z, dx, dz }];
  });
  const vertex = new THREE.Vector3();
  for (const mesh of room.children) {
    if (!(mesh instanceof THREE.Mesh) || !/^Static_mat_(walnut_dark|desk_top|banker_green|banker_inner|brass|wrought_iron|paper_cream)$/.test(mesh.name)) continue;
    const geometry: THREE.BufferGeometry = mesh.geometry;
    const source = geometry.getAttribute("position");
    const inverse = mesh.matrixWorld.clone().invert();
    const positions = new THREE.BufferAttribute(new Float32Array(source.count * 3), 3);
    let moved = false;
    for (let i = 0; i < source.count; i++) {
      vertex.fromBufferAttribute(source, i).applyMatrix4(mesh.matrixWorld);
      if (vertex.y >= 0 && vertex.y < 1.35) {
        for (const desk of desks) {
          if (Math.abs(vertex.x - desk.x) > .6 || Math.abs(vertex.z - desk.z) > .86) continue;
          vertex.x += desk.dx;
          vertex.z += desk.dz;
          moved = true;
          break;
        }
      }
      vertex.applyMatrix4(inverse);
      positions.setXYZ(i, vertex.x, vertex.y, vertex.z);
    }
    if (moved) {
      geometry.setAttribute("position", positions);
      geometry.computeBoundingBox();
      geometry.computeBoundingSphere();
    }
  }
  room.updateMatrixWorld(true);
}

export function roomLoader() {
  return new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
}


// Blender batches the entire building by finish. A single walnut mesh spans
// both floors, so object-level culling alone almost never rejects it. Meshopt
// keeps neighboring triangles close together. Bound short runs of them and
// compact just the visible indices into one draw per material.
const RUN = 48 * 3;

export function optimizeRoom(room: THREE.Group) {
  room.updateWorldMatrix(true, true);
  room.traverse(node => {
    if (!(node instanceof THREE.Mesh) || !node.name.startsWith("Static_")) return;
    const mesh: THREE.Mesh = node;
    const source = mesh.geometry;
    const original = source.index;
    if (!original || !(original.array instanceof Uint16Array) || original.count < RUN * 4 ||
        source.groups.length || source.drawRange.start || source.drawRange.count < original.count ||
        Array.isArray(mesh.material) || mesh.material.transparent) return;

    // Share the immutable, interleaved GLB vertices across visits. Each scene
    // owns its index and draw range. The first half stays intact for shadows
    // and picking, even between a camera change and the next rendered frame.
    const geometry = new THREE.BufferGeometry();
    geometry.attributes = source.attributes;
    geometry.boundingBox = source.boundingBox;
    geometry.boundingSphere = source.boundingSphere;
    const count = original.count;
    const indices = new Uint16Array(count * 2);
    indices.set(original.array);
    const index = new THREE.BufferAttribute(indices, 1).setUsage(THREE.DynamicDrawUsage);
    geometry.setIndex(index);
    geometry.setDrawRange(0, count);
    mesh.geometry = geometry;

    const positions = geometry.getAttribute("position");
    const vertex = new THREE.Vector3();
    const transform = mesh.matrixWorld.clone();
    const bounds: THREE.Box3[] = [];
    for (let start = 0; start < count; start += RUN) {
      const box = new THREE.Box3();
      const end = Math.min(count, start + RUN);
      for (let i = start; i < end; i++) {
        box.expandByPoint(vertex.fromBufferAttribute(positions, indices[i]!));
      }
      bounds.push(box.applyMatrix4(transform).expandByScalar(0.0001));
    }

    const inView = new Uint8Array(bounds.length);
    const clip = new THREE.Matrix4();
    const lastClip = new THREE.Matrix4();
    let hasLastClip = false;
    const frustum = new THREE.Frustum();
    let visibleCount = 0;
    mesh.intersectsFrustum = view => {
      if (!view.intersectsObject(mesh)) return false;
      if (!mesh.matrixWorld.equals(transform)) return true;
      for (const box of bounds) if (view.intersectsBox(box)) return true;
      return false;
    };
    mesh.onBeforeRender = (_renderer, _scene, camera) => {
      if (!mesh.matrixWorld.equals(transform)) return;
      clip.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
      if (hasLastClip && clip.equals(lastClip)) {
        geometry.setDrawRange(count, visibleCount);
        return;
      }
      lastClip.copy(clip);
      hasLastClip = true;
      frustum.setFromProjectionMatrix(clip, camera.coordinateSystem, camera.reversedDepth);
      let changed = false;
      let length = 0;
      for (let i = 0; i < bounds.length; i++) {
        const included = Number(frustum.intersectsBox(bounds[i]!));
        if (inView[i] !== included) {
          inView[i] = included;
          changed = true;
        }
        if (!included) continue;
        const start = i * RUN;
        const end = Math.min(count, start + RUN);
        if (changed) indices.copyWithin(count + length, start, end);
        length += end - start;
      }
      if (changed && length) {
        index.clearUpdateRanges();
        index.addUpdateRange(count, length);
        index.needsUpdate = true;
      }
      visibleCount = length;
      geometry.setDrawRange(count, visibleCount);
    };
    mesh.onAfterRender = () => geometry.setDrawRange(0, count);

    const raycast = mesh.raycast.bind(mesh);
    mesh.raycast = (caster, hits) => {
      if (!mesh.matrixWorld.equals(transform)) return raycast(caster, hits);
      try {
        for (let i = 0; i < bounds.length; i++) {
          if (!caster.ray.intersectsBox(bounds[i]!)) continue;
          const start = i * RUN;
          geometry.setDrawRange(start, Math.min(RUN, count - start));
          raycast(caster, hits);
        }
      } finally {
        geometry.setDrawRange(0, count);
      }
    };
  });
}
