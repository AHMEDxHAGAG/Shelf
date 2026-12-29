import type { components } from "@/api/generated/schema";
import type { RoomManifest } from "@/features/library/manifest";

type Card = components["schemas"]["Card"];

export interface RawPublicEdition {
  title: string;
  author: string;
  publisher: string;
  subject: string;
  license: string;
  evidence: string;
  source: string;
  description?: string;
  chapters?: string[];
  art?: string;
  size?: number;
  format?: "pdf";
}

export interface PublicEdition {
  id: string;
  title: string;
  author: string;
  publisher: string;
  subject: string;
  displaySubject: string;
  license: string;
  evidence: string;
  source: string;
  description: string;
  chapters?: string[];
  art?: string;
  size?: number;
  format: "xhtml" | "pdf";
}

export interface ShelfEdgeLabelSpec {
  id: string;
  bayId: string;
  rowId: string;
  subject: string;
  label: string;
  /** Normalized horizontal center along row.usable_width (0..1). */
  centerFrac: number;
}

export interface SubjectAnchor {
  subject: string;
  label: string;
  count: number;
  bayId: string;
  rowId: string;
}

export interface PublicLibraryPlan {
  editions: PublicEdition[];
  cards: Card[];
  editionById: ReadonlyMap<string, PublicEdition>;
  faceOutBookIds: ReadonlySet<string>;
  shelfLabels: ShelfEdgeLabelSpec[];
  subjectAnchors: SubjectAnchor[];
  bayTitles: ReadonlyMap<string, string>;
  rowSubjects: ReadonlyMap<string, string>;
}

export const PUBLIC_CATALOG_URL = "/classics.json";

export const ALLOWED_PUBLIC_PDFS = new Set<string>([
  "https://media.githubusercontent.com/media/sarabander/sicp-pdf/5b3a5b2165c414a689873fd316a7293bc587b1c7/sicp.pdf",
  "https://leanprover-community.github.io/mathematics_in_lean/mathematics_in_lean.pdf",
  "https://assets.openstax.org/oscms-prodcms/media/documents/AlgebraAndTrigonometry-OP_1tE6R5r.pdf",
  "https://assets.openstax.org/oscms-prodcms/media/documents/CollegeAlgebra-OP.pdf",
  "https://assets.openstax.org/oscms-prodcms/media/documents/CollegeAlgCoreq-WEB.pdf",
  "https://assets.openstax.org/oscms-prodcms/media/documents/ElementaryAlgebra-OP_Ft8T0ij.pdf",
  "https://assets.openstax.org/oscms-prodcms/media/documents/IntermediateAlgebra-OP_TyKO63g.pdf",
  "https://assets.openstax.org/oscms-prodcms/media/documents/Prealgebra-OP_oYhyXVE.pdf",
  "https://assets.openstax.org/oscms-prodcms/media/documents/Precalculus-OP_9wwF7YT.pdf",
  "https://assets.openstax.org/oscms-prodcms/media/documents/IntroductoryStatistics-OP_i6tAI7e.pdf",
  "https://assets.openstax.org/oscms-prodcms/media/documents/Astronomy-OP_zItt6LJ.pdf",
  "https://assets.openstax.org/oscms-prodcms/media/documents/Biology-OP_xQoZM8Z.pdf",
  "https://assets.openstax.org/oscms-prodcms/media/documents/Chemistry-OP_XdqVZpQ.pdf",
  "https://assets.openstax.org/oscms-prodcms/media/documents/ChemistryAtomsFirst-OP_1D7uBNB.pdf",
  "https://assets.openstax.org/oscms-prodcms/media/documents/College_Physics-WEB_2s5sHvR.pdf",
  "https://assets.openstax.org/oscms-prodcms/media/documents/university-physics-volume-1_-_WEB.pdf",
  "https://assets.openstax.org/oscms-prodcms/media/documents/university-physics-volume-2_-_WEB.pdf",
  "https://assets.openstax.org/oscms-prodcms/media/documents/university-physics-volume-3_-_WEB.pdf",
  "https://assets.openstax.org/oscms-prodcms/media/documents/introduction-sociology-3e_-_WEB.pdf",
]);

const STANDARD_EBOOKS_OPF_RE =
  /^https:\/\/raw\.githubusercontent\.com\/standardebooks\/[\w.-]+\/[a-f0-9]{40}\/src\/epub\/content\.opf$/;
const PDF_EVIDENCE_RE =
  /^https:\/\/(openstax\.org|github\.com|leanprover-community\.github\.io)\//;
const CHAPTER_NAME_RE = /^[\w.-]+$/;

const DISPLAY_SUBJECT_OVERRIDES: Readonly<Record<string, string>> = {
  "Computer science": "Computer Science",
};

export function formatSubjectLabel(subject: string): string {
  return DISPLAY_SUBJECT_OVERRIDES[subject] ?? subject;
}

function stableEditionId(source: string): string {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < source.length; i += 1) {
    h ^= source.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return `pub-${h.toString(36)}`;
}

export function validatePublicCatalog(raw: unknown): PublicEdition[] {
  if (!Array.isArray(raw)) {
    throw new Error("Public library catalog is malformed.");
  }
  const seenSources = new Set<string>();
  const editions: PublicEdition[] = [];

  for (let i = 0; i < raw.length; i += 1) {
    const entry = raw[i] as Partial<RawPublicEdition> | null;
    if (!entry || typeof entry !== "object") continue;
    if (
      typeof entry.title !== "string" ||
      !entry.title.trim() ||
      typeof entry.author !== "string" ||
      !entry.author.trim() ||
      typeof entry.publisher !== "string" ||
      !entry.publisher.trim() ||
      typeof entry.subject !== "string" ||
      !entry.subject.trim() ||
      typeof entry.license !== "string" ||
      !entry.license.trim() ||
      typeof entry.evidence !== "string" ||
      !entry.evidence.trim() ||
      typeof entry.source !== "string" ||
      !entry.source.trim()
    ) {
      continue;
    }
    if (seenSources.has(entry.source)) continue;

    if (entry.format === "pdf") {
      if (
        !ALLOWED_PUBLIC_PDFS.has(entry.source) ||
        !PDF_EVIDENCE_RE.test(entry.evidence) ||
        typeof entry.size !== "number" ||
        !Number.isSafeInteger(entry.size) ||
        entry.size <= 0 ||
        entry.size > 300 * 1024 * 1024
      ) {
        continue;
      }
      seenSources.add(entry.source);
      editions.push({
        id: stableEditionId(entry.source),
        title: entry.title.trim(),
        author: entry.author.trim(),
        publisher: entry.publisher.trim(),
        subject: entry.subject.trim(),
        displaySubject: formatSubjectLabel(entry.subject.trim()),
        license: entry.license.trim(),
        evidence: entry.evidence,
        source: entry.source,
        description:
          typeof entry.description === "string" ? entry.description.trim() : "",
        size: entry.size,
        format: "pdf",
      });
      continue;
    }

    if (
      !STANDARD_EBOOKS_OPF_RE.test(entry.evidence) ||
      !Array.isArray(entry.chapters) ||
      entry.chapters.length === 0 ||
      !entry.chapters.every(
        (name) => typeof name === "string" && CHAPTER_NAME_RE.test(name),
      )
    ) {
      continue;
    }
    const matchesChapter = entry.chapters.some(
      (name) =>
        entry.source === new URL(`text/${name}.xhtml`, entry.evidence).href,
    );
    if (!matchesChapter) continue;

    const expectedArt = entry.evidence.replace(
      "src/epub/content.opf",
      "images/cover.jpg",
    );
    const art = entry.art === expectedArt ? entry.art : undefined;

    seenSources.add(entry.source);
    editions.push({
      id: stableEditionId(entry.source),
      title: entry.title.trim(),
      author: entry.author.trim(),
      publisher: entry.publisher.trim(),
      subject: entry.subject.trim(),
      displaySubject: formatSubjectLabel(entry.subject.trim()),
      license: entry.license.trim(),
      evidence: entry.evidence,
      source: entry.source,
      description:
        typeof entry.description === "string" ? entry.description.trim() : "",
      chapters: entry.chapters,
      art,
      format: "xhtml",
    });
  }

  if (editions.length === 0) {
    throw new Error(
      "No verified editions found in the public library catalog.",
    );
  }
  return editions;
}

export async function loadPublicCatalog(
  signal?: AbortSignal,
): Promise<PublicEdition[]> {
  const response = await fetch(PUBLIC_CATALOG_URL, {
    credentials: "omit",
    redirect: "error",
    signal,
  });
  if (!response.ok) {
    throw new Error(
      `Could not load public library catalog (HTTP ${response.status}).`,
    );
  }
  const raw: unknown = await response.json();
  return validatePublicCatalog(raw);
}

/**
 * Curated thematic bay plan across the ground-floor North Stacks bays.
 * Every subject starts on its own clean row with zero mixed-subject shelves
 * and room for one face-out featured cover alongside spine-out volumes.
 */
const CURATED_BAY_GROUPS: ReadonlyArray<{
  bayId: string;
  subjects: readonly string[];
}> = [
  { bayId: "rear_bay_1", subjects: ["Fiction"] },
  { bayId: "rear_bay_2", subjects: ["Adventure", "Mystery", "Horror"] },
  {
    bayId: "rear_bay_3",
    subjects: ["Science Fiction", "Fantasy", "Children’s"],
  },
  { bayId: "rear_bay_4", subjects: ["Shakespeare"] },
  { bayId: "rear_bay_5", subjects: ["Poetry", "Drama", "Comedy", "Satire"] },
  { bayId: "rear_bay_6", subjects: ["Shorts", "Autobiography", "Memoir"] },
  { bayId: "rear_bay_7", subjects: ["Philosophy", "Nonfiction", "Sociology"] },
  {
    bayId: "rear_bay_8",
    subjects: ["Mathematics", "Science", "Computer science"],
  },
];

function splitEvenly<T>(items: readonly T[], maxPerRow: number): T[][] {
  if (items.length === 0) return [];
  const rowCount = Math.ceil(items.length / Math.max(1, maxPerRow));
  const chunks: T[][] = [];
  const base = Math.floor(items.length / rowCount);
  const extra = items.length % rowCount;
  let offset = 0;
  for (let i = 0; i < rowCount; i += 1) {
    const size = base + (i < extra ? 1 : 0);
    chunks.push(items.slice(offset, offset + size));
    offset += size;
  }
  return chunks;
}

function toShelfCard(
  edition: PublicEdition,
  bayId: string,
  rowId: string,
  position: number,
): Card {
  return {
    id: edition.id,
    title: edition.title,
    author: edition.author,
    book_size: "standard",
    shelf_bay_id: bayId,
    shelf_row_id: rowId,
    shelf_section: 0,
    shelf_position: position,
    tags: [edition.displaySubject],
    cover: edition.art
      ? {
          id: `${edition.id}-cover`,
          public_url: edition.art,
        }
      : null,
    version: "1",
    has_chapters: Boolean(edition.chapters?.length),
    readers: [],
  };
}

/**
 * Maps all verified public editions onto the physical shelves in Shelf's 3D room,
 * grouped cleanly by subject with one face-out featured cover per shelf row and
 * physical shelf-edge category labels mounted directly beneath each category group.
 */
export function buildPublicLibraryPlan(
  editions: readonly PublicEdition[],
  manifest: RoomManifest,
): PublicLibraryPlan {
  const bySubject = new Map<string, PublicEdition[]>();
  for (const edition of editions) {
    const bucket = bySubject.get(edition.subject) ?? [];
    bucket.push(edition);
    bySubject.set(edition.subject, bucket);
  }
  for (const bucket of bySubject.values()) {
    bucket.sort((a, b) => a.title.localeCompare(b.title));
  }

  const bayById = new Map(manifest.bays.map((bay) => [bay.id, bay]));
  const orderedBays = [...manifest.bays].sort(
    (a, b) => a.fill_order - b.fill_order,
  );
  const pitch =
    manifest.slot_summary.nominal_pitch_m > 0
      ? manifest.slot_summary.nominal_pitch_m
      : 0.05;

  const cards: Card[] = [];
  const editionById = new Map<string, PublicEdition>();
  const faceOutBookIds = new Set<string>();
  const shelfLabels: ShelfEdgeLabelSpec[] = [];
  const subjectAnchors: SubjectAnchor[] = [];
  const baySubjects = new Map<string, string[]>();
  const rowSubjects = new Map<string, string>();
  const usedRows = new Set<string>();
  const placedSubjects = new Set<string>();

  const nextAvailableRow = (preferredBayId?: string) => {
    const candidates =
      preferredBayId && bayById.has(preferredBayId)
        ? [
            bayById.get(preferredBayId)!,
            ...orderedBays.filter((b) => b.id !== preferredBayId),
          ]
        : orderedBays;
    for (const bay of candidates) {
      const sortedRows = [...bay.rows].sort((a, b) => b.start[1] - a.start[1]);
      for (const row of sortedRows) {
        if (!usedRows.has(row.id)) {
          return { bay, row };
        }
      }
    }
    return null;
  };

  let shelfPosition = 0;

  const placeSubject = (subject: string, preferredBayId?: string) => {
    const bucket = bySubject.get(subject);
    if (!bucket || bucket.length === 0 || placedSubjects.has(subject)) return;
    placedSubjects.add(subject);

    const displayLabel = formatSubjectLabel(subject);
    const preferredBay = preferredBayId
      ? bayById.get(preferredBayId)
      : undefined;
    const sampleRow = preferredBay?.rows[0] ?? orderedBays[0]?.rows[0];
    const rowWidth = sampleRow?.usable_width ?? 0.916;
    // Reserve ~0.205m for one face-out featured cover beside the spine-out volumes.
    const maxWithFaceOut =
      Math.max(1, Math.floor((rowWidth - 0.205) / pitch)) + 1;
    const rows = splitEvenly(bucket, maxWithFaceOut);

    let firstBayId: string | null = null;
    let firstRowId: string | null = null;

    rows.forEach((rowEditions, rowIdx) => {
      const target = nextAvailableRow(preferredBayId);
      if (!target) return;
      usedRows.add(target.row.id);

      const { bay, row } = target;
      if (!firstBayId) {
        firstBayId = bay.id;
        firstRowId = row.id;
      }

      const bayList = baySubjects.get(bay.id) ?? [];
      if (!bayList.includes(displayLabel)) {
        bayList.push(displayLabel);
        baySubjects.set(bay.id, bayList);
      }
      rowSubjects.set(row.id, displayLabel);

      // Pick the featured book for this row (preferring one with verified cover artwork)
      // and place it as the final entry in the row so it stands face-out beside the spines.
      let featuredIdx = rowEditions.findIndex((item) => Boolean(item.art));
      if (featuredIdx < 0) featuredIdx = 0;
      const featured = rowEditions[featuredIdx]!;
      const orderedRow = [
        ...rowEditions.slice(0, featuredIdx),
        ...rowEditions.slice(featuredIdx + 1),
        featured,
      ];

      const spineCount = orderedRow.length - 1;
      const canDisplayFaceOut =
        spineCount * pitch + 0.02 + 0.175 <= row.usable_width;
      if (canDisplayFaceOut) {
        faceOutBookIds.add(featured.id);
      }

      for (const edition of orderedRow) {
        editionById.set(edition.id, edition);
        cards.push(toShelfCard(edition, bay.id, row.id, shelfPosition));
        shelfPosition += 1;
      }

      // Mount one crisp shelf-edge category label directly beneath the first row of this subject.
      if (rowIdx === 0) {
        const occupiedWidth = canDisplayFaceOut
          ? Math.min(row.usable_width, spineCount * pitch + 0.02 + 0.175)
          : Math.min(row.usable_width, orderedRow.length * pitch);
        const centerFrac = Math.max(
          0.34,
          Math.min(
            0.66,
            (occupiedWidth * 0.5) / Math.max(0.1, row.usable_width),
          ),
        );
        shelfLabels.push({
          id: `label:${row.id}`,
          bayId: bay.id,
          rowId: row.id,
          subject,
          label: displayLabel,
          centerFrac,
        });
      }
    });

    if (firstBayId && firstRowId) {
      subjectAnchors.push({
        subject,
        label: displayLabel,
        count: bucket.length,
        bayId: firstBayId,
        rowId: firstRowId,
      });
    }
  };

  for (const group of CURATED_BAY_GROUPS) {
    for (const subject of group.subjects) {
      placeSubject(subject, group.bayId);
    }
  }

  // Place any additional subjects not in the curated bay map cleanly into remaining shelves.
  const remainingSubjects = [...bySubject.keys()]
    .filter((subject) => !placedSubjects.has(subject))
    .sort((a, b) => a.localeCompare(b));
  for (const subject of remainingSubjects) {
    placeSubject(subject);
  }

  const bayTitles = new Map<string, string>();
  for (const [bayId, labels] of baySubjects) {
    bayTitles.set(bayId, labels.join(" · "));
  }

  return {
    editions: [...editionById.values()],
    cards,
    editionById,
    faceOutBookIds,
    shelfLabels,
    subjectAnchors: subjectAnchors.sort((a, b) =>
      a.label.localeCompare(b.label),
    ),
    bayTitles,
    rowSubjects,
  };
}
