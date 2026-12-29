import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";

interface PoseGeometry {
  body: THREE.BufferGeometry;
  face: THREE.BufferGeometry | null;
}

/** Two shared rest poses; distant readers cost one body draw plus their real face. */
export class ReaderPoseCache {
  private poses = new Map<string, PoseGeometry>();
  readonly material = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.8 });

  create(model: THREE.Group, key: string, faceMaterial: THREE.Material | null): THREE.Group {
    let pose = this.poses.get(key);
    if (!pose) {
      model.updateWorldMatrix(true, true);
      const inverse = model.matrixWorld.clone().invert();
      const parts: THREE.BufferGeometry[] = [];
      let face: THREE.BufferGeometry | null = null;
      model.traverse((node) => {
        if (!(node instanceof THREE.Mesh) || !node.visible) return;
        const geometry = node.geometry.index ? node.geometry.toNonIndexed() : node.geometry.clone();
        // Bake the current animated morph pose before dropping morph buffers. A
        // shared merged mesh cannot retain the independent influences of every limb.
        if (node.geometry.morphAttributes.position?.length) {
          const positions = geometry.getAttribute("position");
          const vertex = new THREE.Vector3();
          const sourceIndex = node.geometry.index;
          for (let i = 0; i < positions.count; i += 1) {
            node.getVertexPosition(sourceIndex ? sourceIndex.getX(i) : i, vertex);
            positions.setXYZ(i, vertex.x, vertex.y, vertex.z);
          }
          geometry.computeVertexNormals();
        }
        geometry.morphAttributes = {};
        geometry.morphTargetsRelative = false;
        geometry.applyMatrix4(new THREE.Matrix4().multiplyMatrices(inverse, node.matrixWorld));
        if (node.material === faceMaterial) {
          face = geometry;
          return;
        }
        // Keep a consistent attribute set across all authored parts before merging.
        for (const name of Object.keys(geometry.attributes)) {
          if (name !== "position" && name !== "normal" && name !== "color") geometry.deleteAttribute(name);
        }
        if (!geometry.getAttribute("normal")) geometry.computeVertexNormals();
        // The packed costume already has linear RGB per vertex. Only the
        // remaining single-color parts need to bake their material tint.
        if (!geometry.hasAttribute("color")) {
          const material = Array.isArray(node.material) ? node.material[0] : node.material;
          const color = material instanceof THREE.MeshStandardMaterial ? material.color : new THREE.Color(0x888888);
          const colors = new Float32Array(geometry.getAttribute("position").count * 3);
          for (let i = 0; i < colors.length; i += 3) color.toArray(colors, i);
          geometry.setAttribute("color", new THREE.BufferAttribute(colors, 3));
        }
        parts.push(geometry);
      });
      const body = mergeGeometries(parts, false) ?? new THREE.BufferGeometry();
      parts.forEach((g) => g.dispose());
      pose = { body, face };
      this.poses.set(key, pose);
    }
    const group = new THREE.Group();
    group.name = "ReaderDistantPose";
    group.add(new THREE.Mesh(pose.body, this.material));
    if (pose.face && faceMaterial) group.add(new THREE.Mesh(pose.face, faceMaterial));
    // Contact decals remain, but distant readers avoid per-part dynamic shadow passes.
    return group;
  }

  dispose() {
    for (const pose of this.poses.values()) {
      pose.body.dispose();
      pose.face?.dispose();
    }
    this.poses.clear();
    this.material.dispose();
  }
}
