import type { components } from "@/api/generated/schema";

export type StudyRoom = components["schemas"]["StudyRoom"];
export type ClubSession = components["schemas"]["ClubSession"];
export type ClubInput = components["schemas"]["BookClubInput"];

export function sprintClock(sprint: StudyRoom["sprint"], now: number) {
  if (!sprint || now >= Date.parse(sprint.break_until)) return null;
  const focusing = now < Date.parse(sprint.focus_until);
  const deadline = Date.parse(focusing ? sprint.focus_until : sprint.break_until);
  return {
    phase: focusing ? "Focus" : "Break",
    seconds: Math.ceil((deadline - now) / 1000),
  };
}

export function meetingTime(startsAt: string) {
  return new Date(startsAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

function calendarText(value: string) {
  return value
    .replace(/\\/g, "\\\\")
    .replace(/\r\n?|\n/g, "\\n")
    .replace(/([,;])/g, "\\$1");
}

function utc(date: Date) {
  return date
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d+Z$/, "Z");
}

// Fold by UTF-8 octets, keeping each code point intact and counting the
// leading continuation space against the iCalendar 75-octet limit.
function fold(line: string) {
  const encoder = new TextEncoder();
  let count = 0;
  let output = "";
  for (const char of line) {
    const size = encoder.encode(char).length;
    if (count + size > 75) {
      output += "\r\n ";
      count = 1;
    }
    output += char;
    count += size;
  }
  return output;
}

export function calendarFile(session: ClubSession, now = new Date()) {
  return [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Shelf//Book club//EN",
    "BEGIN:VEVENT",
    "UID:" + session.id + "@readonshelf.vercel.app",
    "DTSTAMP:" + utc(now),
    "DTSTART:" + utc(new Date(session.starts_at)),
    "DURATION:PT1H",
    ...(session.weekly ? ["RRULE:FREQ=WEEKLY"] : []),
    "SUMMARY:" + calendarText("Book club · " + session.title + " · " + session.chapter),
    "DESCRIPTION:" + calendarText(session.agenda),
    "END:VEVENT",
    "END:VCALENDAR",
    "",
  ]
    .map(fold)
    .join("\r\n");
}
