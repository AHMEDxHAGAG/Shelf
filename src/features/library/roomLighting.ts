import garden from "./garden.json";
import * as THREE from "three";
import type { RoomManifest } from "./manifest";

// Apply the same pool of light across rug edges and wood grain. World positions
// include the dequantization transform in the GLB. Upstairs copies keep their
// normal lighting. Leave the original material usable if the optional map fails.
export function lightFloor(room: THREE.Group, texture: THREE.Texture, anisotropy: number) {
  texture.flipY = false;
  texture.anisotropy = Math.min(4, anisotropy);
  room.traverse(node => {
    if (!(node instanceof THREE.Mesh) || !/^Static_mat_(plank_|rug_|runner_)/.test(node.name)) return;
    const mat = node.material;
    if (!(mat instanceof THREE.MeshStandardMaterial)) return;
    if (mat.map) mat.map.anisotropy = Math.min(4, anisotropy);
    mat.onBeforeCompile = shader => {
      shader.uniforms.floorLight = { value: texture };
      shader.vertexShader = "varying vec3 floorPosition;\n" + shader.vertexShader.replace(
        "#include <project_vertex>",
        `#include <project_vertex>
        floorPosition = (modelMatrix * vec4(transformed, 1.0)).xyz;`,
      );
      shader.fragmentShader = "varying vec3 floorPosition;\nuniform sampler2D floorLight;\n" +
        shader.fragmentShader.replace("#include <opaque_fragment>", `
          float incident = texture2D(floorLight, floorPosition.xz / vec2(18.8, 13.22)).r;
          outgoingLight *= mix(1.0, incident * 1.18, 1.0 - step(0.08, floorPosition.y));
          #include <opaque_fragment>`);
    };
    mat.needsUpdate = true;
  });
}

interface LampSource {
  position: THREE.Vector3;
  color: number;
  power: number;
  distance: number;
  range: number;
  windowOnly?: boolean;
}

// Keep a fixed shader light count per graphics tier. Fade to zero at the first
// omitted fixture's distance so crossing the boundary between two lamps cannot
// cause a flash.
export class RoomLamps {
  private readonly sources: LampSource[] = [];
  private readonly lights = Array.from({ length: 6 }, () => new THREE.PointLight(0xffbc70, 0, 2.3, 1.6));
  private activeCount = this.lights.length;
  private includeWindowBounce = false;
  private readonly lastEye = new THREE.Vector3(Infinity, Infinity, Infinity);
  private dirty = true;

  constructor(scene: THREE.Scene, manifest: RoomManifest) {
    for (const [x, y, z] of Object.values(manifest.landmarks.sconces)) {
      this.sources.push({ position: new THREE.Vector3(x, y, z + .14), color: 0xffbc70, power: .62, distance: 0, range: 2.5 });
    }
    for (const { id, center: [x, , z] } of manifest.interactives) {
      if (!id.startsWith("desk_")) continue;
      this.sources.push({ position: new THREE.Vector3(x, 1.08, z), color: 0xffbc70, power: .52, distance: 0, range: 1.75 });
    }
    // Match the two opal lamps on each gallery table without increasing the GPU light count.
    for (const [x, z, width] of garden.desks) {
      for (const side of [-1, 1]) {
        const position = new THREE.Vector3(x! + side * (width! / 2 - .18), garden.galleryHeight + 1.12, z!);
        this.sources.push({ position, color: 0xffbc70, power: .42, distance: 0, range: 1.65 });
      }
    }
    const winPos = manifest.landmarks.stained_glass_center;
    this.sources.push({
      position: new THREE.Vector3(winPos[0] + 0.9, winPos[1], winPos[2]),
      color: 0xffcb8c,
      power: 3.4,
      distance: 0,
      range: 9.5,
      windowOnly: true,
    });
    scene.add(...this.lights);
  }

  setProfile(activeLightCount: number, poolWindowBounce: boolean) {
    const clamped = Math.max(0, Math.min(this.lights.length, activeLightCount));
    if (clamped === this.activeCount && poolWindowBounce === this.includeWindowBounce) return;
    this.activeCount = clamped;
    this.includeWindowBounce = poolWindowBounce;
    this.lights.forEach((light, i) => {
      const enabled = i < clamped;
      light.visible = enabled;
      if (!enabled) light.intensity = 0;
    });
    this.dirty = true;
  }

  update(eye: THREE.Vector3) {
    if (!this.dirty && this.lastEye.distanceToSquared(eye) < 0.015) return;
    this.lastEye.copy(eye);
    this.dirty = false;
    if (this.activeCount <= 0) return;

    const candidates = this.includeWindowBounce
      ? this.sources
      : this.sources.filter(source => !source.windowOnly);
    for (const source of candidates) source.distance = source.position.distanceTo(eye);
    candidates.sort((a, b) => a.distance - b.distance);
    const cutoff = candidates[this.activeCount]?.distance ?? Infinity;
    for (let i = 0; i < this.lights.length; i++) {
      const light = this.lights[i]!;
      if (i >= this.activeCount) {
        light.visible = false;
        light.intensity = 0;
        continue;
      }
      const source = candidates[i]!;
      light.visible = true;
      light.color.setHex(source.color);
      light.position.copy(source.position);
      light.distance = source.range;
      light.intensity = source.power * (this.activeCount > 3 ? 1.65 : 1) * THREE.MathUtils.smoothstep(cutoff - source.distance, 0, 1.15);
    }
  }
}

// GLTF clones share the cached materials. Own only the enhanced finishes for
// this visit, including the floor's baked light hook (not copied by clone()).
export function enhanceSurfaces(room: THREE.Group, anisotropy: number) {
  const originals = new Map<THREE.Mesh, THREE.MeshStandardMaterial>();
  const finishes = new Map<THREE.MeshStandardMaterial, THREE.MeshStandardMaterial>();
  room.traverse(mesh => {
    if (!(mesh instanceof THREE.Mesh)) return;
    const base = mesh.material;
    if (!(base instanceof THREE.MeshStandardMaterial) || !base.map) return;
    let finish = finishes.get(base);
    if (!finish) {
      finish = base.clone();
      finish.onBeforeCompile = base.onBeforeCompile;
      finish.map = base.map.clone();
      finish.map.anisotropy = anisotropy;
      finish.map.needsUpdate = true;
      // Follow the original grain and tooling, so the relief stays registered
      // with the albedo even on the irregular leather panels.
      if (/plank|walnut|desk_top|leather|oak|lectern_wood/.test(base.name)) {
        finish.bumpMap = finish.map;
        finish.bumpScale = /leather/.test(base.name) ? .035 : .018;
        finish.roughness = THREE.MathUtils.clamp(base.roughness * .85, .38, .72);
      }
      finishes.set(base, finish);
    }
    originals.set(mesh, base);
    mesh.material = finish;
  });
  return () => {
    originals.forEach((base, mesh) => { mesh.material = base; });
    finishes.forEach(material => {
      material.map?.dispose();
      material.dispose();
    });
  };
}
