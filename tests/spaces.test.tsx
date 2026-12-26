import "./setup-jest-dom";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { components } from "../src/api/generated/schema";
import { CreateSpaceDialog, SpaceSwitcher } from "../src/features/spaces";

type Space = components["schemas"]["Space"];
type Profile = components["schemas"]["Profile"];

const profile: Profile = {
  id: "user-1",
  display_name: "Nadia Mansour",
  avatar_url: "https://lh3.googleusercontent.com/nadia.jpg",
};

function makeSpace(id: string, name: string): Space {
  return {
    id,
    name,
    revision: "1",
    my_membership: {
      profile,
      is_owner: true,
      flags: {
        can_add_books: true,
        can_edit_books: true,
        can_delete_books: true,
        can_invite: true,
        can_track_progress: true,
      },
      version: "1",
      joined_at: "2026-12-01T00:00:00Z",
    },
  };
}

afterEach(() => {
  cleanup();
});

describe("CreateSpaceDialog", () => {
  it("validates empty names and submits trimmed space name", async () => {
    const onCreate = vi.fn().mockResolvedValue(makeSpace("s3", "Evening Club"));
    const onCreated = vi.fn();
    const onClose = vi.fn();

    render(
      <CreateSpaceDialog open onClose={onClose} onCreate={onCreate} onCreated={onCreated} />,
    );

    const input = screen.getByLabelText(/space name/i);
    fireEvent.click(screen.getByRole("button", { name: /create space/i }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/please enter a space name/i);
    expect(onCreate).not.toHaveBeenCalled();

    fireEvent.change(input, { target: { value: "  Evening Club  " } });
    fireEvent.click(screen.getByRole("button", { name: /create space/i }));

    await waitFor(() => {
      expect(onCreate).toHaveBeenCalledWith("Evening Club");
      expect(onCreated).toHaveBeenCalledWith(expect.objectContaining({ name: "Evening Club" }));
      expect(onClose).toHaveBeenCalledTimes(1);
    });
  });

  it("shows server error without closing the form", async () => {
    const onCreate = vi.fn().mockRejectedValue(new Error("Space service unavailable"));
    const onClose = vi.fn();

    render(<CreateSpaceDialog open onClose={onClose} onCreate={onCreate} />);

    fireEvent.change(screen.getByLabelText(/space name/i), {
      target: { value: "Sci-Fi Shelf" },
    });
    fireEvent.click(screen.getByRole("button", { name: /create space/i }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Space service unavailable");
    expect(onClose).not.toHaveBeenCalled();
  });

  it("closes on Escape", () => {
    const onClose = vi.fn();
    render(<CreateSpaceDialog open onClose={onClose} />);
    fireEvent.keyDown(screen.getByLabelText("Space name"), { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("locks body scroll, traps Tab, and handles Escape on document in modal variant", () => {
    const onClose = vi.fn();
    const { unmount } = render(<CreateSpaceDialog open variant="modal" onClose={onClose} />);
    expect(document.body.style.overflow).toBe("hidden");

    const closeBtn = screen.getByRole("button", { name: "Close" });
    const submitBtn = screen.getByRole("button", { name: /create space/i });
    submitBtn.focus();
    fireEvent.keyDown(document, { key: "Tab" });
    expect(closeBtn).toHaveFocus();

    fireEvent.keyDown(document, { key: "Tab", shiftKey: true });
    expect(submitBtn).toHaveFocus();

    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
    unmount();
    expect(document.body.style.overflow).toBe("");
  });
});

describe("SpaceSwitcher", () => {
  it("shows current space, switches spaces, falls back to initials avatar, and opens New Space form", async () => {
    const spaces = [makeSpace("s1", "Home Shelf"), makeSpace("s2", "Book Club")];
    const onSelectSpace = vi.fn();
    const onCreateSpace = vi.fn().mockResolvedValue(makeSpace("s3", "Travel Reads"));
    const onSpaceCreated = vi.fn();
    const onSignOut = vi.fn();

    render(
      <SpaceSwitcher
        spaces={spaces}
        currentSpaceId="s1"
        onSelectSpace={onSelectSpace}
        onCreateSpace={onCreateSpace}
        onSpaceCreated={onSpaceCreated}
        profile={profile}
        onSignOut={onSignOut}
      />,
    );

    const avatar = screen.getByAltText("Nadia Mansour");
    expect(avatar).toHaveAttribute("referrerpolicy", "no-referrer");
    fireEvent.error(avatar);
    expect(screen.getByRole("img", { name: "Nadia Mansour" })).toHaveTextContent("NM");

    const switcher = screen.getByRole("combobox", { name: /your spaces/i });
    expect(switcher).toHaveTextContent("Home Shelf");
    fireEvent.click(switcher);
    const option = screen.getByRole("option", { name: /book club/i });
    fireEvent.click(option);
    expect(onSelectSpace).toHaveBeenCalledWith("s2");

    fireEvent.click(screen.getByRole("combobox", { name: /your spaces/i }));
    fireEvent.click(screen.getByRole("button", { name: /create new space/i }));
    const nameInput = await screen.findByLabelText(/space name/i);
    fireEvent.change(nameInput, { target: { value: "Travel Reads" } });
    fireEvent.click(screen.getByRole("button", { name: /create space/i }));

    await waitFor(() => {
      expect(onCreateSpace).toHaveBeenCalledWith("Travel Reads");
      expect(onSpaceCreated).toHaveBeenCalledWith(expect.objectContaining({ id: "s3" }));
    });

    fireEvent.click(screen.getByRole("button", { name: /sign out/i }));
    expect(onSignOut).toHaveBeenCalledTimes(1);
  });

  it("renders profile as an accessible portfolio button when onOpenProfile is provided", () => {
    const spaces = [makeSpace("s1", "Home Shelf")];
    const onOpenProfile = vi.fn();

    const { rerender } = render(
      <SpaceSwitcher
        spaces={spaces}
        currentSpaceId="s1"
        onSelectSpace={vi.fn()}
        profile={profile}
        onOpenProfile={onOpenProfile}
        onSignOut={vi.fn()}
      />,
    );

    const profileButton = screen.getByRole("button", {
      name: "Reading portfolio for Nadia Mansour",
    });
    expect(profileButton).not.toHaveAttribute("aria-current");
    fireEvent.click(profileButton);
    expect(onOpenProfile).toHaveBeenCalledTimes(1);

    rerender(
      <SpaceSwitcher
        spaces={spaces}
        currentSpaceId="s1"
        onSelectSpace={vi.fn()}
        profile={profile}
        onOpenProfile={onOpenProfile}
        profileActive
        onSignOut={vi.fn()}
      />,
    );

    expect(
      screen.getByRole("button", { name: "Reading portfolio for Nadia Mansour" }),
    ).toHaveAttribute("aria-current", "page");
  });

  it("renders architectural walnut shelf preview instead of bookplate image on welcome view and resets create state", async () => {
    const { rerender } = render(
      <SpaceSwitcher
        spaces={[]}
        currentSpaceId={null}
        onSelectSpace={vi.fn()}
        profile={profile}
        onSignOut={vi.fn()}
        showWelcome
      />,
    );

    expect(document.querySelector(".login-wall")).not.toBeNull();
    expect(document.querySelector('img[src*="bookplate"]')).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /create space/i }));
    expect(await screen.findByLabelText(/space name/i)).toBeInTheDocument();

    rerender(
      <SpaceSwitcher
        spaces={[makeSpace("s1", "Home Shelf")]}
        currentSpaceId="s1"
        onSelectSpace={vi.fn()}
        profile={profile}
        onSignOut={vi.fn()}
        showWelcome={false}
      />,
    );
    expect(screen.queryByLabelText(/space name/i)).toBeNull();

    fireEvent.click(screen.getByRole("combobox", { name: /your spaces/i }));
    fireEvent.click(screen.getByRole("button", { name: /create new space/i }));
    expect(await screen.findByLabelText(/space name/i)).toBeInTheDocument();

    rerender(
      <SpaceSwitcher
        spaces={[makeSpace("s1", "Home Shelf")]}
        currentSpaceId="s1"
        onSelectSpace={vi.fn()}
        profile={profile}
        profileActive
        onSignOut={vi.fn()}
        showWelcome={false}
      />,
    );
    expect(screen.queryByLabelText(/space name/i)).toBeNull();
  });

  it("shows signing-out state and disables sign-out button when isSigningOut is true", () => {
    render(
      <SpaceSwitcher
        spaces={[makeSpace("s1", "Home Shelf")]}
        currentSpaceId="s1"
        onSelectSpace={vi.fn()}
        profile={profile}
        onSignOut={vi.fn()}
        isSigningOut
      />,
    );

    const signOutBtn = screen.getByRole("button", { name: /signing out/i });
    expect(signOutBtn).toBeDisabled();
  });

  it("navigates to Create new space with ArrowDown and closes on Tab restoring trigger focus", () => {
    const spaces = [makeSpace("s1", "Home Shelf"), makeSpace("s2", "Book Club")];
    render(
      <SpaceSwitcher
        spaces={spaces}
        currentSpaceId="s1"
        onSelectSpace={vi.fn()}
        profile={profile}
        onSignOut={vi.fn()}
      />,
    );

    const switcher = screen.getByRole("combobox", { name: /your spaces/i });
    fireEvent.click(switcher);

    const first = screen.getByRole("option", { name: /home shelf/i });
    const second = screen.getByRole("option", { name: /book club/i });
    const createBtn = screen.getByRole("button", { name: /create new space/i });

    fireEvent.keyDown(first, { key: "ArrowDown" });
    expect(second).toHaveFocus();
    fireEvent.keyDown(second, { key: "ArrowDown" });
    expect(createBtn).toHaveFocus();
    fireEvent.keyDown(createBtn, { key: "Tab" });
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    expect(switcher).toHaveFocus();
  });
});
