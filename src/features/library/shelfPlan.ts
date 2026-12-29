import type { components } from "@/api/generated/schema";
import type { ShelfEdgeLabelSpec } from "@/features/publicLibrary/publicCatalog";
import type { RoomManifest } from "./manifest";

export type ShelfLabel = components["schemas"]["ShelfLabel"];
type Collection = components["schemas"]["Collection"];

export function planShelfLabels(
  manifest: RoomManifest | null,
  labels: readonly ShelfLabel[],
  collections: readonly Collection[],
) {
  const names = new Map<string, string>();
  const plaques: ShelfEdgeLabelSpec[] = [];
  const jumps: { target: string; bayId: string; rowId?: string; title: string }[] = [];
  const assignments: { bayId: string; rowId?: string; books: ReadonlySet<string> }[] = [];
  const byTarget = new Map(labels.map(item => [item.target, item]));
  const byId = new Map(collections.map(c => [c.id, c]));
  const members = new Map<string, Set<string>>();
  for (const bay of manifest?.bays ?? []) {
    const rows = [...bay.rows].sort((a, b) => b.start[1] - a.start[1]);
    const middle = rows[Math.floor(rows.length / 2)];
    if (!middle) continue;
    // Prefer an unlabelled board near eye level. If all five rows have
    // labels, the bay plaque and the middle row plaque share that lip.
    const holder = !byTarget.has(middle.id) ? middle : rows.find(r => !byTarget.has(r.id)) ?? middle;
    const shared = byTarget.has(bay.id) && byTarget.has(holder.id);
    for (const [index, target] of [bay.id, ...rows.map(row => row.id)].entries()) {
      const item = byTarget.get(target);
      if (!item) continue;
      const collection = item.collection_id ? byId.get(item.collection_id) : undefined;
      const label = item.label ?? collection?.name;
      if (!label) continue;
      const rowId = index === 0 ? undefined : target;
      names.set(target, label);
      const location = rowId ? `${bay.label} · Row ${index}` : bay.label;
      jumps.push({ target, bayId: bay.id, rowId, title: `${label} · ${location}` });
      plaques.push({
        id: target, bayId: bay.id, rowId: rowId ?? holder.id,
        subject: label, label, centerFrac: shared && (!rowId || rowId === holder.id)
          ? (rowId ? 0.75 : 0.25) : 0.5,
      });
      if (collection && item.auto_shelve) {
        if (!members.has(collection.id)) members.set(collection.id, new Set(collection.book_ids));
        assignments.push({ bayId: bay.id, rowId, books: members.get(collection.id)! });
      }
    }
  }
  return { names, plaques, jumps, assignments };
}
