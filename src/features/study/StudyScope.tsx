import { createContext, useContext, useEffect, useRef, type ReactNode } from "react";
import { useToast } from "@/ui/Toast";
import type { StudyBookOption } from "./StudyTimerPanel";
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
    <StudyContext.Provider value={{ ...workspace, timer, targetMinutes, reached }}>
      {children}
    </StudyContext.Provider>
  );
}
