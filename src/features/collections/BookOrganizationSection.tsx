import { useEffect, useState, type FormEvent } from "react";
import { Check, Plus, Tag, X } from "lucide-react";
import { ApiError, api } from "@/api/client";
import type { components } from "@/api/generated/schema";
import type { Collection } from "./useCollections";
import { Button, ErrorBanner } from "@/ui";

type Book = components["schemas"]["Book"];

export interface BookOrganizationSectionProps {
  spaceId: string;
  book: Book;
  canEditBooks: boolean;
  collections: Collection[];
  onBookUpdated?: (updated: Book) => void;
  onCollectionsChange?: (next: Collection[]) => void;
}

export function BookOrganizationSection({
  spaceId,
  book,
  canEditBooks,
  collections,
  onBookUpdated,
  onCollectionsChange,
}: BookOrganizationSectionProps) {
  const [tags, setTags] = useState<string[]>(book.tags ?? []);
  const [tagDraft, setTagDraft] = useState("");
  const [seriesName, setSeriesName] = useState(book.series_name ?? "");
  const [seriesNumber, setSeriesNumber] = useState(
    book.series_number !== null && book.series_number !== undefined ? String(book.series_number) : "",
  );
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [membershipBusyId, setMembershipBusyId] = useState<string | null>(null);

  useEffect(() => {
    setTags(book.tags ?? []);
    setSeriesName(book.series_name ?? "");
    setSeriesNumber(
      book.series_number !== null && book.series_number !== undefined ? String(book.series_number) : "",
    );
    setEditing(false);
    setError(null);
  }, [book.id, book.version, book.tags, book.series_name, book.series_number]);

  const memberCollections = collections.filter((c) => c.book_ids.includes(book.id));
  const hasAnything = tags.length > 0 || Boolean(book.series_name) || memberCollections.length > 0;

  if (!canEditBooks && !hasAnything) {
    return null;
  }

  function addTagFromDraft() {
    const parts = tagDraft
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    if (parts.length === 0) return;
    setTags((prev) => {
      const next = [...prev];
      const seen = new Set(prev.map((t) => t.toLowerCase()));
      for (const p of parts) {
        if (next.length >= 25) break;
        if (!seen.has(p.toLowerCase())) {
          seen.add(p.toLowerCase());
          next.push(p.slice(0, 40));
        }
      }
      return next;
    });
    setTagDraft("");
  }

  async function handleSave(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
    const trimmedNumber = seriesNumber.trim();
    let parsedNumber: number | null = null;
    if (trimmedNumber) {
      const num = Number(trimmedNumber);
      if (!Number.isFinite(num) || num <= 0 || num > 9999.99) {
        setError("Series volume number must be a positive number.");
        return;
      }
      parsedNumber = Math.round(num * 100) / 100;
    }

    setSaving(true);
    setError(null);
    try {
      const { data, response } = await api.PATCH("/spaces/{spaceId}/books/{bookId}", {
        params: { path: { spaceId, bookId: book.id } },
        body: {
          version: book.version,
          fields: {
            tags,
            series_name: seriesName.trim() || null,
            series_number: parsedNumber,
          },
        },
        cache: "no-store",
      });
      if (response.status !== 200 || !data) {
        throw new ApiError(response, {
          code: "unexpected_response",
          message: "Unable to save tags and series.",
        });
      }
      onBookUpdated?.(data);
      setEditing(false);
    } catch (cause: unknown) {
      setError(cause instanceof ApiError ? cause.message : "Unable to save tags and series.");
    } finally {
      setSaving(false);
    }
  }

  async function toggleCollection(collection: Collection) {
    if (membershipBusyId) return;
    const inCollection = collection.book_ids.includes(book.id);
    setMembershipBusyId(collection.id);
    setError(null);
    try {
      const res = inCollection
        ? await api.DELETE("/spaces/{spaceId}/collections/{collectionId}/books/{bookId}", {
            params: { path: { spaceId, collectionId: collection.id, bookId: book.id } },
            cache: "no-store",
          })
        : await api.PUT("/spaces/{spaceId}/collections/{collectionId}/books/{bookId}", {
            params: { path: { spaceId, collectionId: collection.id, bookId: book.id } },
            cache: "no-store",
          });
      if (res.response.status !== 204 && res.response.status !== 200) {
        throw new ApiError(res.response, {
          code: "unexpected_response",
          message: "Unable to update collection membership.",
        });
      }
      const nextIds = inCollection
        ? collection.book_ids.filter((id) => id !== book.id)
        : [...collection.book_ids, book.id];
      const nextCollections = collections.map((c) =>
        c.id === collection.id ? { ...c, book_ids: nextIds, book_count: nextIds.length } : c,
      );
      onCollectionsChange?.(nextCollections);
    } catch (cause: unknown) {
      setError(cause instanceof ApiError ? cause.message : "Unable to update collection.");
    } finally {
      setMembershipBusyId(null);
    }
  }

  return (
    <section className="mt-5 border-t border-line/80 pt-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="inline-flex items-center gap-1.5 text-[11px] font-semibold tracking-[0.14em] text-muted uppercase">
          <Tag size={12} aria-hidden="true" />
          <span>Tags, series &amp; collections</span>
        </h4>
        {canEditBooks && !editing ? (
          <button
            type="button"
            onClick={() => setEditing(true)}
            className="text-xs font-medium text-accent hover:underline"
          >
            Edit
          </button>
        ) : null}
      </div>

      {error ? <ErrorBanner message={error} onDismiss={() => setError(null)} className="mt-2" /> : null}

      {!editing ? (
        <div className="mt-2.5 space-y-2">
          {book.series_name ? (
            <p className="text-xs text-ink">
              <span className="text-muted">Series: </span>
              <span className="font-medium">
                {book.series_name}
                {book.series_number !== null && book.series_number !== undefined
                  ? ` #${book.series_number}`
                  : ""}
              </span>
            </p>
          ) : null}

          {tags.length > 0 ? (
            <div className="flex flex-wrap gap-1.5">
              {tags.map((tag) => (
                <span
                  key={tag}
                  className="inline-flex items-center rounded-full border border-line bg-canvas px-2.5 py-0.5 text-[11px] font-medium text-ink/85"
                >
                  {tag}
                </span>
              ))}
            </div>
          ) : canEditBooks ? (
            <p className="text-xs text-muted">No tags or series set yet.</p>
          ) : null}

          {collections.length > 0 ? (
            <div className="flex flex-wrap gap-1.5 pt-1">
              {collections.map((collection) => {
                const active = collection.book_ids.includes(book.id);
                if (!canEditBooks && !active) return null;
                return canEditBooks ? (
                  <button
                    key={collection.id}
                    type="button"
                    disabled={membershipBusyId === collection.id}
                    aria-pressed={active}
                    onClick={() => void toggleCollection(collection)}
                    className={
                      active
                        ? "inline-flex items-center gap-1 rounded-full border border-accent/40 bg-accent/10 px-2.5 py-0.5 text-[11px] font-medium text-accent"
                        : "inline-flex items-center gap-1 rounded-full border border-dashed border-line px-2.5 py-0.5 text-[11px] font-medium text-muted hover:text-ink"
                    }
                  >
                    {active ? <Check size={14} aria-hidden="true" /> : <Plus size={14} aria-hidden="true" />}
                    <span>{collection.name}</span>
                  </button>
                ) : (
                  <span
                    key={collection.id}
                    className="inline-flex items-center rounded-full border border-accent/30 bg-accent/10 px-2.5 py-0.5 text-[11px] font-medium text-accent"
                  >
                    {collection.name}
                  </span>
                );
              })}
            </div>
          ) : null}
        </div>
      ) : (
        <form onSubmit={(event) => void handleSave(event)} className="mt-3 space-y-3 rounded-xl border border-line/85 bg-surface/70 p-3">
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_6rem]">
            <input
              type="text"
              aria-label="Series name"
              placeholder="Series name (optional)"
              maxLength={200}
              value={seriesName}
              onChange={(event) => setSeriesName(event.target.value)}
              className="h-8 rounded-lg border border-line bg-canvas px-2.5 text-xs text-ink focus:border-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
            />
            <input
              type="number"
              aria-label="Series number"
              placeholder="Vol #"
              min="0.01"
              max="9999.99"
              step="any"
              value={seriesNumber}
              onChange={(event) => setSeriesNumber(event.target.value)}
              className="h-8 rounded-lg border border-line bg-canvas px-2.5 text-xs text-ink focus:border-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
            />
          </div>

          <div className="space-y-2">
            <div className="flex gap-1.5">
              <input
                type="text"
                aria-label="Add tag"
                placeholder="Add tag (e.g. Sci-Fi, Classic)"
                value={tagDraft}
                onChange={(event) => setTagDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" || event.key === ",") {
                    event.preventDefault();
                    addTagFromDraft();
                  }
                }}
                className="h-8 min-w-0 flex-1 rounded-lg border border-line bg-canvas px-2.5 text-xs text-ink focus:border-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
              />
              <Button type="button" size="sm" variant="secondary" onClick={addTagFromDraft} className="h-8 px-2.5 text-xs">
                <Plus size={12} aria-hidden="true" /> Add
              </Button>
            </div>
            {tags.length > 0 ? (
              <div className="flex flex-wrap gap-1.5">
                {tags.map((tag) => (
                  <span
                    key={tag}
                    className="inline-flex items-center gap-1 rounded-full border border-line bg-canvas px-2 py-0.5 text-[11px] font-medium text-ink"
                  >
                    <span>{tag}</span>
                    <button
                      type="button"
                      aria-label={`Remove tag ${tag}`}
                      onClick={() => setTags((prev) => prev.filter((item) => item !== tag))}
                      className="text-muted hover:text-ink"
                    >
                      <X size={10} aria-hidden="true" />
                    </button>
                  </span>
                ))}
              </div>
            ) : null}
          </div>

          <div className="flex justify-end gap-2">
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={saving}
              onClick={() => {
                setTags(book.tags ?? []);
                setSeriesName(book.series_name ?? "");
                setSeriesNumber(
                  book.series_number !== null && book.series_number !== undefined
                    ? String(book.series_number)
                    : "",
                );
                setEditing(false);
                setError(null);
              }}
              className="min-h-8 px-2.5 text-xs"
            >
              Cancel
            </Button>
            <Button type="submit" size="sm" variant="primary" disabled={saving} className="min-h-8 px-3 text-xs">
              {saving ? "Saving..." : "Save"}
            </Button>
          </div>
        </form>
      )}
    </section>
  );
}
