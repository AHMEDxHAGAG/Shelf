// Adapted from Folio's closeup.js. Bound the visible region by the projected
// triangles of the curved leaf, including triangles straddling the viewport.
import { Matrix4, Vector3, type Camera, type Mesh } from "three";
import { pageUvToDocument, type ReadingDirection } from "./readingDirection";
import type { PageCrop } from "./pageScale";

export function visibleCrop(mesh: Mesh, camera: Camera, front: boolean, direction: ReadingDirection): PageCrop | null {
  const { index, attributes: { position, uv } } = mesh.geometry;
  if (!index || !position || !uv) return null;
  mesh.updateWorldMatrix(true, false);
  camera.updateMatrixWorld();
  const matrix = new Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse).multiply(mesh.matrixWorld);
  const xs = new Float32Array(position.count), ys = new Float32Array(position.count);
  const point = new Vector3();
  for (let i = 0; i < position.count; i++) {
    point.fromBufferAttribute(position, i).applyMatrix4(matrix);
    xs[i] = point.x;
    ys[i] = point.y;
  }
  let x0 = 1, x1 = 0, y0 = 1, y1 = 0;
  for (let i = 0; i < index.count; i += 3) {
    const a = index.getX(i), b = index.getX(i + 1), c = index.getX(i + 2);
    if (Math.min(xs[a]!, xs[b]!, xs[c]!) > 1 || Math.max(xs[a]!, xs[b]!, xs[c]!) < -1 ||
        Math.min(ys[a]!, ys[b]!, ys[c]!) > 1 || Math.max(ys[a]!, ys[b]!, ys[c]!) < -1) continue;
    for (let j = i; j < i + 3; j++) {
      const k = index.getX(j);
      const { u, v } = pageUvToDocument(uv.getX(k), uv.getY(k), front, direction);
      x0 = Math.min(x0, u);
      x1 = Math.max(x1, u);
      y0 = Math.min(y0, v);
      y1 = Math.max(y1, v);
    }
  }
  if (x0 >= x1 || y0 >= y1) return null;
  // Keep the shader's feathered transition just outside the screen.
  return { x0: Math.max(0, x0 - .02), x1: Math.min(1, x1 + .02),
    y0: Math.max(0, y0 - .02), y1: Math.min(1, y1 + .02) };
}
