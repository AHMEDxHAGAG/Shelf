import type { components } from "@/api/generated/schema";

export type ReadingStatus = components["schemas"]["ReadingStatus"];
export type Reader = components["schemas"]["Reader"];
export type ReadingStatusFilter = "all" | ReadingStatus | "untracked";

export interface ReadingStatusMeta {
  value: ReadingStatus;
  label: string;
  shortLabel: string;
  badgeClass: string;
}

export const READING_STATUS_META: Readonly<Record<ReadingStatus, ReadingStatusMeta>> = {
  want_to_read: {
    value: "want_to_read",
    label: "Want to read",
    shortLabel: "Want to read",
    badgeClass: "border-line bg-canvas/80 text-muted",
  },
  reading: {
    value: "reading",
    label: "Reading",
    shortLabel: "Reading",
    badgeClass: "border-accent/25 bg-accent/[0.08] text-accent",
  },
  paused: {
    value: "paused",
    label: "Paused",
    shortLabel: "Paused",
    badgeClass: "border-[var(--shelf-reader-2-ring)]/30 bg-[var(--shelf-reader-2-soft)] text-[var(--shelf-reader-2-text)]",
  },
  finished: {
    value: "finished",
    label: "Finished",
    shortLabel: "Finished",
    badgeClass: "border-accent/35 bg-accent/12 text-accent",
  },
  dnf: {
    value: "dnf",
    label: "Did not finish",
    shortLabel: "DNF",
    badgeClass: "border-[var(--shelf-reader-0-ring)]/30 bg-[var(--shelf-reader-0-soft)] text-[var(--shelf-reader-0-text)]",
  },
};

export const READING_STATUS_OPTIONS: readonly ReadingStatusMeta[] = [
  READING_STATUS_META.want_to_read,
  READING_STATUS_META.reading,
  READING_STATUS_META.paused,
  READING_STATUS_META.finished,
  READING_STATUS_META.dnf,
];

export const READING_STATUS_FILTER_OPTIONS: readonly {
  value: ReadingStatusFilter;
  label: string;
}[] = [
  { value: "all", label: "All statuses" },
  { value: "want_to_read", label: "Want to read" },
  { value: "reading", label: "Reading" },
  { value: "paused", label: "Paused" },
  { value: "finished", label: "Finished" },
  { value: "dnf", label: "Did not finish" },
  { value: "untracked", label: "Not tracking" },
];

export function resolveReadingStatus(
  reader: Pick<Reader, "status" | "done" | "total" | "current_page">,
): ReadingStatus {
  if (reader.status) return reader.status;
  if (reader.total > 0 && reader.done >= reader.total) return "finished";
  if (reader.done > 0 || reader.current_page !== undefined) return "reading";
  return "want_to_read";
}

export function formatReaderStatusLabel(
  reader: Pick<Reader, "status" | "percent">,
): string {
  if (reader.status === "want_to_read") return "Want to read";
  if (reader.status === "finished") return "Finished";
  if (reader.status === "dnf") {
    return reader.percent === null ? "Did not finish" : `Did not finish (${reader.percent}%)`;
  }
  if (reader.status === "paused") {
    return reader.percent === null ? "Paused" : `Paused (${reader.percent}%)`;
  }
  return reader.percent === null ? "no chapters yet" : `${reader.percent}% read`;
}
