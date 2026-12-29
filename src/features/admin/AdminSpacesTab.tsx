import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Archive, ArchiveRestore, Search, Trash2, UserPlus } from "lucide-react";
import { ApiError, api } from "@/api/client";
import type { components } from "@/api/generated/schema";
import {
  Button,
  Dialog,
  EmptyState,
  ErrorBanner,
  LoadingState,
  SegmentedControl,
  useToast,
} from "@/ui";
import { Input, Textarea } from "@/ui/Fields";
import { formatBytes, formatDateTime, formatRelative, summarizeFlags } from "./format";

type SpaceSummary = components["schemas"]["AdminSpaceSummary"];
type SpaceDetail = components["schemas"]["AdminSpaceDetailResponse"];
type SpaceStatusFilter = "all" | "active" | "archived";

const statusOptions = [
  { value: "all", label: "All" },
  { value: "active", label: "Active" },
  { value: "archived", label: "Archived" },
] as const;

export function AdminSpacesTab() {
  const { showToast } = useToast();
  const [query, setQuery] = useState("");
  const [appliedQuery, setAppliedQuery] = useState("");
  const [status, setStatus] = useState<SpaceStatusFilter>("all");
  const [spaces, setSpaces] = useState<SpaceSummary[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string>();

  const [selectedSpaceId, setSelectedSpaceId] = useState<string | null>(null);
  const [detail, setDetail] = useState<SpaceDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string>();
  const [saving, setSaving] = useState(false);

  const [renameValue, setRenameValue] = useState("");
  const [newMemberId, setNewMemberId] = useState("");
  const [transferUserId, setTransferUserId] = useState("");
  const [reason, setReason] = useState("");
  const [deleteConfirm, setDeleteConfirm] = useState("");

  const loadSpaces = useCallback(
    async (opts: { cursor?: string | null; append?: boolean; signal?: AbortSignal } = {}) => {
      if (opts.append) setLoadingMore(true);
      else setLoading(true);
      setError(undefined);
      try {
        const { data } = await api.GET("/admin/spaces", {
          params: {
            query: {
              q: appliedQuery || undefined,
              status,
              limit: 25,
              cursor: opts.cursor ?? undefined,
            },
          },
          signal: opts.signal,
        });
        if (opts.signal?.aborted) return;
        if (!data) throw new Error("Spaces response was empty.");
        setSpaces((prev) => (opts.append ? [...prev, ...data.items] : data.items));
        setNextCursor(data.next_cursor);
      } catch (cause) {
        if (opts.signal?.aborted) return;
        setError(cause instanceof ApiError ? cause.message : "Could not load spaces.");
      } finally {
        if (!opts.signal?.aborted) {
          setLoading(false);
          setLoadingMore(false);
        }
      }
    },
    [appliedQuery, status],
  );

  useEffect(() => {
    const controller = new AbortController();
    void loadSpaces({ signal: controller.signal });
    return () => controller.abort();
  }, [loadSpaces]);

  const openDetail = useCallback(async (spaceId: string) => {
    setSelectedSpaceId(spaceId);
    setDetail(null);
    setDetailError(undefined);
    setDetailLoading(true);
    setDeleteConfirm("");
    setNewMemberId("");
    setTransferUserId("");
    setReason("");
    try {
      const { data } = await api.GET("/admin/spaces/{spaceId}", {
        params: { path: { spaceId } },
      });
      if (!data) throw new Error("Space detail response was empty.");
      setDetail(data);
      setRenameValue(data.space.name);
    } catch (cause) {
      setDetailError(cause instanceof ApiError ? cause.message : "Could not load space details.");
    } finally {
      setDetailLoading(false);
    }
  }, []);

  async function patchSpace(
    spaceId: string,
    body: components["schemas"]["AdminUpdateSpaceRequest"],
    toastMessage: string,
  ) {
    setSaving(true);
    setDetailError(undefined);
    try {
      const { data } = await api.PATCH("/admin/spaces/{spaceId}", {
        params: { path: { spaceId } },
        body: { ...body, reason: reason.trim() || undefined },
      });
      if (!data) throw new Error("Space update response was empty.");
      setDetail(data);
      setRenameValue(data.space.name);
      setSpaces((prev) => prev.map((s) => (s.id === data.space.id ? data.space : s)));
      showToast(toastMessage);
    } catch (cause) {
      setDetailError(cause instanceof ApiError ? cause.message : "Could not update space.");
    } finally {
      setSaving(false);
    }
  }

  async function handleDeleteSpace(spaceId: string) {
    if (deleteConfirm.trim() !== spaceId) {
      setDetailError(`Type the exact space ID (${spaceId}) to confirm permanent deletion.`);
      return;
    }
    setSaving(true);
    setDetailError(undefined);
    try {
      await api.DELETE("/admin/spaces/{spaceId}", {
        params: {
          path: { spaceId },
          query: { confirm: deleteConfirm.trim(), reason: reason.trim() || undefined },
        },
      });
      setSpaces((prev) => prev.filter((s) => s.id !== spaceId));
      setSelectedSpaceId(null);
      setDetail(null);
      showToast("Space permanently deleted");
    } catch (cause) {
      setDetailError(cause instanceof ApiError ? cause.message : "Could not delete space.");
    } finally {
      setSaving(false);
    }
  }

  function submitSearch(event: FormEvent) {
    event.preventDefault();
    setAppliedQuery(query.trim());
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h2 className="font-serif text-2xl tracking-tight text-ink">Spaces console</h2>
          <p className="text-sm text-muted">
            Inspect every reading space, assign full collaborators or owners, archive/restore, or permanently remove.
          </p>
        </div>
        <SegmentedControl
          ariaLabel="Filter spaces"
          value={status}
          onChange={setStatus}
          options={statusOptions}
        />
      </div>

      <form onSubmit={submitSearch} className="flex flex-wrap items-center gap-2">
        <div className="relative flex-1 min-w-[220px] max-w-md">
          <Search size={15} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-muted" aria-hidden="true" />
          <Input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search space name, owner, or UUID"
            aria-label="Search spaces"
            className="w-full pl-9"
          />
        </div>
        <Button type="submit" variant="primary" size="sm">Search</Button>
        {appliedQuery ? (
          <Button type="button" variant="ghost" size="sm" onClick={() => { setQuery(""); setAppliedQuery(""); }}>
            Clear
          </Button>
        ) : null}
      </form>

      {error ? <ErrorBanner message={error} onRetry={() => void loadSpaces()} /> : null}

      {loading ? (
        <LoadingState label="Loading spaces..." />
      ) : spaces.length === 0 ? (
        <EmptyState title="No matching spaces" description="Try another search query or status filter." />
      ) : (
        <div className="overflow-hidden rounded-xl border border-line bg-surface shadow-[var(--shelf-shadow-sm)]">
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-sm">
              <thead>
                <tr className="border-b border-line bg-canvas/60 text-xs font-semibold tracking-wide text-muted uppercase">
                  <th className="px-4 py-3">Space</th>
                  <th className="px-4 py-3">Owner</th>
                  <th className="px-4 py-3">Members</th>
                  <th className="px-4 py-3">Books</th>
                  <th className="px-4 py-3">Storage</th>
                  <th className="px-4 py-3">Last active</th>
                  <th className="px-4 py-3 text-right">Manage</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line/70">
                {spaces.map((space) => (
                  <tr key={space.id} className="transition-colors hover:bg-canvas/40">
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-2">
                        <span className="font-medium text-ink" dir="auto">{space.name}</span>
                        {space.archived_at ? (
                          <span className="rounded-full border border-[var(--shelf-warning-border)] bg-[var(--shelf-warning-soft)] px-2 py-0.5 text-[10px] font-medium text-[var(--shelf-warning-text)]">
                            Archived
                          </span>
                        ) : null}
                        {space.drive_connected ? (
                          <span className="rounded-full border border-line bg-canvas px-2 py-0.5 text-[10px] font-medium text-accent">
                            Drive
                          </span>
                        ) : null}
                      </div>
                      <p className="font-mono text-[11px] text-muted">{space.id}</p>
                    </td>
                    <td className="px-4 py-3 text-xs">
                      <p className="font-medium text-ink">{space.owner_name}</p>
                      <p className="text-muted">{space.owner_email ?? space.owner_id}</p>
                    </td>
                    <td className="px-4 py-3 tabular-nums text-ink">
                      {space.member_count}
                      {space.online_users > 0 ? (
                        <span className="ml-1.5 text-xs text-accent">({space.online_users} live)</span>
                      ) : null}
                    </td>
                    <td className="px-4 py-3 tabular-nums text-ink">{space.book_count}</td>
                    <td className="px-4 py-3 text-xs tabular-nums text-muted">
                      {formatBytes(space.drive_pdf_bytes + space.s3_pdf_bytes)}
                      <span className="block">{space.live_pdfs} PDFs</span>
                    </td>
                    <td className="px-4 py-3 text-xs text-muted tabular-nums">{formatRelative(space.last_active_at)}</td>
                    <td className="px-4 py-3 text-right">
                      <Button size="sm" variant="secondary" onClick={() => void openDetail(space.id)}>
                        Manage
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {nextCursor ? (
            <div className="border-t border-line bg-canvas/40 p-3 text-center">
              <Button
                variant="secondary"
                size="sm"
                disabled={loadingMore}
                onClick={() => void loadSpaces({ cursor: nextCursor, append: true })}
              >
                {loadingMore ? "Loading…" : "Load more spaces"}
              </Button>
            </div>
          ) : null}
        </div>
      )}

      <Dialog
        open={Boolean(selectedSpaceId)}
        onClose={() => setSelectedSpaceId(null)}
        title={detail ? detail.space.name : "Space console"}
        description={detail ? `Space ID: ${detail.space.id} · Created ${formatDateTime(detail.space.created_at)}` : "Loading space..."}
        size="xl"
      >
        {detailError ? <ErrorBanner message={detailError} className="mb-4" /> : null}
        {detailLoading ? (
          <LoadingState compact label="Loading space details..." />
        ) : detail ? (
          <div className="space-y-6">
            <label className="block space-y-1 text-xs text-muted">
              <span>Audit reason (recorded with changes)</span>
              <Textarea
                rows={2}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder="Optional note for the immutable audit log"
                className="w-full"
              />
            </label>

            <section className="grid gap-4 rounded-xl border border-line bg-canvas/40 p-4 sm:grid-cols-[1fr_auto]">
              <form
                className="flex flex-wrap items-center gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!renameValue.trim()) return;
                  void patchSpace(detail.space.id, { name: renameValue.trim() }, "Space renamed");
                }}
              >
                <Input
                  value={renameValue}
                  onChange={(e) => setRenameValue(e.target.value)}
                  aria-label="Space name"
                  className="flex-1 min-w-[200px]"
                  maxLength={120}
                />
                <Button type="submit" size="sm" variant="primary" disabled={saving}>Rename</Button>
              </form>
              <Button
                size="sm"
                variant="secondary"
                disabled={saving}
                onClick={() =>
                  void patchSpace(
                    detail.space.id,
                    { archived: !detail.space.archived_at },
                    detail.space.archived_at ? "Space restored" : "Space archived",
                  )
                }
              >
                {detail.space.archived_at ? (
                  <>
                    <ArchiveRestore size={14} aria-hidden="true" /> Restore
                  </>
                ) : (
                  <>
                    <Archive size={14} aria-hidden="true" /> Archive
                  </>
                )}
              </Button>
            </section>

            <section className="space-y-3">
              <h3 className="text-sm font-semibold text-ink">
                Members ({detail.members.filter((m) => !m.left_at).length} active)
              </h3>
              <form
                className="flex flex-wrap items-center gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  const uid = newMemberId.trim();
                  if (!uid) return;
                  void patchSpace(
                    detail.space.id,
                    {
                      member_updates: [
                        {
                          user_id: uid,
                          action: "upsert",
                          flags: {
                            can_add_books: true,
                            can_edit_books: true,
                            can_delete_books: true,
                            can_invite: true,
                            can_track_progress: true,
                          },
                        },
                      ],
                    },
                    "Collaborator added with full permissions",
                  ).then(() => setNewMemberId(""));
                }}
              >
                <Input
                  value={newMemberId}
                  onChange={(e) => setNewMemberId(e.target.value)}
                  placeholder="Add collaborator by verified user ID (full permissions)"
                  aria-label="User ID to add"
                  className="flex-1 min-w-[220px]"
                />
                <Button type="submit" size="sm" variant="secondary" disabled={saving}>
                  <UserPlus size={14} aria-hidden="true" /> Add full collaborator
                </Button>
              </form>

              <div className="divide-y divide-line rounded-xl border border-line bg-canvas/35 text-xs">
                {detail.members.map((m) => (
                  <div key={m.user_id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5">
                    <div className="min-w-0">
                      <p className="font-medium text-ink">
                        {m.display_name}
                        {m.is_owner ? (
                          <span className="ml-2 rounded-full border border-[var(--shelf-gold-border)] bg-[var(--shelf-gold-soft)] px-1.5 py-0.5 text-[10px] text-gold-text">
                            Owner
                          </span>
                        ) : null}
                        {m.left_at ? <span className="ml-2 text-muted">(Left)</span> : null}
                      </p>
                      <p className="truncate text-muted">{m.email ?? m.user_id}</p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-muted">{summarizeFlags(m.is_owner, m.flags)}</span>
                      {!m.is_owner && !m.left_at ? (
                        <>
                          <Button
                            size="sm"
                            variant="ghost"
                            disabled={saving}
                            onClick={() =>
                              void patchSpace(
                                detail.space.id,
                                {
                                  member_updates: [
                                    {
                                      user_id: m.user_id,
                                      action: "upsert",
                                      flags: {
                                        can_add_books: true,
                                        can_edit_books: true,
                                        can_delete_books: true,
                                        can_invite: true,
                                        can_track_progress: true,
                                      },
                                    },
                                  ],
                                },
                                `Granted full access to ${m.display_name}`,
                              )
                            }
                          >
                            Full access
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            disabled={saving}
                            onClick={() =>
                              void patchSpace(
                                detail.space.id,
                                { member_updates: [{ user_id: m.user_id, action: "remove" }] },
                                `Removed ${m.display_name}`,
                              )
                            }
                          >
                            Remove
                          </Button>
                        </>
                      ) : null}
                    </div>
                  </div>
                ))}
              </div>

              <form
                className="flex flex-wrap items-center gap-2 pt-1"
                onSubmit={(e) => {
                  e.preventDefault();
                  const target = transferUserId.trim();
                  if (!target) return;
                  void patchSpace(
                    detail.space.id,
                    { transfer_owner_to: target },
                    "Primary ownership transferred",
                  ).then(() => setTransferUserId(""));
                }}
              >
                <Input
                  value={transferUserId}
                  onChange={(e) => setTransferUserId(e.target.value)}
                  placeholder="Transfer primary owner to user ID (previous owner stays full collaborator)"
                  aria-label="New owner user ID"
                  className="flex-1 min-w-[240px]"
                  disabled={detail.space.drive_connected}
                />
                <Button type="submit" size="sm" variant="secondary" disabled={saving || detail.space.drive_connected}>
                  Transfer owner
                </Button>
              </form>
              {detail.space.drive_connected ? (
                <p className="text-[11px] text-muted">
                  Drive-backed spaces preserve custodian ownership until transferred via Drive consent.
                </p>
              ) : null}
            </section>

            <section className="space-y-2">
              <h3 className="text-sm font-semibold text-ink">Books in space ({detail.books.length})</h3>
              {detail.books.length === 0 ? (
                <p className="text-xs text-muted">No books in this space.</p>
              ) : (
                <ul className="max-h-52 divide-y divide-line overflow-y-auto rounded-lg border border-line bg-canvas/35 text-xs">
                  {detail.books.map((book) => (
                    <li key={book.id} className="flex items-center justify-between gap-2 px-3 py-2">
                      <div className="min-w-0">
                        <p className="truncate font-medium text-ink" dir="auto">
                          {book.title}
                          {book.deleted_at ? <span className="ml-2 text-danger-text">(Trashed)</span> : null}
                        </p>
                        <p className="truncate text-muted">{book.author}</p>
                      </div>
                      <span className="shrink-0 text-muted tabular-nums">
                        {book.edition_count} ed · {book.chapter_count} ch · {formatBytes(book.pdf_bytes)}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            <section className="space-y-3 rounded-xl border border-danger-border bg-danger-soft/50 p-4">
              <div className="flex items-center gap-2 text-danger-text">
                <Trash2 size={16} aria-hidden="true" />
                <h3 className="text-sm font-semibold">Danger zone: permanently delete space</h3>
              </div>
              <p className="text-xs text-muted">
                Queues cover and PDF storage objects for cleanup and removes all books, chapters, and memberships.
                Type <code className="rounded bg-canvas px-1.5 py-0.5 text-ink">{detail.space.id}</code> to confirm.
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <Input
                  value={deleteConfirm}
                  onChange={(e) => setDeleteConfirm(e.target.value)}
                  placeholder={detail.space.id}
                  aria-label="Confirm space ID"
                  className="flex-1 min-w-[240px] font-mono text-xs"
                />
                <Button
                  size="sm"
                  variant="danger"
                  disabled={saving || deleteConfirm.trim() !== detail.space.id}
                  onClick={() => void handleDeleteSpace(detail.space.id)}
                >
                  Delete permanently
                </Button>
              </div>
            </section>
          </div>
        ) : null}
      </Dialog>
    </div>
  );
}
