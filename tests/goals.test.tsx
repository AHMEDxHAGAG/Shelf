import "./setup-jest-dom";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearAccessToken, confirmSession, setAccessToken } from "@/api/client";
import { BookReadingRunsSection, ReadingGoalsCard, type GoalsSummary, type ReadingRun } from "@/features/goals";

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

const sampleSummary: GoalsSummary = {
  year: 2026,
  target_books: 12,
  finished_this_year: 6,
  current_streak_days: 5,
  monthly_counts: Array.from({ length: 12 }, (_, i) => ({ month: i + 1, count: i < 6 ? 1 : 0 })),
  goals: [{ year: 2026, target_books: 12, updated_at: "2026-12-01T00:00:00Z" }],
  runs: [],
};

describe("ReadingGoalsCard", () => {
  it("renders progress, streak, and saves updated yearly goal", async () => {
    const onSummaryChange = vi.fn();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const req = input as Request;
        if (req.method === "PUT") {
          const body = await req.json() as { target_books: number };
          expect(body.target_books).toBe(24);
          return jsonResponse({ year: 2026, target_books: 24, updated_at: "2026-12-25T00:00:00Z" });
        }
        throw new Error(`Unexpected ${req.method} ${req.url}`);
      }),
    );

    render(<ReadingGoalsCard summary={sampleSummary} onSummaryChange={onSummaryChange} />);
    expect(screen.getByText("6 of 12 books finished")).toBeInTheDocument();
    expect(screen.getByText("5d streak")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Edit goal" }));
    fireEvent.change(screen.getByLabelText("Books in 2026"), { target: { value: "24" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(onSummaryChange).toHaveBeenCalled());
    expect(onSummaryChange.mock.calls[0]![0].target_books).toBe(24);
  });
});

describe("BookReadingRunsSection", () => {
  it("logs a re-read with backdated dates and displays read count", async () => {
    const spaceId = "11111111-1111-4111-8111-111111111111";
    const bookId = "22222222-2222-4222-8222-222222222222";
    const initial: ReadingRun[] = [
      {
        id: "r1",
        space_id: spaceId,
        book_id: bookId,
        started_at: "2025-01-01",
        finished_at: "2025-01-10",
        created_at: "2025-01-10T00:00:00Z",
        updated_at: "2025-01-10T00:00:00Z",
      },
      {
        id: "r2",
        space_id: spaceId,
        book_id: bookId,
        started_at: "2026-03-01",
        finished_at: "2026-03-09",
        created_at: "2026-03-09T00:00:00Z",
        updated_at: "2026-03-09T00:00:00Z",
      },
    ];
    const onRunsChange = vi.fn();

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const req = input as Request;
        if (req.method === "POST") {
          return jsonResponse(
            {
              id: "r3",
              space_id: spaceId,
              book_id: bookId,
              started_at: "2026-11-01",
              finished_at: "2026-11-15",
              created_at: "2026-11-15T00:00:00Z",
              updated_at: "2026-11-15T00:00:00Z",
            },
            201,
          );
        }
        throw new Error(`Unexpected ${req.method} ${req.url}`);
      }),
    );

    render(
      <BookReadingRunsSection
        spaceId={spaceId}
        bookId={bookId}
        runs={initial}
        onRunsChange={onRunsChange}
      />,
    );
    expect(screen.getByText(/Read 2×/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Log re-read" }));
    fireEvent.change(screen.getByLabelText("Start date"), { target: { value: "2026-11-01" } });
    fireEvent.change(screen.getByLabelText("Finish date"), { target: { value: "2026-11-15" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(onRunsChange).toHaveBeenCalled());
  });
});
