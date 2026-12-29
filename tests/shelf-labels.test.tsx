import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { readFileSync } from "node:fs";
import * as THREE from "three";
import { afterEach, expect, it, vi } from "vitest";
import { api } from "@/api/client";
import { ShelfEdgeLabelRenderer } from "@/features/publicLibrary/shelfLabels";
import { buildLibraryCatalogLayout } from "@/features/library/layout";
import { validateRoomManifest } from "@/features/library/manifest";
import { planShelfLabels, type ShelfLabel } from "@/features/library/shelfPlan";
import { ShelfJump, ShelfLabelDialog } from "@/features/library/ShelfLabels";

const manifest = validateRoomManifest(JSON.parse(readFileSync("public/library/manifest.json", "utf8")));
const collection = {
  id: "collection", name: "History", book_count: 20, description: null,
  space_id: "space", position: 1, created_at: "", updated_at: "",
  book_ids: Array.from({ length: 20 }, (_, i) => String(i)),
};
const rowLabel: ShelfLabel = {
  target: "west_bay_4_r2", label: null, collection_id: collection.id, auto_shelve: true,
};

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it("fills mapped rows then bays, respects explicit placements and never duplicates a slot", () => {
  const labels = [{ ...rowLabel, target: "rear_bay_7", label: "History annex" }, rowLabel];
  const { assignments, names } = planShelfLabels(manifest, labels, [collection]);
  expect(names.get("west_bay_4_r2")).toBe("History");
  expect(names.get("rear_bay_7")).toBe("History annex");
  const books = collection.book_ids.map(id => ({
    id, title: id, author: "", cover: null, readers: [], version: "1",
    ...(id === "2" ? { shelf_bay_id: "rear_bay_5", shelf_row_id: "rear_bay_5_r1",
      shelf_position: 0, shelf_section: 0 } : {}),
  }));
  const layout = buildLibraryCatalogLayout(books, manifest, undefined, { assignments });
  expect(layout.byAddress.size).toBe(books.length);
  expect(layout.byBookId.get("2")?.address.rowId).toBe("rear_bay_5_r1");
  expect(layout.placements.filter(p => p.address.rowId === rowLabel.target)).toHaveLength(17);
  expect(layout.placements.filter(p => p.address.bayId === "rear_bay_7")).toHaveLength(2);
  const unbound = planShelfLabels(manifest, [{ ...rowLabel, auto_shelve: false }], [collection]);
  expect(unbound.assignments).toEqual([]);
  expect(unbound.plaques[0]?.label).toBe("History");
});

it("saves collection bindings with the revision, and jumps back to the labelled row", async () => {
  const put = vi.spyOn(api, "PUT").mockResolvedValue({ data: undefined } as never);
  const saved = vi.fn();
  const focus = vi.fn();
  const { jumps } = planShelfLabels(manifest, [rowLabel], [collection]);
  render(<>
    <ShelfJump jumps={jumps} focus={focus} />
    <ShelfLabelDialog spaceId="space" revision="9" bay={{ id: "west_bay_4", label: "Bay 4" }}
      rowId={rowLabel.target} rowNumber={3} labels={[]} collections={[collection]}
      saved={saved} refresh={vi.fn()} close={vi.fn()} />
  </>);
  expect(screen.getByRole("button", { name: "Save label" })).toBeDisabled();
  fireEvent.change(screen.getByLabelText("Placement"), { target: { value: rowLabel.target } });
  fireEvent.change(screen.getByLabelText("Collection"), { target: { value: collection.id } });
  fireEvent.click(screen.getByLabelText("Auto-shelve by collection"));
  fireEvent.click(screen.getByRole("button", { name: "Save label" }));
  await waitFor(() => expect(saved).toHaveBeenCalledWith(rowLabel));
  expect(put).toHaveBeenCalledWith("/spaces/{spaceId}/shelf/labels", {
    params: { path: { spaceId: "space" } }, body: { revision: "9", ...rowLabel },
  });
  fireEvent.change(screen.getByLabelText("Jump to a labelled shelf"), { target: { value: rowLabel.target } });
  expect(focus).toHaveBeenCalledWith("west_bay_4", "west_bay_4_r2");
});

it("fits all 120 bay and row plaques in ten meshes, and rebuilds atlases when graphics change", () => {
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  const labels = manifest.bays.flatMap(b => [b.id, ...b.rows.map(row => row.id)].map(target => (
    { target, label: target, collection_id: null, auto_shelve: false }
  )));
  const { plaques } = planShelfLabels(manifest, labels, []);
  expect(plaques).toHaveLength(120);
  expect(new Set(plaques.map(p => p.rowId + "/" + p.centerFrac)).size).toBe(120);
  const renderer = new ShelfEdgeLabelRenderer();
  renderer.setMaxAnisotropy(4);
  renderer.setLabels(manifest, plaques);
  expect(renderer.group.children.flatMap(batch => batch.children)).toHaveLength(10);
  const atlas = () => (renderer.group.children[0]!.children[1] as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>).material.map!;
  expect((atlas().image as HTMLCanvasElement).width).toBe(1024);
  const dispose = vi.spyOn(atlas(), "dispose");
  renderer.setMaxAnisotropy(16);
  expect(dispose).toHaveBeenCalledOnce();
  expect((atlas().image as HTMLCanvasElement).width).toBe(2048);
  renderer.dispose();
  expect(renderer.group.children).toHaveLength(0);
});
