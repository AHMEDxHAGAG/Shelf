import { useCallback, useEffect, useState } from "react";
import { EyeOff, Trophy } from "lucide-react";
import { api, ApiError } from "@/api/client";
import { Avatar, ErrorBanner, LoadingState } from "@/ui";
import {
  formatDurationSummary,
  type StudyLeaderboardEntry,
  type StudyLeaderboardPeriod,
} from "./format";

export interface SpaceStudyLeaderboardProps {
  spaceId: string;
  currentUserId: string;
  refreshKey?: number;
}

export function SpaceStudyLeaderboard({
  spaceId,
  currentUserId,
  refreshKey = 0,
}: SpaceStudyLeaderboardProps) {
  const [period, setPeriod] = useState<StudyLeaderboardPeriod>("all");
  const [entries, setEntries] = useState<StudyLeaderboardEntry[]>([]);
  const [viewerOptedIn, setViewerOptedIn] = useState(true);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string>();

  const load = useCallback(async () => {
    setLoading(true);
    setError(undefined);
    try {
      const res = await api.GET("/spaces/{spaceId}/study-leaderboard", {
        params: { path: { spaceId }, query: { period } },
      });
      if (res.data) {
        setEntries(res.data.entries);
        setViewerOptedIn(res.data.viewer_opted_in);
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not load study leaderboard.");
    } finally {
      setLoading(false);
    }
  }, [spaceId, period, refreshKey]);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2">
        <div
          role="group"
          aria-label="Leaderboard period"
          className="inline-flex rounded-lg border border-line bg-canvas p-0.5"
        >
          {(
            [
              { value: "all", label: "All time" },
              { value: "week", label: "This week" },
            ] as const
          ).map((opt) => {
            const active = period === opt.value;
            return (
              <button
                key={opt.value}
                type="button"
                aria-pressed={active}
                onClick={() => setPeriod(opt.value)}
                className={
                  active
                    ? "rounded-md bg-surface px-3 py-1 text-xs font-semibold text-ink shadow-[var(--shelf-shadow-sm)]"
                    : "rounded-md px-3 py-1 text-xs font-medium text-muted hover:text-ink"
                }
              >
                {opt.label}
              </button>
            );
          })}
        </div>
        <span className="text-xs text-muted tabular-nums">
          {entries.length} {entries.length === 1 ? "member" : "members"}
        </span>
      </div>

      {!viewerOptedIn && (
        <div className="flex items-start gap-2.5 rounded-xl border border-line bg-canvas/70 px-3.5 py-2.5 text-xs text-muted">
          <EyeOff size={15} className="mt-0.5 shrink-0 text-muted" aria-hidden="true" />
          <span>
            You are opted out of shared leaderboards. Enable sharing in your Study Timer to appear here.
          </span>
        </div>
      )}

      {error && <ErrorBanner message={error} onRetry={() => void load()} />}

      {loading ? (
        <LoadingState label="Loading study leaderboard..." />
      ) : entries.length === 0 ? (
        <div className="rounded-xl border border-dashed border-line px-4 py-8 text-center">
          <Trophy size={20} className="mx-auto mb-2 text-muted/70" aria-hidden="true" />
          <p className="text-sm font-medium text-ink">No study time shared yet</p>
          <p className="mt-1 text-xs text-muted">
            Completed study sessions from opted-in members will appear here.
          </p>
        </div>
      ) : (
        <ol className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-surface">
          {entries.map((entry) => {
            const isSelf = entry.user_id === currentUserId;
            return (
              <li
                key={entry.user_id}
                className={
                  isSelf
                    ? "flex items-center justify-between gap-3 bg-accent/[0.05] px-4 py-3"
                    : "flex items-center justify-between gap-3 px-4 py-3"
                }
              >
                <div className="flex min-w-0 items-center gap-3">
                  <span
                    className={
                      entry.rank === 1
                        ? "inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[var(--shelf-gold-soft)] text-xs font-bold text-[var(--shelf-gold-text)] tabular-nums"
                        : entry.rank <= 3
                          ? "inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-accent/10 text-xs font-bold text-accent tabular-nums"
                          : "inline-flex h-6 w-6 shrink-0 items-center justify-center text-xs font-semibold text-muted tabular-nums"
                    }
                  >
                    #{entry.rank}
                  </span>
                  <Avatar name={entry.display_name} avatarUrl={entry.avatar_url} size="sm" />
                  <span className="truncate text-sm font-medium text-ink">
                    {entry.display_name}
                    {isSelf ? (
                      <span className="ml-1.5 text-xs font-normal text-muted">(you)</span>
                    ) : null}
                  </span>
                </div>
                <span className="shrink-0 font-mono text-xs font-semibold text-ink tabular-nums">
                  {formatDurationSummary(entry.total_seconds)}
                </span>
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}
