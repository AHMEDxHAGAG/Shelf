import { describe, expect, it, vi } from "vitest";
import * as THREE from "three";
import { FolioBookView } from "./FolioBookView";
import { Leaf } from "./folio/leaf.js";
import { pageUvToDocument, readingSign } from "./readingDirection";

describe("RTL book geometry and PDF coordinates", () => {
  it.each(["ltr", "rtl"] as const)("keeps front/back PDF coordinates exact in %s", (direction) => {
    // Exercise the real renderer hit-testing methods against actual Three.js
    // geometry without requiring a GPU/WebGL context in CI.
    const view = Object.create(FolioBookView.prototype);
    const group = new THREE.Group();
    const camera = new THREE.OrthographicCamera(-3, 3, 3, -3, 0.1, 100);
    camera.position.z = 10;
    camera.updateMatrixWorld(true);
    Object.assign(view, {
      look: { readingDirection: direction },
      root: group, pitch: 0,
      fullFit: () => ({ pos: new THREE.Vector3(), scale: 1 }),
      _e: new THREE.Euler(), _q: new THREE.Quaternion(),
      model: { group, shape: { hL: 0, hR: 0 } },
      d: { from: 1, pages: 4, Wp: 2, Hp: 2, ov: 0 }, reach: 0,
      camera, raycaster: new THREE.Raycaster(),
      renderer: { domElement: { getBoundingClientRect: () => ({ left: 0, top: 0, width: 600, height: 600 }) } },
      _ndc: new THREE.Vector2(), _inv: new THREE.Matrix4(),
      _plane: new THREE.Plane(), _v: new THREE.Vector3(), _hit: new THREE.Vector3(),
    });
    view.placeReadingPose();
    expect(group.scale.x).toBe(readingSign(direction));
    for (const front of [true, false]) {
      const mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
      const leaf = { mesh, k: 0, side: front ? 0 : 1, resting: true };
      mesh.userData.leaf = leaf;
      mesh.position.x = front ? 1 : -1;
      group.add(mesh);
      group.updateMatrixWorld(true);
      view.leafOf = new Map([[0, leaf]]);
      const faceU = direction === "rtl" ? 0.8 : 0.2;
      const uvX = front ? faceU : 1 - faceU;
      const worldX = readingSign(direction) * (mesh.position.x + 2 * uvX - 1);
      const screenX = 300 + worldX * 100;
      const hit = view.hitPage(screenX, 340);
      expect(hit.page).toBe(front ? 1 : 2);
      expect(hit.u).toBeCloseTo(0.2);
      expect(hit.v).toBeCloseTo(0.7);
      // Physical left/right edges map back to the canonical turning engine.
      expect(view.hitEdge(300 + readingSign(direction) * 190, 300)).toBe(1);
      expect(view.hitEdge(300 - readingSign(direction) * 190, 300)).toBe(-1);
      group.remove(mesh);
      mesh.geometry.dispose();
      mesh.material.dispose();
    }
  });

  it("sets the shared print/ink UV compensation on resting and airborne leaf materials", () => {
    const leaf = new Leaf({ u: {} });
    const view = Object.assign(Object.create(FolioBookView.prototype), {
      look: { readingDirection: "rtl" }, d: { from: 1, pages: 4 },
      pageTexture: () => null, inkTexture: () => null, ageLeaf: vi.fn(),
    });
    leaf.k = 0;
    view.assignLeafTextures(leaf);
    expect(leaf.u.readingRtl.value).toBe(1);
    const materials = Array.isArray(leaf.mesh.material) ? leaf.mesh.material : [leaf.mesh.material];
    for (const material of materials) {
      expect((material as THREE.ShaderMaterial).uniforms.readingRtl).toBe(leaf.u.readingRtl);
      expect((material as THREE.ShaderMaterial).fragmentShader).toContain("if (readingRtl > 0.5) puv.x = 1.0 - puv.x;");
      material.dispose();
    }
    view.look.readingDirection = "ltr";
    view.assignLeafTextures(leaf);
    expect(leaf.u.readingRtl.value).toBe(0);
    leaf.mesh.geometry.dispose();
  });

  it("maps ink coordinates without changing vertical orientation", () => {
    expect(pageUvToDocument(0, 0, true, "rtl")).toEqual({ u: 1, v: 1 });
    expect(pageUvToDocument(1, 1, false, "rtl")).toEqual({ u: 1, v: 0 });
  });
});
