import * as THREE from "three";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import { createTypographicCoverTexture, loadBookCover } from "./bookRenderer";
import type { BookPlacement } from "./layout";

// Shared proportions for the book held by the player and seen by room members.
export class CarriedBook extends THREE.Group {
  private readonly binding = new THREE.Mesh(
    new RoundedBoxGeometry(0.234, 0.33, 0.0055, 2, 0.002),
    new THREE.MeshStandardMaterial({ color: "#485c4c", roughness: 0.8 }),
  );
  private readonly pages = new THREE.Mesh(
    new THREE.BoxGeometry(0.221, 0.317, 0.037),
    new THREE.MeshStandardMaterial({ color: "#ddd1b4" }),
  );
  private readonly artwork = new THREE.Mesh(
    new THREE.PlaneGeometry(0.229, 0.325),
    new THREE.MeshStandardMaterial({ roughness: 0.65, emissive: 0x332b20, emissiveIntensity: 0.24 }),
  );
  private outerCover?: THREE.Mesh;
  private revision = 0;
  private readonly hands: THREE.Group[] = [];
  private baseScale?: number;

  constructor(withHands = false) {
    super();
    this.name = "CarriedBook";
    this.pages.position.set(0.006, 0, 0);
    // Two separate boards leave the cream fore edge exposed.
    const back = new THREE.Mesh(this.binding.geometry, this.binding.material);
    for (const [board, z] of [[this.binding, 0.022], [back, -0.022]] as const) {
      board.position.z = z;
      this.add(board);
    }
    const spine = new THREE.Mesh(
      new RoundedBoxGeometry(0.016, 0.33, 0.049, 2, 0.007),
      this.binding.material,
    );
    spine.position.x = -0.11;
    this.add(spine);
    this.artwork.position.z = 0.025;
    this.artwork.visible = false;
    this.add(this.pages, this.artwork);
    if (withHands) this.addHands();
    else {
      // Readers can approach from either side. Reuse the same cover texture.
      this.outerCover = this.artwork.clone();
      this.outerCover.position.z = -0.025;
      this.outerCover.rotation.y = Math.PI;
      this.add(this.outerCover);
    }
  }

  placeInView(aspect: number, y: number) {
    // Leave room for the fore edge and the grip, even on portrait screens.
    const portrait = 1 - THREE.MathUtils.smoothstep(aspect, 0.45, 1);
    this.position.set(THREE.MathUtils.clamp(aspect * 0.44 - 0.19, 0, 0.34), y, -0.73 - 0.33 * portrait);
  }

  coverRect(camera: THREE.Camera, viewport: DOMRect) {
    // The sitting camera may have already hidden the group. Project its last
    // walking pose until the cover is released, even on a slow render frame.
    if (!this.artwork.visible || this.position.z >= 0 || !viewport.width || !viewport.height) return null;
    this.artwork.updateWorldMatrix(true, false);
    const bounds = new THREE.Box2();
    for (const x of [-.5, .5]) for (const y of [-.5, .5]) {
      const point = new THREE.Vector3(x * .229, y * .325, 0)
        .applyMatrix4(this.artwork.matrixWorld).project(camera);
      bounds.expandByPoint(new THREE.Vector2(
        viewport.left + (point.x + 1) * viewport.width / 2,
        viewport.top + (1 - point.y) * viewport.height / 2,
      ));
    }
    const { min, max } = bounds;
    return { left: min.x, top: min.y, width: max.x - min.x, height: max.y - min.y };
  }

  private addHands() {
    const glove = new THREE.MeshStandardMaterial({ color: "#976343", roughness: 0.78 });
    const cuff = new THREE.MeshStandardMaterial({ color: "#bb8649", roughness: 0.9 });
    const wool = new THREE.MeshStandardMaterial({ color: "#215443", roughness: 0.95 });
    const palm = new RoundedBoxGeometry(0.065, 0.103, 0.068, 3, 0.031);
    const thumb = new THREE.CapsuleGeometry(0.016, 0.037, 5, 12);
    const finger = new THREE.CapsuleGeometry(0.011, 0.055, 4, 10);
    const sleeve = new THREE.CylinderGeometry(0.042, 0.068, 0.4, 20);
    const knit = new THREE.CylinderGeometry(0.043, 0.046, 0.023, 20);
    for (const side of [-1, 1]) {
      const hand = new THREE.Group();
      hand.scale.x = side;
      hand.position.y = side * 0.008;
      const grip = new THREE.Mesh(palm, glove);
      grip.position.set(0.141, -0.128, 0);
      grip.rotation.z = 0.21;
      const pad = new THREE.Mesh(thumb, glove);
      pad.position.set(0.112, -0.106, 0.038);
      pad.rotation.z = 0.72;
      hand.add(grip, pad);
      // Fingers wrap behind the back board, thumb rests on the front.
      for (let i = 0; i < 4; i++) {
        const digit = new THREE.Mesh(finger, glove);
        digit.position.set(0.105 + i * 0.006, -0.077 - i * 0.022, -0.034);
        digit.rotation.z = 1.43;
        hand.add(digit);
      }
      const arm = new THREE.Group();
      arm.position.set(0.155, -0.16, 0.01);
      arm.rotation.set(-0.4, 0, 0.38);
      const wrist = new THREE.Mesh(knit, cuff);
      wrist.position.y = -0.01;
      const forearm = new THREE.Mesh(sleeve, wool);
      forearm.position.y = -0.22;
      arm.add(wrist, forearm);
      hand.add(arm);
      this.hands.push(hand);
      this.add(hand);
    }
  }

  setCover(placement: BookPlacement | undefined, onChange: () => void) {
    const revision = ++this.revision;
    const material = this.artwork.material;
    material.map?.dispose();
    material.map = placement ? createTypographicCoverTexture(placement, 4, 512) : null;
    material.needsUpdate = true;
    this.artwork.visible = Boolean(placement);
    if (this.outerCover) this.outerCover.visible = this.artwork.visible;
    if (!placement) return;
    this.binding.material.color.set(placement.cloth);
    const scale = this.baseScale ??= this.scale.y;
    const ratio = (placement.depth / placement.height) * (0.325 / 0.229);
    const height = placement.card.book_size === "pocket" ? .83 : Math.min(1, 1.32 / ratio);
    this.scale.set(scale * ratio * height, scale * height, scale);
    for (const hand of this.hands) {
      const side = Math.sign(hand.scale.x);
      hand.scale.set(side / (ratio * height), 1 / height, 1);
      hand.position.set(side * .12 * (1 - 1 / (ratio * height)), (side * .008 + .12) / height - .12, 0);
    }
    loadBookCover(placement, 4, 512, () => revision === this.revision, texture => {
      material.map?.dispose();
      material.map = texture;
      material.needsUpdate = true;
      onChange();
    });
  }

  dispose() {
    this.revision++;
    const geometries = new Set<THREE.BufferGeometry>();
    const materials = new Set<THREE.MeshStandardMaterial>();
    this.traverse(object => {
      if (object instanceof THREE.Mesh) {
        geometries.add(object.geometry);
        materials.add(object.material);
      }
    });
    for (const geometry of geometries) geometry.dispose();
    for (const material of materials) {
      material.map?.dispose();
      material.dispose();
    }
  }
}
