import { GroupStudy } from "./GroupStudy";
import { useStudy } from "./StudyScope";
import { useToast } from "@/ui/Toast";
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
                active ? "border-accent text-ink" : "border-transparent text-muted hover:text-ink",
              )}
            >
              <Icon size={14} aria-hidden="true" />
              <span>{item.label}</span>
            </button>
          );
        })}
      </div>

      {tab === "timer" && <GroupStudy key={spaceId} />}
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

export function WorkspaceStudyPanel({ initialTab }: { initialTab: StudyTab }) {
  const study = useStudy();
  const { showToast } = useToast();
  const [leaderboardRefreshKey, setLeaderboardRefreshKey] = useState(0);
  if (!study) return null;
  const { timer: studyTimer, spaceId, userId, books } = study;
  return (
    <StudyPanel
      initialTab={initialTab}
      spaceId={spaceId}
      currentUserId={userId}
      session={studyTimer.session}
      elapsedSeconds={studyTimer.elapsedSeconds}
      shareStudyTime={studyTimer.shareStudyTime}
      history={studyTimer.history.slice(0, 10)}
      books={books.map(({ id, title }) => ({ id, title }))}
      busy={studyTimer.busy || studyTimer.loading}
      error={studyTimer.error}
      refreshKey={leaderboardRefreshKey}
      onStart={(label, bookId) => studyTimer.start(label, bookId)}
      onPause={() => studyTimer.pause()}
      onResume={() => studyTimer.resume()}
      onFinish={async () => {
        const finished = await studyTimer.finish();
        if (finished) {
          setLeaderboardRefreshKey((k) => k + 1);
          showToast("Study session saved");
        }
        return finished;
      }}
      onDelete={async (sessionId) => {
        const deleted = await studyTimer.remove(sessionId);
        if (deleted) {
          setLeaderboardRefreshKey((k) => k + 1);
          showToast("Study session removed");
        }
        return deleted;
      }}
      onTogglePrivacy={async (nextShare) => {
        const updated = await studyTimer.setPrivacy(nextShare);
        if (updated !== null) {
          setLeaderboardRefreshKey((k) => k + 1);
          showToast(updated ? "Sharing study totals on leaderboards" : "Study time set to private");
        }
        return updated;
      }}
    />
  );
}
