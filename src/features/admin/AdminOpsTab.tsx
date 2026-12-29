import { useCallback, useEffect, useState, type FormEvent } from "react";
import { BookOpen, HardDrive, RefreshCw, Save, Search, Trash2 } from "lucide-react";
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
import { Switch } from "@/ui/Switch";
import { formatBytes, formatDateTime } from "./format";

type BookSummary = components["schemas"]["AdminBookSummary"];
type OrphansResponse = components["schemas"]["AdminStorageOrphansResponse"];
type CleanupResponse = components["schemas"]["AdminStorageCleanupResponse"];
type TocSummary = components["schemas"]["AdminTocSummaryResponse"];
type PlatformSettings = components["schemas"]["AdminPlatformSettings"];

export function AdminOpsTab({ onSettingsSaved }: { onSettingsSaved?: (banner: string) => void }) {
  const { showToast } = useToast();

  // Global book search
  const [bookQuery, setBookQuery] = useState("");
  const [appliedBookQuery, setAppliedBookQuery] = useState("");
  const [bookStatus, setBookStatus] = useState<"all" | "live" | "trashed">("all");
  const [books, setBooks] = useState<BookSummary[]>([]);
  const [booksCursor, setBooksCursor] = useState<string | null>(null);
  const [booksLoading, setBooksLoading] = useState(true);
  const [booksError, setBooksError] = useState<string>();
  const [purgeTarget, setPurgeTarget] = useState<BookSummary | null>(null);
  const [purgeReason, setPurgeReason] = useState("");
  const [purgeBusy, setPurgeBusy] = useState(false);

  // Storage orphans & cleanup
  const [orphans, setOrphans] = useState<OrphansResponse | null>(null);
  const [orphansLoading, setOrphansLoading] = useState(true);
  const [cleanupScope, setCleanupScope] = useState<"all" | "pdfs" | "covers" | "leases">("all");
  const [cleanupLimit, setCleanupLimit] = useState(25);
  const [cleanupBusy, setCleanupBusy] = useState(false);
  const [cleanupResult, setCleanupResult] = useState<CleanupResponse | null>(null);
  const [opsError, setOpsError] = useState<string>();

  // ToC summary
  const [toc, setToc] = useState<TocSummary | null>(null);

  // Platform settings
  const [settings, setSettings] = useState<PlatformSettings | null>(null);
  const [settingsReason, setSettingsReason] = useState("");
  const [settingsSaving, setSettingsSaving] = useState(false);

  const loadBooks = useCallback(
    async (opts: { cursor?: string | null; append?: boolean; signal?: AbortSignal } = {}) => {
      setBooksLoading(!opts.append);
      setBooksError(undefined);
      try {
        const { data } = await api.GET("/admin/books", {
          params: {
            query: {
              q: appliedBookQuery || undefined,
              status: bookStatus,
              limit: 20,
              cursor: opts.cursor ?? undefined,
            },
          },
          signal: opts.signal,
        });
        if (opts.signal?.aborted) return;
        if (!data) throw new Error("Empty books response.");
        setBooks((prev) => (opts.append ? [...prev, ...data.items] : data.items));
        setBooksCursor(data.next_cursor);
      } catch (cause) {
        if (opts.signal?.aborted) return;
        setBooksError(cause instanceof ApiError ? cause.message : "Could not load books.");
      } finally {
        if (!opts.signal?.aborted) setBooksLoading(false);
      }
    },
    [appliedBookQuery, bookStatus],
  );

  const loadOps = useCallback(async (signal?: AbortSignal) => {
    setOrphansLoading(true);
    setOpsError(undefined);
    try {
      const [orphRes, tocRes, setRes] = await Promise.all([
        api.GET("/admin/storage/orphans", { signal }),
        api.GET("/admin/toc/summary", { signal }),
        api.GET("/admin/settings", { signal }),
      ]);
      if (signal?.aborted) return;
      if (orphRes.data) setOrphans(orphRes.data);
      if (tocRes.data) setToc(tocRes.data);
      if (setRes.data) setSettings(setRes.data);
    } catch (cause) {
      if (signal?.aborted) return;
      setOpsError(cause instanceof ApiError ? cause.message : "Could not load operations data.");
    } finally {
      if (!signal?.aborted) setOrphansLoading(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void loadBooks({ signal: controller.signal });
    return () => controller.abort();
  }, [loadBooks]);

  useEffect(() => {
    const controller = new AbortController();
    void loadOps(controller.signal);
    return () => controller.abort();
  }, [loadOps]);

  async function handleConfirmPurge() {
    if (!purgeTarget) return;
    setPurgeBusy(true);
    setBooksError(undefined);
    try {
      await api.DELETE("/admin/books/{bookId}", {
        params: {
          path: { bookId: purgeTarget.id },
          query: {
            space_id: purgeTarget.space_id,
            confirm: purgeTarget.id,
            reason: purgeReason.trim() || undefined,
          },
        },
      });
      setBooks((prev) => prev.filter((b) => b.id !== purgeTarget.id));
      showToast(`Purged "${purgeTarget.title}"`);
      setPurgeTarget(null);
      setPurgeReason("");
    } catch (cause) {
      setBooksError(cause instanceof ApiError ? cause.message : "Could not purge book.");
    } finally {
      setPurgeBusy(false);
    }
  }

  async function runCleanup(dryRun: boolean) {
    setCleanupBusy(true);
    setOpsError(undefined);
    try {
      const { data } = await api.POST("/admin/storage/cleanup", {
        body: {
          scope: cleanupScope,
          dry_run: dryRun,
          limit: cleanupLimit,
        },
      });
      if (!data) throw new Error("Empty cleanup response.");
      setCleanupResult(data);
      if (!dryRun) {
        showToast("Cleanup sweep finished");
        void loadOps();
      }
    } catch (cause) {
      setOpsError(cause instanceof ApiError ? cause.message : "Cleanup sweep failed.");
    } finally {
      setCleanupBusy(false);
    }
  }

  async function saveSettings(event: FormEvent) {
    event.preventDefault();
    if (!settings) return;
    setSettingsSaving(true);
    setOpsError(undefined);
    try {
      const { data } = await api.PATCH("/admin/settings", {
        body: {
          signups_enabled: settings.signups_enabled,
          invites_enabled: settings.invites_enabled,
          public_spaces_enabled: settings.public_spaces_enabled,
          maintenance_banner: settings.maintenance_banner,
          reason: settingsReason.trim() || undefined,
        },
      });
      if (!data) throw new Error("Empty settings response.");
      setSettings(data);
      setSettingsReason("");
      onSettingsSaved?.(data.maintenance_banner);
      showToast("Platform settings saved");
    } catch (cause) {
      setOpsError(cause instanceof ApiError ? cause.message : "Could not save settings.");
    } finally {
      setSettingsSaving(false);
    }
  }

  return (
    <div className="space-y-8">
      {opsError ? <ErrorBanner message={opsError} onRetry={() => void loadOps()} /> : null}

      {/* Platform settings */}
      <section className="rounded-xl border border-line bg-surface p-5 shadow-[var(--shelf-shadow-sm)]">
        <div className="mb-4">
          <h2 className="font-serif text-2xl tracking-tight text-ink">Platform switches</h2>
          <p className="text-sm text-muted">
            Control sign-ups, invite creation/acceptance, public library visibility, and active maintenance notices.
          </p>
        </div>
        {settings ? (
          <form onSubmit={(e) => void saveSettings(e)} className="space-y-4">
            <div className="grid gap-3 md:grid-cols-3">
              <SettingToggle
                title="Sign-ups enabled"
                description="Allow brand-new Google accounts to register"
                checked={settings.signups_enabled}
                onToggle={() => setSettings({ ...settings, signups_enabled: !settings.signups_enabled })}
              />
              <SettingToggle
                title="Invites enabled"
                description="Allow creating and accepting space invite links"
                checked={settings.invites_enabled}
                onToggle={() => setSettings({ ...settings, invites_enabled: !settings.invites_enabled })}
              />
              <SettingToggle
                title="Public spaces enabled"
                description="Global gate for public catalog visibility"
                checked={settings.public_spaces_enabled}
                onToggle={() => setSettings({ ...settings, public_spaces_enabled: !settings.public_spaces_enabled })}
              />
            </div>
            <label className="block space-y-1 text-xs text-muted">
              <span>Maintenance banner (leave blank to hide)</span>
              <Textarea
                rows={2}
                value={settings.maintenance_banner}
                onChange={(e) => setSettings({ ...settings, maintenance_banner: e.target.value })}
                maxLength={500}
                placeholder="Optional notice shown to signed-in readers"
                className="w-full"
              />
            </label>
            <div className="flex flex-wrap items-center gap-3">
              <Input
                value={settingsReason}
                onChange={(e) => setSettingsReason(e.target.value)}
                placeholder="Optional audit reason for this settings update"
                className="flex-1 min-w-[240px]"
              />
              <Button type="submit" variant="primary" size="sm" disabled={settingsSaving}>
                <Save size={14} aria-hidden="true" />
                {settingsSaving ? "Saving…" : "Save settings"}
              </Button>
            </div>
            <p className="text-[11px] text-muted tabular-nums">
              Last updated {formatDateTime(settings.updated_at)}
              {settings.updated_by ? ` by ${settings.updated_by}` : ""}
            </p>
          </form>
        ) : (
          <LoadingState compact label="Loading platform settings..." />
        )}
      </section>

      {/* Global book search & moderation */}
      <section className="space-y-4">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 className="font-serif text-2xl tracking-tight text-ink">Global book moderation</h2>
            <p className="text-sm text-muted">Search across every space and force-purge live or trashed books.</p>
          </div>
          <SegmentedControl
            ariaLabel="Filter global books"
            value={bookStatus}
            onChange={setBookStatus}
            options={[
              { value: "all", label: "All" },
              { value: "live", label: "Live" },
              { value: "trashed", label: "Trashed" },
            ]}
          />
        </div>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            setAppliedBookQuery(bookQuery.trim());
          }}
          className="flex flex-wrap items-center gap-2"
        >
          <div className="relative flex-1 min-w-[220px] max-w-md">
            <Search size={15} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-muted" aria-hidden="true" />
            <Input
              type="search"
              value={bookQuery}
              onChange={(e) => setBookQuery(e.target.value)}
              placeholder="Title, author, ISBN-13, OL work ID, or space"
              aria-label="Search books globally"
              className="w-full pl-9"
            />
          </div>
          <Button type="submit" variant="primary" size="sm">Search</Button>
          {appliedBookQuery ? (
            <Button type="button" variant="ghost" size="sm" onClick={() => { setBookQuery(""); setAppliedBookQuery(""); }}>
              Clear
            </Button>
          ) : null}
        </form>
        {booksError ? <ErrorBanner message={booksError} onRetry={() => void loadBooks()} /> : null}
        {booksLoading ? (
          <LoadingState compact label="Searching books..." />
        ) : books.length === 0 ? (
          <EmptyState title="No books found" description="Try another title, author, ISBN, or status." />
        ) : (
          <div className="overflow-hidden rounded-xl border border-line bg-surface shadow-[var(--shelf-shadow-sm)]">
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-sm">
                <thead>
                  <tr className="border-b border-line bg-canvas/60 text-xs font-semibold tracking-wide text-muted uppercase">
                    <th className="px-4 py-3">Book</th>
                    <th className="px-4 py-3">Space</th>
                    <th className="px-4 py-3">Content</th>
                    <th className="px-4 py-3">Readers</th>
                    <th className="px-4 py-3 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line/70">
                  {books.map((book) => (
                    <tr key={book.id} className="hover:bg-canvas/40">
                      <td className="px-4 py-3">
                        <p className="font-medium text-ink" dir="auto">
                          {book.title}
                          {book.deleted_at ? (
                            <span className="ml-2 rounded-full border border-danger-border bg-danger-soft px-2 py-0.5 text-[10px] text-danger-text">
                              Trashed
                            </span>
                          ) : null}
                        </p>
                        <p className="text-xs text-muted">{book.author}</p>
                      </td>
                      <td className="px-4 py-3 text-xs text-ink">{book.space_name}</td>
                      <td className="px-4 py-3 text-xs tabular-nums text-muted">
                        {book.edition_count} ed · {book.chapter_count} ch · {book.pdf_count} PDF ({formatBytes(book.pdf_bytes)})
                      </td>
                      <td className="px-4 py-3 tabular-nums text-ink">{book.reader_count}</td>
                      <td className="px-4 py-3 text-right">
                        <Button
                          size="sm"
                          variant="danger"
                          onClick={() => {
                            setPurgeTarget(book);
                            setPurgeReason("");
                          }}
                        >
                          <Trash2 size={14} aria-hidden="true" />
                          Purge
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {booksCursor ? (
              <div className="border-t border-line bg-canvas/40 p-3 text-center">
                <Button size="sm" variant="secondary" onClick={() => void loadBooks({ cursor: booksCursor, append: true })}>
                  Load more books
                </Button>
              </div>
            ) : null}
          </div>
        )}
      </section>

      {/* Storage orphan inspector & cleanup */}
      <section className="rounded-xl border border-line bg-surface p-5 shadow-[var(--shelf-shadow-sm)] space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 font-serif text-2xl tracking-tight text-ink">
              <HardDrive size={20} aria-hidden="true" /> Storage orphans & cleanup
            </h2>
            <p className="text-sm text-muted">Bounded dry-run or live sweeps for PDF attempts, cover intents, and expired room leases.</p>
          </div>
          <Button size="sm" variant="secondary" onClick={() => void loadOps()} disabled={orphansLoading}>
            <RefreshCw size={14} aria-hidden="true" /> Refresh
          </Button>
        </div>
        {orphans ? (
          <>
            <div className="grid gap-3 sm:grid-cols-4 text-xs">
              <StatTile label="Orphan PDF attempts" value={orphans.pdf_attempts_count} note={orphans.pdf_storage_configured ? "S3 configured" : "S3 unconfigured"} />
              <StatTile label="Orphan cover attempts" value={orphans.cover_attempts_count} note={orphans.cover_storage_configured ? "Blob configured" : "Blob unconfigured"} />
              <StatTile label="Retiring covers" value={orphans.retiring_covers_count} note="Swept by maintenance" />
              <StatTile label="Expired room leases" value={orphans.expired_leases_count} note="Older than 2m" />
            </div>
            <div className="flex flex-wrap items-center gap-3 rounded-lg border border-line bg-canvas/45 p-3">
              <SegmentedControl
                ariaLabel="Cleanup scope"
                value={cleanupScope}
                onChange={setCleanupScope}
                options={[
                  { value: "all", label: "All" },
                  { value: "pdfs", label: "PDFs" },
                  { value: "covers", label: "Covers" },
                  { value: "leases", label: "Leases" },
                ]}
              />
              <label className="flex items-center gap-2 text-xs text-muted">
                <span>Limit</span>
                <Input
                  type="number"
                  min={1}
                  max={100}
                  value={cleanupLimit}
                  onChange={(e) => setCleanupLimit(Math.max(1, Math.min(100, Number(e.target.value) || 25)))}
                  className="w-20"
                />
              </label>
              <Button size="sm" variant="secondary" disabled={cleanupBusy} onClick={() => void runCleanup(true)}>
                Dry run
              </Button>
              <Button size="sm" variant="primary" disabled={cleanupBusy} onClick={() => void runCleanup(false)}>
                Run bounded cleanup
              </Button>
            </div>
            {cleanupResult ? (
              <div className="rounded-lg border border-line bg-canvas/60 p-3 text-xs space-y-1 tabular-nums">
                <p className="font-semibold text-ink">
                  {cleanupResult.dry_run ? "Dry run result" : "Cleanup result"} ({cleanupResult.scope}, limit {cleanupResult.limit})
                </p>
                <p className="text-muted">
                  PDFs: {cleanupResult.pdfs_cleaned}/{cleanupResult.pdfs_targeted} cleaned
                  {cleanupResult.pdf_storage_unconfigured ? " (storage unconfigured)" : ""}
                  {" · "}Covers: {cleanupResult.covers_cleaned}/{cleanupResult.covers_targeted} cleaned
                  {cleanupResult.cover_storage_unconfigured ? " (storage unconfigured)" : ""}
                  {" · "}Leases: {cleanupResult.leases_pruned}/{cleanupResult.leases_targeted} pruned
                </p>
                {cleanupResult.errors.length > 0 ? (
                  <p className="text-danger-text">{cleanupResult.errors.join(" | ")}</p>
                ) : null}
              </div>
            ) : null}
          </>
        ) : (
          <LoadingState compact label="Inspecting storage ledgers..." />
        )}
      </section>

      {/* ToC coverage summary */}
      <section className="rounded-xl border border-line bg-surface p-5 shadow-[var(--shelf-shadow-sm)] space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="flex items-center gap-2 font-serif text-2xl tracking-tight text-ink">
              <BookOpen size={20} aria-hidden="true" /> Table of Contents coverage
            </h2>
            <p className="text-sm text-muted">Active editions with at least one non-retired chapter, ranked by missing ToCs.</p>
          </div>
          {toc ? (
            <span className="font-serif text-2xl text-accent tabular-nums">{toc.coverage_pct.toFixed(1)}%</span>
          ) : null}
        </div>
        {toc ? (
          <>
            <div className="grid gap-3 sm:grid-cols-4 text-xs">
              <StatTile label="Editions with ToC" value={toc.editions_with_toc} note={`of ${toc.total_editions} active`} />
              <StatTile label="Missing ToC" value={toc.editions_missing_toc} note="0 active chapters" />
              <StatTile label="OpenLibrary / catalogs" value={toc.by_source.ol} note="toc_source = ol" />
              <StatTile label="Manual / pasted" value={toc.by_source.manual + toc.by_source.paste} note={`${toc.by_source.paste} pasted · ${toc.by_source.manual} manual`} />
            </div>
            {toc.spaces.length > 0 ? (
              <div className="max-h-64 overflow-y-auto rounded-lg border border-line bg-canvas/35">
                <table className="w-full border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-line bg-canvas/60 font-semibold text-muted uppercase">
                      <th className="px-3 py-2">Space</th>
                      <th className="px-3 py-2">With ToC</th>
                      <th className="px-3 py-2">Missing</th>
                      <th className="px-3 py-2 text-right">Coverage</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line/60 tabular-nums">
                    {toc.spaces.map((sp) => (
                      <tr key={sp.space_id}>
                        <td className="px-3 py-2 font-medium text-ink">{sp.space_name}</td>
                        <td className="px-3 py-2 text-muted">{sp.editions_with_toc} / {sp.total_editions}</td>
                        <td className="px-3 py-2 text-ink">{sp.editions_missing_toc}</td>
                        <td className="px-3 py-2 text-right text-accent">{sp.coverage_pct.toFixed(1)}%</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : null}
          </>
        ) : null}
      </section>

      <Dialog
        open={Boolean(purgeTarget)}
        onClose={() => setPurgeTarget(null)}
        title="Force-purge book permanently"
        description={purgeTarget ? `Removes "${purgeTarget.title}" from ${purgeTarget.space_name} across all readers.` : undefined}
        size="md"
      >
        {purgeTarget ? (
          <div className="space-y-4">
            <div className="rounded-lg border border-danger-border bg-danger-soft p-3 text-xs text-danger-text tabular-nums">
              Impact: {purgeTarget.reader_count} reader{purgeTarget.reader_count === 1 ? "" : "s"}, {purgeTarget.edition_count} edition{purgeTarget.edition_count === 1 ? "" : "s"}, {purgeTarget.pdf_count} PDF{purgeTarget.pdf_count === 1 ? "" : "s"} ({formatBytes(purgeTarget.pdf_bytes)}).
            </div>
            <label className="block space-y-1 text-xs text-muted">
              <span>Audit reason (optional)</span>
              <Textarea
                rows={2}
                value={purgeReason}
                onChange={(e) => setPurgeReason(e.target.value)}
                placeholder="Document why this book is being removed"
                className="w-full"
              />
            </label>
            <div className="flex justify-end gap-2">
              <Button variant="secondary" size="sm" onClick={() => setPurgeTarget(null)} disabled={purgeBusy}>Cancel</Button>
              <Button variant="danger" size="sm" onClick={() => void handleConfirmPurge()} disabled={purgeBusy}>
                {purgeBusy ? "Purging…" : "Confirm force-purge"}
              </Button>
            </div>
          </div>
        ) : null}
      </Dialog>
    </div>
  );
}

function SettingToggle({
  title,
  description,
  checked,
  onToggle,
}: {
  title: string;
  description: string;
  checked: boolean;
  onToggle: () => void;
}) {
  return (
    <div className="flex items-start justify-between gap-3 rounded-lg border border-line bg-canvas/45 p-3">
      <div className="min-w-0">
        <p className="text-sm font-medium text-ink">{title}</p>
        <p className="mt-0.5 text-xs text-muted">{description}</p>
      </div>
      <Switch checked={checked} ariaLabel={title} onToggle={onToggle} />
    </div>
  );
}

function StatTile({ label, value, note }: { label: string; value: number; note: string }) {
  return (
    <div className="rounded-lg border border-line bg-canvas/45 p-3">
      <p className="text-[11px] font-medium text-muted">{label}</p>
      <p className="mt-1 font-serif text-2xl text-ink tabular-nums">{value}</p>
      <p className="text-[11px] text-muted">{note}</p>
    </div>
  );
}
