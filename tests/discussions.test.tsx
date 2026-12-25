import "./setup-jest-dom";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearAccessToken, confirmSession, setAccessToken } from "@/api/client";
import { BookDiscussionsSection } from "@/features/discussions";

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

const spaceId = "11111111-1111-4111-8111-111111111111";
const bookId = "22222222-2222-4222-8222-222222222222";
const editionId = "33333333-3333-4333-8333-333333333333";
const ch1 = "44444444-4444-4444-8444-444444444444";
const ch2 = "55555555-5555-4555-8555-555555555555";

describe("BookDiscussionsSection", () => {
  it("spoiler-gates unread chapter comments with Reveal anyway, supports reactions, and saves private notes", async () => {
    const onCommentCountsChange = vi.fn();

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const req = input as Request;
        const url = new URL(req.url);
        if (req.method === "GET" && url.pathname.endsWith("/discussions")) {
          return jsonResponse({
            comment_counts: { [ch2]: 1 },
            comments: [
              {
                id: "c1",
                edition_id: editionId,
                chapter_id: ch2,
                user_id: "friend-1",
                display_name: "Lina",
                avatar_url: null,
                body: "Huge twist in chapter two!",
                reactions: [{ emoji: "lightbulb", count: 1, mine: false }],
                created_at: "2026-12-20T00:00:00Z",
                updated_at: "2026-12-20T00:00:00Z",
              },
            ],
            notes: [],
          });
        }
        if (req.method === "PUT" && url.pathname.endsWith("/comments/c1/reactions")) {
          return jsonResponse([{ emoji: "lightbulb", count: 2, mine: true }]);
        }
        if (req.method === "POST" && url.pathname.endsWith("/notes")) {
          const body = await req.json() as { kind: string; body: string; quote: string | null; is_shared: boolean };
          expect(body.is_shared).toBe(false);
          expect(body.kind).toBe("highlight");
          return jsonResponse(
            {
              id: "n1",
              edition_id: editionId,
              chapter_id: ch2,
              user_id: "me-1",
              display_name: "Ahmed",
              avatar_url: null,
              kind: body.kind,
              body: body.body,
              quote: body.quote,
              page_number: 18,
              is_shared: false,
              created_at: "2026-12-20T00:00:00Z",
              updated_at: "2026-12-20T00:00:00Z",
            },
            201,
          );
        }
        throw new Error(`Unexpected ${req.method} ${url.pathname}`);
      }),
    );

    render(
      <BookDiscussionsSection
        spaceId={spaceId}
        bookId={bookId}
        editionId={editionId}
        chapters={[
          { id: ch1, title: "Opening", position: 0, checked: true },
          { id: ch2, title: "The Twist", position: 1, checked: false },
        ]}
        currentUserId="me-1"
        onCommentCountsChange={onCommentCountsChange}
      />,
    );

    await waitFor(() => expect(onCommentCountsChange).toHaveBeenCalledWith({ [ch2]: 1 }));

    // Switch to unread chapter 2 -> comment is spoiler-gated.
    fireEvent.click(screen.getByRole("combobox", { name: "Select chapter for discussion" }));
    fireEvent.click(await screen.findByRole("option", { name: /2\. The Twist/i }));
    expect(screen.queryByText("Huge twist in chapter two!")).not.toBeInTheDocument();
    expect(screen.getByText(/hidden until you check off/i)).toBeInTheDocument();

    // Reveal anyway and toggle reaction.
    fireEvent.click(screen.getByRole("button", { name: "Reveal anyway" }));
    expect(screen.getByText("Huge twist in chapter two!")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Insightful reaction" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Insightful reaction" })).toHaveAttribute("aria-pressed", "true"));

    // Switch to Notes tab and save a private highlight.
    fireEvent.click(screen.getByRole("tab", { name: /Notes/ }));
    fireEvent.click(screen.getByRole("combobox", { name: "Note type" }));
    fireEvent.click(await screen.findByRole("option", { name: /Saved quote \/ highlight/i }));
    fireEvent.change(screen.getByLabelText("Quote text"), { target: { value: "Fear is the mind-killer." } });
    fireEvent.change(screen.getByLabelText("Note body"), { target: { value: "Favorite quote" } });
    fireEvent.change(screen.getByLabelText("Page number"), { target: { value: "18" } });
    fireEvent.click(screen.getByRole("button", { name: "Save highlight" }));
    await screen.findByText(/Fear is the mind-killer/);
    expect(screen.getByText("Private")).toBeInTheDocument();
  });
});
