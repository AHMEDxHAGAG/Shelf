import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SpaceSwitcher } from "@/features/spaces/SpaceSwitcher";

describe("SpaceSwitcher admin link gating", () => {
  afterEach(cleanup);

  const baseProps = {
    spaces: [],
    currentSpaceId: null,
    onSelectSpace: vi.fn(),
    onSignOut: vi.fn(),
  };

  it("hides the Admin link when is_platform_admin is false or omitted", () => {
    const { rerender } = render(
      <SpaceSwitcher
        {...baseProps}
        profile={{ id: "u1", display_name: "Reader", avatar_url: null, is_platform_admin: false }}
        onOpenAdmin={vi.fn()}
      />,
    );
    expect(screen.queryByRole("link", { name: /Platform admin console/i })).not.toBeInTheDocument();

    rerender(
      <SpaceSwitcher
        {...baseProps}
        profile={{ id: "u1", display_name: "Reader", avatar_url: null }}
        onOpenAdmin={vi.fn()}
      />,
    );
    expect(screen.queryByRole("link", { name: /Platform admin console/i })).not.toBeInTheDocument();
  });

  it("shows the Admin link only when is_platform_admin is true", async () => {
    const onOpenAdmin = vi.fn();
    render(
      <SpaceSwitcher
        {...baseProps}
        profile={{ id: "mostafa", display_name: "Mostafa", avatar_url: null, is_platform_admin: true }}
        onOpenAdmin={onOpenAdmin}
      />,
    );
    const link = screen.getByRole("link", { name: /Platform admin console/i });
    expect(link).toHaveAttribute("href", "/admin");
    fireEvent.click(link);
    await waitFor(() => expect(onOpenAdmin).toHaveBeenCalledTimes(1));
  });
});
