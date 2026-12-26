import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";

type Point3 = [number, number, number];
type Surface = "plaster" | "panels" | "trim" | "ceiling" | "glass" | "honey";

// The original room is a cutaway. Close the open edges for the walking camera.
// Keep the additions beyond the walkable floor and above the mezzanine.
export function createRoomEnclosure() {
  const finishes: Record<Surface, THREE.MeshStandardMaterial> = {
    glass: new THREE.MeshStandardMaterial({ color: 0x657e82, emissive: 0x68878a, emissiveIntensity: 0.7 }),
    honey: new THREE.MeshStandardMaterial({ color: 0xba7c38, emissive: 0xffb758, emissiveIntensity: 0.85 }),
    plaster: new THREE.MeshStandardMaterial({ color: 0x5b493c, roughness: 0.93 }),
    panels: new THREE.MeshStandardMaterial({ color: 0x473025, roughness: 0.77 }),
    trim: new THREE.MeshStandardMaterial({ color: 0x37231b, roughness: 0.67 }),
    ceiling: new THREE.MeshStandardMaterial({ color: 0x382b23, roughness: 0.95 }),
  };
  const pieces: Record<Surface, THREE.BufferGeometry[]> = {
    plaster: [], panels: [], trim: [], ceiling: [], glass: [], honey: [],
  };
  const block = (surface: Surface, position: Point3, size: Point3) => {
    pieces[surface].push(new THREE.BoxGeometry(...size).translate(...position));
  };
  const wallHeight = 4.66;
  const roomWidth = 18.8;
  const roomDepth = 19.65;
  const centerDepth = 3.375;

  block("plaster", [9.4, wallHeight / 2, 13.28], [roomWidth + 0.2, wallHeight, 0.16]);
  block("plaster", [18.88, wallHeight / 2, centerDepth], [0.16, wallHeight, roomDepth + 0.16]);
  block("plaster", [9.4, wallHeight / 2, -6.53], [roomWidth + 0.2, wallHeight, 0.16]);
  block("ceiling", [9.4, wallHeight, centerDepth], [roomWidth + 0.25, 0.1, roomDepth + 0.15]);

  for (const y of [0.1, 1.1, 4.46]) {
    block("trim", [9.4, y, 13.15], [roomWidth, 0.12, 0.1]);
    block("trim", [18.75, y, centerDepth], [0.10, 0.12, roomDepth]);
  }
  // A round-headed window fits between two uprights. Model the fanlight
  // and the projecting sill separately so the reveals read from the aisle.
  function windowBay(center: Point3, yaw: number) {
    const add = (surface: Surface, geometry: THREE.BufferGeometry) =>
      pieces[surface].push(geometry.rotateY(yaw).translate(...center));
    const bar = (x: number, y: number, w: number, h: number, d = 0.07) =>
      add("trim", new THREE.BoxGeometry(w, h, d).translate(x, y, 0));
    add("honey", new THREE.CircleGeometry(.68, 32, 0, Math.PI).rotateY(Math.PI).translate(0, 0, .012));
    add("trim", new THREE.RingGeometry(.67, .76, 32, 1, 0, Math.PI).rotateY(Math.PI).translate(0, 0, -.04));
    for (let i = 1; i < 6; i++) {
      add("trim", new THREE.BoxGeometry(.68, .032, .06).translate(.34, 0, 0).rotateZ(i * Math.PI / 6));
    }
    add("glass", new THREE.PlaneGeometry(1.36, 1.84).rotateY(Math.PI).translate(0, -.92, .012));
    for (const x of [-.7, -.23, .23, .7]) bar(x, -.92, Math.abs(x) > .5 ? .09 : .042, 1.9);
    for (const y of [0, -.61, -1.22]) bar(0, y, 1.4, y ? .038 : .08);
    bar(0, -1.84, 1.62, .1, .28);
  }
  // A pair of smaller fanlights above the gallery reading row.
  for (const x of [14.9, 17.36]) {
    const panel = (s: Surface, y: number, w: number, h: number, z: number) =>
      block(s, [x, y, z], [w, h, .055]);
    panel("glass", 3.23, 1.24, 1.04, -6.27);
    pieces.honey.push(new THREE.CircleGeometry(.62, 28, 0, Math.PI).translate(x, 3.75, -6.23));
    pieces.trim.push(new THREE.RingGeometry(.61,.69,28,1,0,Math.PI).translate(x,3.75,-6.20));
    for (const dx of [-.64, 0, .64]) block("trim",[x+dx,3.23,-6.21],[.065,1.1,.08]);
    for (const y of [2.7,3.23,3.75]) panel("trim", y, 1.35, .064, -6.2);
    for (let i = 1; i < 5; i++) {
      pieces.trim.push(new THREE.BoxGeometry(.62, .029, .05).translate(.31,0,0)
        .rotateZ(i * Math.PI / 5).translate(x,3.75,-6.19));
    }
  }
  for (const x of [3.52, 5.87, 12.92, 15.27]) windowBay([x, 3.27, 13.1], 0);
  for (const z of [2.88, 5.17, 9.75]) windowBay([18.7, 3.27, z], Math.PI / 2);

  for (let x = 1.17; x < roomWidth; x += 2.35) {
    block("panels", [x, 0.57, 13.17], [2.22, 0.88, 0.06]);
    block("trim", [x + 1.17, 2.74, 13.15], [0.1, 3.35, 0.10]);
  }
  for (let z = 0.59; z < 12; z += 2.29) {
    block("panels", [18.78, 0.57, z], [0.06, 0.88, 2.17]);
    block("trim", [18.75, 2.74, z + 1.14], [0.10, 3.35, 0.11]);
  }
  for (const z of [2.3, 5.75, 9.2, 12.65]) {
    block("trim", [9.4, 4.48, z], [roomWidth, 0.23, 0.2]);
  }

  const group = new THREE.Group();
  group.name = "FirstPersonRoomEnclosure";
  for (const surface of Object.keys(finishes) as Surface[]) {
    const geometry = mergeGeometries(pieces[surface]);
    for (const piece of pieces[surface]) piece.dispose();
    if (geometry) {
      const mesh = new THREE.Mesh(geometry, finishes[surface]);
      mesh.receiveShadow = true;
      group.add(mesh);
    }
  }
  return group;
}
