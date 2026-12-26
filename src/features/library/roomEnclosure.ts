import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";

type Point3 = [number, number, number];
type Surface = "plaster" | "panels" | "trim" | "ceiling" | "glass" | "honey";

// One backlit pane shared by all the new windows. The inset lead and border
// live in the texture so they add no transparent surfaces or extra draws.
function windowGlass() {
  const canvas = document.createElement("canvas");
  canvas.width = 256;
  canvas.height = 384;
  const ctx = canvas.getContext("2d")!;
  const sky = ctx.createLinearGradient(0, 0, 0, canvas.height);
  sky.addColorStop(0, "#86a6ae");
  sky.addColorStop(.55, "#ffe1af");
  sky.addColorStop(1, "#927451");
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, 256, 384);
  ctx.lineWidth = 2;
  ctx.strokeStyle = "#644529";
  for (let y = -1; y <= 9; y++) {
    for (let x = y % 2 === 0 ? 0 : -32; x <= 256; x += 64) {
      ctx.beginPath();
      ctx.moveTo(x, y * 48 - 48);
      ctx.lineTo(x + 32, y * 48);
      ctx.lineTo(x, y * 48 + 48);
      ctx.lineTo(x - 32, y * 48);
      ctx.closePath();
      ctx.fillStyle = (x + y * 13) % 7 < 3 ? "#ffdc9c33" : "#686b6724";
      ctx.fill();
      ctx.stroke();
    }
  }
  for (const [inset, width, color] of [[10, 20, "#874f27"], [23, 8, "#31555a"], [28, 3, "#ffc760"]] as const) {
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.strokeRect(inset, inset, 256 - 2 * inset, 384 - 2 * inset);
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return new THREE.MeshBasicMaterial({ map: texture, color: new THREE.Color(1.75, 1.6, 1.4) });
}

// The original room is a cutaway. Close the open edges for the walking camera.
// Keep the additions beyond the walkable floor and above the mezzanine.
export function createRoomEnclosure() {
  const finishes: Record<Surface, THREE.MeshStandardMaterial | THREE.MeshBasicMaterial> = {
    glass: windowGlass(),
    honey: new THREE.MeshStandardMaterial({ color: 0xba7c38, emissive: 0xffb758, emissiveIntensity: 0.85 }),
    plaster: new THREE.MeshStandardMaterial({ color: 0x785443, roughness: 0.93, vertexColors: true }),
    panels: new THREE.MeshStandardMaterial({ color: 0x473025, roughness: 0.77 }),
    trim: new THREE.MeshStandardMaterial({ color: 0x37231b, roughness: 0.67 }),
    ceiling: new THREE.MeshStandardMaterial({ color: 0x453129, roughness: 0.95 }),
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

  // Paint the indirect window spill into each wall once, in linear light.
  const south = [3.52, 5.87, 12.92, 15.27];
  const east = [2.88, 5.17, 9.75];
  const north = [14.9, 17.36];
  const galleryEast = [-4.8, -2.34];
  const wall = (center: Point3, width: number, yaw: number, windows: number[]) => {
    const panel = new THREE.PlaneGeometry(width, wallHeight, 84, 20);
    panel.rotateY(yaw).translate(...center);
    const vertices = panel.getAttribute("position");
    const colors = [];
    for (let i = 0; i < vertices.count; i++) {
      const u = yaw === -Math.PI / 2 ? vertices.getZ(i) : vertices.getX(i);
      const v = vertices.getY(i) - (windows === north || u < 0 ? 3.4 : 2.7);
      const distance = Math.min(...windows.map(x => (u - x) ** 2));
      const glow = Math.exp(-distance * .95 - v * v * .72);
      colors.push(.36 + glow * 2.5, .35 + glow * 1.95, .35 + glow * 1.22);
    }
    panel.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
    pieces.plaster.push(panel);
  };
  wall([9.4, wallHeight / 2, 13.2], roomWidth + .2, Math.PI, south);
  wall([18.8, wallHeight / 2, centerDepth], roomDepth + .16, -Math.PI / 2, east.concat(galleryEast));
  wall([9.4, wallHeight / 2, -6.45], roomWidth + .2, 0, north);
  block("ceiling", [9.4, wallHeight, centerDepth], [roomWidth + 0.25, 0.1, roomDepth + 0.15]);

  for (const y of [0.1, 1.1, 4.36, 4.53]) {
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
    bar(0, -1.93, 1.48, .08, .18);
    for (const x of [-.7, .7]) bar(x, 0, .21, .1, .17);
  }
  // Shorter fanlights fit above the gallery floor on the north and east walls.
  function fanlight(center: Point3, yaw: number) {
    const add = (surface: Surface, geometry: THREE.BufferGeometry) =>
      pieces[surface].push(geometry.rotateY(yaw).translate(...center));
    add("glass", new THREE.PlaneGeometry(1.24, 1.04).translate(0, -.52, 0));
    add("honey", new THREE.CircleGeometry(.62, 28, 0, Math.PI));
    add("trim", new THREE.RingGeometry(.61, .69, 28, 1, 0, Math.PI).translate(0, 0, .06));
    for (const x of [-.64, 0, .64]) {
      add("trim", new THREE.BoxGeometry(.065, 1.1, .08).translate(x, -.52, .06));
    }
    for (const y of [-1.05, -.52, 0]) {
      add("trim", new THREE.BoxGeometry(1.35, .064, y < -1 ? .21 : .08).translate(0, y, .06));
    }
    for (let i = 1; i < 5; i++) {
      add("trim", new THREE.BoxGeometry(.62, .029, .05).translate(.31, 0, 0)
        .rotateZ(i * Math.PI / 5).translate(0, 0, .065));
    }
  }
  for (const x of north) fanlight([x, 3.75, -6.24], 0);
  for (const z of galleryEast) fanlight([18.7, 3.75, z], -Math.PI / 2);
  block("trim", [18.74, 2.48, -3.26], [.13, .1, 6.48]);
  for (const x of south) windowBay([x, 3.27, 13.1], 0);
  for (const z of east) windowBay([18.7, 3.27, z], Math.PI / 2);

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
