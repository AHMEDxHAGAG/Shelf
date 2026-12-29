import { meetingTime, type ClubSession } from "./group";
import { useStudy } from "./StudyScope";

export function MeetingBanner({ meeting }: { meeting: ClubSession }) {
  return (
    <span className="block min-w-0 text-xs font-normal [overflow-wrap:anywhere]">
      <span className="block font-medium">Next book club · {meetingTime(meeting.starts_at)}</span>
      <span dir="auto">
        {meeting.title} · {meeting.chapter}
      </span>
    </span>
  );
}

export function NextClubSession({ onOpen }: { onOpen?: () => void }) {
  const meeting = useStudy()?.group.room?.sessions[0];
  if (!meeting) return null;
  return onOpen ? (
    <button
      type="button"
      className="my-2 block w-full rounded-lg border border-line bg-surface p-3 text-start hover:border-accent"
      onClick={onOpen}
    >
      <MeetingBanner meeting={meeting} />
      <span className="text-xs text-accent">View schedule and RSVP</span>
    </button>
  ) : (
    <MeetingBanner meeting={meeting} />
  );
}
