import { lazy, Suspense, useState } from "react";
import { Check, Pause, Play, Square, Timer } from "lucide-react";
import { useToast } from "@/ui/Toast";
import { formatClock } from "./format";
import { useStudy } from "./StudyScope";

const StudyPopover = lazy(() => import("./StudyPopover"));

export function StudyMenuLabel() {
  const timer = useStudy()?.timer;
  return timer?.session ? (
    <>Study timer · {formatClock(timer.elapsedSeconds)}</>
  ) : (
    <>Study timer &amp; leaderboard</>
  );
}

export interface StudyControlsProps {
  bookId?: string;
  onSwitchBook?: (id: string) => void;
}

const action =
  "grid h-8 w-8 shrink-0 place-items-center rounded-full hover:bg-current/10 focus-visible:outline-2 disabled:opacity-50";

export function StudyControls(props: StudyControlsProps) {
  const study = useStudy();
  const { showToast } = useToast();
  const [open, setOpen] = useState(false);
  if (!study) return null;
  const { timer, reached } = study;
  const sprint = study.group.clock;
  const showClock = sprint && (!timer.session || timer.session.sprint_id === study.group.room?.sprint?.id);
  const { session, elapsedSeconds, busy, loading } = timer;
  const running = session?.status === "running";
  const label = !session ? "Start study timer" : running ? "Pause study timer" : "Resume study timer";
  const clock = formatClock(elapsedSeconds);
  const toggle = async () => {
    const changed = await (!session
      ? timer.start("", props.bookId)
      : running
        ? timer.pause()
        : timer.resume());
    if (!changed) setOpen(true);
    else showToast(!session ? "Study started" : running ? "Study paused" : "Study resumed");
  };

  return (
    <div
      data-study-controls=""
      className="inline-flex shrink-0 items-center rounded-full border border-current/15 text-xs"
    >
      {!session?.sprint_id && <button
        type="button"
        aria-label={label}
        title={label}
        className={action}
        disabled={busy || loading}
        onClick={() => void toggle()}
      >
        {running ? <Pause size={14} /> : <Play size={14} />}
      </button>}
      <button
        type="button"
        aria-label="Study timer, goals and leaderboard"
        aria-haspopup="dialog"
        aria-expanded={open}
        className="inline-flex h-8 items-center gap-1 rounded-full pe-2 hover:bg-current/10 focus-visible:outline-2"
        title="Study timer, goals and leaderboard"
        onClick={() => setOpen(true)}
      >
        {reached && <Check size={14} className="text-emerald-400" aria-label="Focus target reached" />}
        {showClock ? (
          <span role="timer" aria-live="off" className="ps-2 tabular-nums whitespace-nowrap">
            {sprint.phase} {formatClock(sprint.seconds).slice(3)}
          </span>
        ) : session ? (
          <span role="timer" aria-live="off" className="tabular-nums">
            {elapsedSeconds < 3600 ? clock.slice(3) : clock}
          </span>
        ) : (
          <>
            <Timer size={15} />
            <span className="hidden min-[1280px]:inline">Study</span>
          </>
        )}
      </button>
      {session && (
        <button
          type="button"
          className={action + " max-lg:hidden"}
          aria-label="Finish study session"
          title="Finish study session"
          disabled={busy || loading}
          onClick={async () => {
            if (await timer.finish()) showToast("Study session saved");
            else setOpen(true);
          }}
        >
          <Square size={12} />
        </button>
      )}
      {open && (
        <Suspense
          fallback={
            <span role="status" className="sr-only">
              Opening study timer…
            </span>
          }
        >
          <StudyPopover {...props} onDismiss={() => setOpen(false)} />
        </Suspense>
      )}
    </div>
  );
}
