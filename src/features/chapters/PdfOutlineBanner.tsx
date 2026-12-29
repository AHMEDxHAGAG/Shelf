import { useEffect, useRef, useState } from "react";
import { ListTree, Loader2 } from "lucide-react";
import { inspectPdfLocalSummary } from "@/features/pdfs/api";
import { selectTopLevelOutlineEntries, type PdfOutlineEntry } from "@/features/pdfs/searchAndOutline";
import { Button } from "@/ui";

export interface PdfOutlineBannerProps {
  file: File | null;
  hasExistingChapters: boolean;
  disabled?: boolean;
  onDetectedPageCount?: (pageCount: number) => void;
  onApplyOutline: (entries: readonly PdfOutlineEntry[]) => void;
}

export function PdfOutlineBanner({
  file,
  hasExistingChapters,
  disabled = false,
  onDetectedPageCount,
  onApplyOutline,
}: PdfOutlineBannerProps) {
  const [inspecting, setInspecting] = useState(false);
  const [topLevel, setTopLevel] = useState<PdfOutlineEntry[]>([]);
  const [allEntries, setAllEntries] = useState<PdfOutlineEntry[]>([]);
  const [applied, setApplied] = useState(0);
  const [noOutline, setNoOutline] = useState(false);

  const onPageCountRef = useRef(onDetectedPageCount);
  onPageCountRef.current = onDetectedPageCount;

  useEffect(() => {
    setTopLevel([]);
    setAllEntries([]);
    setApplied(0);
    setNoOutline(false);
    if (!file) {
      setInspecting(false);
      return;
    }

    const controller = new AbortController();
    setInspecting(true);
    void inspectPdfLocalSummary(file, controller.signal)
      .then((summary) => {
        if (controller.signal.aborted) return;
        if (!summary) {
          setNoOutline(true);
          return;
        }
        onPageCountRef.current?.(summary.pageCount);
        if (summary.outline.length === 0) {
          setNoOutline(true);
          return;
        }
        const top = selectTopLevelOutlineEntries(summary.outline);
        setAllEntries(summary.outline);
        setTopLevel(top.length > 0 ? top : summary.outline);
      })
      .catch(() => {
        if (!controller.signal.aborted) setNoOutline(true);
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setInspecting(false);
        }
      });

    return () => controller.abort();
  }, [file]);

  if (!file) return null;

  if (inspecting) {
    return (
      <p role="status" className="flex items-center gap-1.5 text-xs text-muted">
        <Loader2 className="h-3.5 w-3.5 motion-safe:animate-spin" aria-hidden="true" />
        <span>Checking local PDF outline (never uploaded to providers)…</span>
      </p>
    );
  }

  if (topLevel.length > 0) {
    const hasMoreLevels = allEntries.length > topLevel.length;
    return (
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line/80 bg-canvas/55 px-3 py-2 text-xs">
        <span className="inline-flex items-center gap-1.5 text-ink">
          <ListTree className="h-3.5 w-3.5 shrink-0 text-accent" aria-hidden="true" />
          <span>
            {applied
              ? `Loaded ${applied} chapters from local PDF outline.`
              : `Found ${topLevel.length} ${topLevel.length === 1 ? "chapter" : "chapters"} in local PDF outline.`}
          </span>
        </span>
        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            type="button"
            size="sm"
            variant={applied ? "ghost" : "secondary"}
            disabled={disabled}
            onClick={() => {
              onApplyOutline(topLevel);
              setApplied(topLevel.length);
            }}
            className="min-h-8 text-xs"
          >
            {hasExistingChapters && !applied ? "Replace with PDF outline" : "Use PDF chapters"}
          </Button>
          {hasMoreLevels ? (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={disabled}
              onClick={() => {
                onApplyOutline(allEntries);
                setApplied(allEntries.length);
              }}
              className="min-h-8 text-xs"
            >
              Use all {allEntries.length} entries
            </Button>
          ) : null}
        </div>
      </div>
    );
  }

  if (noOutline) {
    return (
      <p className="text-xs text-muted">
        No embedded PDF outline found. You can still fetch chapters from public catalogs or paste a table of contents below.
      </p>
    );
  }

  return null;
}
