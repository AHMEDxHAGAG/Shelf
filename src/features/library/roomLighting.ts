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

// Keep a fixed shader light count. Fade to zero at the first omitted fixture's
// distance so crossing the boundary between two lamps cannot cause a flash.
export class RoomLamps {
  private readonly sources: { position: THREE.Vector3; power: number; distance: number; range: number }[] = [];
  private readonly lights = Array.from({ length: 3 }, () => new THREE.PointLight(0xffbc70, 0, 2.3, 1.6));

  constructor(scene: THREE.Scene, manifest: RoomManifest) {
    for (const [x, y, z] of Object.values(manifest.landmarks.sconces)) {
      this.sources.push({ position: new THREE.Vector3(x, y, z + .14), power: .62, distance: 0, range: 2.5 });
    }
    for (const { id, center: [x, , z] } of manifest.interactives) {
      if (!id.startsWith("desk_")) continue;
      this.sources.push({ position: new THREE.Vector3(x, 1.08, z), power: .52, distance: 0, range: 1.75 });
    }
    // Match the two opal lamps on each gallery table without increasing the GPU light count.
    for (const [x, z, width] of garden.desks) {
      for (const side of [-1, 1]) {
        const position = new THREE.Vector3(x! + side * (width! / 2 - .18), garden.galleryHeight + 1.12, z!);
        this.sources.push({ position, power: .42, distance: 0, range: 1.65 });
      }
    }
    scene.add(...this.lights);
  }

  update(eye: THREE.Vector3) {
    for (const source of this.sources) source.distance = source.position.distanceTo(eye);
    this.sources.sort((a, b) => a.distance - b.distance);
    const cutoff = this.sources[this.lights.length]!.distance;
    this.lights.forEach((light, i) => {
      const source = this.sources[i]!;
      light.position.copy(source.position);
      light.distance = source.range;
      light.intensity = source.power * THREE.MathUtils.smoothstep(cutoff - source.distance, 0, 1.15);
    });
  }
}
