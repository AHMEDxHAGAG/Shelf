import * as THREE from "three";
import { EMOTE_BY_KIND, EMOTE_DURATION_MS, EmoteDeduplicator, type EmoteEvent, type EmoteKind } from "./emotes";
import { pitchReaderArms } from "./readerReach";
import type { PresenceEntry } from "./useRoomPresence";

export interface EmoteRig {
  userId: string;
  root: THREE.Group;
  model: THREE.Group;
  headNode: THREE.Object3D | null;
  armsNode: THREE.Object3D | null;
  grip?: THREE.Object3D | null;
  state: "browsing" | "reading";
  distant: boolean;
}

interface StarParticle {
  sprite: THREE.Sprite;
  origin: THREE.Vector3;
  velocity: THREE.Vector3;
  spin: number;
  baseScale: number;
}

interface ActiveEmoteState {
  rig: EmoteRig;
  id: string;
  kind: EmoteKind;
  userId: string;
  targetUserId?: string;
  elapsed: number;
  duration: number;
  facingOffset: number;
  bonkProp?: THREE.Group;
  puffSpawned: boolean;
  sparkleSpawned: boolean;
  badge?: HTMLDivElement;
}

interface ActivePuff {
  group: THREE.Group;
  ring: THREE.Mesh;
  stars: StarParticle[];
  clouds: { sprite: THREE.Sprite; velocity: THREE.Vector3; baseScale: number }[];
  elapsed: number;
  duration: number;
  worldAnchor: THREE.Vector3;
  kind: EmoteKind;
}

interface TargetWobble {
  elapsed: number;
  duration: number;
}

function createStarTexture(fill: string, stroke: string): THREE.CanvasTexture | null {
  if (typeof document === "undefined") return null;
  const size = 96;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  const cx = size / 2;
  const cy = size / 2;
  const outer = 38;
  const inner = 16;
  ctx.beginPath();
  for (let i = 0; i < 10; i++) {
    const r = i % 2 === 0 ? outer : inner;
    const angle = (i * Math.PI) / 5 - Math.PI / 2;
    const x = cx + Math.cos(angle) * r;
    const y = cy + Math.sin(angle) * r;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.closePath();
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.lineWidth = 4;
  ctx.strokeStyle = stroke;
  ctx.stroke();
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createCloudPuffTexture(): THREE.CanvasTexture | null {
  if (typeof document === "undefined") return null;
  const size = 96;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  const cx = size / 2;
  const cy = size / 2;
  ctx.fillStyle = "#fff8e8";
  ctx.strokeStyle = "#2d1d14";
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.arc(cx, cy + 4, 24, 0, Math.PI * 2);
  ctx.arc(cx - 18, cy + 2, 16, 0, Math.PI * 2);
  ctx.arc(cx + 18, cy + 2, 16, 0, Math.PI * 2);
  ctx.arc(cx, cy - 12, 18, 0, Math.PI * 2);
  ctx.fill();
  const grad = ctx.createRadialGradient(cx, cy, 4, cx, cy, 42);
  grad.addColorStop(0, "rgba(255, 250, 232, 0.96)");
  grad.addColorStop(0.65, "rgba(255, 236, 194, 0.65)");
  grad.addColorStop(1, "rgba(255, 224, 160, 0)");
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createPlayfulBookProp(): THREE.Group {
  const prop = new THREE.Group();
  prop.name = "EmoteBonkBook";
  const coverMat = new THREE.MeshStandardMaterial({
    color: "#c84f3d",
    roughness: 0.58,
    metalness: 0.05,
    emissive: "#471913",
    emissiveIntensity: 0.25,
  });
  const pageMat = new THREE.MeshStandardMaterial({
    color: "#f6ebd2",
    roughness: 0.85,
  });
  const bandMat = new THREE.MeshStandardMaterial({
    color: "#f2c15d",
    roughness: 0.4,
    metalness: 0.45,
  });

  const body = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.31, 0.056), coverMat);
  const pages = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.29, 0.042), pageMat);
  pages.position.x = 0.012;
  const spineBand = new THREE.Mesh(new THREE.BoxGeometry(0.025, 0.315, 0.06), bandMat);
  spineBand.position.x = -0.108;
  prop.add(body, pages, spineBand);
  return prop;
}

function disposeObjectTree(root: THREE.Object3D): void {
  const geometries = new Set<THREE.BufferGeometry>();
  const materials = new Set<THREE.Material>();
  root.traverse((obj) => {
    if (obj instanceof THREE.Mesh) {
      geometries.add(obj.geometry);
      if (Array.isArray(obj.material)) obj.material.forEach((m) => materials.add(m));
      else materials.add(obj.material);
    } else if (obj instanceof THREE.Sprite) {
      materials.add(obj.material);
    }
  });
  for (const g of geometries) g.dispose();
  for (const m of materials) m.dispose();
}

/**
 * Purely visual, ephemeral 3D emote animations and comic star puff VFX.
 * Never mutates presence pose, position displacement, reading state, inventory, or access.
 */
export class LibraryEmoteAnimator {
  readonly fxGroup = new THREE.Group();
  private readonly dedup = new EmoteDeduplicator();
  private readonly active = new Map<string, ActiveEmoteState>();
  private readonly puffs: ActivePuff[] = [];
  private readonly wobbles = new Map<string, TargetWobble>();
  private readonly host: HTMLElement | null;
  private readonly ringGeo = new THREE.RingGeometry(0.138, 0.165, 32);
  private readonly goldStarTex: THREE.CanvasTexture | null;
  private readonly coralStarTex: THREE.CanvasTexture | null;
  private readonly cloudTex: THREE.CanvasTexture | null;
  private reducedMotion = false;
  private viewerId: string | null = null;
  private viewerNoBonks = false;
  private scopeKey = "";
  private onEmotePlayed?: (actorId: string, emote: EmoteEvent) => void;
  private disposed = false;

  constructor(params: {
    host?: HTMLElement | null;
    onEmotePlayed?: (actorId: string, emote: EmoteEvent) => void;
  }) {
    this.host = params.host ?? null;
    this.onEmotePlayed = params.onEmotePlayed;
    this.fxGroup.name = "LibraryEmoteEffects";
    this.goldStarTex = createStarTexture("#ffd859", "#3c2112");
    this.coralStarTex = createStarTexture("#ff7a59", "#3c2112");
    this.cloudTex = createCloudPuffTexture();
  }

  setReducedMotion(reduced: boolean): void {
    this.reducedMotion = reduced;
    if (reduced) {
      for (const puff of this.puffs) {
        this.fxGroup.remove(puff.group);
        disposeObjectTree(puff.group);
      }
      this.puffs.length = 0;
      this.wobbles.clear();
    }
  }

  setViewerPreferences(viewerId: string | null, noBonks: boolean): void {
    this.viewerId = viewerId;
    this.viewerNoBonks = noBonks;
    if (noBonks && viewerId) {
      this.wobbles.delete(viewerId);
      for (const [actorId, state] of this.active) {
        if (state.kind === "bonk" && state.targetUserId === viewerId) {
          this.stopEmote(actorId);
        }
      }
    }
  }

  reset(scopeKey: string): void {
    if (this.scopeKey === scopeKey) return;
    this.scopeKey = scopeKey;
    this.clearAll();
    this.dedup.reset();
  }

  isEmoting(userId: string): boolean {
    return this.active.has(userId) || this.wobbles.has(userId);
  }

  get activeCount(): number {
    return this.active.size;
  }

  get puffCount(): number {
    return this.puffs.length;
  }

  syncRoster(
    roster: readonly PresenceEntry[],
    serverTime: string | null,
    getRig: (userId: string) => EmoteRig | undefined,
  ): boolean {
    if (this.disposed) return false;
    const nowMs = serverTime ? Date.parse(serverTime) : Date.now();
    const safeNow = Number.isFinite(nowMs) ? nowMs : Date.now();
    let changed = false;

    for (const entry of roster) {
      if (!entry.emote || !entry.emote_until || entry.state !== "browsing") continue;
      const untilMs = Date.parse(entry.emote_until);
      if (!this.dedup.accept(entry.emote.id, untilMs, safeNow)) continue;

      // Client-side opt-out defense in depth: never render a bonk targeted at an opted-out viewer.
      if (entry.emote.kind === "bonk" && entry.emote.target_user_id === this.viewerId && this.viewerNoBonks) {
        continue;
      }

      const rig = getRig(entry.user_id);
      if (rig) {
        const targetRig = entry.emote.target_user_id ? getRig(entry.emote.target_user_id) : undefined;
        this.startEmote(entry.user_id, entry.emote, rig, targetRig);
        changed = true;
      }
      this.onEmotePlayed?.(entry.user_id, entry.emote);
    }

    return changed;
  }

  triggerLocal(
    actorId: string,
    emote: EmoteEvent,
    actorRig: EmoteRig,
    targetRig?: EmoteRig,
  ): void {
    if (this.disposed) return;
    if (emote.kind === "bonk" && emote.target_user_id === this.viewerId && this.viewerNoBonks) return;
    this.startEmote(actorId, emote, actorRig, targetRig);
    this.onEmotePlayed?.(actorId, emote);
  }

  private startEmote(
    userId: string,
    emote: EmoteEvent,
    rig: EmoteRig,
    targetRig?: EmoteRig,
  ): void {
    this.stopEmote(userId);
    const duration = EMOTE_DURATION_MS[emote.kind] / 1000;

    let facingOffset = 0;
    if (emote.kind === "bonk" && targetRig) {
      const dx = targetRig.root.position.x - rig.root.position.x;
      const dz = targetRig.root.position.z - rig.root.position.z;
      if (dx * dx + dz * dz > 0.0001) {
        const targetYaw = Math.atan2(dx, dz);
        facingOffset = Math.atan2(
          Math.sin(targetYaw - rig.root.rotation.y),
          Math.cos(targetYaw - rig.root.rotation.y),
        );
      }
    }

    let bonkProp: THREE.Group | undefined;
    if (emote.kind === "bonk" && !this.reducedMotion) {
      bonkProp = createPlayfulBookProp();
      bonkProp.position.set(0.055, -0.10, 0.045);
      bonkProp.rotation.set(-0.3, 0.15, -0.2);
      if (rig.grip) rig.grip.add(bonkProp);
      else rig.model.add(bonkProp);
    }

    const badge = this.createBadge(emote);

    this.active.set(userId, {
      rig,
      id: emote.id,
      kind: emote.kind,
      userId,
      targetUserId: emote.target_user_id,
      elapsed: 0,
      duration,
      facingOffset,
      bonkProp,
      puffSpawned: false,
      sparkleSpawned: false,
      badge,
    });
  }

  private createBadge(emote: EmoteEvent): HTMLDivElement | undefined {
    if (!this.host || typeof document === "undefined") return undefined;
    const def = EMOTE_BY_KIND[emote.kind];
    const el = document.createElement("div");
    el.className = `library-emote-badge library-emote-badge--${emote.kind}`;
    if (this.reducedMotion) el.dataset.reduced = "true";
    el.setAttribute("aria-hidden", "true");
    el.textContent = emote.kind === "bonk" ? "BONK! ★" : emote.kind === "shush" ? "Shh!" : def.symbol;
    this.host.append(el);
    return el;
  }

  private spawnComicPuff(worldAnchor: THREE.Vector3, kind: EmoteKind): void {
    if (this.reducedMotion) return;
    const group = new THREE.Group();
    group.position.copy(worldAnchor);

    const ringMat = new THREE.MeshBasicMaterial({
      color: kind === "bonk" ? 0xffd15c : 0xa5e4bd,
      transparent: true,
      opacity: 0.92,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const ring = new THREE.Mesh(this.ringGeo, ringMat);
    group.add(ring);

    const starCount = kind === "bonk" ? 7 : 5;
    const stars: StarParticle[] = [];
    for (let i = 0; i < starCount; i++) {
      const tex = i % 2 === 0 ? this.goldStarTex : this.coralStarTex;
      const mat = new THREE.SpriteMaterial({
        ...(tex ? { map: tex } : {}),
        color: tex ? 0xffffff : (i % 2 === 0 ? 0xffd859 : 0xff7a59),
        transparent: true,
        depthWrite: false,
      });
      const sprite = new THREE.Sprite(mat);
      const angle = (i / starCount) * Math.PI * 2 + (i % 2) * 0.25;
      const speed = (kind === "bonk" ? 1.15 : 0.72) + (i % 3) * 0.22;
      const origin = new THREE.Vector3(Math.cos(angle) * 0.06, Math.sin(angle) * 0.04, 0.02);
      sprite.position.copy(origin);
      const baseScale = kind === "bonk" ? 0.2 + (i % 2) * 0.07 : 0.14 + (i % 2) * 0.04;
      sprite.scale.setScalar(baseScale);
      group.add(sprite);
      stars.push({
        sprite,
        origin,
        velocity: new THREE.Vector3(
          Math.cos(angle) * speed,
          0.35 + Math.abs(Math.sin(angle)) * speed * 0.85,
          Math.sin(angle * 2) * 0.25,
        ),
        spin: (i % 2 === 0 ? 1 : -1) * (3.5 + i * 0.4),
        baseScale,
      });
    }

    const clouds: ActivePuff["clouds"] = [];
    if (kind === "bonk") {
      for (let i = 0; i < 4; i++) {
        const mat = new THREE.SpriteMaterial({
          ...(this.cloudTex ? { map: this.cloudTex } : {}),
          color: 0xfff8e6,
          transparent: true,
          opacity: 0.9,
          depthWrite: false,
        });
        const sprite = new THREE.Sprite(mat);
        const angle = (i / 4) * Math.PI * 2 + 0.4;
        const baseScale = 0.26 + (i % 2) * 0.06;
        sprite.scale.setScalar(baseScale * 0.4);
        group.add(sprite);
        clouds.push({
          sprite,
          velocity: new THREE.Vector3(Math.cos(angle) * 0.6, 0.22 + (i % 2) * 0.18, Math.sin(angle) * 0.4),
          baseScale,
        });
      }
    }

    this.fxGroup.add(group);
    this.puffs.push({
      group,
      ring,
      stars,
      clouds,
      elapsed: 0,
      duration: kind === "bonk" ? 0.85 : 0.95,
      worldAnchor: worldAnchor.clone(),
      kind,
    });
  }

  private resetRigTransforms(rig: EmoteRig | undefined): void {
    if (!rig) return;
    rig.model.position.y = 0;
    rig.model.rotation.set(0, 0, 0);
    if (rig.headNode) rig.headNode.rotation.set(0, 0, 0);
    if (rig.armsNode) {
      rig.armsNode.rotation.set(0, 0, 0);
      rig.armsNode.position.set(0, 0, 0);
    }
  }

  private stopEmote(userId: string, rig?: EmoteRig): void {
    const existing = this.active.get(userId);
    if (!existing) return;
    if (existing.bonkProp) {
      existing.bonkProp.removeFromParent();
      disposeObjectTree(existing.bonkProp);
    }
    existing.badge?.remove();
    this.resetRigTransforms(rig ?? existing.rig);
    this.active.delete(userId);
  }

  removeReader(userId: string, rig?: EmoteRig): void {
    this.stopEmote(userId, rig);
    this.wobbles.delete(userId);
    for (const [actorId, state] of this.active) {
      if (state.targetUserId === userId) {
        this.stopEmote(actorId);
      }
    }
  }

  update(dt: number, getRig: (userId: string) => EmoteRig | undefined): boolean {
    if (this.active.size === 0 && this.puffs.length === 0 && this.wobbles.size === 0) {
      return false;
    }
    const step = Math.min(0.1, Math.max(0, dt));
    let dirty = false;

    for (const [userId, state] of this.active) {
      dirty = true;
      state.elapsed += step;
      const u = Math.min(1, state.elapsed / state.duration);
      const rig = getRig(userId);

      if (rig && !this.reducedMotion) {
        const envelope = Math.sin(u * Math.PI);
        if (state.kind === "wave") {
          if (rig.armsNode) {
            rig.armsNode.rotation.x = -0.95 * envelope;
            rig.armsNode.rotation.z = Math.sin(state.elapsed * 13) * 0.24 * envelope;
          }
          if (rig.headNode) {
            rig.headNode.rotation.z = 0.12 * envelope;
            rig.headNode.rotation.y = Math.sin(state.elapsed * 6.5) * 0.1 * envelope;
          }
        } else if (state.kind === "cheer") {
          rig.model.position.y = Math.abs(Math.sin(u * Math.PI * 3)) * 0.12 * envelope;
          if (rig.armsNode) {
            rig.armsNode.rotation.x = -1.65 * envelope;
            rig.armsNode.rotation.z = Math.sin(state.elapsed * 14) * 0.12 * envelope;
          }
          if (rig.headNode) {
            rig.headNode.rotation.x = -0.14 * envelope;
          }
          if (!state.sparkleSpawned && u >= 0.22) {
            state.sparkleSpawned = true;
            const anchor = rig.root.position.clone().add(new THREE.Vector3(0, 1.9, 0));
            this.spawnComicPuff(anchor, "cheer");
          }
        } else if (state.kind === "shush") {
          if (rig.armsNode) {
            rig.armsNode.rotation.x = -0.78 * envelope;
            rig.armsNode.position.y = 0.08 * envelope;
          }
          if (rig.headNode) {
            rig.headNode.rotation.y = Math.sin(state.elapsed * 8) * 0.14 * envelope;
            rig.headNode.rotation.x = 0.08 * envelope;
          }
        } else if (state.kind === "bonk") {
          const targetRig = state.targetUserId ? getRig(state.targetUserId) : undefined;
          // Purely visual turn & lean — NEVER changes root.position or pose!
          const turnEnv = Math.sin(Math.min(1, u * 1.15) * Math.PI);
          rig.model.rotation.y = state.facingOffset * turnEnv;

          const windup = u < 0.32 ? u / 0.32 : 1;
          const swing = u >= 0.32 && u < 0.56 ? (u - 0.32) / 0.24 : u >= 0.56 ? 1 : 0;
          const recover = u >= 0.56 ? (u - 0.56) / 0.44 : 0;

          let armPitch = 0;
          let torsoLean = 0;
          if (u < 0.32) {
            armPitch = -2.15 * THREE.MathUtils.smoothstep(windup, 0, 1);
            torsoLean = -0.12 * windup;
          } else if (u < 0.56) {
            const s = swing * swing;
            armPitch = THREE.MathUtils.lerp(-2.15, -1.3, s);
            torsoLean = THREE.MathUtils.lerp(-0.12, 0.1, s);
          } else {
            const r = THREE.MathUtils.smoothstep(recover, 0, 1);
            armPitch = THREE.MathUtils.lerp(-1.3, 0, r);
            torsoLean = THREE.MathUtils.lerp(0.1, 0, r);
          }

          rig.model.rotation.x = torsoLean;
          if (rig.armsNode) pitchReaderArms(rig.armsNode, armPitch);
          if (state.bonkProp) {
            state.bonkProp.scale.setScalar(0.85 + 0.25 * Math.sin(u * Math.PI));
          }

          if (!state.puffSpawned && u >= 0.48) {
            state.puffSpawned = true;
            const anchor = targetRig
              ? targetRig.root.position.clone().add(new THREE.Vector3(0, 1.56, 0))
              : rig.root.position.clone().add(new THREE.Vector3(Math.sin(rig.root.rotation.y + state.facingOffset) * 0.9, 1.5, Math.cos(rig.root.rotation.y + state.facingOffset) * 0.9));
            this.spawnComicPuff(anchor, "bonk");
            if (state.targetUserId) {
              this.wobbles.set(state.targetUserId, { elapsed: 0, duration: 0.48 });
            }
          }
        }
      }

      if (u >= 1) {
        this.stopEmote(userId, rig);
      }
    }

    // Playful target head wobble only — zero displacement, zero damage, zero forced state change.
    for (const [targetId, wobble] of this.wobbles) {
      dirty = true;
      wobble.elapsed += step;
      const u = Math.min(1, wobble.elapsed / wobble.duration);
      const rig = getRig(targetId);
      if (rig?.headNode && !this.reducedMotion && !this.active.has(targetId)) {
        const decay = 1 - u;
        rig.headNode.rotation.z = Math.sin(u * Math.PI * 5) * 0.24 * decay;
        rig.headNode.rotation.x = Math.sin(u * Math.PI) * 0.14 * decay;
      }
      if (u >= 1) {
        if (rig?.headNode && !this.active.has(targetId)) {
          rig.headNode.rotation.set(0, 0, 0);
        }
        this.wobbles.delete(targetId);
      }
    }

    for (let i = this.puffs.length - 1; i >= 0; i--) {
      dirty = true;
      const puff = this.puffs[i]!;
      puff.elapsed += step;
      const u = Math.min(1, puff.elapsed / puff.duration);
      const easeOut = 1 - (1 - u) ** 3;

      const ringScale = 0.55 + easeOut * (puff.kind === "bonk" ? 3.1 : 2.1);
      puff.ring.scale.setScalar(ringScale);
      (puff.ring.material as THREE.MeshBasicMaterial).opacity = (1 - u) * 0.85;

      for (const star of puff.stars) {
        star.sprite.position.set(
          star.origin.x + star.velocity.x * easeOut * 0.65,
          star.origin.y + star.velocity.y * easeOut * 0.65 - u * u * 0.25,
          star.origin.z + star.velocity.z * easeOut * 0.4,
        );
        star.sprite.scale.setScalar(star.baseScale * (0.4 + Math.sin(u * Math.PI) * 0.95));
        star.sprite.material.rotation = star.spin * puff.elapsed;
        star.sprite.material.opacity = Math.max(0, 1 - u * u);
      }

      for (const cloud of puff.clouds) {
        cloud.sprite.position.copy(cloud.velocity).multiplyScalar(easeOut * 0.58);
        cloud.sprite.scale.setScalar(cloud.baseScale * (0.45 + easeOut * 1.15));
        cloud.sprite.material.opacity = Math.max(0, (1 - u) * 0.92);
      }

      if (u >= 1) {
        this.fxGroup.remove(puff.group);
        disposeObjectTree(puff.group);
        this.puffs.splice(i, 1);
      }
    }

    return dirty;
  }

  project(camera: THREE.Camera, getHead: (userId: string) => THREE.Vector3 | null): void {
    if (!this.host) return;
    const width = this.host.clientWidth;
    const height = this.host.clientHeight;
    if (width <= 0 || height <= 0) return;

    for (const puff of this.puffs) {
      puff.ring.quaternion.copy(camera.quaternion);
    }

    for (const state of this.active.values()) {
      const el = state.badge;
      if (!el) continue;
      const anchorUser = state.kind === "bonk" && state.elapsed >= state.duration * 0.42 && state.targetUserId
        ? state.targetUserId
        : state.userId;
      const point = getHead(anchorUser);
      if (!point) {
        el.hidden = true;
        continue;
      }
      point.y += 0.34;
      point.project(camera);
      if (Math.abs(point.z) > 1 || Math.abs(point.x) > 1 || Math.abs(point.y) > 1) {
        el.hidden = true;
        continue;
      }
      el.hidden = false;
      const x = ((point.x + 1) * 0.5) * width;
      const y = ((1 - point.y) * 0.5) * height;
      const floatY = this.reducedMotion ? 0 : -Math.min(1, state.elapsed / state.duration) * 18;
      el.style.transform = `translate3d(${x}px, ${y + floatY}px, 0) translate(-50%, -100%)`;
      el.style.opacity = String(state.elapsed > state.duration * 0.75 ? Math.max(0, 1 - (state.elapsed - state.duration * 0.75) / (state.duration * 0.25)) : 1);
    }
  }

  clearAll(getRig?: (userId: string) => EmoteRig | undefined): void {
    for (const userId of [...this.active.keys()]) {
      this.stopEmote(userId, getRig?.(userId));
    }
    for (const userId of this.wobbles.keys()) {
      const rig = getRig?.(userId);
      if (rig?.headNode) rig.headNode.rotation.set(0, 0, 0);
    }
    this.wobbles.clear();
    for (const puff of this.puffs) {
      this.fxGroup.remove(puff.group);
      disposeObjectTree(puff.group);
    }
    this.puffs.length = 0;
  }

  dispose(): void {
    this.disposed = true;
    this.clearAll();
    this.ringGeo.dispose();
    this.goldStarTex?.dispose();
    this.coralStarTex?.dispose();
    this.cloudTex?.dispose();
  }
}
