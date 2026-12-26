import * as THREE from "three";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { radioPoint } from "./roomAudio";

// Brass dial and bentwood cabinet, batched into one opaque draw.
export function radioModel() {
  const parts: THREE.BufferGeometry[] = [];
  function add(shape: THREE.BufferGeometry, color: string, x: number, y: number, z: number) {
    const geometry = shape.index ? shape.toNonIndexed() : shape;
    if (geometry !== shape) shape.dispose();
    geometry.translate(x, y, z);
    const rgb = new THREE.Color(color);
    const colors = new Float32Array(geometry.getAttribute("position").count * 3);
    for (let i = 0; i < colors.length; i += 3) rgb.toArray(colors, i);
    geometry.setAttribute("color", new THREE.BufferAttribute(colors, 3));
    parts.push(geometry);
  }
  const brass = "#edbc6c",
    leather = "#362118";
  for (const x of [-0.2, 0.2]) add(new THREE.BoxGeometry(0.045, 0.038, 0.132), leather, x, 0.019, 0);
  add(new RoundedBoxGeometry(0.55, 0.33, 0.192, 3, 0.034), "#99502f", 0, 0.192, 0);
  add(new RoundedBoxGeometry(0.52, 0.3, 0.194, 3, 0.025), brass, 0, 0.192, 0);
  add(new RoundedBoxGeometry(0.504, 0.285, 0.198, 3, 0.024), "#352522", 0, 0.192, 0);
  for (const side of [-1, 1]) {
    for (let i = 0; i < 11; i++)
      add(new THREE.BoxGeometry(0.014, 0.235, 0.009), "#b37b47", -0.209 + i * 0.022, 0.19, side * 0.104);
    add(new THREE.BoxGeometry(0.198, 0.087, 0.01), "#20554e", 0.126, 0.252, side * 0.105);
    for (let i = 0; i < 16; i++)
      add(
        new THREE.BoxGeometry(0.003, i % 3 ? 0.022 : 0.044, 0.004),
        brass,
        0.046 + i * 0.011,
        0.26,
        side * 0.112,
      );
    add(new THREE.BoxGeometry(0.005, 0.073, 0.004), "#f79248", 0.155, 0.252, side * 0.114);
    for (const x of [0.075, 0.173])
      add(
        new THREE.CylinderGeometry(0.036, 0.036, 0.036, 24).rotateX(Math.PI / 2),
        brass,
        x,
        0.135,
        0.112 * side,
      );
  }
  add(new THREE.CylinderGeometry(0.005, 0.006, 0.444, 8).rotateZ(-0.36), brass, 0.232, 0.56, 0);
  const geometry = mergeGeometries(parts);
  parts.forEach((p) => p.dispose());
  const mesh = new THREE.Mesh(
    geometry,
    new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.46, metalness: 0.18 }),
  );
  mesh.name = "Radio";
  mesh.position.set(radioPoint.x, 0.722, radioPoint.z);
  mesh.rotation.y = Math.PI;
  mesh.castShadow = true;
  return mesh;
}
