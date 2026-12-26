import { useState, type FormEvent } from "react";
import { Flame, Target } from "lucide-react";
import { ApiError, api } from "@/api/client";
import type { components } from "@/api/generated/schema";
import { Button, ErrorBanner } from "@/ui";

export type GoalsSummary = components["schemas"]["GoalsSummary"];
export type ReadingRun = components["schemas"]["ReadingRun"];

const MONTH_LABELS = ["J", "F", "M", "A", "M", "J", "J", "A", "S", "O", "N", "D"] as const;

export interface ReadingGoalsCardProps {
  summary: GoalsSummary | null;
  onSummaryChange: (next: GoalsSummary) => void;
}

export function ReadingGoalsCard({ summary, onSummaryChange }: ReadingGoalsCardProps) {
  const [editing, setEditing] = useState(false);
  const [targetInput, setTargetInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!summary) return null;

  const target = summary.target_books;
  const pct = target && target > 0 ? Math.min(100, Math.round((summary.finished_this_year / target) * 100)) : 0;
  const monthlyCounts = Array.isArray(summary.monthly_counts) ? summary.monthly_counts : [];
  const maxMonth = Math.max(1, ...monthlyCounts.map((m) => m.count));

  async function handleSaveGoal(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!summary || busy) return;
    const parsed = Number.parseInt(targetInput, 10);
    if (!Number.isFinite(parsed) || parsed < 1 || parsed > 1000) {
      setError("Enter a goal between 1 and 1,000 books.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const { data, response } = await api.PUT("/me/reading-goals/{year}", {
        params: { path: { year: summary.year } },
        body: { target_books: parsed },
        cache: "no-store",
      });
      if (response.status !== 200 || !data) {
        throw new ApiError(response, { code: "unexpected_response", message: "Unable to save goal." });
      }
      onSummaryChange({
        ...summary,
        target_books: data.target_books,
        goals: [data, ...summary.goals.filter((g) => g.year !== data.year)],
      });
      setEditing(false);
    } catch (cause: unknown) {
      setError(cause instanceof ApiError ? cause.message : "Unable to save reading goal.");
    } finally {
      setBusy(false);
    }
  }

  async function handleClearGoal() {
    if (!summary || busy) return;
    setBusy(true);
    setError(null);
    try {
      await api.DELETE("/me/reading-goals/{year}", {
        params: { path: { year: summary.year } },
        cache: "no-store",
      });
      onSummaryChange({
        ...summary,
        target_books: null,
        goals: summary.goals.filter((g) => g.year !== summary.year),
      });
      setEditing(false);
    } catch (cause: unknown) {
      setError(cause instanceof ApiError ? cause.message : "Unable to clear goal.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section
      aria-label="Reading goals and cadence"
      className="rounded-2xl border border-line/85 bg-surface/80 p-4 sm:p-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Target className="h-4 w-4 text-accent" aria-hidden="true" />
          <h2 className="font-serif text-lg font-medium tracking-[-0.015em] text-ink">
            {summary.year} reading goal
          </h2>
        </div>

        <div className="flex items-center gap-2">
          {summary.current_streak_days > 0 ? (
            <span className="inline-flex items-center gap-1 rounded-full border border-[var(--shelf-warning-border)] bg-[var(--shelf-warning-soft)] px-2.5 py-0.5 text-xs font-medium text-warning-text tabular-nums">
              <Flame className="h-3 w-3" aria-hidden="true" />
              {summary.current_streak_days}d streak
            </span>
          ) : null}
          {!editing ? (
            <Button
              type="button"
              size="sm"
              variant="secondary"
              onClick={() => {
                setTargetInput(target ? String(target) : "12");
                setError(null);
                setEditing(true);
              }}
              className="min-h-8 px-2.5 text-xs"
            >
              {target ? "Edit goal" : "Set goal"}
            </Button>
          ) : null}
        </div>
      </div>

      {error ? <ErrorBanner message={error} onDismiss={() => setError(null)} className="mt-3" /> : null}

      {editing ? (
        <form onSubmit={(event) => void handleSaveGoal(event)} className="mt-3 flex flex-wrap items-center gap-2">
          <label className="text-xs text-muted" htmlFor="reading-goal-target">
            Books in {summary.year}
          </label>
          <input
            id="reading-goal-target"
            type="number"
            min={1}
            max={1000}
            value={targetInput}
            onChange={(event) => setTargetInput(event.target.value)}
            className="h-8 w-24 rounded-lg border border-line bg-canvas px-2.5 text-xs text-ink tabular-nums focus:border-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
          />
          <Button type="submit" size="sm" variant="primary" disabled={busy} className="h-8 px-3 text-xs">
            Save
          </Button>
          {target ? (
            <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => void handleClearGoal()} className="h-8 px-2 text-xs text-danger-text">
              Clear
            </Button>
          ) : null}
          <Button type="button" size="sm" variant="ghost" onClick={() => setEditing(false)} className="h-8 px-2 text-xs">
            Cancel
          </Button>
        </form>
      ) : target ? (
        <div className="mt-3 space-y-1.5">
          <div className="flex items-baseline justify-between gap-2 text-xs">
            <span className="font-medium text-ink tabular-nums">
              {summary.finished_this_year} of {target} books finished
            </span>
            <span className="text-muted tabular-nums">{pct}%</span>
          </div>
          <div className="h-2 overflow-hidden rounded-full bg-canvas" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
            <div className="h-full rounded-full bg-accent transition-all duration-300" style={{ width: `${pct}%` }} />
          </div>
        </div>
      ) : (
        <p className="mt-2 text-xs text-muted tabular-nums">
          {summary.finished_this_year} {summary.finished_this_year === 1 ? "book" : "books"} finished in {summary.year}. Set a yearly target to track your pace.
        </p>
      )}

      {/* Compact monthly cadence bars */}
      <div className="mt-4 flex items-end justify-between gap-1 pt-1" aria-label={`Monthly finishes in ${summary.year}`}>
        {summary.monthly_counts.map((entry, idx) => {
          const heightPct = entry.count > 0 ? Math.max(18, Math.round((entry.count / maxMonth) * 100)) : 8;
          return (
            <div key={entry.month} className="flex flex-1 flex-col items-center gap-1" title={`${MONTH_LABELS[idx]}: ${entry.count}`}>
              <div className="flex h-10 w-full items-end justify-center">
                <div
                  className={entry.count > 0 ? "w-full max-w-4 rounded-t bg-accent/85" : "w-full max-w-4 rounded-t bg-line/60"}
                  style={{ height: `${heightPct}%` }}
                />
              </div>
              <span className="text-[10px] text-muted">{MONTH_LABELS[idx]}</span>
            </div>
          );
        })}
      </div>
    </section>
  );
}
