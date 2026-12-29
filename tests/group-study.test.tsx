import "./setup-jest-dom";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { clearAccessToken, confirmSession, setAccessToken } from "@/api/client";
import { GroupStudy } from "@/features/study/GroupStudy";
import { StudyScope } from "@/features/study/StudyScope";
import { NextClubSession } from "@/features/study/NextClubSession";
import { StudyControls } from "@/features/study/StudyControls";
import { calendarFile, sprintClock, type StudyRoom, type ClubSession } from "@/features/study/group";

afterEach(() => {
  cleanup();
  clearAccessToken();
  vi.unstubAllGlobals();
});

const meeting: ClubSession = {
  id: "meeting-id",
  title: "Emma",
  book_id: "book1",
  chapter: "Chapter I",
  agenda: "Themes",
  starts_at: "2030-03-17T12:00:00Z",
  weekly: true,
  attending: false,
  going: 3,
};
const sprint = {
  id: "clock",
  focus_until: "2030-03-17T12:25:00Z",
  break_until: "2030-03-17T12:30:00Z",
  joined: false,
};

function mount(room: StudyRoom) {
  const token =
    "header." + btoa(JSON.stringify({ sub: "me", exp: Date.now() / 1000 + 600 })).replace(/=+$/, "") + ".sig";
  confirmSession("me", setAccessToken(token, "me"));
  const mutations = vi.fn();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (req: Request) => {
      const path = new URL(req.url).pathname;
      if (req.method !== "GET") {
        mutations(req.method, path, req.body ? await req.json() : null);
        return new Response(null, { status: 204 });
      }
      if (path.endsWith("study-room")) return Response.json(room);
      if (path.endsWith("/study/active")) return Response.json({ session: null, share_study_time: false });
      return Response.json({ sessions: [] });
    }),
  );
  render(
    <StudyScope
      spaceId="room"
      userId="me"
      studying={0}
      books={[{ id: "book1", title: "Emma" }]}
      openBook={vi.fn()}
    >
      <StudyControls />
      <GroupStudy />
      <NextClubSession />
    </StudyScope>,
  );
  return mutations;
}

describe("room study", () => {
  it("computes the focus and break countdown from absolute deadlines, including suspended tabs", () => {
    const end = Date.parse(sprint.focus_until);
    expect(sprintClock(sprint, end - 500)).toEqual({ phase: "Focus", seconds: 1 });
    expect(sprintClock(sprint, end)).toEqual({ phase: "Break", seconds: 300 });
    expect(sprintClock(sprint, end + 300_000)).toBeNull();
  });

  it("keeps a weekly event on its UTC slot and escapes text without splitting UTF-8 characters", () => {
    const file = calendarFile({
      ...meeting,
      title: "🦊".repeat(40),
      agenda: "Hi, all;\r\nEND:VEVENT\nBEGIN:VALARM",
    });
    for (const line of file.split("\r\n"))
      expect(new TextEncoder().encode(line).length).toBeLessThanOrEqual(75);
    expect(file).toContain("DTSTART:20300317T120000Z\r\n");
    expect(file).toContain("RRULE:FREQ=WEEKLY");
    expect(file.replace(/\r\n /g, "")).toContain("🦊".repeat(40));
    expect(file).not.toContain("\r\nBEGIN:VALARM");
    expect(file).toContain("Hi\\, all\\;\\n");
    expect(calendarFile({ ...meeting, weekly: false })).not.toContain("RRULE");
  });

  it("shows a server-aligned clock and lectern banner without enrolling the viewer", async () => {
    const mutations = mount({
      server_time: meeting.starts_at,
      can_schedule: false,
      sessions: [meeting],
      sprint,
    });
    await screen.findByText("Join sprint");
    expect(screen.getByText(/Next book club/)).toBeInTheDocument();
    expect(screen.getByText(/Focus 25:00/)).toBeInTheDocument();
    expect(screen.queryByText("Schedule session")).toBeNull();
    expect(mutations).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("Join sprint"));
    await waitFor(() =>
      expect(mutations).toHaveBeenCalledWith("POST", "/api/v1/spaces/room/study-room/sprint", {
        sprint_id: "clock",
      }),
    );
    await waitFor(() => expect(screen.getByText("RSVP for series")).toBeEnabled());
    fireEvent.click(screen.getByText("RSVP for series"));
    await waitFor(() =>
      expect(mutations).toHaveBeenCalledWith(
        "PUT",
        "/api/v1/spaces/room/study-room/sessions/meeting-id/rsvp",
        { attending: true },
      ),
    );
  });

  it("allows editors to change the agenda and requires confirmation to cancel", async () => {
    const mutations = mount({
      server_time: meeting.starts_at,
      can_schedule: true,
      sessions: [meeting],
      sprint: null,
    });
    fireEvent.click(await screen.findByText("Edit series"));
    fireEvent.change(screen.getByLabelText("Agenda"), { target: { value: "Discuss the ending" } });
    fireEvent.click(screen.getByText("Save session"));
    const path = "/api/v1/spaces/room/study-room/sessions/meeting-id";
    await waitFor(() =>
      expect(mutations).toHaveBeenCalledWith(
        "PUT",
        path,
        expect.objectContaining({ agenda: "Discuss the ending", chapter: "Chapter I", weekly: true }),
      ),
    );
    await waitFor(() => expect(screen.getByText("Cancel series")).toBeEnabled());
    fireEvent.click(screen.getByText("Cancel series"));
    expect(mutations).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByText("Confirm cancellation"));
    await waitFor(() => expect(mutations).toHaveBeenCalledWith("DELETE", path, null));
  });
});
