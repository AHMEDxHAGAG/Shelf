import type { components } from "@/api/generated/schema";

export type StudySession = components["schemas"]["StudySession"];
export type StudyLeaderboardEntry = components["schemas"]["StudyLeaderboardEntry"];
export type StudyLeaderboardPeriod = "all" | "week";

export function formatClock(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const seconds = safe % 60;
  return [hours, minutes, seconds]
    .map((n) => String(n).padStart(2, "0"))
    .join(":");
}

export function formatDurationSummary(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  if (safe === 0) return "0m";
  if (safe < 60) return `${safe}s`;
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  if (hours > 0) {
    return minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`;
  }
  return `${minutes}m`;
}

export function computeLiveElapsedSeconds(
  session: StudySession | null,
  nowMs: number = Date.now(),
): number {
  if (!session) return 0;
  if (session.status !== "running" || !session.last_resumed_at) {
    return Math.max(0, session.elapsed_seconds ?? session.accumulated_seconds);
  }
  const resumedAtMs = Date.parse(session.last_resumed_at);
  if (!Number.isFinite(resumedAtMs)) {
    return Math.max(0, session.elapsed_seconds ?? session.accumulated_seconds);
  }
  const deltaSeconds = Math.max(0, Math.floor((nowMs - resumedAtMs) / 1000));
  return Math.max(0, session.accumulated_seconds + deltaSeconds);
}
