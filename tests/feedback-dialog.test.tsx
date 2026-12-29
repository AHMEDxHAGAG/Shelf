import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ApiError } from "@/api/client";
import { FeedbackDialog } from "@/features/feedback";

const postMock = vi.fn();

vi.mock("@/api/client", async () => {
  const actual = await vi.importActual<typeof import("@/api/client")>("@/api/client");
  return {
    ...actual,
    api: {
      ...actual.api,
      POST: (...args: unknown[]) => postMock(...args),
    },
  };
});

describe("FeedbackDialog", () => {
  afterEach(() => {
    cleanup();
    postMock.mockReset();
  });

  it("validates required title and description before submitting", async () => {
    render(
      <FeedbackDialog
        open
        onClose={vi.fn()}
        cameraMode="third-person"
        graphics="high"
        currentView="/library"
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /Send feedback/i }));
    expect(await screen.findByText(/Enter a short title/i)).toBeInTheDocument();
    expect(screen.getByText(/Please share a bit more detail/i)).toBeInTheDocument();
    expect(postMock).not.toHaveBeenCalled();
  });

  it("submits feedback with opt-in diagnostics and displays the Linear issue link", async () => {
    postMock.mockResolvedValue({
      data: {
        id: "iss-123",
        identifier: "SHE-42",
        url: "https://linear.app/readonshelf/issue/SHE-42/test-idea",
        category: "feature",
      },
      error: undefined,
    });

    const onClose = vi.fn();
    render(
      <FeedbackDialog
        open
        onClose={onClose}
        cameraMode="third-person"
        graphics="standard"
        currentView="/library"
      />,
    );

    fireEvent.click(screen.getByRole("radio", { name: /Feature suggestion/i }));
    fireEvent.change(screen.getByLabelText(/Title/i), { target: { value: "Add warm reading lamp" } });
    fireEvent.change(screen.getByLabelText(/Description/i), {
      target: { value: "A warm dimmable desk lamp toggle would be lovely at night." },
    });

    const diagCheckbox = screen.getByRole("checkbox", { name: /Include basic diagnostics/i });
    expect(diagCheckbox).not.toBeChecked();
    fireEvent.click(diagCheckbox);
    expect(diagCheckbox).toBeChecked();

    fireEvent.click(screen.getByRole("button", { name: /Send feedback/i }));

    const link = await screen.findByRole("link", { name: /SHE-42/i });
    expect(link).toHaveAttribute("href", "https://linear.app/readonshelf/issue/SHE-42/test-idea");
    expect(postMock).toHaveBeenCalledWith("/feedback", {
      body: expect.objectContaining({
        category: "feature",
        title: "Add warm reading lamp",
        description: "A warm dimmable desk lamp toggle would be lovely at night.",
        include_diagnostics: true,
        diagnostics: expect.objectContaining({
          camera_mode: "third-person",
          graphics: "standard",
          view: "/library",
        }),
      }),
    });

    fireEvent.click(screen.getByRole("button", { name: /^Done$/i }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("omits diagnostics when unchecked and keeps the draft intact on server error", async () => {
    postMock.mockRejectedValueOnce(
      new ApiError(new Response(null, { status: 503 }), {
        code: "temporarily_unavailable",
        message: "Feedback submission is not configured on this server yet.",
        request_id: "req-1",
      }),
    );

    render(
      <FeedbackDialog
        open
        onClose={vi.fn()}
        cameraMode="first-person"
        graphics="high"
        currentView="/library"
      />,
    );

    fireEvent.change(screen.getByLabelText(/Title/i), { target: { value: "Camera angle tweak" } });
    fireEvent.change(screen.getByLabelText(/Description/i), {
      target: { value: "Slightly higher default eye height would help reading spines." },
    });
    fireEvent.click(screen.getByRole("button", { name: /Send feedback/i }));

    await waitFor(() => {
      expect(screen.getByText(/not configured on this server yet/i)).toBeInTheDocument();
    });
    expect(postMock).toHaveBeenCalledWith("/feedback", {
      body: {
        category: "bug",
        title: "Camera angle tweak",
        description: "Slightly higher default eye height would help reading spines.",
        include_diagnostics: false,
      },
    });
    expect(screen.getByLabelText(/Title/i)).toHaveValue("Camera angle tweak");
  });
});
