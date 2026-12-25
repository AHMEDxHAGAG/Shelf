import { useState } from "react";
import { Timer, Trophy } from "lucide-react";
import { cx } from "@/ui";
import { handleTabKeys } from "@/ui/tabKeys";
import { SpaceStudyLeaderboard } from "./SpaceStudyLeaderboard";
import { StudyTimerPanel, type StudyBookOption } from "./StudyTimerPanel";
import type { StudySession } from "./format";

export type StudyTab = "timer" | "leaderboard";

export interface StudyPanelProps {
  spaceId: string;
  currentUserId: string;
  initialTab?: StudyTab;
  session: StudySession | null;
  elapsedSeconds: number;
  shareStudyTime: boolean;
  history: StudySession[];
  books?: StudyBookOption[];
  busy: boolean;
  error?: string;
  refreshKey?: number;
  onStart: (label: string, bookId?: string | null) => Promise<unknown>;
  onPause: () => Promise<unknown>;
  onResume: () => Promise<unknown>;
  onFinish: () => Promise<unknown>;
  onDelete: (sessionId: string) => Promise<unknown>;
  onTogglePrivacy: (nextShare: boolean) => Promise<unknown>;
}

export function StudyPanel({
  spaceId,
  currentUserId,
  initialTab = "timer",
  session,
  elapsedSeconds,
  shareStudyTime,
  history,
  books,
  busy,
  error,
  refreshKey = 0,
  onStart,
  onPause,
  onResume,
  onFinish,
  onDelete,
  onTogglePrivacy,
}: StudyPanelProps) {
  const [tab, setTab] = useState<StudyTab>(initialTab);

  return (
    <div className="space-y-5">
      <div
        role="tablist"
        aria-label="Study sections"
        onKeyDown={handleTabKeys}
        className="flex gap-5 border-b border-line/85"
      >
        {(
          [
            { id: "timer", label: "Timer", icon: Timer },
            { id: "leaderboard", label: "Leaderboard", icon: Trophy },
          ] as const
        ).map((item) => {
          const active = tab === item.id;
          const Icon = item.icon;
          return (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setTab(item.id)}
              className={cx(
                "inline-flex cursor-pointer items-center gap-1.5 border-b-2 px-0.5 pb-2.5 text-sm font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent",
                active
                  ? "border-accent text-ink"
                  : "border-transparent text-muted hover:text-ink",
              )}
            >
              <Icon size={14} aria-hidden="true" />
              <span>{item.label}</span>
            </button>
          );
        })}
      </div>

      {tab === "timer" ? (
        <StudyTimerPanel
          session={session}
          elapsedSeconds={elapsedSeconds}
          shareStudyTime={shareStudyTime}
          history={history}
          books={books}
          busy={busy}
          error={error}
          onStart={onStart}
          onPause={onPause}
          onResume={onResume}
          onFinish={onFinish}
          onDelete={onDelete}
          onTogglePrivacy={onTogglePrivacy}
        />
      ) : (
        <SpaceStudyLeaderboard
          spaceId={spaceId}
          currentUserId={currentUserId}
          refreshKey={refreshKey}
          onOptIn={() => onTogglePrivacy(true)}
        />
      )}
    </div>
  );
}
