import "./setup-jest-dom";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearAccessToken, confirmSession, setAccessToken } from "@/api/client";
import { ActivityPanel, useActivityUnread } from "@/features/activity";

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
  window.localStorage.clear();
  confirmSession("me-1", setAccessToken(makeToken("me-1"), "me-1"));
});

afterEach(() => {
  clearAccessToken();
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const spaceId = "11111111-1111-4111-8111-111111111111";
const bookId = "22222222-2222-4222-8222-222222222222";

describe("ActivityPanel", () => {
  it("renders all event kinds, loads next cursor page, and opens books on click", async () => {
    const onSelectBook = vi.fn();
    const onSeen = vi.fn();
    const nowIso = new Date().toISOString();

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const req = input as Request;
        const url = new URL(req.url);
        expect(url.pathname).toBe(`/api/v1/spaces/${spaceId}/activity`);
        const cursor = url.searchParams.get("cursor");
        if (!cursor) {
          return jsonResponse({
            items: [
              {
                id: "10",
                space_id: spaceId,
                kind: "book_finished",
                actor_id: "u1",
                actor_name: "Lina",
                actor_avatar_url: null,
                book_id: bookId,
                book_title: "Dune",
                book_author: "Frank Herbert",
                payload: { done: 12, total: 12, percent: 100 },
                created_at: nowIso,
              },
              {
                id: "9",
                space_id: spaceId,
                kind: "chapter_milestone",
                actor_id: "u2",
                actor_name: "Omar",
                actor_avatar_url: null,
                book_id: bookId,
                book_title: "Dune",
                book_author: "Frank Herbert",
                payload: { done: 6, total: 12, percent: 50, milestone: 50 },
                created_at: nowIso,
              },
            ],
            next_cursor: "cursor-page-2",
          });
        }
        expect(cursor).toBe("cursor-page-2");
        return jsonResponse({
          items: [
            {
              id: "8",
              space_id: spaceId,
              kind: "member_joined",
              actor_id: "u3",
              actor_name: "Nour",
              actor_avatar_url: null,
              book_id: null,
              book_title: null,
              book_author: null,
              payload: {},
              created_at: nowIso,
            },
            {
              id: "7",
              space_id: spaceId,
              kind: "book_added",
              actor_id: "u1",
              actor_name: "Lina",
              actor_avatar_url: null,
              book_id: bookId,
              book_title: "Piranesi",
              book_author: "Susanna Clarke",
              payload: {},
              created_at: nowIso,
            },
          ],
          next_cursor: null,
        });
      }),
    );

    render(<ActivityPanel spaceId={spaceId} onSelectBook={onSelectBook} onSeen={onSeen} />);

    await screen.findByText(/reached/i);
    expect(screen.getByText("50%")).toBeInTheDocument();
    expect(screen.getByText(/\(6\/12 ch\)/)).toBeInTheDocument();
    expect(onSeen).toHaveBeenCalledWith("10");

    // Click book link.
    fireEvent.click(screen.getAllByRole("button", { name: "Dune" })[0]!);
    expect(onSelectBook).toHaveBeenCalledWith(bookId);

    // Load next page.
    fireEvent.click(screen.getByRole("button", { name: "Load more" }));
    await screen.findByText(/joined the reading circle/i);
    expect(screen.getByText("Piranesi")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Load more" })).not.toBeInTheDocument();
  });

  it("shows empty state when no activity exists", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => jsonResponse({ items: [], next_cursor: null })),
    );
    render(<ActivityPanel spaceId={spaceId} />);
    await screen.findByText("All quiet for now");
  });
});

function UnreadProbe({ spaceId: sid, revision }: { spaceId: string; revision: string }) {
  const { hasUnread, markSeen } = useActivityUnread(sid, revision);
  return (
    <div>
      <span>{hasUnread ? "UNREAD" : "READ"}</span>
      <button type="button" onClick={() => markSeen()}>Mark read</button>
    </div>
  );
}

describe("useActivityUnread", () => {
  it("flags unread events and clears once marked seen", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonResponse({
          items: [
            {
              id: "42",
              space_id: spaceId,
              kind: "member_joined",
              actor_id: "u1",
              actor_name: "Lina",
              actor_avatar_url: null,
              book_id: null,
              book_title: null,
              book_author: null,
              payload: {},
              created_at: new Date().toISOString(),
            },
          ],
          next_cursor: null,
        }),
      ),
    );

    render(<UnreadProbe spaceId={spaceId} revision="1" />);
    await waitFor(() => expect(screen.getByText("UNREAD")).toBeInTheDocument());

    fireEvent.click(screen.getByRole("button", { name: "Mark read" }));
    expect(screen.getByText("READ")).toBeInTheDocument();
    expect(window.localStorage.getItem(`shelf:activity:seen:${spaceId}`)).toBe("42");
  });
});
