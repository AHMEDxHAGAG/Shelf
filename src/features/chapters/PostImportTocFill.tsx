import { useEffect, useRef, useState } from "react";
import { CheckCircle2, Loader2, Sparkles } from "lucide-react";
import { api } from "@/api/client";
import { Button } from "@/ui";
import {
  mapSuggestionToTocSource,
  sanitizeSuggestedChaptersForSave,
} from "./tocAttribution";

export interface ImportedBookTarget {
  bookId: string;
  title: string;
  author: string;
  isbn13?: string | null;
  olWorkId?: string | null;
  olEditionId?: string | null;
}

export interface PostImportTocFillProps {
  spaceId: string;
  books: readonly ImportedBookTarget[];
  onCompleted?: () => void;
}

interface FillSummary {
  total: number;
  done: number;
  filled: number;
  noData: number;
  skipped: number;
  failed: number;
}

export function PostImportTocFill({
  spaceId,
  books,
  onCompleted,
}: PostImportTocFillProps) {
  const [running, setRunning] = useState(false);
  const [summary, setSummary] = useState<FillSummary | null>(null);
  const [currentTitle, setCurrentTitle] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => () => abortRef.current?.abort(), []);

  if (books.length === 0) return null;

  async function handleStart() {
    if (running) return;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setRunning(true);
    const next: FillSummary = {
      total: books.length,
      done: 0,
      filled: 0,
      noData: 0,
      skipped: 0,
      failed: 0,
    };
    setSummary({ ...next });

    try {
      for (const target of books) {
        if (controller.signal.aborted) break;
        setCurrentTitle(target.title);
        try {
          const { data: book } = await api.GET("/spaces/{spaceId}/books/{bookId}", {
            params: { path: { spaceId, bookId: target.bookId } },
            signal: controller.signal,
          });
          if (controller.signal.aborted) break;
          const primaryEdition = book?.editions[0];
          if (!book || !primaryEdition || primaryEdition.total > 0) {
            next.skipped += 1;
            next.done += 1;
            setSummary({ ...next });
            continue;
          }

          const { data: suggestion } = await api.GET("/spaces/{spaceId}/chapters/suggest", {
            params: {
              path: { spaceId },
              query: {
                title: book.title,
                ...(book.author ? { author: book.author } : {}),
                ...(book.ol_work_id ? { ol_work_id: book.ol_work_id } : {}),
                ...(primaryEdition.ol_edition_id ? { ol_edition_id: primaryEdition.ol_edition_id } : {}),
                ...(primaryEdition.isbn13 ? { isbn13: primaryEdition.isbn13 } : {}),
              },
            },
            signal: controller.signal,
          });
          if (controller.signal.aborted) break;

          const chapters = suggestion
            ? sanitizeSuggestedChaptersForSave(suggestion.chapters, primaryEdition.pages)
            : [];
          if (!suggestion || chapters.length === 0) {
            next.noData += 1;
            next.done += 1;
            setSummary({ ...next });
            continue;
          }

          await api.PUT("/spaces/{spaceId}/books/{bookId}/editions/{editionId}/chapters", {
            params: { path: { spaceId, bookId: book.id, editionId: primaryEdition.id } },
            body: {
              version: primaryEdition.version,
              toc_source: mapSuggestionToTocSource(suggestion.source),
              chapters,
            },
            signal: controller.signal,
          });
          next.filled += 1;
        } catch {
          if (controller.signal.aborted) break;
          next.failed += 1;
        }
        next.done += 1;
        setSummary({ ...next });
      }
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
        setRunning(false);
        setCurrentTitle(null);
        if (next.filled > 0) {
          onCompleted?.();
        }
      }
    }
  }

  return (
    <div
      role="region"
      aria-label="Fill missing chapters for imported books"
      className="space-y-2.5 rounded-xl border border-line bg-canvas/55 px-4 py-3 text-xs"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="space-y-0.5">
          <p className="font-medium text-ink">
            Fetch chapters for {books.length} imported {books.length === 1 ? "book" : "books"}
          </p>
          <p className="text-muted">
            Checks authoritative public catalogs by ISBN and metadata. Only fills books with 0 chapters.
          </p>
        </div>

        {running ? (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={() => abortRef.current?.abort()}
          >
            Stop
          </Button>
        ) : (
          <Button
            type="button"
            size="sm"
            variant="secondary"
            disabled={summary !== null && summary.done === summary.total}
            onClick={() => void handleStart()}
          >
            <Sparkles className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
            <span>{summary ? "Fetched chapters" : "Fetch missing chapters"}</span>
          </Button>
        )}
      </div>

      {running && summary ? (
        <p role="status" className="flex items-center gap-1.5 text-muted tabular-nums">
          <Loader2 className="h-3.5 w-3.5 shrink-0 motion-safe:animate-spin" aria-hidden="true" />
          <span className="truncate">
            Checking {summary.done + 1} of {summary.total}
            {currentTitle ? ` — ${currentTitle}` : ""}…
          </span>
        </p>
      ) : null}

      {!running && summary ? (
        <p role="status" className="flex items-center gap-1.5 text-ink tabular-nums">
          <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-accent" aria-hidden="true" />
          <span>
            Filled {summary.filled} of {summary.total} · {summary.noData} no public ToC
            {summary.skipped > 0 ? ` · ${summary.skipped} already had chapters` : ""}
            {summary.failed > 0 ? ` · ${summary.failed} failed` : ""}
          </span>
        </p>
      ) : null}
    </div>
  );
}
