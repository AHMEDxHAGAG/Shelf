import * as THREE from "three";

/** The room owns the track. Each avatar owns only its playback and texture. */
export class AvatarVideo {
  private readonly video = document.createElement("video");
  private readonly texture: THREE.VideoTexture;
  private version = -1;
  private lastTime = -1;

  constructor(readonly track: MediaStreamTrack) {
    const video = this.video;
    video.muted = true;
    video.playsInline = true;
    video.disablePictureInPicture = true;
    video.srcObject = new MediaStream([track]);
    this.texture = new THREE.VideoTexture(video);
    this.texture.colorSpace = THREE.SRGBColorSpace;
    this.texture.flipY = false; // Match the glTF portrait UVs.
    void video.play().catch(() => { /* Keep the profile picture if playback is unavailable. */ });
  }

  update(material: THREE.MeshStandardMaterial, portrait: THREE.Texture): boolean {
    const { video, texture, track } = this;
    const w = video.videoWidth;
    const h = video.videoHeight;
    if (track.muted || track.readyState !== "live" || video.paused || video.readyState < 2 || !w || !h) {
      if (material.map === portrait) return false;
      material.map = material.emissiveMap = portrait;
      material.needsUpdate = true;
      return true;
    }

    // Reuse the original face mesh and center-crop instead of stretching
    // widescreen and portrait cameras across its circular UV island.
    const side = Math.min(w, h);
    texture.repeat.set(side / w, side / h);
    texture.offset.set((1 - side / w) / 2, (1 - side / h) / 2);
    const changed = material.map !== texture;
    if (changed) {
      material.map = material.emissiveMap = texture;
      material.needsUpdate = true;
    }
    const frame = typeof video.requestVideoFrameCallback === "function"
      ? texture.version !== this.version
      : video.currentTime !== this.lastTime;
    this.version = texture.version;
    this.lastTime = video.currentTime;
    return changed || frame;
  }

  dispose() {
    this.video.pause();
    this.video.srcObject = null;
    this.texture.dispose();
  }
}
