import { useCallback, useEffect, useState, type FormEvent } from "react";
import { ChevronDown, ChevronRight, RefreshCw, Search } from "lucide-react";
import { ApiError, api } from "@/api/client";
import type { components } from "@/api/generated/schema";
import { Button, EmptyState, ErrorBanner, LoadingState } from "@/ui";
import { Input } from "@/ui/Fields";
import { formatAuditAction, formatDateTime } from "./format";

type AuditEntry = components["schemas"]["AdminAuditLogEntry"];

export function AdminAuditTab() {
  const [query, setQuery] = useState("");
  const [appliedQuery, setAppliedQuery] = useState("");
  const [targetType, setTargetType] = useState("");
  const [entries, setEntries] = useState<AuditEntry[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string>();

  const loadEntries = useCallback(
    async (opts: { cursor?: string | null; append?: boolean; signal?: AbortSignal } = {}) => {
      if (opts.append) setLoadingMore(true);
      else setLoading(true);
      setError(undefined);
      try {
        const { data } = await api.GET("/admin/audit-log", {
          params: {
            query: {
              q: appliedQuery || undefined,
              target_type: targetType || undefined,
              limit: 40,
              cursor: opts.cursor ?? undefined,
            },
          },
          signal: opts.signal,
        });
        if (opts.signal?.aborted) return;
        if (!data) throw new Error("Empty audit log response.");
        setEntries((prev) => (opts.append ? [...prev, ...data.items] : data.items));
        setNextCursor(data.next_cursor);
      } catch (cause) {
        if (opts.signal?.aborted) return;
        setError(cause instanceof ApiError ? cause.message : "Could not load audit log.");
      } finally {
        if (!opts.signal?.aborted) {
          setLoading(false);
          setLoadingMore(false);
        }
      }
    },
    [appliedQuery, targetType],
  );

  useEffect(() => {
    const controller = new AbortController();
    void loadEntries({ signal: controller.signal });
    return () => controller.abort();
  }, [loadEntries]);

  function submitFilter(event: FormEvent) {
    event.preventDefault();
    setAppliedQuery(query.trim());
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="font-serif text-2xl tracking-tight text-ink">Immutable audit log</h2>
          <p className="text-sm text-muted">
            Append-only history of every admin mutation and sensitive user inspection.
          </p>
        </div>
        <Button size="sm" variant="secondary" onClick={() => void loadEntries()} disabled={loading}>
          <RefreshCw size={14} aria-hidden="true" /> Refresh
        </Button>
      </div>

      <form onSubmit={submitFilter} className="flex flex-wrap items-center gap-2">
        <div className="relative flex-1 min-w-[220px] max-w-md">
          <Search size={15} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-muted" aria-hidden="true" />
          <Input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Filter by action, reason, actor, or target ID"
            aria-label="Search audit log"
            className="w-full pl-9"
          />
        </div>
        <select
          aria-label="Filter by target type"
          value={targetType}
          onChange={(e) => setTargetType(e.target.value)}
          className="min-h-10 rounded-lg border border-line bg-canvas px-3 text-sm text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
        >
          <option value="">All targets</option>
          <option value="user">Users</option>
          <option value="space">Spaces</option>
          <option value="book">Books</option>
          <option value="storage">Storage</option>
          <option value="settings">Settings</option>
        </select>
        <Button type="submit" variant="primary" size="sm">Apply</Button>
        {(appliedQuery || targetType) ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => {
              setQuery("");
              setAppliedQuery("");
              setTargetType("");
            }}
          >
            Clear
          </Button>
        ) : null}
      </form>

      {error ? <ErrorBanner message={error} onRetry={() => void loadEntries()} /> : null}

      {loading ? (
        <LoadingState label="Loading audit log..." />
      ) : entries.length === 0 ? (
        <EmptyState title="No audit events" description="No entries match your current filters." />
      ) : (
        <div className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-surface shadow-[var(--shelf-shadow-sm)]">
          {entries.map((entry) => {
            const expanded = expandedId === entry.id;
            const hasMeta = entry.metadata && Object.keys(entry.metadata).length > 0;
            return (
              <article key={entry.id} className="p-4 transition-colors hover:bg-canvas/35">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium text-ink">{formatAuditAction(entry.action)}</span>
                      <span className="rounded-full border border-line bg-canvas px-2 py-0.5 font-mono text-[10px] text-muted">
                        {entry.target_type}{entry.target_id ? `:${entry.target_id}` : ""}
                      </span>
                    </div>
                    <p className="text-xs text-muted">
                      Actor: <strong className="font-medium text-ink">{entry.actor_name}</strong>
                      {entry.actor_email ? ` (${entry.actor_email})` : ""}
                      {entry.ip_hash ? ` · ip:${entry.ip_hash.slice(0, 8)}` : ""}
                    </p>
                    {entry.reason ? (
                      <p className="text-xs text-ink/90">&ldquo;{entry.reason}&rdquo;</p>
                    ) : null}
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <span className="text-xs text-muted tabular-nums">{formatDateTime(entry.created_at)}</span>
                    {hasMeta ? (
                      <Button
                        size="sm"
                        variant="ghost"
                        aria-expanded={expanded}
                        onClick={() => setExpandedId(expanded ? null : entry.id)}
                      >
                        {expanded ? <ChevronDown size={14} aria-hidden="true" /> : <ChevronRight size={14} aria-hidden="true" />}
                        Details
                      </Button>
                    ) : null}
                  </div>
                </div>
                {expanded && hasMeta ? (
                  <pre className="mt-3 overflow-x-auto rounded-lg border border-line bg-canvas p-3 font-mono text-[11px] leading-relaxed text-muted">
                    {JSON.stringify(entry.metadata, null, 2)}
                  </pre>
                ) : null}
              </article>
            );
          })}
          {nextCursor ? (
            <div className="bg-canvas/40 p-3 text-center">
              <Button
                variant="secondary"
                size="sm"
                disabled={loadingMore}
                onClick={() => void loadEntries({ cursor: nextCursor, append: true })}
              >
                {loadingMore ? "Loading…" : "Load older events"}
              </Button>
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
}
