import { useEffect, useState } from "react";
import { BookOpen, Check, ChevronRight, Trophy, Users } from "lucide-react";
import { api } from "@/api/client";
import { Switch } from "@/ui/Switch";
import { useToast } from "@/ui/Toast";
import { ReaderPopup } from "@/features/library/ReaderTools";
import { ReadingGoalsCard, type GoalsSummary } from "@/features/goals/ReadingGoalsCard";
import { SpaceStudyLeaderboard } from "./SpaceStudyLeaderboard";
import { formatClock, formatDurationSummary, type StudySession } from "./format";
import type { StudyControlsProps } from "./StudyControls";
import { GroupStudy } from "./GroupStudy";
import { useStudy } from "./StudyScope";

export function focusTotals(history: StudySession[], now = new Date()) {
  const day = new Date(now).setHours(0, 0, 0, 0);
  const monday = new Date(day).setDate(now.getDate() - ((now.getDay() + 6) % 7));
  let today = 0,
    week = 0;
  for (const session of history) {
    const finished = Date.parse(session.updated_at);
    if (finished >= day) today += session.elapsed_seconds;
    if (finished >= monday) week += session.elapsed_seconds;
  }
  return { today, week };
}

function Goal({ label, seconds, minutes }: { label: string; seconds: number; minutes: number }) {
  const goal = minutes * 60;
  return (
    <div className="flex-1">
      <div className="flex items-center gap-1">
        <span>{label}</span>
        {seconds >= goal && <Check size={14} className="text-accent" aria-label="Goal reached" />}
      </div>
      <div className="my-1 tabular-nums text-muted">
        {formatDurationSummary(seconds)} / {formatDurationSummary(goal)}
      </div>
      <progress
        aria-label={label + " focus"}
        className="block h-1.5 w-full accent-accent"
        value={Math.min(seconds, goal)}
        max={goal}
      />
    </div>
  );
}

function Progress({ userId, history }: { userId: string; history: StudySession[] }) {
  const key = "shelf.focus-minutes." + userId;
  const [daily, setDaily] = useState(() => {
    try {
      const saved = Number(localStorage.getItem(key));
      if ([25, 50, 100, 180].includes(saved)) return saved;
    } catch {
      /* Storage is optional. */
    }
    return 50;
  });
  const [goals, setGoals] = useState<GoalsSummary | null>();
  useEffect(() => {
    const controller = new AbortController();
    api.GET("/me/reading-goals", { signal: controller.signal, cache: "no-store" }).then(
      ({ data }) => {
        if (!controller.signal.aborted) setGoals(data ?? null);
      },
      () => {
        if (!controller.signal.aborted) setGoals(null);
      },
    );
    return () => controller.abort();
  }, []);
  const { today, week } = focusTotals(history);

  return (
    <div className="space-y-3">
      <label className="flex items-center justify-between gap-2">
        Daily focus goal
        <select
          aria-label="Daily focus goal on this device"
          className="rounded-lg border border-line bg-surface px-2 py-1.5"
          value={daily}
          onChange={({ target }) => {
            setDaily(Number(target.value));
            try {
              localStorage.setItem(key, target.value);
            } catch {
              /* Use in memory. */
            }
          }}
        >
          {[25, 50, 100, 180].map((m) => (
            <option key={m} value={m}>
              {m} min
            </option>
          ))}
        </select>
      </label>
      <div className="flex gap-4">
        <Goal label="Today" seconds={today} minutes={daily} />
        <Goal label="This week" seconds={week} minutes={daily * 7} />
      </div>
      <p className="text-[11px] text-muted">
        {history.length >= 100 ? "Last 100 completed sessions" : "Completed sessions"} across all spaces ·
        Weeks start Monday
      </p>
      {goals ? (
        <details>
          <summary className="cursor-pointer py-2 text-accent">
            {goals.current_streak_days}-day streak · {goals.finished_this_year}
            {goals.target_books ? " / " + goals.target_books : ""} books this year · Reading goal
          </summary>
          <ReadingGoalsCard summary={goals} onSummaryChange={setGoals} />
        </details>
      ) : (
        <p>{goals === undefined ? "Loading reading goal…" : "Reading goal unavailable"}</p>
      )}
    </div>
  );
}

const button = "min-h-9 rounded-lg border border-line px-3 text-xs font-medium disabled:opacity-50";
export default function StudyPopover({
  bookId,
  onSwitchBook,
  onDismiss,
}: StudyControlsProps & { onDismiss(): void }) {
  const study = useStudy();
  const { showToast } = useToast();
  const [duration, setDuration] = useState("25");
  const [custom, setCustom] = useState(false);
  const [leaderboard, setLeaderboard] = useState(false);
  if (!study) return null;
  const { userId, timer, spaceId, books, studying, reached, targetMinutes } = study;
  const { session, busy, loading, elapsedSeconds, shareStudyTime } = timer;
  const current = session ? session.book_id : bookId;
  const book = books.find((b) => b.id === current);
  const linked = book && book.id !== bookId;
  const running = session?.status === "running";
  const start = async () => {
    const started = await timer.start(duration ? `Focus · ${Number(duration)} min` : "", bookId);
    if (started) {
      onDismiss();
      showToast("Study started");
    }
  };
  return (
    <ReaderPopup title="Study" onDismiss={onDismiss}>
      <div
        data-study-controls=""
        className="min-h-0 space-y-4 overflow-auto overscroll-contain bg-canvas px-5 py-4 text-ink"
      >
        {timer.error && (
          <div role="alert">
            {timer.error}{" "}
            <button
              type="button"
              className="underline"
              disabled={busy || loading}
              onClick={() => void timer.refresh()}
            >
              Refresh
            </button>
          </div>
        )}
        <div className="space-y-3 text-center">
          {book && (
            <button
              type="button"
              disabled={!linked}
              onClick={() => {
                onDismiss();
                (onSwitchBook ?? study.openBook)(book.id);
              }}
              className="mx-auto flex max-w-full items-center gap-1.5 text-accent"
            >
              <BookOpen size={14} className="shrink-0" />
              <span className="truncate" dir="auto">
                {book.title}
              </span>
              {linked && <ChevronRight size={14} />}
            </button>
          )}
          {session ? (
            <>
              <div role="timer" aria-live="off" className="text-4xl font-medium tracking-tight tabular-nums">
                {formatClock(elapsedSeconds)}
              </div>
              <div className="break-words text-sm">
                {running ? "In focus" : "Paused"}
                {session.label && " · " + session.label}
              </div>
              {targetMinutes > 0 && (
                <progress
                  aria-label="Focus session"
                  className="h-1.5 w-full accent-accent"
                  value={Math.min(elapsedSeconds, targetMinutes * 60)}
                  max={targetMinutes * 60}
                />
              )}
              {reached && (
                <p role="status">Target reached. Pause for a {targetMinutes >= 50 ? 10 : 5}-minute break.</p>
              )}
              <div className="flex justify-center gap-2">
                {!session.sprint_id && <button
                  className={button}
                  type="button"
                  disabled={busy || loading}
                  onClick={() => void (running ? timer.pause() : timer.resume())}
                >
                  {running ? "Pause" : "Resume"}
                </button>}
                <button
                  className={button}
                  type="button"
                  disabled={busy || loading}
                  onClick={async () => {
                    if (await timer.finish()) {
                      onDismiss();
                      showToast("Study session saved");
                    }
                  }}
                >
                  Finish
                </button>
              </div>
            </>
          ) : (
            <form
              className="space-y-3"
              onSubmit={(e) => {
                e.preventDefault();
                e.stopPropagation();
                void start();
              }}
            >
              <div className="grid grid-cols-2 gap-1.5 min-[400px]:grid-cols-4">
                {[
                  ["25", "25 min"],
                  ["50", "50 min"],
                  ["", "Open"],
                  ["custom", "Custom"],
                ].map(([value, label]) => (
                  <button
                    key={value}
                    className={button + " aria-pressed:border-accent aria-pressed:text-accent"}
                    type="button"
                    aria-pressed={custom ? value === "custom" : duration === value}
                    onClick={() => {
                      setCustom(value === "custom");
                      setDuration(value === "custom" ? "30" : value!);
                    }}
                  >
                    {label}
                  </button>
                ))}
              </div>
              {custom && (
                <label>
                  Focus minutes{" "}
                  <input
                    type="number"
                    min={1}
                    max={180}
                    required
                    value={duration}
                    onChange={(e) => setDuration(e.target.value)}
                    className="w-20 rounded-md border border-line bg-surface p-2"
                  />
                </label>
              )}
              <button
                type="submit"
                className="block min-h-10 w-full rounded-lg bg-accent hover:bg-accent-hover! font-semibold text-canvas disabled:opacity-50"
                disabled={busy || loading}
              >
                Start focus
              </button>
            </form>
          )}
          {studying > 0 && (
            <div className="inline-flex items-center gap-1.5 text-xs text-muted">
              <Users size={14} />
              {studying} {studying === 1 ? "other reader" : "other readers"} studying here
            </div>
          )}
        </div>

        <GroupStudy key={spaceId} />

        <div className="flex gap-5 border-y border-line py-1">
          <button
            className="py-2 aria-pressed:text-accent"
            type="button"
            aria-pressed={!leaderboard}
            onClick={() => setLeaderboard(false)}
          >
            My goals
          </button>
          <button
            className="inline-flex items-center gap-1.5 py-2 aria-pressed:text-accent"
            type="button"
            aria-pressed={leaderboard}
            onClick={() => setLeaderboard(true)}
          >
            <Trophy size={14} /> Leaderboard
          </button>
        </div>
        {leaderboard ? (
          <SpaceStudyLeaderboard
            currentUserId={userId}
            spaceId={spaceId}
            refreshKey={Number(shareStudyTime)}
          />
        ) : (
          <Progress userId={userId} history={timer.history} />
        )}
        <div className="flex items-center justify-between gap-4 border-t border-line pt-3">
          <span>
            Share study time on leaderboards
            <small className="block text-muted">Each space sees only its own totals.</small>
          </span>
          <Switch
            ariaLabel="Share study time on leaderboards"
            checked={shareStudyTime}
            disabled={busy || loading}
            onToggle={() => void timer.setPrivacy(!shareStudyTime)}
          />
        </div>
      </div>
    </ReaderPopup>
  );
}
