import { useCallback, useEffect, useState, type ReactNode } from "react";
import {
  Activity,
  BookOpen,
  Clock,
  HardDrive,
  Library,
  RefreshCw,
  ShieldAlert,
  Users,
} from "lucide-react";
import { ApiError, api } from "@/api/client";
import type { components } from "@/api/generated/schema";
import { Button, ErrorBanner, LoadingState, SegmentedControl } from "@/ui";
import { AreaTrendChart, DualBarChart, StorageSplitBar } from "./Charts";
import { formatBytes, formatDateTime, formatNumber } from "./format";

type Stats = components["schemas"]["AdminStatsResponse"];
type RangeOption = "7d" | "30d" | "90d";

const rangeOptions = [
  { value: "7d", label: "7 days" },
  { value: "30d", label: "30 days" },
  { value: "90d", label: "90 days" },
] as const;

export function AdminOverviewTab({ initialStats }: { initialStats?: Stats }) {
  const [range, setRange] = useState<RangeOption>(initialStats?.range ?? "30d");
  const [stats, setStats] = useState<Stats | undefined>(initialStats);
  const [loading, setLoading] = useState(!initialStats);
  const [error, setError] = useState<string>();

  const load = useCallback(async (targetRange: RangeOption, signal?: AbortSignal) => {
    setLoading(true);
    setError(undefined);
    try {
      const { data } = await api.GET("/admin/stats", {
        params: { query: { range: targetRange } },
        signal,
      });
      if (signal?.aborted) return;
      if (!data) throw new Error("Stats response was empty.");
      setStats(data);
    } catch (cause) {
      if (signal?.aborted) return;
      setError(cause instanceof ApiError ? cause.message : "Could not load platform statistics.");
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (initialStats && range === initialStats.range) return;
    const controller = new AbortController();
    void load(range, controller.signal);
    return () => controller.abort();
  }, [initialStats, load, range]);

  const cleanupAlerts = (stats?.storage.cleanup_needed_pdfs ?? 0) + (stats?.storage.expired_pending_pdfs ?? 0) + (stats?.storage.retiring_covers ?? 0);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-serif text-2xl tracking-tight text-ink">Platform overview</h2>
          <p className="text-sm text-muted">
            {stats ? `Updated ${formatDateTime(stats.generated_at)}` : "Live snapshot across Shelf"}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <SegmentedControl
            ariaLabel="Analytics window"
            value={range}
            onChange={(next) => setRange(next)}
            options={rangeOptions}
          />
          <Button
            variant="secondary"
            size="sm"
            onClick={() => void load(range)}
            disabled={loading}
            aria-label="Refresh statistics"
          >
            <RefreshCw size={15} className={loading ? "motion-safe:animate-spin" : undefined} aria-hidden="true" />
            Refresh
          </Button>
        </div>
      </div>

      {error ? <ErrorBanner message={error} onRetry={() => void load(range)} /> : null}
      {loading && !stats ? <LoadingState label="Loading platform analytics..." /> : null}

      {stats ? (
        <>
          <section aria-label="Key platform metrics" className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <KpiCard
              icon={<Users size={16} aria-hidden="true" />}
              label="Registered users"
              value={formatNumber(stats.users.total)}
              detail={`+${formatNumber(stats.users.new_in_range)} in ${range} · ${formatNumber(stats.users.platform_admins)} super-admins`}
              tone={stats.users.suspended > 0 ? "warning" : "default"}
              badge={stats.users.suspended > 0 ? `${stats.users.suspended} suspended` : undefined}
            />
            <KpiCard
              icon={<Activity size={16} aria-hidden="true" />}
              label="Active readers (DAU / WAU / MAU)"
              value={`${formatNumber(stats.users.active_1d)} / ${formatNumber(stats.users.active_7d)} / ${formatNumber(stats.users.active_30d)}`}
              detail="Profile syncs, rooms, study & activity"
            />
            <KpiCard
              icon={<Library size={16} aria-hidden="true" />}
              label="Spaces & live 3D rooms"
              value={formatNumber(stats.spaces.total)}
              detail={`${formatNumber(stats.spaces.active_rooms)} active rooms · ${formatNumber(stats.spaces.online_users)} online now`}
              badge={stats.spaces.archived > 0 ? `${stats.spaces.archived} archived` : undefined}
            />
            <KpiCard
              icon={<BookOpen size={16} aria-hidden="true" />}
              label="Books & ToC coverage"
              value={formatNumber(stats.catalog.live_books)}
              detail={`${formatNumber(stats.catalog.editions)} editions · ${stats.catalog.toc_coverage_pct.toFixed(1)}% with ToC`}
              badge={stats.catalog.trashed_books > 0 ? `${stats.catalog.trashed_books} in trash` : undefined}
            />
            <KpiCard
              icon={<HardDrive size={16} aria-hidden="true" />}
              label="Live PDFs & storage"
              value={formatBytes(stats.storage.total_pdf_bytes)}
              detail={`${formatNumber(stats.storage.live_pdfs)} PDFs (${formatNumber(stats.storage.drive_pdfs)} Drive · ${formatNumber(stats.storage.s3_pdfs)} S3)`}
            />
            <KpiCard
              icon={<Clock size={16} aria-hidden="true" />}
              label="Study hours"
              value={`${(stats.study.total_seconds / 3600).toFixed(1)} h`}
              detail={`${stats.study.hours_in_range.toFixed(1)} h in ${range} · ${formatNumber(stats.study.completed_sessions)} sessions`}
            />
            <KpiCard
              icon={<ShieldAlert size={16} aria-hidden="true" />}
              label="Cleanup queue"
              value={formatNumber(cleanupAlerts)}
              detail={`${formatNumber(stats.storage.cleanup_needed_pdfs)} cleanup · ${formatNumber(stats.storage.expired_pending_pdfs)} expired · ${formatNumber(stats.storage.retiring_covers)} covers`}
              tone={cleanupAlerts > 0 ? "warning" : "accent"}
            />
            <KpiCard
              icon={<HardDrive size={16} aria-hidden="true" />}
              label="Live covers"
              value={formatNumber(stats.storage.live_covers)}
              detail={`${formatBytes(stats.storage.cover_bytes)} stored`}
            />
          </section>

          <section className="rounded-xl border border-line bg-surface p-4 shadow-[var(--shelf-shadow-sm)] sm:p-5">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-semibold text-ink">Storage footprint breakdown</h3>
                <p className="text-xs text-muted">Google Drive vs object storage PDFs and active covers</p>
              </div>
              <span className="text-sm font-semibold text-ink tabular-nums">
                {formatBytes(stats.storage.total_pdf_bytes + stats.storage.cover_bytes)} total
              </span>
            </div>
            <StorageSplitBar
              driveBytes={stats.storage.drive_pdf_bytes}
              s3Bytes={stats.storage.s3_pdf_bytes}
              coverBytes={stats.storage.cover_bytes}
            />
          </section>

          <section className="grid gap-4 lg:grid-cols-2">
            <AreaTrendChart
              title="Daily active users"
              subtitle="Unique non-deleted profiles active per UTC day"
              data={stats.series.map((d) => ({ date: d.date, value: d.active_users }))}
              color="#82c4a0"
              unit="users"
              summaryMode="avg"
            />
            <AreaTrendChart
              title="New sign-ups"
              subtitle="Verified Shelf profiles created per UTC day"
              data={stats.series.map((d) => ({ date: d.date, value: d.new_users }))}
              color="#cfa25b"
              unit="signups"
            />
            <DualBarChart
              title="Catalog & space growth"
              subtitle="New books and shared spaces created daily"
              data={stats.series.map((d) => ({ date: d.date, primary: d.books_added, secondary: d.new_spaces }))}
              primaryLabel="Books"
              secondaryLabel="Spaces"
              primaryColor="#82c4a0"
              secondaryColor="#8daed9"
            />
            <AreaTrendChart
              title="Completed study minutes"
              subtitle="Total focused study duration logged across Shelf"
              data={stats.series.map((d) => ({ date: d.date, value: d.study_minutes }))}
              color="#8daed9"
              unit="min"
            />
          </section>
        </>
      ) : null}
    </div>
  );
}

function KpiCard({
  icon,
  label,
  value,
  detail,
  badge,
  tone = "default",
}: {
  icon: ReactNode;
  label: string;
  value: string;
  detail: string;
  badge?: string;
  tone?: "default" | "accent" | "warning";
}) {
  return (
    <article className="flex flex-col justify-between gap-3 rounded-xl border border-line bg-surface p-4 shadow-[var(--shelf-shadow-sm)]">
      <div className="flex items-start justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-muted">
          <span className={tone === "warning" ? "text-[var(--shelf-warning-text)]" : tone === "accent" ? "text-accent" : "text-muted"}>
            {icon}
          </span>
          {label}
        </span>
        {badge ? (
          <span
            className={
              tone === "warning"
                ? "rounded-full border border-[var(--shelf-warning-border)] bg-[var(--shelf-warning-soft)] px-2 py-0.5 text-[10px] font-medium text-[var(--shelf-warning-text)]"
                : "rounded-full border border-line bg-canvas px-2 py-0.5 text-[10px] font-medium text-muted"
            }
          >
            {badge}
          </span>
        ) : null}
      </div>
      <div>
        <p className="font-serif text-3xl leading-none tracking-tight text-ink tabular-nums">{value}</p>
        <p className="mt-2 text-xs text-muted tabular-nums">{detail}</p>
      </div>
    </article>
  );
}
