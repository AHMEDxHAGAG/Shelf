import { createContext, useContext, useEffect, useRef, type ReactNode } from "react";
import { useToast } from "@/ui/Toast";
import type { StudyBookOption } from "./StudyTimerPanel";
import { useSprintChime, useStudyRoom } from "./useStudyRoom";
import { useStudyTimer } from "./useStudyTimer";

interface Workspace {
  spaceId: string;
  userId: string;
  books: readonly StudyBookOption[];
  studying: number;
  openBook(id: string): void;
}

const StudyContext = createContext<
  | (Workspace & {
      timer: ReturnType<typeof useStudyTimer>;
      group: ReturnType<typeof useStudyRoom>;
      chime: ReturnType<typeof useSprintChime>;
      targetMinutes: number;
      reached: boolean;
    })
  | null
>(null);

export const useStudy = () => useContext(StudyContext);

// The preset label travels with the private session, even after a reload or device switch.
export function focusMinutes(label: string) {
  const value = Number(/^Focus · ([1-9]\d{0,2}) min$/.exec(label)?.[1]);
  return value <= 180 ? value : 0;
}

// Keeping the clock below SpaceWorkspace lets a tick update only timer consumers,
// never the room, active book or PDF renderer.
export function StudyScope({ children, ...workspace }: Workspace & { children: ReactNode }) {
  const timer = useStudyTimer({ spaceId: workspace.spaceId });
  const group = useStudyRoom(workspace.spaceId);
  const chime = useSprintChime(group);

  // Reconcile an opt-in or early finish from another tab on the next room snapshot.
  const synced = useRef<typeof group.room>(undefined);
  useEffect(() => {
    if (!group.room || timer.loading || timer.busy || synced.current === group.room) return;
    synced.current = group.room;
    const joined = group.clock?.phase === "Focus" && group.room.sprint?.joined;
    const local = timer.session?.space_id === workspace.spaceId && timer.session?.sprint_id;
    if ((joined ? group.room.sprint?.id : undefined) !== (local || undefined)) void timer.refresh();
  }, [group.room, group.clock?.phase, timer.loading, timer.busy, timer.session, timer.refresh, workspace.spaceId]);

  const { showToast } = useToast();
  const targetMinutes = focusMinutes(timer.session?.label ?? "");
  const reached = targetMinutes > 0 && timer.elapsedSeconds >= targetMinutes * 60;
  const announced = useRef<string | null>(null);
  const id = timer.session?.id;

  useEffect(() => {
    if (!reached || !id || announced.current === id) return;
    announced.current = id;
    showToast(
      `${targetMinutes} minutes complete. Pause for a ${targetMinutes >= 50 ? 10 : 5}-minute break when ready.`,
    );
  }, [reached, id, targetMinutes, showToast]);

  return (
    <StudyContext.Provider value={{ ...workspace, timer, group, chime, targetMinutes, reached }}>
      {children}
    </StudyContext.Provider>
  );
}
