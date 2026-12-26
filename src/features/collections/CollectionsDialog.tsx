import { Input } from "@/ui/Fields";
import { ConfirmDelete } from "@/ui/ConfirmDelete";
import { useState, type FormEvent } from "react";
import { FolderPlus, Pencil, Trash2 } from "lucide-react";
import { ApiError, api } from "@/api/client";
import type { Collection } from "./useCollections";
import { Button, EmptyState, ErrorBanner } from "@/ui";

export interface CollectionsDialogContentProps {
  spaceId: string;
  collections: Collection[];
  canEditBooks: boolean;
  activeCollectionId: string;
  onSelectCollection: (collectionId: string) => void;
  onCollectionsChange: (next: Collection[]) => void;
  onClose?: () => void;
}

export function CollectionsDialogContent({
  spaceId,
  collections,
  canEditBooks,
  activeCollectionId,
  onSelectCollection,
  onCollectionsChange,
  onClose,
}: CollectionsDialogContentProps) {
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingName, setEditingName] = useState("");
  const [editingDesc, setEditingDesc] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleCreate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmed = name.trim();
    if (!trimmed || busy) return;
    setBusy(true);
    setError(null);
    try {
      const { data, response } = await api.POST("/spaces/{spaceId}/collections", {
        params: { path: { spaceId } },
        body: {
          name: trimmed,
          description: description.trim() || null,
        },
        cache: "no-store",
      });
      if (response.status !== 201 || !data) {
        throw new ApiError(response, {
          code: "unexpected_response",
          message: "Unable to create collection.",
        });
      }
      onCollectionsChange([...collections, data]);
      setName("");
      setDescription("");
    } catch (cause: unknown) {
      setError(cause instanceof ApiError ? cause.message : "Unable to create collection.");
    } finally {
      setBusy(false);
    }
  }

  async function handleRename(collection: Collection) {
    const trimmed = editingName.trim();
    if (!trimmed || busy) return;
    setBusy(true);
    setError(null);
    try {
      const { data, response } = await api.PATCH(
        "/spaces/{spaceId}/collections/{collectionId}",
        {
          params: { path: { spaceId, collectionId: collection.id } },
          body: {
            name: trimmed,
            description: editingDesc.trim() || null,
          },
          cache: "no-store",
        },
      );
      if (response.status !== 200 || !data) {
        throw new ApiError(response, {
          code: "unexpected_response",
          message: "Unable to update collection.",
        });
      }
      onCollectionsChange(collections.map((c) => (c.id === data.id ? data : c)));
      setEditingId(null);
    } catch (cause: unknown) {
      setError(cause instanceof ApiError ? cause.message : "Unable to update collection.");
    } finally {
      setBusy(false);
    }
  }

  async function handleDelete(collection: Collection) {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const { response } = await api.DELETE(
        "/spaces/{spaceId}/collections/{collectionId}",
        {
          params: { path: { spaceId, collectionId: collection.id } },
          cache: "no-store",
        },
      );
      if (response.status !== 204 && response.status !== 200) {
        throw new ApiError(response, {
          code: "unexpected_response",
          message: "Unable to delete collection.",
        });
      }
      onCollectionsChange(collections.filter((c) => c.id !== collection.id));
      if (activeCollectionId === collection.id) {
        onSelectCollection("all");
      }
    } catch (cause: unknown) {
      setError(cause instanceof ApiError ? cause.message : "Unable to delete collection.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-5">
      {error ? <ErrorBanner message={error} onDismiss={() => setError(null)} /> : null}

      {canEditBooks ? (
        <form onSubmit={(event) => void handleCreate(event)} className="space-y-2.5 rounded-xl border border-line/85 bg-canvas/60 p-3.5">
          <div className="flex flex-wrap items-center gap-2">
            <Input
              type="text"
              aria-label="Collection name"
              placeholder='New collection (e.g. "2026 Book Club")'
              maxLength={120}
              value={name}
              disabled={busy}
              onChange={(event) => setName(event.target.value)}
              className="h-9 min-w-0 flex-1 rounded-lg border border-line bg-surface px-3 text-sm text-ink placeholder:text-muted/70 focus:border-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
            />
            <Button
              type="submit"
              size="sm"
              variant="primary"
              disabled={busy || !name.trim()}
              className="h-9 shrink-0 gap-1.5"
            >
              <FolderPlus size={14} aria-hidden="true" />
              <span>Create</span>
            </Button>
          </div>
          <Input
            type="text"
            aria-label="Collection description"
            placeholder="Optional description..."
            maxLength={1000}
            value={description}
            disabled={busy}
            onChange={(event) => setDescription(event.target.value)}
            className="h-8 w-full rounded-lg border border-line bg-surface px-3 text-sm text-ink placeholder:text-muted/70 focus:border-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
          />
        </form>
      ) : null}

      {collections.length === 0 ? (
        <EmptyState
          title="No collections yet"
          description={
            canEditBooks
              ? "Create a named collection above to group books by club cycle, genre, or theme."
              : "Editors can organize books into named collections."
          }
        />
      ) : (
        <ul aria-label="Space collections" className="divide-y divide-line/70">
          {collections.map((collection) => {
            const isEditing = editingId === collection.id;
            const isSelected = activeCollectionId === collection.id;
            return (
              <li key={collection.id} className="py-3 first:pt-0 last:pb-0">
                {isEditing ? (
                  <div className="space-y-2">
                    <Input
                      type="text"
                      aria-label="Edit collection name"
                      maxLength={120}
                      value={editingName}
                      onChange={(event) => setEditingName(event.target.value)}
                      className="h-9 w-full rounded-lg border border-line bg-canvas px-3 text-sm text-ink focus:border-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                    />
                    <Input
                      type="text"
                      aria-label="Edit collection description"
                      maxLength={1000}
                      value={editingDesc}
                      onChange={(event) => setEditingDesc(event.target.value)}
                      className="h-8 w-full rounded-lg border border-line bg-canvas px-3 text-sm text-ink focus:border-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                    />
                    <div className="flex justify-end gap-2">
                      <Button size="sm" variant="ghost" onClick={() => setEditingId(null)}>
                        Cancel
                      </Button>
                      <Button
                        size="sm"
                        variant="primary"
                        disabled={busy || !editingName.trim()}
                        onClick={() => void handleRename(collection)}
                      >
                        Save
                      </Button>
                    </div>
                  </div>
                ) : (
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      <button
                        type="button"
                        onClick={() => {
                          onSelectCollection(isSelected ? "all" : collection.id);
                          onClose?.();
                        }}
                        className="text-left text-sm font-medium text-ink hover:text-accent hover:underline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent"
                      >
                        {collection.name}
                      </button>
                      <span className="ml-2 text-xs text-muted tabular-nums">
                        {collection.book_count} {collection.book_count === 1 ? "book" : "books"}
                      </span>
                      {collection.description ? (
                        <p className="mt-0.5 text-xs text-muted">{collection.description}</p>
                      ) : null}
                    </div>
                    {canEditBooks ? (
                      <div className="flex shrink-0 items-center gap-1">
                        <Button
                          size="sm"
                          variant="ghost"
                          aria-label={`Rename ${collection.name}`}
                          onClick={() => {
                            setEditingId(collection.id);
                            setEditingName(collection.name);
                            setEditingDesc(collection.description ?? "");
                          }}
                          className="min-h-8 px-2 text-muted hover:text-ink"
                        >
                          <Pencil size={14} aria-hidden="true" />
                        </Button>
                        <ConfirmDelete
                          aria-label={`Delete ${collection.name}`}
                          disabled={busy}
                          question="Delete this collection and remove all its assignments?"
                          onConfirm={() => void handleDelete(collection)}
                          className="min-h-8 px-2 text-muted hover:bg-danger-soft hover:text-danger-text"
                        >
                          <Trash2 size={14} aria-hidden="true" />
                        </ConfirmDelete>
                      </div>
                    ) : null}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
