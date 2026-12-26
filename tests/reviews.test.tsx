import "./setup-jest-dom";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearAccessToken, confirmSession, setAccessToken } from "@/api/client";
import { BookReviewsSection, StarRatingDisplay } from "@/features/reviews";

function makeToken(sub = "me-1", seconds = 600) {
  return `header.${btoa(JSON.stringify({ sub, exp: Date.now() / 1000 + seconds })).replace(/=+$/, "")}.signature`;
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

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("StarRatingDisplay", () => {
  it("formats integer and half-star ratings accessibly", () => {
    const { rerender } = render(<StarRatingDisplay rating={4} />);
    expect(screen.getByRole("img", { name: "4.0 out of 5 stars" })).toBeInTheDocument();

    rerender(<StarRatingDisplay rating={3.5} />);
    expect(screen.getByRole("img", { name: "3.5 out of 5 stars" })).toBeInTheDocument();
  });
});

describe("BookReviewsSection", () => {
  it("creates a half-star review with spoiler flag, toggles spoiler visibility, and deletes", async () => {
    const spaceId = "11111111-1111-4111-8111-111111111111";
    const bookId = "22222222-2222-4222-8222-222222222222";
    const onOpenPortfolio = vi.fn();

    let state = {
      average_rating: 4.0 as number | null,
      rating_count: 1,
      mine: null as null | Record<string, unknown>,
      reviews: [
        {
          user_id: "friend-1",
          display_name: "Lina",
          avatar_url: null,
          handle: "lina",
          rating: 4,
          body: "Wait until the final twist!",
          has_spoilers: true,
          version: "1",
          created_at: "2026-12-20T10:00:00Z",
          updated_at: "2026-12-20T10:00:00Z",
        },
      ] as Array<Record<string, unknown>>,
    };

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input);
      const method = (input instanceof Request ? input.method : (init?.method ?? "GET")).toUpperCase();

      if (url.endsWith(`/spaces/${spaceId}/books/${bookId}/reviews`) && method === "GET") {
        return jsonResponse(state);
      }

      if (url.endsWith(`/spaces/${spaceId}/books/${bookId}/reviews/me`) && method === "PUT") {
        const rawBody = input instanceof Request ? await input.clone().text() : String(init?.body ?? "{}");
        const body = JSON.parse(rawBody) as {
          rating: number;
          body?: string;
          has_spoilers?: boolean;
          version?: string;
        };
        expect(body).toEqual({
          rating: 4.5,
          body: "Remarkable worldbuilding.",
          has_spoilers: true,
          version: "0",
        });
        const saved = {
          user_id: "me-1",
          display_name: "Ahmed",
          avatar_url: null,
          handle: "ahmed",
          rating: body.rating,
          body: body.body ?? "",
          has_spoilers: Boolean(body.has_spoilers),
          version: "1",
          created_at: "2026-12-21T10:00:00Z",
          updated_at: "2026-12-21T10:00:00Z",
        };
        state = {
          average_rating: 4.25,
          rating_count: 2,
          mine: saved,
          reviews: [saved, ...state.reviews],
        };
        return jsonResponse(saved);
      }

      if (url.endsWith(`/spaces/${spaceId}/books/${bookId}/reviews/me`) && method === "DELETE") {
        state = {
          average_rating: 4.0,
          rating_count: 1,
          mine: null,
          reviews: state.reviews.filter((r) => r.user_id !== "me-1"),
        };
        return new Response(null, { status: 204 });
      }

      throw new Error(`Unexpected fetch: ${method} ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    render(
      <BookReviewsSection
        spaceId={spaceId}
        bookId={bookId}
        currentUserId="me-1"
        onOpenPortfolio={onOpenPortfolio}
      />,
    );

    // Existing spoiler review is hidden initially.
    await screen.findByText("Lina");
    expect(screen.queryByText("Wait until the final twist!")).not.toBeInTheDocument();
    expect(screen.getByText("1 review")).toBeInTheDocument();

    // Open portfolio handle link.
    fireEvent.click(screen.getByRole("link", { name: "@lina" }));
    expect(onOpenPortfolio).toHaveBeenCalledWith("lina");

    // Reveal and hide spoiler.
    fireEvent.click(screen.getByRole("button", { name: "Show spoiler" }));
    expect(screen.getByText("Wait until the final twist!")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Hide spoiler" }));
    expect(screen.queryByText("Wait until the final twist!")).not.toBeInTheDocument();

    // Post a new review.
    fireEvent.click(screen.getByRole("button", { name: "Rate book" }));
    fireEvent.click(screen.getByRole("radio", { name: "Rate 4.5 stars" }));
    fireEvent.change(screen.getByLabelText(/Written review/i), {
      target: { value: "  Remarkable worldbuilding.  " },
    });
    fireEvent.click(screen.getByLabelText("Contains spoilers"));
    fireEvent.click(screen.getByRole("button", { name: "Post review" }));

    await screen.findByText("Review saved.");
    expect(screen.getByText("2 reviews")).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "4.25 out of 5 stars" })).toBeInTheDocument();

    // Delete own review.
    fireEvent.click(screen.getByRole("button", { name: "Remove my rating and review" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm delete" }));
    await waitFor(() => expect(screen.getByText("Rating removed.")).toBeInTheDocument());
    expect(screen.getByText("1 review")).toBeInTheDocument();
  });

  it("handles stale_version conflict by showing an error and reloading", async () => {
    const spaceId = "11111111-1111-4111-8111-111111111111";
    const bookId = "22222222-2222-4222-8222-222222222222";
    let getCount = 0;

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = input instanceof Request ? input.url : String(input);
        const method = (input instanceof Request ? input.method : (init?.method ?? "GET")).toUpperCase();
        if (method === "GET" && url.endsWith("/reviews")) {
          getCount += 1;
          const mine = {
            user_id: "me-1",
            display_name: "Ahmed",
            avatar_url: null,
            handle: "ahmed",
            rating: getCount === 1 ? 3 : 5,
            body: getCount === 1 ? "Initial" : "Updated elsewhere",
            has_spoilers: false,
            version: getCount === 1 ? "1" : "2",
            created_at: "2026-12-20T10:00:00Z",
            updated_at: "2026-12-20T10:00:00Z",
          };
          return jsonResponse({
            average_rating: mine.rating,
            rating_count: 1,
            mine,
            reviews: [mine],
          });
        }
        if (method === "PUT" && url.endsWith("/reviews/me")) {
          return jsonResponse(
            {
              error: {
                code: "stale_version",
                message: "Your review changed since it was read.",
                request_id: "req-test-1",
              },
            },
            409,
          );
        }
        throw new Error(`Unexpected fetch: ${method} ${url}`);
      }),
    );

    render(<BookReviewsSection spaceId={spaceId} bookId={bookId} currentUserId="me-1" />);
    await screen.findByText("Initial");

    fireEvent.click(screen.getByRole("button", { name: "Edit review" }));
    fireEvent.click(screen.getByRole("radio", { name: "Rate 4 stars" }));
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));

    await screen.findByText(/changed in another tab/i);
    expect((await screen.findAllByText("Updated elsewhere")).length).toBeGreaterThanOrEqual(1);
    expect(getCount).toBe(2);
  });
});
