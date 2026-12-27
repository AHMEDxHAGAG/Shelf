// Extracts the WBoard_V1 rolling whiteboard frame and marker tray from the
// Sketchfab `Whiteboards +` CC-BY-4.0 GLB (Michael V, https://sketchfab.com/bossdeff)
// into a lightweight, clean public/library/whiteboard.glb with:
//   - all baked graffiti/photo textures stripped (reduces 2.7 MB -> ~75 KB)
//   - casters grounded at y = 0, centered on X/Z
//   - separate Whiteboard_Surface_Front / Whiteboard_Surface_Back quads with clean [0,1] UVs
//   - clean Winter Garden PBR materials (warm espresso bronze frame, matte ceramic board, teal/brass markers)
//
// Usage: node scripts/extract-whiteboard-glb.mjs [input.glb] [output.glb]

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

const inputPath = resolve(process.argv[2] ?? "E:/whiteboards.glb");
const outputPath = resolve(process.argv[3] ?? "public/library/whiteboard.glb");

const buf = readFileSync(inputPath);
if (buf.readUInt32LE(0) !== 0x46546c67) {
  throw new Error("Input file is not a valid glTF 2.0 binary (GLB).");
}
const jsonLen = buf.readUInt32LE(12);
const json = JSON.parse(buf.toString("utf8", 20, 20 + jsonLen));
const binOffset = 20 + jsonLen + 8;

function readAccessor(idx) {
  const acc = json.accessors[idx];
  const bv = json.bufferViews[acc.bufferView];
  const offset = binOffset + (bv.byteOffset ?? 0) + (acc.byteOffset ?? 0);
  const compCount =
    acc.type === "VEC3" ? 3 : acc.type === "VEC2" ? 2 : acc.type === "VEC4" ? 4 : 1;
  const out = [];
  for (let i = 0; i < acc.count; i += 1) {
    const arr = new Array(compCount);
    for (let j = 0; j < compCount; j += 1) {
      if (acc.componentType === 5126) arr[j] = buf.readFloatLE(offset + (i * compCount + j) * 4);
      else if (acc.componentType === 5123) arr[j] = buf.readUInt16LE(offset + (i * compCount + j) * 2);
      else if (acc.componentType === 5125) arr[j] = buf.readUInt32LE(offset + (i * compCount + j) * 4);
      else throw new Error(`Unsupported componentType ${acc.componentType}`);
    }
    out.push(arr);
  }
  return out;
}

function mat4Mul(a, b) {
  const out = new Array(16).fill(0);
  for (let c = 0; c < 4; c += 1) {
    for (let r = 0; r < 4; r += 1) {
      for (let k = 0; k < 4; k += 1) {
        out[c * 4 + r] += a[k * 4 + r] * b[c * 4 + k];
      }
    }
  }
  return out;
}

function xfPt(m, p) {
  return [
    m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12],
    m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13],
    m[2] * p[0] + m[6] * p[1] + m[10] * p[2] + m[14],
  ];
}

function xfDir(m, d) {
  const v = [
    m[0] * d[0] + m[4] * d[1] + m[8] * d[2],
    m[1] * d[0] + m[5] * d[1] + m[9] * d[2],
    m[2] * d[0] + m[6] * d[1] + m[10] * d[2],
  ];
  const len = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / len, v[1] / len, v[2] / len];
}

function normalize(v) {
  const len = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / len, v[1] / len, v[2] / len];
}

function triNormalAndArea(a, b, c) {
  const ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const ac = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
  const cr = [
    ab[1] * ac[2] - ab[2] * ac[1],
    ab[2] * ac[0] - ab[0] * ac[2],
    ab[0] * ac[1] - ab[1] * ac[0],
  ];
  const mag = Math.hypot(cr[0], cr[1], cr[2]);
  return {
    normal: mag > 1e-12 ? [cr[0] / mag, cr[1] / mag, cr[2] / mag] : [0, 1, 0],
    area: mag * 0.5,
  };
}

const worldByName = new Map();
const idMat = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
function walk(idx, parent) {
  const node = json.nodes[idx];
  const m = node.matrix ? mat4Mul(parent, node.matrix) : parent;
  if (node.name && node.mesh !== undefined) {
    worldByName.set(node.name, { meshIndex: node.mesh, matrix: m });
  }
  for (const ch of node.children ?? []) walk(ch, m);
}
for (const root of json.scenes[0].nodes) walk(root, idMat);

function loadWorldMesh(name) {
  const entry = worldByName.get(name);
  if (!entry) throw new Error(`Node ${name} not found in ${inputPath}`);
  const prim = json.meshes[entry.meshIndex].primitives[0];
  const rawPos = readAccessor(prim.attributes.POSITION);
  const rawNrm = readAccessor(prim.attributes.NORMAL);
  const rawInd = readAccessor(prim.indices).map((x) => x[0]);
  const positions = rawPos.map((p) => xfPt(entry.matrix, p));
  const normals = rawNrm.map((n) => xfDir(entry.matrix, n));
  return { positions, normals, indices: rawInd };
}

const frameSrc = loadWorldMesh("WBoard_V1_White_Board_0");
const markersSrc = loadWorldMesh("WBoard_V1_Markers_White_Board_0");

// Ground board casters flush on y = 0 and center horizontally on X/Z.
let minX = Infinity;
let maxX = -Infinity;
let minY = Infinity;
let maxY = -Infinity;
let minZ = Infinity;
let maxZ = -Infinity;
for (const p of frameSrc.positions) {
  if (p[0] < minX) minX = p[0];
  if (p[0] > maxX) maxX = p[0];
  if (p[1] < minY) minY = p[1];
  if (p[1] > maxY) maxY = p[1];
  if (p[2] < minZ) minZ = p[2];
  if (p[2] > maxZ) maxZ = p[2];
}
const shift = [-(minX + maxX) * 0.5, -minY, -(minZ + maxZ) * 0.5];
const shiftPts = (pts) => pts.map((p) => [p[0] + shift[0], p[1] + shift[1], p[2] + shift[2]]);

frameSrc.positions = shiftPts(frameSrc.positions);
markersSrc.positions = shiftPts(markersSrc.positions);

const frameIndices = [];
const frontPts = [];
const backPts = [];
const frontNormals = [];
const backNormals = [];

for (let i = 0; i < frameSrc.indices.length; i += 3) {
  const ia = frameSrc.indices[i];
  const ib = frameSrc.indices[i + 1];
  const ic = frameSrc.indices[i + 2];
  const a = frameSrc.positions[ia];
  const b = frameSrc.positions[ib];
  const c = frameSrc.positions[ic];
  const { normal, area } = triNormalAndArea(a, b, c);
  if (area > 0.3 && normal[2] > 0.9 && normal[1] > 0.1) {
    frontPts.push(a, b, c);
    frontNormals.push(normal);
  } else if (area > 0.3 && normal[2] < -0.9 && normal[1] < -0.1) {
    backPts.push(a, b, c);
    backNormals.push(normal);
  } else {
    frameIndices.push(ia, ib, ic);
  }
}

if (frontPts.length !== 6 || backPts.length !== 6) {
  throw new Error(
    `Expected 2 front and 2 back board surface triangles, got ${frontPts.length / 3} and ${backPts.length / 3}`,
  );
}

function makeSurfaceQuad(pts, normals, flipHorizontal) {
  const avgNormal = normalize(
    normals.reduce((acc, n) => [acc[0] + n[0], acc[1] + n[1], acc[2] + n[2]], [0, 0, 0]),
  );
  const qMinX = Math.min(...pts.map((p) => p[0]));
  const qMaxX = Math.max(...pts.map((p) => p[0]));
  const qMinY = Math.min(...pts.map((p) => p[1]));
  const qMaxY = Math.max(...pts.map((p) => p[1]));
  const qMinZ = Math.min(...pts.map((p) => p[2]));
  const qMaxZ = Math.max(...pts.map((p) => p[2]));

  // Slight outward offset prevents z-fighting with the backing frame.
  const eps = 0.0012;
  const o = avgNormal.map((v) => v * eps);
  // Both front and back faces lean back (+Y correlates with smaller Z).
  const bl = [qMinX + o[0], qMinY + o[1], qMaxZ + o[2]];
  const br = [qMaxX + o[0], qMinY + o[1], qMaxZ + o[2]];
  const tl = [qMinX + o[0], qMaxY + o[1], qMinZ + o[2]];
  const tr = [qMaxX + o[0], qMaxY + o[1], qMinZ + o[2]];

  if (!flipHorizontal) {
    // Facing +Z: left = minX, right = maxX, bottom = minY, top = maxY.
    return {
      positions: [bl, br, tr, tl],
      normals: [avgNormal, avgNormal, avgNormal, avgNormal],
      uvs: [
        [0, 0],
        [1, 0],
        [1, 1],
        [0, 1],
      ],
      indices: [0, 1, 2, 0, 2, 3],
    };
  }
  // Facing -Z: viewer's left = maxX, viewer's right = minX.
  return {
    positions: [br, bl, tl, tr],
    normals: [avgNormal, avgNormal, avgNormal, avgNormal],
    uvs: [
      [0, 0],
      [1, 0],
      [1, 1],
      [0, 1],
    ],
    indices: [0, 1, 2, 0, 2, 3],
  };
}

function compactMesh(positions, normals, indices) {
  const remap = new Map();
  const outPos = [];
  const outNrm = [];
  const outInd = [];
  for (const idx of indices) {
    let mapped = remap.get(idx);
    if (mapped === undefined) {
      mapped = outPos.length;
      remap.set(idx, mapped);
      outPos.push(positions[idx]);
      outNrm.push(normalize(normals[idx]));
    }
    outInd.push(mapped);
  }
  return { positions: outPos, normals: outNrm, indices: outInd };
}

const frontQuad = makeSurfaceQuad(frontPts, frontNormals, false);
const backQuad = makeSurfaceQuad(backPts, backNormals, true);
const frameMesh = compactMesh(frameSrc.positions, frameSrc.normals, frameIndices);
const markersMesh = compactMesh(markersSrc.positions, markersSrc.normals, markersSrc.indices);

// Build GLB binary buffers with 4-byte alignment.
const chunks = [];
let byteLength = 0;
const bufferViews = [];
const accessors = [];

function pad4() {
  const rem = byteLength % 4;
  if (rem !== 0) {
    const pad = Buffer.alloc(4 - rem);
    chunks.push(pad);
    byteLength += pad.length;
  }
}

function pushFloatArray(flat, type, computeMinMax) {
  pad4();
  const data = Buffer.alloc(flat.length * 4);
  for (let i = 0; i < flat.length; i += 1) data.writeFloatLE(flat[i], i * 4);
  const bvIndex = bufferViews.length;
  bufferViews.push({
    buffer: 0,
    byteOffset: byteLength,
    byteLength: data.length,
    target: 34962, // ARRAY_BUFFER
  });
  chunks.push(data);
  byteLength += data.length;

  const comp = type === "VEC3" ? 3 : type === "VEC2" ? 2 : 1;
  const count = flat.length / comp;
  const acc = {
    bufferView: bvIndex,
    componentType: 5126, // FLOAT
    count,
    type,
  };
  if (computeMinMax) {
    const min = new Array(comp).fill(Infinity);
    const max = new Array(comp).fill(-Infinity);
    for (let i = 0; i < count; i += 1) {
      for (let j = 0; j < comp; j += 1) {
        const v = flat[i * comp + j];
        if (v < min[j]) min[j] = v;
        if (v > max[j]) max[j] = v;
      }
    }
    acc.min = min;
    acc.max = max;
  }
  const accIndex = accessors.length;
  accessors.push(acc);
  return accIndex;
}

function pushIndexArray(indices) {
  pad4();
  const maxIdx = indices.reduce((m, v) => (v > m ? v : m), 0);
  const useU32 = maxIdx > 65535;
  const data = Buffer.alloc(indices.length * (useU32 ? 4 : 2));
  for (let i = 0; i < indices.length; i += 1) {
    if (useU32) data.writeUInt32LE(indices[i], i * 4);
    else data.writeUInt16LE(indices[i], i * 2);
  }
  const bvIndex = bufferViews.length;
  bufferViews.push({
    buffer: 0,
    byteOffset: byteLength,
    byteLength: data.length,
    target: 34963, // ELEMENT_ARRAY_BUFFER
  });
  chunks.push(data);
  byteLength += data.length;

  const accIndex = accessors.length;
  accessors.push({
    bufferView: bvIndex,
    componentType: useU32 ? 5125 : 5123,
    count: indices.length,
    type: "SCALAR",
  });
  return accIndex;
}

function buildPrimitive(mesh, materialIndex) {
  const attributes = {
    POSITION: pushFloatArray(mesh.positions.flat(), "VEC3", true),
    NORMAL: pushFloatArray(mesh.normals.flat(), "VEC3", false),
  };
  if (mesh.uvs) {
    attributes.TEXCOORD_0 = pushFloatArray(mesh.uvs.flat(), "VEC2", false);
  }
  return {
    attributes,
    indices: pushIndexArray(mesh.indices),
    material: materialIndex,
    mode: 4,
  };
}

const materials = [
  {
    name: "Whiteboard_Frame",
    pbrMetallicRoughness: {
      baseColorFactor: [0.18, 0.125, 0.09, 1.0],
      metallicFactor: 0.35,
      roughnessFactor: 0.44,
    },
  },
  {
    name: "Whiteboard_Surface",
    pbrMetallicRoughness: {
      baseColorFactor: [0.97, 0.955, 0.92, 1.0],
      metallicFactor: 0.0,
      roughnessFactor: 0.38,
    },
  },
  {
    name: "Whiteboard_Markers",
    pbrMetallicRoughness: {
      baseColorFactor: [0.12, 0.34, 0.31, 1.0],
      metallicFactor: 0.12,
      roughnessFactor: 0.38,
    },
  },
];

const meshes = [
  { name: "Whiteboard_Frame", primitives: [buildPrimitive(frameMesh, 0)] },
  { name: "Whiteboard_Surface_Front", primitives: [buildPrimitive(frontQuad, 1)] },
  { name: "Whiteboard_Surface_Back", primitives: [buildPrimitive(backQuad, 1)] },
  { name: "Whiteboard_Markers", primitives: [buildPrimitive(markersMesh, 2)] },
];

const gltf = {
  asset: {
    version: "2.0",
    generator: "Shelf extract-whiteboard-glb.mjs",
    extras: {
      title: "Whiteboards + (WBoard_V1 frame & marker tray)",
      author: "Michael V (https://sketchfab.com/bossdeff)",
      source: "https://sketchfab.com/3d-models/whiteboards-7d8f4a0e7bfd4e44ad468b3a2075c4f8",
      license: "CC-BY-4.0 (http://creativecommons.org/licenses/by/4.0/)",
      modifications:
        "Extracted WBoard_V1 and WBoard_V1_Markers; removed baked textures and added clean UV-mapped writing surface quads and Winter Garden PBR colors.",
    },
  },
  scene: 0,
  scenes: [{ name: "WhiteboardScene", nodes: [0] }],
  nodes: [
    { name: "WhiteboardRoot", children: [1, 2, 3, 4] },
    { name: "Whiteboard_Frame", mesh: 0 },
    { name: "Whiteboard_Surface_Front", mesh: 1 },
    { name: "Whiteboard_Surface_Back", mesh: 2 },
    { name: "Whiteboard_Markers", mesh: 3 },
  ],
  meshes,
  materials,
  accessors,
  bufferViews,
  buffers: [{ byteLength }],
};

pad4();
const binBuf = Buffer.concat(chunks);
let jsonStr = JSON.stringify(gltf);
while (Buffer.byteLength(jsonStr, "utf8") % 4 !== 0) jsonStr += " ";
const jsonBuf = Buffer.from(jsonStr, "utf8");

const totalLen = 12 + 8 + jsonBuf.length + 8 + binBuf.length;
const header = Buffer.alloc(12);
header.writeUInt32LE(0x46546c67, 0);
header.writeUInt32LE(2, 4);
header.writeUInt32LE(totalLen, 8);

const jsonHeader = Buffer.alloc(8);
jsonHeader.writeUInt32LE(jsonBuf.length, 0);
jsonHeader.writeUInt32LE(0x4e4f534a, 4);

const binHeader = Buffer.alloc(8);
binHeader.writeUInt32LE(binBuf.length, 0);
binHeader.writeUInt32LE(0x004e4942, 4);

mkdirSync(dirname(outputPath), { recursive: true });
writeFileSync(outputPath, Buffer.concat([header, jsonHeader, jsonBuf, binHeader, binBuf]));

const surfaceW = Math.hypot(
  frontQuad.positions[1][0] - frontQuad.positions[0][0],
  frontQuad.positions[1][2] - frontQuad.positions[0][2],
);
const surfaceH = Math.hypot(
  frontQuad.positions[3][1] - frontQuad.positions[0][1],
  frontQuad.positions[3][2] - frontQuad.positions[0][2],
);
console.log("Wrote", outputPath, {
  bytes: totalLen,
  frameVerts: frameMesh.positions.length,
  frameTris: frameMesh.indices.length / 3,
  markersVerts: markersMesh.positions.length,
  markersTris: markersMesh.indices.length / 3,
  boardWidthM: +surfaceW.toFixed(4),
  boardHeightM: +surfaceH.toFixed(4),
  aspect: +(surfaceW / surfaceH).toFixed(4),
  frontNormal: frontQuad.normals[0].map((v) => +v.toFixed(4)),
  frontBottomY: +frontQuad.positions[0][1].toFixed(4),
  frontTopY: +frontQuad.positions[3][1].toFixed(4),
  totalHeightM: +(maxY - minY).toFixed(4),
  totalWidthM: +(maxX - minX).toFixed(4),
  totalDepthM: +(maxZ - minZ).toFixed(4),
});
