import { CatalogStudy } from "@/features/study/CatalogStudy";
import "./setup-jest-dom";
import { StudyControls } from "@/features/study/StudyControls";
import { StudyScope, focusMinutes } from "@/features/study/StudyScope";
import { focusTotals } from "@/features/study/StudyPopover";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearAccessToken, confirmSession, setAccessToken } from "@/api/client";
import {
  SpaceStudyLeaderboard,
  StudyPanel,
  StudyTimerPanel,
  computeLiveElapsedSeconds,
  formatClock,
  formatDurationSummary,
} from "@/features/study";
import type { components } from "@/api/generated/schema";

type StudySession = components["schemas"]["StudySession"];

function makeToken(sub = "me-1", seconds = 600) {
  return `header.${btoa(JSON.stringify({ sub, exp: Date.now() / 1000 + seconds })).replace(/=+$/, "")}.signature`;
}

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

beforeEach(() => {
  confirmSession("me-1", setAccessToken(makeToken("me-1"), "me-1"));
});

afterEach(() => {
  clearAccessToken();
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("study formatting & reload-proof elapsed math", () => {
  it("formats HH:MM:SS and summary durations", () => {
    expect(formatClock(0)).toBe("00:00:00");
    expect(formatClock(3665)).toBe("01:01:05");
    expect(formatDurationSummary(0)).toBe("0m");
    expect(formatDurationSummary(45)).toBe("45s");
    expect(formatDurationSummary(3600)).toBe("1h");
    expect(formatDurationSummary(5400)).toBe("1h 30m");
  });

  it("computes live elapsed seconds from last_resumed_at for running sessions", () => {
    const baseMs = Date.parse("2026-12-25T12:00:00.000Z");
    const running: StudySession = {
      id: "11111111-1111-1111-1111-111111111111",
      user_id: "me-1",
      space_id: null,
      book_id: null,
      label: "Chapter 1",
      status: "running",
      accumulated_seconds: 120,
      elapsed_seconds: 120,
      last_resumed_at: "2026-12-25T12:00:00.000Z",
      created_at: "2026-12-25T11:55:00.000Z",
      updated_at: "2026-12-25T12:00:00.000Z",
    };
    expect(computeLiveElapsedSeconds(running, baseMs + 45_000)).toBe(165);

    const paused: StudySession = {
      ...running,
      status: "paused",
      last_resumed_at: null,
      accumulated_seconds: 200,
      elapsed_seconds: 200,
    };
    expect(computeLiveElapsedSeconds(paused, baseMs + 90_000)).toBe(200);
  });
});

describe("StudyTimerPanel", () => {
  it("starts a named session, toggles privacy, and displays recent sessions", async () => {
    const onStart = vi.fn(async () => ({}));
    const onPause = vi.fn(async () => ({}));
    const onResume = vi.fn(async () => ({}));
    const onFinish = vi.fn(async () => ({}));
    const onTogglePrivacy = vi.fn(async () => true);

    const history: StudySession[] = [
      {
        id: "22222222-2222-2222-2222-222222222222",
        user_id: "me-1",
        space_id: null,
        book_id: null,
        label: "Chapter 1 - Deep Dive",
        status: "completed",
        accumulated_seconds: 1800,
        elapsed_seconds: 1800,
        last_resumed_at: null,
        created_at: "2026-12-25T10:00:00.000Z",
        updated_at: "2026-12-25T10:30:00.000Z",
      },
    ];

    render(
      <StudyTimerPanel
        session={null}
        elapsedSeconds={0}
        shareStudyTime
        history={history}
        busy={false}
        onStart={onStart}
        onPause={onPause}
        onResume={onResume}
        onFinish={onFinish}
        onTogglePrivacy={onTogglePrivacy}
      />,
    );

    expect(screen.getByText("00:00:00")).toBeInTheDocument();
    expect(screen.getByText("Chapter 1 - Deep Dive")).toBeInTheDocument();
    expect(screen.getByText("30m")).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Study session name"), {
      target: { value: "Systems Design Ch. 3" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    await waitFor(() => expect(onStart).toHaveBeenCalledWith("Systems Design Ch. 3", null));

    fireEvent.click(screen.getByRole("switch", { name: "Share study time on leaderboards" }));
    expect(onTogglePrivacy).toHaveBeenCalledWith(false);
  });

  it("renders pause, finish, and two-step discard controls when running and allows deleting history", async () => {
    const onDelete = vi.fn(async () => true);
    const running: StudySession = {
      id: "11111111-1111-1111-1111-111111111111",
      user_id: "me-1",
      space_id: null,
      book_id: null,
      label: "Active Focus",
      status: "running",
      accumulated_seconds: 65,
      elapsed_seconds: 65,
      last_resumed_at: "2026-12-25T12:00:00.000Z",
      created_at: "2026-12-25T12:00:00.000Z",
      updated_at: "2026-12-25T12:00:00.000Z",
    };
    const completed: StudySession = {
      ...running,
      id: "33333333-3333-3333-3333-333333333333",
      label: "Accidental Timer",
      status: "completed",
      last_resumed_at: null,
    };
    render(
      <StudyTimerPanel
        session={running}
        elapsedSeconds={65}
        shareStudyTime={false}
        history={[completed]}
        busy={false}
        onStart={vi.fn(async () => null)}
        onPause={vi.fn(async () => null)}
        onResume={vi.fn(async () => null)}
        onFinish={vi.fn(async () => null)}
        onDelete={onDelete}
        onTogglePrivacy={vi.fn(async () => null)}
      />,
    );

    expect(screen.getByText("00:01:05")).toBeInTheDocument();
    expect(screen.getByText("Active Focus")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Pause" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /finish & save/i })).toBeInTheDocument();

    // Two-step discard confirmation prevents accidental loss
    fireEvent.click(screen.getByRole("button", { name: "Discard session" }));
    expect(onDelete).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Discard" }));
    await waitFor(() => expect(onDelete).toHaveBeenCalledWith(running.id));

    // Delete completed entry from history
    fireEvent.click(screen.getByRole("button", { name: /delete study session accidental timer/i }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm delete" }));
    await waitFor(() => expect(onDelete).toHaveBeenCalledWith(completed.id));
  });
});

describe("StudyPanel tabs", () => {
  it("switches between Timer and Leaderboard tabs cleanly", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonResponse({
          period: "week",
          viewer_opted_in: false,
          entries: [],
        }),
      ),
    );
    const onTogglePrivacy = vi.fn(async () => true);

    render(
      <StudyPanel
        spaceId="space-1"
        currentUserId="me-1"
        session={null}
        elapsedSeconds={0}
        shareStudyTime={false}
        history={[]}
        busy={false}
        onStart={vi.fn(async () => null)}
        onPause={vi.fn(async () => null)}
        onResume={vi.fn(async () => null)}
        onFinish={vi.fn(async () => null)}
        onDelete={vi.fn(async () => true)}
        onTogglePrivacy={onTogglePrivacy}
      />,
    );

    expect(screen.getByRole("tab", { name: "Timer" })).toHaveAttribute("aria-selected", "true");
    fireEvent.click(screen.getByRole("tab", { name: "Leaderboard" }));
    await waitFor(() => expect(screen.getByText(/No study time shared yet/i)).toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: /share my time/i }));
    await waitFor(() => expect(onTogglePrivacy).toHaveBeenCalledWith(true));
  });
});

describe("SpaceStudyLeaderboard", () => {
  it("renders ranked entries, switches period, and shows opt-out hint when hidden", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const req = input as Request;
        const url = new URL(req.url, "http://localhost");
        const period = url.searchParams.get("period") ?? "all";
        if (period === "week") {
          return jsonResponse({
            period: "week",
            viewer_opted_in: false,
            entries: [
              {
                user_id: "u-2",
                display_name: "Bob Scholar",
                avatar_url: null,
                total_seconds: 3600,
                rank: 1,
              },
            ],
          });
        }
        return jsonResponse({
          period: "all",
          viewer_opted_in: true,
          entries: [
            {
              user_id: "u-2",
              display_name: "Bob Scholar",
              avatar_url: null,
              total_seconds: 7200,
              rank: 1,
            },
            {
              user_id: "me-1",
              display_name: "Alice Reader",
              avatar_url: null,
              total_seconds: 1800,
              rank: 2,
            },
          ],
        });
      }),
    );

    render(<SpaceStudyLeaderboard spaceId="space-1" currentUserId="me-1" />);

    await waitFor(() => expect(screen.getByText("Bob Scholar")).toBeInTheDocument());
    expect(screen.getByText("1")).toBeInTheDocument();
    expect(screen.getByText("1h")).toBeInTheDocument();
    expect(screen.getByText(/Your study time is private/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "All time" }));
    await waitFor(() => expect(screen.getByText("Alice Reader")).toBeInTheDocument());
    expect(screen.getByText("2h")).toBeInTheDocument();
    expect(screen.getByText("(you)")).toBeInTheDocument();
  });
});

describe("Workspace study controls", () => {
  it("resumes a linked session at home and starts in a chosen space without loading history", async () => {
    const active = { id: "a", space_id: "room", book_id: "b", status: "paused", accumulated_seconds: 75 };
    const requests: string[] = [];
    const start = vi.fn();
    vi.stubGlobal("fetch", async (req: Request) => {
      const path = new URL(req.url).pathname;
      requests.push(req.method + " " + path);
      if (path.endsWith("/active")) return jsonResponse({ session: active, share_study_time: false });
      if (path.endsWith("/reading-goals")) return jsonResponse({ current_streak_days: 4, finished_this_year: 5, target_books: 6 });
      if (path.endsWith("/sessions")) start(await req.json());
      return jsonResponse({ ...active, status: "running" });
    });
    render(<CatalogStudy spaces={[{ id: "new", name: "New" }, { id: "room", name: "Current" }]} recent="new" />);
    expect(await screen.findByRole("timer")).toHaveTextContent("00:01:15");
    expect(screen.getByText(/4-day streak/)).toHaveTextContent("5 / 6 books");
    expect(screen.getByText("Return to book")).toHaveAttribute("href", "/spaces/room?book=b");
    expect(screen.getByText("Leaderboard")).toHaveAttribute("href", "/spaces/room?panel=study-leaderboard");
    fireEvent.click(screen.getByText("Resume"));
    await screen.findByText("Pause");
    fireEvent.click(screen.getByText("Finish"));
    const space = await screen.findByLabelText("Study space");
    expect(space).toHaveValue("new");
    fireEvent.change(space, { target: { value: "room" } });
    fireEvent.click(screen.getByText("Start studying"));
    await screen.findByText("Pause");
    expect(start).toHaveBeenCalledWith({ label: "", space_id: "room", book_id: null });
    expect(requests).not.toContain("GET /api/v1/study/sessions");
    expect(requests.some(path => path.includes("privacy"))).toBe(false);
  });

  it("starts directly from the room and keeps timer updates out of the room renderer", async () => {
    const renderRoom = vi.fn();
    function Room() {
      renderRoom();
      return <StudyControls />;
    }
    const started = vi.fn();
    vi.stubGlobal("fetch", vi.fn(async (request: Request) => {
      if (request.method === "POST") {
        started(await request.json());
        return jsonResponse({
          id: "s2", label: "", status: "running", accumulated_seconds: 10,
          last_resumed_at: new Date().toISOString(),
        });
      }
      if (request.url.endsWith("/study/active")) return jsonResponse({ session: null, share_study_time: false });
      return jsonResponse({ sessions: [] });
    }));
    render(<StudyScope spaceId="room" userId="me-1" studying={0} books={[]} openBook={vi.fn()}>
      <Room />
    </StudyScope>);
    await waitFor(() => expect(screen.getByLabelText("Start study timer")).toBeEnabled());
    fireEvent.click(screen.getByLabelText("Start study timer"));
    expect(await screen.findByRole("timer")).toHaveAttribute("aria-live", "off");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(started).toHaveBeenCalledWith({ space_id: "room", book_id: null, label: "" });
    expect(renderRoom).toHaveBeenCalledOnce();
  });

  it("tracks a linked preset across reading and browsing without sharing sessions", async () => {
    const create = document.createElement.bind(document);
    vi.spyOn(document, "createElement").mockImplementation(((tag: string) => {
      const el = create(tag);
      if (tag === "dialog") Object.assign(el, {
        showModal: () => el.setAttribute("open", ""),
        close: () => el.removeAttribute("open"),
      });
      return el;
    }) as typeof document.createElement);
    const requests: Array<{ url: string; body: unknown }> = [];
    const running: StudySession = {
      id: "s1", user_id: "me-1", space_id: "room", book_id: "book",
      label: "Focus · 50 min", status: "running", accumulated_seconds: 60, elapsed_seconds: 60,
      last_resumed_at: new Date().toISOString(), created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
    };
    vi.stubGlobal("fetch", vi.fn(async (request: Request) => {
      const { pathname } = new URL(request.url);
      if (request.method !== "GET") requests.push({ url: pathname, body: request.body ? await request.json() : null });
      if (pathname.endsWith("/study/active")) return jsonResponse({ session: null, share_study_time: false });
      if (pathname.endsWith("/study/sessions") && request.method === "GET") return jsonResponse({ sessions: [] });
      if (pathname.endsWith("/me/reading-goals")) return jsonResponse({
        year: 2026, target_books: 10, current_streak_days: 3, finished_this_year: 2, monthly_counts: [], goals: [], runs: [],
      });
      if (pathname.endsWith("/pause")) return jsonResponse({ ...running, status: "paused" });
      if (pathname.endsWith("/finish")) return jsonResponse({ ...running, status: "completed" });
      return jsonResponse(running);
    }));
    const select = vi.fn();
    const workspace = (id?: string) => (
      <StudyScope spaceId="room" userId="me-1" studying={2}
        books={[{ id: "book", title: "Emma" }]} openBook={select}>
        <StudyControls bookId={id}/>
      </StudyScope>
    );
    const { rerender } = render(workspace("book"));
    await waitFor(() => expect(screen.getByLabelText("Start study timer")).toBeEnabled());
    fireEvent.click(screen.getByLabelText(/Study timer, goals/));
    expect(await screen.findByText(/3-day streak/)).toHaveTextContent("2 / 10 books");
    expect(screen.getByText(/2 other readers/)).toBeInTheDocument();
    expect(screen.getByRole("switch")).toHaveAttribute("aria-checked", "false");
    fireEvent.click(screen.getByRole("button", { name: "50 min" }));
    fireEvent.click(screen.getByText("Start focus"));
    fireEvent.click(await screen.findByLabelText("Pause study timer"));
    expect(requests[0]?.body).toEqual({ space_id: "room", book_id: "book", label: "Focus · 50 min" });
    await screen.findByLabelText("Resume study timer");
    rerender(workspace());
    fireEvent.click(screen.getByLabelText(/Study timer, goals/));
    fireEvent.click(await screen.findByText("Emma"));
    expect(select).toHaveBeenCalledWith("book");
    fireEvent.click(screen.getByLabelText("Resume study timer"));
    await screen.findByLabelText("Pause study timer");
    fireEvent.click(screen.getByLabelText("Finish study session"));
    await screen.findByLabelText("Start study timer");
    expect(requests.map(item => item.url.split("/").pop())).toEqual(["sessions", "pause", "resume", "finish"]);
  });

  it("computes focus milestones by local completion date including week boundaries", () => {
    const completed = (day: number, minutes: number) =>
      ({ updated_at: new Date(2026, 11, day, 12).toISOString(), elapsed_seconds: minutes * 60 } as StudySession);
    expect(focusTotals([completed(22, 20), completed(21, 30), completed(20, 15)], new Date(2026, 11, 22, 16)))
      .toEqual({ today: 1200, week: 3000 });
    expect(focusMinutes("Focus · 50 min")).toBe(50);
    expect(focusMinutes("Focus · 190 min")).toBe(0);
    expect(focusMinutes("A walk in the park")).toBe(0);
  });
});
