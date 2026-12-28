import { describe, expect, it, vi } from "vitest";
import type { PDFPageProxy } from "pdfjs-dist";
import { Mesh, MeshBasicMaterial, OrthographicCamera, PlaneGeometry } from "three";
import { visibleCrop } from "./pageDetail";
import { renderPageCanvas } from "./pageScale";

describe("zoomed page details", () => {
  it("projects front and back crops into original PDF coordinates, including RTL", () => {
    const mesh = new Mesh(new PlaneGeometry(2, 2, 20, 20), new MeshBasicMaterial());
    const camera = new OrthographicCamera(-1, -.5, 1, .5, .1, 100);
    camera.position.z = 10;
    for (const direction of ["ltr", "rtl"] as const) {
      for (const front of [true, false]) {
        const crop = visibleCrop(mesh, camera, front, direction)!;
        expect(crop.y0).toEqual(0);
        expect(crop.y1).toBeLessThan(.4);
        if (front === (direction === "ltr")) {
          expect(crop.x0).toEqual(0);
          expect(crop.x1).toBeLessThan(.4);
        } else {
          expect(crop.x0).toBeGreaterThan(.6);
          expect(crop.x1).toEqual(1);
        }
      }
    }
    mesh.position.x = 5;
    expect(visibleCrop(mesh, camera, true, "ltr")).toBeNull();
    mesh.geometry.dispose();
    mesh.material.dispose();
  });

  it("centers a landscape insert within the book before cropping and limits the actual allocation", () => {
    const render = vi.fn();
    const page = {
      getViewport: ({ scale }: { scale: number }) => ({ width: 800 * scale, height: 400 * scale }),
      render,
    } as unknown as PDFPageProxy;
    const { canvas } = renderPageCanvas(page, .8, 10000, 2048, 800000, { x0: .5, x1: .75, y0: .25, y1: .5 });
    expect([canvas.width, canvas.height]).toEqual([800, 1000]);
    expect(render).toHaveBeenCalledWith({
      canvas, viewport: { width: 3200, height: 1600 },
      transform: [1, 0, 0, 1, -1600, 200],
    });
  });
});
