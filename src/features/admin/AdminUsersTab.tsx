import { useCallback, useEffect, useState, type FormEvent } from "react";
import {
  KeyRound,
  Search,
  ShieldCheck,
  ShieldOff,
  UserCheck,
  UserX,
} from "lucide-react";
import { ApiError, api } from "@/api/client";
import type { components } from "@/api/generated/schema";
import {
  Avatar,
  Button,
  Dialog,
  EmptyState,
  ErrorBanner,
  LoadingState,
  SegmentedControl,
  cx,
  useToast,
} from "@/ui";
import { Input, Textarea } from "@/ui/Fields";
import {
  formatAuditAction,
  formatBytes,
  formatDateTime,
  formatRelative,
  summarizeFlags,
} from "./format";

type UserSummary = components["schemas"]["AdminUserSummary"];
type UserDetail = components["schemas"]["AdminUserDetailResponse"];
type UserStatusFilter = "all" | "active" | "suspended" | "platform_admin";

const statusOptions = [
  { value: "all", label: "All" },
  { value: "active", label: "Active" },
  { value: "suspended", label: "Suspended" },
  { value: "platform_admin", label: "Super-admins" },
] as const;

export function AdminUsersTab({ currentUserId }: { currentUserId: string }) {
  const { showToast } = useToast();
  const [query, setQuery] = useState("");
  const [appliedQuery, setAppliedQuery] = useState("");
  const [status, setStatus] = useState<UserStatusFilter>("all");
  const [users, setUsers] = useState<UserSummary[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string>();

  const [selectedUserId, setSelectedUserId] = useState<string | null>(null);
  const [detail, setDetail] = useState<UserDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string>();
  const [actionBusy, setActionBusy] = useState(false);
  const [reason, setReason] = useState("");
  const [adminNote, setAdminNote] = useState("");

  const loadUsers = useCallback(
    async (opts: { cursor?: string | null; append?: boolean; signal?: AbortSignal } = {}) => {
      if (opts.append) setLoadingMore(true);
      else setLoading(true);
      setError(undefined);
      try {
        const { data } = await api.GET("/admin/users", {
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
        if (!data) throw new Error("Empty user directory response.");
        setUsers((prev) => (opts.append ? [...prev, ...data.items] : data.items));
        setNextCursor(data.next_cursor);
      } catch (cause) {
        if (opts.signal?.aborted) return;
        setError(cause instanceof ApiError ? cause.message : "Could not load users.");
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
    void loadUsers({ signal: controller.signal });
    return () => controller.abort();
  }, [loadUsers]);

  const openInspector = useCallback(async (userId: string) => {
    setSelectedUserId(userId);
    setDetail(null);
    setDetailError(undefined);
    setDetailLoading(true);
    setReason("");
    setAdminNote("");
    try {
      const { data } = await api.GET("/admin/users/{userId}", {
        params: { path: { userId } },
      });
      if (!data) throw new Error("User details response was empty.");
      setDetail(data);
    } catch (cause) {
      setDetailError(cause instanceof ApiError ? cause.message : "Could not load user inspector.");
    } finally {
      setDetailLoading(false);
    }
  }, []);

  function patchUserRow(updated: UserSummary) {
    setUsers((prev) => prev.map((u) => (u.id === updated.id ? updated : u)));
    setDetail((prev) => (prev && prev.user.id === updated.id ? { ...prev, user: updated } : prev));
  }

  async function handleRevokeSessions(userId: string) {
    setActionBusy(true);
    setDetailError(undefined);
    try {
      const { data } = await api.POST("/admin/users/{userId}/revoke-sessions", {
        params: { path: { userId } },
        body: { reason: reason.trim() || undefined },
      });
      if (!data) throw new Error("Empty revoke response.");
      setDetail((prev) =>
        prev
          ? {
              ...prev,
              user: { ...prev.user, token_revoked_after: data.token_revoked_after, online_now: false },
              active_sessions: [],
            }
          : prev,
      );
      setUsers((prev) =>
        prev.map((u) =>
          u.id === userId ? { ...u, token_revoked_after: data.token_revoked_after, online_now: false } : u,
        ),
      );
      setReason("");
      showToast(`Sessions revoked (${data.leases_cleared} live lease${data.leases_cleared === 1 ? "" : "s"} cleared)`);
    } catch (cause) {
      setDetailError(cause instanceof ApiError ? cause.message : "Failed to revoke sessions.");
    } finally {
      setActionBusy(false);
    }
  }

  async function handleSuspend(userId: string) {
    const trimmed = reason.trim();
    if (!trimmed) {
      setDetailError("Enter a reason before suspending an account.");
      return;
    }
    setActionBusy(true);
    setDetailError(undefined);
    try {
      const { data } = await api.POST("/admin/users/{userId}/suspend", {
        params: { path: { userId } },
        body: { reason: trimmed },
      });
      if (!data) throw new Error("Empty suspend response.");
      patchUserRow(data);
      setDetail((prev) => (prev ? { ...prev, active_sessions: [] } : prev));
      setReason("");
      showToast(`Suspended ${data.display_name}`);
    } catch (cause) {
      setDetailError(cause instanceof ApiError ? cause.message : "Failed to suspend user.");
    } finally {
      setActionBusy(false);
    }
  }

  async function handleUnsuspend(userId: string) {
    setActionBusy(true);
    setDetailError(undefined);
    try {
      const { data } = await api.POST("/admin/users/{userId}/unsuspend", {
        params: { path: { userId } },
        body: { reason: reason.trim() || undefined },
      });
      if (!data) throw new Error("Empty unsuspend response.");
      patchUserRow(data);
      setReason("");
      showToast(`Restored ${data.display_name}`);
    } catch (cause) {
      setDetailError(cause instanceof ApiError ? cause.message : "Failed to restore user.");
    } finally {
      setActionBusy(false);
    }
  }

  async function handleToggleAdmin(userId: string, enabled: boolean) {
    setActionBusy(true);
    setDetailError(undefined);
    try {
      const { data } = await api.PUT("/admin/users/{userId}/platform-admin", {
        params: { path: { userId } },
        body: {
          enabled,
          note: adminNote.trim() || undefined,
          reason: reason.trim() || undefined,
        },
      });
      if (!data) throw new Error("Empty response.");
      patchUserRow(data);
      setReason("");
      setAdminNote("");
      showToast(enabled ? `Granted super-admin to ${data.display_name}` : `Revoked super-admin from ${data.display_name}`);
    } catch (cause) {
      setDetailError(cause instanceof ApiError ? cause.message : "Could not update super-admin role.");
    } finally {
      setActionBusy(false);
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
          <h2 className="font-serif text-2xl tracking-tight text-ink">User directory</h2>
          <p className="text-sm text-muted">
            Search verified accounts, inspect activity, revoke sessions, and manage super-admin access.
          </p>
        </div>
        <SegmentedControl
          ariaLabel="Filter users by status"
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
            placeholder="Search name, email, handle, or user ID"
            aria-label="Search users"
            className="w-full pl-9"
          />
        </div>
        <Button type="submit" variant="primary" size="sm">Search</Button>
        {appliedQuery ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => {
              setQuery("");
              setAppliedQuery("");
            }}
          >
            Clear
          </Button>
        ) : null}
      </form>

      {error ? <ErrorBanner message={error} onRetry={() => void loadUsers()} /> : null}

      {loading ? (
        <LoadingState label="Loading user directory..." />
      ) : users.length === 0 ? (
        <EmptyState title="No matching users" description="Adjust your search term or status filter." />
      ) : (
        <div className="overflow-hidden rounded-xl border border-line bg-surface shadow-[var(--shelf-shadow-sm)]">
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-sm">
              <thead>
                <tr className="border-b border-line bg-canvas/60 text-xs font-semibold tracking-wide text-muted uppercase">
                  <th className="px-4 py-3">User</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3">Spaces</th>
                  <th className="px-4 py-3">Books</th>
                  <th className="px-4 py-3">Storage</th>
                  <th className="px-4 py-3">Last seen</th>
                  <th className="px-4 py-3">Joined</th>
                  <th className="px-4 py-3 text-right">Inspect</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line/70">
                {users.map((user) => (
                  <tr key={user.id} className="transition-colors hover:bg-canvas/40">
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-3">
                        <Avatar name={user.display_name} avatarUrl={user.avatar_url} size="sm" />
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="truncate font-medium text-ink" dir="auto">
                              {user.display_name}
                            </span>
                            {user.online_now ? (
                              <span className="inline-block h-2 w-2 rounded-full bg-accent" title="Online now" aria-label="Online now" />
                            ) : null}
                          </div>
                          <p className="truncate text-xs text-muted">
                            {user.email ?? user.handle ?? user.id}
                          </p>
                        </div>
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex flex-wrap items-center gap-1.5">
                        {user.is_platform_admin ? (
                          <span className="rounded-full border border-[var(--shelf-gold-border)] bg-[var(--shelf-gold-soft)] px-2 py-0.5 text-[11px] font-medium text-gold-text">
                            Super-admin
                          </span>
                        ) : null}
                        {user.suspended_at ? (
                          <span className="rounded-full border border-danger-border bg-danger-soft px-2 py-0.5 text-[11px] font-medium text-danger-text">
                            Suspended
                          </span>
                        ) : (
                          <span className="rounded-full border border-line bg-canvas px-2 py-0.5 text-[11px] font-medium text-muted">
                            Active
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="px-4 py-3 tabular-nums text-ink">{user.space_count}</td>
                    <td className="px-4 py-3 tabular-nums text-ink">{user.books_added}</td>
                    <td className="px-4 py-3 tabular-nums text-muted">{formatBytes(user.storage_bytes)}</td>
                    <td className="px-4 py-3 text-xs text-muted tabular-nums">{formatRelative(user.last_seen_at)}</td>
                    <td className="px-4 py-3 text-xs text-muted tabular-nums">{formatDateTime(user.created_at)}</td>
                    <td className="px-4 py-3 text-right">
                      <Button size="sm" variant="secondary" onClick={() => void openInspector(user.id)}>
                        Inspect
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
                onClick={() => void loadUsers({ cursor: nextCursor, append: true })}
              >
                {loadingMore ? "Loading…" : "Load more users"}
              </Button>
            </div>
          ) : null}
        </div>
      )}

      <Dialog
        open={Boolean(selectedUserId)}
        onClose={() => setSelectedUserId(null)}
        title={detail ? detail.user.display_name : "User inspector"}
        description={detail ? `Audited read · ID: ${detail.user.id}` : "Loading account details..."}
        size="xl"
      >
        {detailError ? <ErrorBanner message={detailError} className="mb-4" /> : null}
        {detailLoading ? (
          <LoadingState compact label="Loading user record..." />
        ) : detail ? (
          <div className="space-y-6">
            <div className="grid gap-3 rounded-xl border border-line bg-canvas/55 p-4 sm:grid-cols-2 lg:grid-cols-3 text-xs">
              <InfoCell label="Email" value={detail.user.email ?? "Not synced yet"} />
              <InfoCell label="Handle" value={detail.user.handle ? `@${detail.user.handle}` : "—"} />
              <InfoCell label="Joined" value={formatDateTime(detail.user.created_at)} />
              <InfoCell label="Last seen" value={formatDateTime(detail.user.last_seen_at)} />
              <InfoCell label="Tokens revoked after" value={detail.user.token_revoked_after ? formatDateTime(detail.user.token_revoked_after) : "Never"} />
              <InfoCell label="Storage uploaded" value={formatBytes(detail.user.storage_bytes)} />
            </div>

            {detail.user.suspended_at ? (
              <div className="rounded-xl border border-danger-border bg-danger-soft p-3.5 text-sm text-danger-text">
                <p className="font-semibold">Suspended {formatDateTime(detail.user.suspended_at)}</p>
                {detail.user.suspended_reason ? <p className="mt-1 text-xs">{detail.user.suspended_reason}</p> : null}
              </div>
            ) : null}

            <section className="space-y-3 rounded-xl border border-line bg-canvas/40 p-4">
              <h3 className="text-sm font-semibold text-ink">Account actions</h3>
              <label className="block space-y-1 text-xs text-muted">
                <span>Audit reason (required to suspend)</span>
                <Textarea
                  rows={2}
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder="Document why this action is being taken"
                  className="w-full"
                  maxLength={1000}
                />
              </label>
              {!detail.user.is_platform_admin ? (
                <label className="block space-y-1 text-xs text-muted">
                  <span>Super-admin note (optional)</span>
                  <Input
                    value={adminNote}
                    onChange={(e) => setAdminNote(e.target.value)}
                    placeholder="e.g., Platform co-administrator"
                    className="w-full"
                    maxLength={500}
                  />
                </label>
              ) : null}
              <div className="flex flex-wrap gap-2">
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={actionBusy}
                  onClick={() => void handleRevokeSessions(detail.user.id)}
                >
                  <KeyRound size={14} aria-hidden="true" />
                  Force sign-out
                </Button>
                {detail.user.suspended_at ? (
                  <Button
                    size="sm"
                    variant="primary"
                    disabled={actionBusy}
                    onClick={() => void handleUnsuspend(detail.user.id)}
                  >
                    <UserCheck size={14} aria-hidden="true" />
                    Unsuspend
                  </Button>
                ) : (
                  <Button
                    size="sm"
                    variant="danger"
                    disabled={actionBusy || detail.user.id === currentUserId}
                    onClick={() => void handleSuspend(detail.user.id)}
                  >
                    <UserX size={14} aria-hidden="true" />
                    Suspend account
                  </Button>
                )}
                {detail.user.is_platform_admin ? (
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={actionBusy}
                    onClick={() => void handleToggleAdmin(detail.user.id, false)}
                  >
                    <ShieldOff size={14} aria-hidden="true" />
                    Revoke super-admin
                  </Button>
                ) : (
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={actionBusy || Boolean(detail.user.suspended_at)}
                    onClick={() => void handleToggleAdmin(detail.user.id, true)}
                  >
                    <ShieldCheck size={14} aria-hidden="true" />
                    Grant super-admin
                  </Button>
                )}
              </div>
            </section>

            <section className="space-y-2">
              <h3 className="text-sm font-semibold text-ink">Spaces ({detail.spaces.length})</h3>
              {detail.spaces.length === 0 ? (
                <p className="text-xs text-muted">No space memberships.</p>
              ) : (
                <div className="divide-y divide-line rounded-lg border border-line bg-canvas/35 text-xs">
                  {detail.spaces.map((sp) => (
                    <div key={`${sp.space_id}-${sp.joined_at}`} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                      <div>
                        <span className="font-medium text-ink" dir="auto">{sp.space_name}</span>
                        {sp.archived_at ? <span className="ml-2 text-[var(--shelf-warning-text)]">(Archived)</span> : null}
                        {sp.left_at ? <span className="ml-2 text-muted">(Left {formatRelative(sp.left_at)})</span> : null}
                      </div>
                      <span className="text-muted">{summarizeFlags(sp.is_owner, sp.flags)}</span>
                    </div>
                  ))}
                </div>
              )}
            </section>

            <section className="space-y-2">
              <h3 className="text-sm font-semibold text-ink">Active live room sessions ({detail.active_sessions.length})</h3>
              {detail.active_sessions.length === 0 ? (
                <p className="text-xs text-muted">No live presence leases.</p>
              ) : (
                <div className="divide-y divide-line rounded-lg border border-line bg-canvas/35 text-xs">
                  {detail.active_sessions.map((s, idx) => (
                    <div key={`${s.space_id}-${idx}`} className="flex items-center justify-between gap-2 px-3 py-2">
                      <span className="font-medium text-ink">{s.space_name}</span>
                      <span className={cx("text-muted tabular-nums")}>{s.state} · expires {formatRelative(s.expires_at)}</span>
                    </div>
                  ))}
                </div>
              )}
            </section>

            <section className="grid gap-4 md:grid-cols-2">
              <div className="space-y-2">
                <h3 className="text-sm font-semibold text-ink">Recent uploads ({detail.recent_uploads.length})</h3>
                {detail.recent_uploads.length === 0 ? (
                  <p className="text-xs text-muted">No live PDFs uploaded.</p>
                ) : (
                  <ul className="divide-y divide-line rounded-lg border border-line bg-canvas/35 text-xs">
                    {detail.recent_uploads.map((u) => (
                      <li key={u.id} className="px-3 py-2">
                        <p className="truncate font-medium text-ink">{u.original_filename}</p>
                        <p className="text-muted tabular-nums">
                          {u.space_name} · {formatBytes(u.byte_size)} · {u.backend.toUpperCase()}
                        </p>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
              <div className="space-y-2">
                <h3 className="text-sm font-semibold text-ink">Recent activity ({detail.recent_activity.length})</h3>
                {detail.recent_activity.length === 0 ? (
                  <p className="text-xs text-muted">No recorded space events.</p>
                ) : (
                  <ul className="divide-y divide-line rounded-lg border border-line bg-canvas/35 text-xs">
                    {detail.recent_activity.map((ev) => (
                      <li key={ev.id} className="px-3 py-2">
                        <p className="font-medium text-ink">{formatAuditAction(ev.kind)}</p>
                        <p className="text-muted">
                          {ev.space_name}{ev.book_title ? ` · ${ev.book_title}` : ""} · {formatRelative(ev.created_at)}
                        </p>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </section>
          </div>
        ) : null}
      </Dialog>
    </div>
  );
}

function InfoCell({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <p className="text-[11px] font-medium tracking-wide text-muted uppercase">{label}</p>
      <p className="mt-0.5 truncate font-medium text-ink tabular-nums" title={value}>{value}</p>
    </div>
  );
}
