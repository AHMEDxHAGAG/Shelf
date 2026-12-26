import "./setup-jest-dom";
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
