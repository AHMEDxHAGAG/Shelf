import type { components } from "@/api/generated/schema";
import { bookAppearance } from "@/features/shelf/bookColor";
import type { RoomManifest, ShelfBayManifest, ShelfRowManifest, Vec3 } from "./manifest";

type Card = components["schemas"]["Card"];

export const LIBRARY_LAYOUT_VERSION = 2;
export const DEFAULT_SLOT_PITCH_M = 0.050;
const SLOT_GAP_M = 0.004;

export interface PhysicalAddress {
  section: number;
  bayId: string;
  bayIndex: number;
  rowId: string;
  rowIndex: number;
  slotIndex: number;
  globalSlot: number;
  addressKey: string;
}

export interface BookPlacement {
  bookId: string;
  card: Card;
  address: PhysicalAddress;
  /** World-space center of the book's base on the shelf board (glTF Y-up). */
  baseCenter: Vec3;
  /** World-space center of the book's bounding box (glTF Y-up). */
  center: Vec3;
  /** Unit normal pointing out from the spine into the aisle (glTF Y-up). */
  frontNormal: Vec3;
  /** Unit direction along the shelf row from start to end (glTF Y-up). */
  runDir: Vec3;
  /** Physical dimensions in metres (clamped strictly to row clear height and usable depth). */
  thickness: number;
  height: number;
  depth: number;
  /** Yaw around +Y so local +Z points along frontNormal. */
  yaw: number;
  /** When true, the volume stands face-out with its front cover (+X) facing the aisle. */
  faceOut?: boolean;
  cloth: string;
  ink: string;
  foil: string;
}

export interface BayOccupancy {
  bay: ShelfBayManifest;
  section: number;
  bookIds: string[];
  capacity: number;
}

export interface LibraryCatalogLayout {
  version: number;
  slotsPerSection: number;
  sectionsCount: number;
  totalBooks: number;
  placements: BookPlacement[];
  byBookId: ReadonlyMap<string, BookPlacement>;
  byAddress: ReadonlyMap<string, BookPlacement>;
  firstOccupiedBayId: string | null;
  sectionRange: (section: number) => { startIndex: number; endIndex: number; count: number };
  getSectionPlacements: (section: number) => BookPlacement[];
  getBayOccupancy: (section: number) => BayOccupancy[];
}

export interface ShelfTarget {
  id: string;
  label: string;
  rowId?: string;
}

interface RowSlotTemplate {
  bay: ShelfBayManifest;
  bayIndex: number;
  row: ShelfRowManifest;
  slotIndex: number;
  slotCountInRow: number;
  pitch: number;
}

function hashId(input: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

function makeAddressKey(section: number, rowId: string, slotIndex: number): string {
  return `s${section}:${rowId}:${slotIndex}`;
}

export interface LibraryLayoutOptions {
  subjects?: boolean;
  assignments?: readonly { bayId: string; rowId?: string; books: ReadonlySet<string> }[];
  faceOutBookIds?: ReadonlySet<string>;
}

/**
 * Deterministic, pure catalog-to-shelf layout engine.
 * - Accepts the full authorized catalog in canonical order (creation time + ID from snapshot).
 * - Never depends on active filters, local sorting, online presence, edits, or arrival order.
 * - Explicit row and bay requests take priority over automatic placement.
 * - Overflow beyond a full room cleanly wraps into numbered stack sections (0, 1, 2...).
 */
export function buildLibraryCatalogLayout(
  books: readonly Card[],
  manifest: RoomManifest,
  layoutVersion = LIBRARY_LAYOUT_VERSION,
  options?: LibraryLayoutOptions,
): LibraryCatalogLayout {
  const pitch = manifest.slot_summary?.nominal_pitch_m > 0
    ? manifest.slot_summary.nominal_pitch_m
    : DEFAULT_SLOT_PITCH_M;

  // Build ordered slot templates for one complete section of the room.
  const orderedBays = [...manifest.bays].sort((a, b) => a.fill_order - b.fill_order);
  const templates: RowSlotTemplate[] = [];
  const bayCapacityMap = new Map<string, number>();

  for (let bayIndex = 0; bayIndex < orderedBays.length; bayIndex += 1) {
    const bay = orderedBays[bayIndex]!;
    // Fill each bay sequentially top-to-bottom (Row 1 = top shelf), filling a row completely
    // before spilling onto the next row.
    const orderedRows = [...bay.rows].sort((a, b) => b.start[1] - a.start[1]);
    let bayCap = 0;
    for (const row of orderedRows) {
      const count = Math.max(0, Math.floor(row.usable_width / pitch));
      bayCap += count;
      for (let slotIndex = 0; slotIndex < count; slotIndex += 1) {
        templates.push({
          bay,
          bayIndex,
          row,
          slotIndex,
          slotCountInRow: count,
          pitch,
        });
      }
    }
    bayCapacityMap.set(bay.id, bayCap);
  }

  const slotsPerSection = Math.max(1, templates.length);
  const placements: BookPlacement[] = [];
  const byBookId = new Map<string, BookPlacement>();
  const byAddress = new Map<string, BookPlacement>();

  // Reserve exact rows before bay-only requests. Resolve overflow only after
  // every bay has had first choice of its own slots, then fill gaps in order.
  const assigned = new Map<string, number>();
  const taken = new Set<number>();
  const reserve = (card: Card, slot: number) => {
    assigned.set(card.id, slot);
    taken.add(slot);
  };
  const bays = new Map<string, number[]>();
  templates.forEach((template, index) => {
    const slots = bays.get(template.bay.id) ?? [];
    slots.push(index);
    bays.set(template.bay.id, slots);
  });
  // Restore editor-arranged rows first. Compact gaps after deletion, and
  // never let a stale position strand books in a removed overflow section.
  const sectionCounts = new Map<number, number>();
  const arranged = books.filter(card => card.shelf_position != null && card.shelf_section != null)
    .sort((a, b) => a.shelf_position! - b.shelf_position!);
  for (const card of arranged) {
    const section = card.shelf_section!;
    const start = section * slotsPerSection;
    const count = sectionCounts.get(section) ?? 0;
    if (start + count >= books.length) continue;
    const local = bays.get(card.shelf_bay_id ?? "")?.find(i =>
      templates[i]!.row.id === card.shelf_row_id && !taken.has(start + i));
    if (local === undefined) continue;
    reserve(card, start + local);
    sectionCounts.set(section, count + 1);
  }

  const requested = books.filter(card => card.shelf_bay_id && bays.has(card.shelf_bay_id));
  for (const exact of [true, false]) {
    for (const card of requested) {
      if (assigned.has(card.id) || (exact && !card.shelf_row_id)) continue;
      const slot = bays.get(card.shelf_bay_id!)!.find(i =>
        !taken.has(i) && (!exact || templates[i]!.row.id === card.shelf_row_id));
      if (slot !== undefined) reserve(card, slot);
    }
  }
  const overflowCursor = new Map<string, number>();
  for (const card of requested) {
    if (assigned.has(card.id)) continue;
    const bay = card.shelf_bay_id!;
    const start = bays.get(bay)![0]!;
    let cursor = overflowCursor.get(bay) ?? start;
    // Wrap once inside this section before allocating a new section.
    while (taken.has(cursor % slotsPerSection)) {
      cursor++;
      if (cursor >= start + slotsPerSection) break;
    }
    if (cursor < start + slotsPerSection) reserve(card, cursor % slotsPerSection);
    overflowCursor.set(bay, cursor);
  }
  // Never override explicit placements. Fill each collection's labelled
  // rows before its whole bays, in the same canonical order for all readers.
  for (const exact of [true, false]) {
    for (const rule of options?.assignments ?? []) {
      if (Boolean(rule.rowId) !== exact) continue;
      const slots = bays.get(rule.bayId)?.filter(i =>
        !taken.has(i) && (!rule.rowId || templates[i]!.row.id === rule.rowId));
      if (!slots?.length) continue;
      let next = 0;
      for (const card of books) {
        if (assigned.has(card.id) || !rule.books.has(card.id)) continue;
        reserve(card, slots[next++]!);
        if (next === slots.length) break;
      }
    }
  }
  // Reserve an entire row per subject and leave clearance for a face-out last book.
  const displays=new Set<string>();
  if(options?.subjects && templates.length){
    const groups=new Map<string,Card[]>();
    for(const card of books){
      const subject=card.tags?.[0]??"Books";
      if(!groups.has(subject))groups.set(subject,[]);
      groups.get(subject)!.push(card);
    }
    let offset=0;
    for(const group of groups.values()){
      for(let i=0;i<group.length;){
        const rowStart=offset%slotsPerSection;
        const row=templates[rowStart]!;
        const count=Math.min(group.length-i,Math.max(1,row.slotCountInRow-Math.ceil(0.30/pitch)),12);
        for(let j=0;j<count;j++)reserve(group[i++]!,offset+j);
        displays.add(group[i-1]!.id);
        offset+=row.slotCountInRow;
      }
    }
  }
  let free = 0;
  for (const card of books) {
    if (byBookId.has(card.id)) continue;
    while (taken.has(free)) free++;
    const idx = assigned.get(card.id) ?? free++;

    const section = Math.floor(idx / slotsPerSection);
    const localIdx = idx % slotsPerSection;
    const tpl = templates[localIdx]!;
    const { bay, bayIndex, row, slotIndex } = tpl;

    // Deterministic bounded dimensions derived solely from card.id (never from title/edits/filters).
    const h1 = hashId(`${card.id}:t:${layoutVersion}`);
    const h2 = hashId(`${card.id}:h:${layoutVersion}`);
    const h3 = hashId(`${card.id}:d:${layoutVersion}`);

    const maxThick = Math.max(0.018, pitch - SLOT_GAP_M);
    const minThick = Math.min(maxThick, 0.030);
    let thickness = Number((minThick + ((h1 % 1000) / 1000) * (maxThick - minThick)).toFixed(4));

    const maxHeight = Math.max(0.14, row.clear_height * 0.92);
    const minHeight = Math.min(maxHeight, row.clear_height * 0.72);
    let height = Number((minHeight + ((h2 % 1000) / 1000) * (maxHeight - minHeight)).toFixed(4));

    // Keep authentic portrait hardcover proportions (depth ≈ 0.63..0.71 × height) so
    // standard 2:3 book covers never stretch horizontally when swung out on hover.
    const maxDepth = Math.min(row.usable_depth * 0.88, Math.max(0.11, height * 0.71));
    const minDepth = Math.min(maxDepth, Math.max(0.10, height * 0.63));
    let depth = Number((minDepth + ((h3 % 1000) / 1000) * (maxDepth - minDepth)).toFixed(4));

    if (card.book_size) {
      // Width, height and binding in metres. A format never displaces adjacent slots.
      const [w,h,t] = {
        pocket: [.122,.188,.022], standard: [.176,.254,.034],
        large: [.223,.304,.044], landscape: [.248,.174,.029],
      }[card.book_size] as [number, number, number];
      const fit = Math.min(1, maxHeight / h, row.usable_depth * .94 / w);
      depth = w * fit;
      height = h * fit;
      thickness = Math.min(t,maxThick);
    }

    const faceOut = displays.has(card.id) || Boolean(options?.faceOutBookIds?.has(card.id));

    // Distance along row from row.start:
    // - Spine-out books sit at slot center = (slotIndex + 0.5) * pitch.
    // - Face-out display volumes stand beside the spine-out books with their front cover
    //   facing the aisle, clamped strictly inside the shelf bay width.
    let along = (slotIndex + 0.5) * pitch;
    const setback = ((h3 % 100) / 100) * 0.010;
    let inward = depth * 0.5 + setback;
    if (faceOut) {
      const gap = slotIndex > 0 ? 0.022 : 0.014;
      const desiredAlong = slotIndex * pitch + gap + depth * 0.5;
      const minAlong = depth * 0.5 + 0.012;
      const maxAlong = Math.max(minAlong, row.usable_width - depth * 0.5 - 0.012);
      along = Math.max(minAlong, Math.min(maxAlong, desiredAlong));
      inward = thickness * 0.5 + 0.052;
    }

    const [sx, sy, sz] = row.start;
    const [rx, ry, rz] = row.run_dir;
    const [nx, ny, nz] = row.front_normal;

    const bx = sx + rx * along - nx * inward;
    const by = sy + ry * along - ny * inward;
    const bz = sz + rz * along - nz * inward;

    const baseCenter: Vec3 = [
      Number(bx.toFixed(4)),
      Number(by.toFixed(4)),
      Number(bz.toFixed(4)),
    ];
    const center: Vec3 = [
      baseCenter[0],
      Number((baseCenter[1] + height * 0.5).toFixed(4)),
      baseCenter[2],
    ];

    // Spine-out: local +Z faces spine normal (nx, nz): atan2(nx, nz).
    // Face-out: rotate -90 deg around Y so local +X (front cover) faces frontNormal.
    const yaw = faceOut ? Math.atan2(nx, nz) - Math.PI / 2 : Math.atan2(nx, nz);

    const appearance = bookAppearance(card.id);
    const addressKey = makeAddressKey(section, row.id, slotIndex);
    const address: PhysicalAddress = {
      section,
      bayId: bay.id,
      bayIndex,
      rowId: row.id,
      rowIndex: row.row_index,
      slotIndex,
      globalSlot: idx,
      addressKey,
    };

    const placement: BookPlacement = {
      bookId: card.id,
      card,
      address,
      baseCenter,
      center,
      frontNormal: row.front_normal,
      runDir: row.run_dir,
      thickness,
      height,
      depth,
      yaw,
      ...(faceOut ? { faceOut: true } : {}),
      cloth: appearance.cloth,
      ink: appearance.ink,
      foil: appearance.ink.toLowerCase().startsWith("#2") || appearance.ink.toLowerCase().startsWith("#3")
        ? "#5a3c1b"
        : "#d9b56c",
    };

    placements.push(placement);
    byBookId.set(card.id, placement);
    byAddress.set(addressKey, placement);
  }

  placements.sort((a, b) => a.address.globalSlot - b.address.globalSlot);
  const sectionsCount = Math.max(1, (placements.at(-1)?.address.section ?? 0) + 1);
  const firstOccupiedBayId = placements[0]?.address.bayId ?? orderedBays[0]?.id ?? null;

  return {
    version: layoutVersion,
    slotsPerSection,
    sectionsCount,
    totalBooks: placements.length,
    placements,
    byBookId,
    byAddress,
    firstOccupiedBayId,
    sectionRange(section: number) {
      const clamped = Math.max(0, Math.min(sectionsCount - 1, section));
      const startIndex = options?.subjects ? placements.filter(p=>p.address.section<clamped).length : clamped * slotsPerSection;
      const endIndex = options?.subjects ? startIndex+placements.filter(p=>p.address.section===clamped).length : Math.min(placements.length, startIndex + slotsPerSection);
      return {
        startIndex,
        endIndex,
        count: Math.max(0, endIndex - startIndex),
      };
    },
    getSectionPlacements(section: number) {
      const { startIndex, endIndex } = this.sectionRange(section);
      return placements.slice(startIndex, endIndex);
    },
    getBayOccupancy(section: number) {
      const sectionItems = this.getSectionPlacements(section);
      const map = new Map<string, string[]>();
      for (const p of sectionItems) {
        const list = map.get(p.address.bayId) ?? [];
        list.push(p.bookId);
        map.set(p.address.bayId, list);
      }
      return orderedBays.map((bay) => ({
        bay,
        section,
        bookIds: map.get(bay.id) ?? [],
        capacity: bayCapacityMap.get(bay.id) ?? 0,
      }));
    },
  };
}
