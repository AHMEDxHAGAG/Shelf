import { useCallback, useEffect, useState } from "react";
import { Eye, EyeOff, Trophy } from "lucide-react";
import { api, ApiError } from "@/api/client";
import { Avatar, Button, ErrorBanner, LoadingState } from "@/ui";
import {
  formatDurationSummary,
  type StudyLeaderboardEntry,
  type StudyLeaderboardPeriod,
} from "./format";

export interface SpaceStudyLeaderboardProps {
  spaceId: string;
  currentUserId: string;
  refreshKey?: number;
  onOptIn?: () => Promise<unknown>;
}

export function SpaceStudyLeaderboard({
  spaceId,
  currentUserId,
  refreshKey = 0,
  onOptIn,
}: SpaceStudyLeaderboardProps) {
  const [period, setPeriod] = useState<StudyLeaderboardPeriod>("week");
  const [entries, setEntries] = useState<StudyLeaderboardEntry[]>([]);
  const [viewerOptedIn, setViewerOptedIn] = useState(false);
  const [loading, setLoading] = useState(true);
  const [optingIn, setOptingIn] = useState(false);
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

  async function handleOptIn() {
    if (!onOptIn) return;
    setOptingIn(true);
    try {
      await onOptIn();
      await load();
    } finally {
      setOptingIn(false);
    }
  }

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between gap-2">
        <div
          role="group"
          aria-label="Leaderboard period"
          className="inline-flex rounded-lg border border-line/85 bg-canvas p-0.5"
        >
          {(
            [
              { value: "week", label: "This week" },
              { value: "all", label: "All time" },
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
                    ? "cursor-pointer rounded-md bg-surface px-3 py-1 text-xs font-semibold text-ink shadow-[var(--shelf-shadow-sm)]"
                    : "cursor-pointer rounded-md px-3 py-1 text-xs font-medium text-muted transition-colors hover:text-ink"
                }
              >
                {opt.label}
              </button>
            );
          })}
        </div>
        <span className="text-xs text-muted tabular-nums">
          {entries.length} {entries.length === 1 ? "reader" : "readers"}
        </span>
      </div>

      {!viewerOptedIn && !loading && (
        <div className="flex flex-col gap-2.5 rounded-r-lg border-l-2 border-l-line bg-surface/65 py-3 pl-3.5 pr-4 text-xs text-muted sm:flex-row sm:items-center sm:justify-between sm:gap-4">
          <span className="flex min-w-0 flex-1 items-center gap-2">
            <EyeOff size={14} className="shrink-0" aria-hidden="true" />
            <span>Your study time is private. Only this space&apos;s totals are shared if you opt in.</span>
          </span>
          {onOptIn ? (
            <Button
              size="sm"
              variant="secondary"
              disabled={optingIn}
              onClick={() => void handleOptIn()}
              className="shrink-0 self-start sm:self-auto"
            >
              <Eye size={13} className="text-accent" aria-hidden="true" />
              Share my time
            </Button>
          ) : null}
        </div>
      )}

      {error && <ErrorBanner message={error} onRetry={() => void load()} />}

      {loading ? (
        <LoadingState label="Loading study leaderboard..." />
      ) : error ? null : entries.length === 0 ? (
        <div className="border-t border-b border-line/80 py-10 text-center">
          <Trophy size={18} className="mx-auto mb-2 text-muted/65" aria-hidden="true" />
          <p className="font-serif text-base font-medium text-ink">No study time shared yet</p>
          <p className="mt-1 text-xs text-muted">
            Completed sessions from opted-in members in this space will appear here.
          </p>
        </div>
      ) : (
        <ol className="divide-y divide-line/80 border-t border-b border-line/80">
          {entries.map((entry) => {
            const isSelf = entry.user_id === currentUserId;
            return (
              <li
                key={entry.user_id}
                className={
                  isSelf
                    ? "flex items-center justify-between gap-3 bg-accent/[0.06] px-2 py-3 rounded-md"
                    : "flex items-center justify-between gap-3 px-2 py-3"
                }
              >
                <div className="flex min-w-0 items-center gap-3">
                  <span
                    className={
                      entry.rank === 1
                        ? "w-6 shrink-0 text-center font-serif text-base font-semibold text-[var(--shelf-gold-text)] tabular-nums"
                        : "w-6 shrink-0 text-center font-serif text-sm text-muted tabular-nums"
                    }
                  >
                    {entry.rank}
                  </span>
                  <Avatar name={entry.display_name} avatarUrl={entry.avatar_url} size="sm" />
                  <span dir="auto" className="truncate text-sm font-medium text-ink">
                    {entry.display_name}
                    {isSelf ? (
                      <span className="ml-1.5 text-xs font-normal text-accent">(you)</span>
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

      <p className="text-[11px] text-muted">
        Totals reflect completed study sessions logged inside this space only.
      </p>
    </div>
  );
}
