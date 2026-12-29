import { useEffect, useState } from "react";
import { Flame, Timer } from "lucide-react";
import { api } from "@/api/client";
import { buildSpaceHref } from "@/router/useShelfRoute";
import { Button } from "@/ui";
import type { GoalsSummary } from "../goals/ReadingGoalsCard";
import { MeetingBanner } from "./NextClubSession";
import { useStudyRoom } from "./useStudyRoom";
import { formatClock } from "./format";
import { useStudyTimer } from "./useStudyTimer";

interface Props {
  spaces: readonly { id: string; name: string }[];
  recent: string | null;
}

export function CatalogStudy({ spaces, recent }: Props) {
  const [selection, setSelection] = useState(recent);
  const [goals, setGoals] = useState<GoalsSummary>();
  const spaceId = (spaces.find(s => s.id === selection) ?? spaces[0])?.id;
  const timer = useStudyTimer({ spaceId, includeHistory: false });
  const { session, busy, loading, error } = timer;
  const activeSpace = spaces.find(s => s.id === session?.space_id);
  const running = session?.status === "running";
  const destination = session ? activeSpace?.id : spaceId;
  const next = useStudyRoom(destination, true).room?.sessions[0];

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    void api.GET("/me/reading-goals", { signal, cache: "no-store" }).then(({ data }) => {
      if (data && !signal.aborted) setGoals(data);
    }).catch(() => { /* The timer remains usable if goals are offline. */ });
    return () => controller.abort();
  }, []);

  return (
    <section aria-label="Your study progress" className="mb-7 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line bg-surface p-4 text-sm">
      <div className="grid min-w-0 gap-1">
        <h2 className="flex flex-wrap items-center gap-2 font-medium">
          <Timer aria-hidden size={18} />
          <span role="status">{session ? running ? "Studying" : "Paused" : "Study timer"}</span>
          {session && <span role="timer" aria-live="off" className="tabular-nums">{formatClock(timer.elapsedSeconds)}</span>}
        </h2>
        <a className="inline-flex min-h-11 flex-wrap items-center gap-2 text-ink underline underline-offset-4" href="/profile">
          <Flame size={16} aria-hidden />
          {goals ? (
            <span>{goals.current_streak_days}-day streak · {goals.finished_this_year}
              {goals.target_books ? " / " + goals.target_books : ""} books this year</span>
          ) : "Reading goals"}
        </a>
      </div>
      <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2">
        {session ? (
          <>
            {activeSpace && <a href={buildSpaceHref(activeSpace.id, session.book_id)}
              className="inline-flex min-h-11 min-w-0 items-center underline underline-offset-4 [overflow-wrap:anywhere]">
              {session.book_id ? "Return to book" : activeSpace.name}
            </a>}
            {!session.sprint_id && <Button variant="secondary" disabled={busy} onClick={() => void (running ? timer.pause() : timer.resume())}>
              {running ? "Pause" : "Resume"}
            </Button>}
            <Button variant="secondary" disabled={busy} onClick={() => void timer.finish()}>Finish</Button>
          </>
        ) : (
          <>
            <select className="min-h-11 min-w-0 max-w-full rounded-lg border border-line bg-surface px-3 text-base sm:max-w-48"
              aria-label="Study space" value={spaceId} disabled={busy || loading} onChange={e => setSelection(e.target.value)}>
              {spaces.map(space => <option key={space.id} value={space.id}>{space.name}</option>)}
            </select>
            <Button variant="secondary" disabled={busy || loading} onClick={() => void timer.start("")}>Start studying</Button>
          </>
        )}
        {destination && (
          <a href={buildSpaceHref(destination, null, "study-leaderboard")}
            className="inline-flex min-h-11 items-center px-2 underline underline-offset-4">Leaderboard</a>
        )}
      </div>
      {destination && next && (
        <a href={buildSpaceHref(destination, null, "study-timer")} className="w-full border-t border-line pt-3 text-accent">
          <MeetingBanner meeting={next} />
        </a>
      )}
      {error && <p role="alert" className="w-full text-danger-text">{error} <Button variant="ghost" disabled={busy || loading} onClick={() => void timer.refresh()}>Refresh</Button></p>}
    </section>
  );
}
