import { useEffect, useRef, useState } from "react";
import { Check, Loader2, Sparkles } from "lucide-react";
import { ApiError, api } from "@/api/client";
import type { components } from "@/api/generated/schema";
import { Button } from "@/ui";
import {
  formatMatchLevelLabel,
  formatTocSourceLabel,
  mapSuggestionToTocSource,
  sanitizeSuggestedChaptersForSave,
  type ChapterSuggestion,
} from "./tocAttribution";

type Edition = components["schemas"]["Edition"];

export interface MissingTocActionsProps {
  spaceId: string;
  bookId: string;
  bookTitle: string;
  bookAuthor: string;
  olWorkId?: string | null;
  edition: Edition;
  hasStandalonePageBookmark?: boolean;
  onEditionUpdated?: (edition: Edition) => void;
  onOpenManualEditor?: () => void;
}

export function MissingTocActions({
  spaceId,
  bookId,
  bookTitle,
  bookAuthor,
  olWorkId,
  edition,
  hasStandalonePageBookmark = false,
  onEditionUpdated,
  onOpenManualEditor,
}: MissingTocActionsProps) {
  const [fetching, setFetching] = useState(false);
  const [saving, setSaving] = useState(false);
  const [suggestion, setSuggestion] = useState<ChapterSuggestion | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    setFetching(false);
    setSaving(false);
    setSuggestion(null);
    setStatusMessage(null);
    setErrorMessage(null);
  }, [edition.id, edition.version]);

  useEffect(() => () => abortRef.current?.abort(), []);

  async function handleFetch() {
    if (fetching || saving || !bookTitle.trim()) return;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setFetching(true);
    setErrorMessage(null);
    setStatusMessage(null);
    setSuggestion(null);
    try {
      const { data } = await api.GET("/spaces/{spaceId}/chapters/suggest", {
        params: {
          path: { spaceId },
          query: {
            title: bookTitle.trim(),
            ...(bookAuthor.trim() ? { author: bookAuthor.trim() } : {}),
            ...(olWorkId?.trim() ? { ol_work_id: olWorkId.trim() } : {}),
            ...(edition.ol_edition_id?.trim() ? { ol_edition_id: edition.ol_edition_id.trim() } : {}),
            ...(edition.isbn13?.trim() ? { isbn13: edition.isbn13.trim() } : {}),
          },
        },
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      if (data && data.chapters.length > 0) {
        setSuggestion(data);
      } else {
        setStatusMessage(
          "No verified table of contents found in public catalogs for this edition. You can paste a TOC, import a PDF outline, or add chapters manually.",
        );
      }
    } catch (cause) {
      if (controller.signal.aborted) return;
      setErrorMessage(
        cause instanceof ApiError
          ? cause.message
          : "Could not check public catalogs right now. Try again or add chapters manually.",
      );
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
        setFetching(false);
      }
    }
  }

  async function handleSaveSuggestion() {
    if (!suggestion || suggestion.chapters.length === 0 || saving) return;
    setSaving(true);
    setErrorMessage(null);
    try {
      const chapters = sanitizeSuggestedChaptersForSave(suggestion.chapters, edition.pages);
      const { data } = await api.PUT("/spaces/{spaceId}/books/{bookId}/editions/{editionId}/chapters", {
        params: { path: { spaceId, bookId, editionId: edition.id } },
        body: {
          version: edition.version,
          toc_source: mapSuggestionToTocSource(suggestion.source),
          chapters,
        },
      });
      if (!data) throw new Error("Could not save chapters.");
      setSuggestion(null);
      setStatusMessage(null);
      onEditionUpdated?.(data);
    } catch (cause) {
      if (cause instanceof ApiError && cause.code === "stale_version") {
        setErrorMessage("This edition was updated elsewhere. Reload the book before saving chapters.");
      } else {
        setErrorMessage(cause instanceof ApiError ? cause.message : "Could not save chapters.");
      }
    } finally {
      setSaving(false);
    }
  }

  const sourceLabel = suggestion ? formatTocSourceLabel(suggestion.source, suggestion.source_label) : null;
  const matchLabel = suggestion ? formatMatchLevelLabel(suggestion.match_level) : null;

  return (
    <div className="space-y-2.5">
      {!suggestion ? (
        <Button
          size="sm"
          variant="secondary"
          disabled={fetching || !bookTitle.trim()}
          onClick={() => void handleFetch()}
          className="min-h-9 text-xs"
        >
          {fetching ? (
            <>
              <Loader2 className="h-3.5 w-3.5 motion-safe:animate-spin" aria-hidden="true" />
              <span>Searching catalogs…</span>
            </>
          ) : (
            <>
              <Sparkles className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
              <span>Fetch chapters</span>
            </>
          )}
        </Button>
      ) : (
        <div
          role="region"
          aria-label="Suggested chapters preview"
          className="w-full max-w-md space-y-2.5 rounded-xl border border-line bg-canvas/55 p-3 text-xs"
        >
          <div className="space-y-0.5">
            <p className="font-medium text-ink">
              Found {suggestion.chapters.length}{" "}
              {suggestion.chapters.length === 1 ? "chapter" : "chapters"} from {sourceLabel}
              {matchLabel ? ` (${matchLabel})` : ""}
            </p>
            <p className="text-muted">Review the preview below before saving to this edition.</p>
          </div>

          {hasStandalonePageBookmark ? (
            <p role="note" className="rounded-lg border border-warning-border bg-warning-soft px-2.5 py-1.5 text-[11px] text-warning-text">
              Saving chapters switches this edition from standalone page tracking to chapter tracking.
            </p>
          ) : null}

          <ol className="max-h-40 space-y-1 overflow-y-auto rounded-lg border border-line/70 bg-surface px-2.5 py-2 text-ink">
            {suggestion.chapters.slice(0, 12).map((ch, idx) => (
              <li key={`${idx}-${ch.title}`} className="flex items-baseline justify-between gap-2">
                <span dir="auto" className="min-w-0 truncate">
                  <span className="mr-1.5 text-muted tabular-nums">{idx + 1}.</span>
                  {ch.title}
                </span>
                {ch.start_page != null ? (
                  <span className="shrink-0 text-[11px] text-muted tabular-nums">
                    p. {ch.start_page}
                  </span>
                ) : null}
              </li>
            ))}
            {suggestion.chapters.length > 12 ? (
              <li className="pt-0.5 text-[11px] text-muted">
                +{suggestion.chapters.length - 12} more chapters
              </li>
            ) : null}
          </ol>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant="primary"
              disabled={saving}
              onClick={() => void handleSaveSuggestion()}
              className="min-h-8 text-xs"
            >
              {saving ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 motion-safe:animate-spin" aria-hidden="true" />
                  <span>Saving…</span>
                </>
              ) : (
                <>
                  <Check className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Save {suggestion.chapters.length} chapters</span>
                </>
              )}
            </Button>
            {onOpenManualEditor ? (
              <Button
                size="sm"
                variant="secondary"
                disabled={saving}
                onClick={onOpenManualEditor}
                className="min-h-8 text-xs"
              >
                Edit before saving
              </Button>
            ) : null}
            <Button
              size="sm"
              variant="ghost"
              disabled={saving}
              onClick={() => setSuggestion(null)}
              className="min-h-8 text-xs"
            >
              Dismiss
            </Button>
          </div>
        </div>
      )}

      {statusMessage ? (
        <p role="status" className="max-w-md text-xs text-muted">
          {statusMessage}
        </p>
      ) : null}
      {errorMessage ? (
        <p role="alert" className="max-w-md text-xs text-danger-text">
          {errorMessage}
        </p>
      ) : null}
    </div>
  );
}
