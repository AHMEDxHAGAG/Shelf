import { useState, type FormEvent } from "react";
import { CheckCircle2, Eye, EyeOff, Pause, Play, Square, Timer } from "lucide-react";
import { Button, ErrorBanner } from "@/ui";
import { formatClock, formatDurationSummary, type StudySession } from "./format";

export interface StudyTimerPanelProps {
  session: StudySession | null;
  elapsedSeconds: number;
  shareStudyTime: boolean;
  history: StudySession[];
  busy: boolean;
  error?: string;
  onStart: (label: string) => Promise<unknown>;
  onPause: () => Promise<unknown>;
  onResume: () => Promise<unknown>;
  onFinish: () => Promise<unknown>;
  onTogglePrivacy: (nextShare: boolean) => Promise<unknown>;
}

export function StudyTimerPanel({
  session,
  elapsedSeconds,
  shareStudyTime,
  history,
  busy,
  error,
  onStart,
  onPause,
  onResume,
  onFinish,
  onTogglePrivacy,
}: StudyTimerPanelProps) {
  const [label, setLabel] = useState("");

  async function handleStart(event: FormEvent) {
    event.preventDefault();
    const created = await onStart(label);
    if (created) {
      setLabel("");
    }
  }

  const isRunning = session?.status === "running";
  const isPaused = session?.status === "paused";

  return (
    <div className="space-y-5">
      {error && <ErrorBanner message={error} />}

      <section
        aria-label="Active study timer"
        className="rounded-xl border border-line bg-canvas/70 p-4 transition-colors duration-150 reduce-motion"
      >
        <div className="flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 text-xs font-semibold tracking-wide text-muted uppercase">
            <Timer size={14} className="text-accent" aria-hidden="true" />
            {isRunning ? "Studying now" : isPaused ? "Paused" : "Ready to study"}
          </span>
          {session && (
            <span
              className={
                isRunning
                  ? "inline-flex items-center gap-1.5 rounded-full bg-accent/12 px-2.5 py-0.5 text-[11px] font-semibold text-accent"
                  : "inline-flex items-center gap-1.5 rounded-full bg-line/70 px-2.5 py-0.5 text-[11px] font-semibold text-muted"
              }
            >
              <span
                aria-hidden="true"
                className={isRunning ? "h-1.5 w-1.5 rounded-full bg-accent animate-pulse" : "h-1.5 w-1.5 rounded-full bg-muted"}
              />
              {isRunning ? "Running" : "Paused"}
            </span>
          )}
        </div>

        <div
          aria-live="off"
          className="mt-3 font-mono text-4xl font-semibold tracking-tight text-ink tabular-nums"
        >
          {formatClock(elapsedSeconds)}
        </div>

        {session ? (
          <div className="mt-3 space-y-3">
            <p className="text-sm font-medium text-ink">
              {session.label ? session.label : <span className="text-muted italic">Untitled study session</span>}
            </p>
            <div className="flex flex-wrap items-center gap-2">
              {isRunning ? (
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={busy}
                  onClick={() => void onPause()}
                >
                  <Pause size={14} aria-hidden="true" />
                  Pause
                </Button>
              ) : (
                <Button
                  size="sm"
                  variant="primary"
                  disabled={busy}
                  onClick={() => void onResume()}
                >
                  <Play size={14} aria-hidden="true" />
                  Resume
                </Button>
              )}
              <Button
                size="sm"
                variant="danger"
                disabled={busy}
                onClick={() => void onFinish()}
              >
                <Square size={13} aria-hidden="true" />
                Finish
              </Button>
            </div>
          </div>
        ) : (
          <form onSubmit={(e) => void handleStart(e)} className="mt-4 flex flex-col gap-2.5 sm:flex-row">
            <input
              type="text"
              aria-label="Study session name"
              maxLength={120}
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              placeholder="What are you studying? (private)"
              className="h-10 min-w-0 flex-1 rounded-lg border border-line bg-surface px-3 text-sm text-ink placeholder:text-muted/75 focus:border-accent focus:outline-none"
            />
            <Button type="submit" size="sm" variant="primary" disabled={busy}>
              <Play size={14} aria-hidden="true" />
              Start
            </Button>
          </form>
        )}
      </section>

      <section
        aria-label="Leaderboard privacy"
        className="flex items-center justify-between gap-3 rounded-xl border border-line bg-surface px-4 py-3"
      >
        <div className="min-w-0">
          <p className="text-sm font-medium text-ink">Share study time on leaderboards</p>
          <p className="text-xs text-muted">
            Only your total time appears. Session names stay private.
          </p>
        </div>
        <Button
          size="sm"
          variant={shareStudyTime ? "secondary" : "ghost"}
          role="switch"
          aria-checked={shareStudyTime}
          aria-label="Share study time on leaderboards"
          disabled={busy}
          onClick={() => void onTogglePrivacy(!shareStudyTime)}
          className="shrink-0"
        >
          {shareStudyTime ? (
            <>
              <Eye size={14} className="text-accent" aria-hidden="true" />
              Sharing
            </>
          ) : (
            <>
              <EyeOff size={14} className="text-muted" aria-hidden="true" />
              Hidden
            </>
          )}
        </Button>
      </section>

      <section aria-label="Recent study sessions" className="space-y-2">
        <h3 className="text-xs font-semibold tracking-wide text-muted uppercase">
          Recent sessions
        </h3>
        {history.length === 0 ? (
          <p className="rounded-xl border border-dashed border-line px-4 py-5 text-center text-xs text-muted">
            No completed study sessions yet. Start a timer above to log your first session.
          </p>
        ) : (
          <ul className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-surface">
            {history.map((item) => (
              <li key={item.id} className="flex items-center justify-between gap-3 px-4 py-2.5">
                <div className="flex min-w-0 items-center gap-2.5">
                  <CheckCircle2 size={14} className="shrink-0 text-accent" aria-hidden="true" />
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium text-ink">
                      {item.label || "Untitled study session"}
                    </p>
                    <p className="text-[11px] text-muted">
                      {new Date(item.updated_at).toLocaleDateString(undefined, {
                        month: "short",
                        day: "numeric",
                      })}
                    </p>
                  </div>
                </div>
                <span className="shrink-0 font-mono text-xs font-semibold text-ink tabular-nums">
                  {formatDurationSummary(item.accumulated_seconds)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
