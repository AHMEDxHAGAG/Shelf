import { useEffect } from "react";

export const APP_TITLE = "Shelf";

const PANEL_LABELS: Record<string, string> = {
  add: "Add Book",
  "bulk-pdfs": "Bulk Import PDFs",
  members: "Members",
  invites: "Invites",
  trash: "Trash",
  activity: "Activity",
  collections: "Collections",
  transfer: "Import / export",
  "study-timer": "Study timer",
  "study-leaderboard": "Study leaderboard",
  rename: "Rename Space",
  "delete-space": "Delete Space",
};

export function formatDocumentTitle(context?: string | null): string {
  const trimmed = context?.trim();
  if (!trimmed) return APP_TITLE;
  return `${trimmed} — ${APP_TITLE}`;
}

export function formatPortfolioTitle(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return APP_TITLE;
  return formatDocumentTitle(`${trimmed}'s Reading Portfolio`);
}

export function formatSpaceTitle({
  spaceName,
  bookTitle,
  panel,
}: {
  spaceName?: string | null;
  bookTitle?: string | null;
  panel?: string | null;
}): string {
  const cleanSpace = spaceName?.trim();
  if (!cleanSpace) return APP_TITLE;

  const cleanBook = bookTitle?.trim();
  if (cleanBook) {
    return formatDocumentTitle(`${cleanBook} · ${cleanSpace}`);
  }

  const panelLabel = panel ? PANEL_LABELS[panel] : undefined;
  if (panelLabel) {
    return formatDocumentTitle(`${panelLabel} · ${cleanSpace}`);
  }

  return formatDocumentTitle(cleanSpace);
}

export function useDocumentTitle(title: string) {
  useEffect(() => {
    document.title = title;
  }, [title]);
}
