import "./setup-jest-dom";
import { StrictMode } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearAccessToken, confirmSession, setAccessToken } from "../src/api/client";
import type { components } from "../src/api/generated/schema";
import { AuthProvider, AuthContext, type AuthContextValue } from "../src/auth/AuthProvider";
import { useAuth } from "../src/auth";
import {
  INVITE_STORAGE_KEY,
  InvitesPanel,
  JoinSpacePage,
} from "../src/features/invites";
import { MembersPanel, derivePreset } from "../src/features/members";

type Invite = components["schemas"]["Invite"];
type Member = components["schemas"]["Member"];
type Space = components["schemas"]["Space"];

const validToken = `hdr.${btoa(JSON.stringify({ sub: "test-reader", exp: Math.floor(Date.now() / 1000) + 600 })).replace(/=+$/, "")}.sig`;

const ownerMember: Member = {
  profile: {
    id: "u-owner",
    display_name: "Maya Lin",
    avatar_url: "https://lh3.googleusercontent.com/maya.png",
  },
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
};

const editorMember: Member = {
  profile: {
    id: "u-editor",
    display_name: "Priya Nair",
    avatar_url: null,
  },
  is_owner: false,
  flags: {
    can_add_books: true,
    can_edit_books: true,
    can_delete_books: true,
    can_invite: false,
    can_track_progress: true,
  },
  version: "4",
  joined_at: "2026-12-03T00:00:00Z",
};

const readerMember: Member = {
  profile: {
    id: "u-reader",
    display_name: "Omar Farouk",
    avatar_url: null,
  },
  is_owner: false,
  flags: {
    can_add_books: false,
    can_edit_books: false,
    can_delete_books: false,
    can_invite: false,
    can_track_progress: true,
  },
  version: "2",
  joined_at: "2026-12-02T00:00:00Z",
};

beforeEach(() => {
  confirmSession("test-reader", setAccessToken(validToken, "test-reader"));
  sessionStorage.clear();
  window.history.replaceState(null, "", "/");
});

afterEach(() => {
  cleanup();
  clearAccessToken();
  sessionStorage.clear();
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});

function makeAuthValue(overrides: Partial<AuthContextValue>): AuthContextValue {
  return {
    status: "unauthenticated",
    profile: null,
    error: null,
    isSigningIn: false,
    signInWithGoogle: vi.fn().mockResolvedValue(true),
    sessionGeneration: 1,
    signOut: vi.fn().mockResolvedValue(undefined),
    retryAuth: vi.fn().mockResolvedValue(undefined),
    clearError: vi.fn(),
    ...overrides,
  };
}

describe("MembersPanel", () => {
  it("derives exact presets and Custom accurately", () => {
    expect(derivePreset(true, ownerMember.flags)).toBe("Owner");
    expect(derivePreset(false, readerMember.flags)).toBe("Reader");
    expect(
      derivePreset(false, {
        can_add_books: true,
        can_edit_books: true,
        can_delete_books: true,
        can_invite: false,
        can_track_progress: true,
      }),
    ).toBe("Editor");
    expect(
      derivePreset(false, {
        can_add_books: false,
        can_edit_books: false,
        can_delete_books: false,
        can_invite: false,
        can_track_progress: false,
      }),
    ).toBe("Viewer");
    expect(
      derivePreset(false, {
        can_add_books: true,
        can_edit_books: false,
        can_delete_books: false,
        can_invite: false,
        can_track_progress: true,
      }),
    ).toBe("Custom");
  });

  it("renders avatars with no-referrer, toggles individual switches, and guides solo-owner leave into transfer", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const req = input as Request;
      const path = new URL(req.url).pathname;
      if (req.method === "PATCH" && path === "/api/v1/spaces/s1/members/u-reader") {
        const body = await req.json();
        expect(body).toEqual({
          version: "2",
          is_owner: false,
          flags: { ...readerMember.flags, can_add_books: true },
        });
        return Response.json({
          ...readerMember,
          version: "3",
          flags: body.flags,
        });
      }
      if (req.method === "POST" && path === "/api/v1/spaces/s1/leave") {
        return Response.json(
          {
            error: {
              code: "last_owner",
              message: "Cannot leave as last owner",
              request_id: "req-1",
            },
          },
          { status: 409 },
        );
      }
      throw new Error(`Unexpected ${req.method} ${path}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    const onMemberUpdated = vi.fn();
    render(
      <MembersPanel
        spaceId="s1"
        members={[ownerMember, readerMember]}
        currentUserId="u-owner"
        canManage
        onMemberUpdated={onMemberUpdated}
      />,
    );

    expect(screen.getByAltText("Maya Lin")).toHaveAttribute("referrerpolicy", "no-referrer");
    expect(screen.getAllByText("Owner").length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText("Reader").length).toBeGreaterThanOrEqual(1);

    const addSwitch = screen.getByRole("switch", { name: "Add books for Omar Farouk" });
    expect(addSwitch).toHaveAttribute("aria-checked", "false");
    fireEvent.click(addSwitch);

    await waitFor(() => {
      expect(onMemberUpdated).toHaveBeenCalledTimes(1);
    });

    // The owner here is the solo owner, so Leave guides into the transfer
    // flow instead of sending a leave request that would fail last_owner.
    fireEvent.click(screen.getByRole("button", { name: /leave space/i }));
    expect(screen.getByRole("region", { name: "Transfer ownership" })).toBeInTheDocument();
    expect(screen.getByText(/only owner/i)).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "Leave the space" })).toBeChecked();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("handles stale_version and triggers refresh", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json(
          {
            error: {
              code: "stale_version",
              message: "Stale",
              request_id: "req-2",
              details: { current_version: "5" },
            },
          },
          { status: 409 },
        ),
      ),
    );
    const onRefresh = vi.fn();

    render(
      <MembersPanel
        spaceId="s1"
        members={[ownerMember, readerMember]}
        currentUserId="u-owner"
        canManage
        onRefresh={onRefresh}
      />,
    );

    fireEvent.click(screen.getByRole("switch", { name: "Edit books for Omar Farouk" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/changed elsewhere/i);
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });

  it("skips no-op preset clicks, disables all actions while busy, and confirms owner demotion", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const req = input as Request;
      const body = await req.json();
      return Response.json({
        ...ownerMember,
        is_owner: body.is_owner,
        flags: body.flags,
        version: "2",
      });
    });
    vi.stubGlobal("fetch", fetchMock);

    render(
      <MembersPanel
        spaceId="s1"
        members={[ownerMember, readerMember]}
        currentUserId="u-owner"
        canManage
        hideHeading
      />,
    );

    expect(screen.queryByRole("heading", { level: 2, name: "Members" })).not.toBeInTheDocument();

    // Clicking active preset does not send a PATCH.
    const readerGroup = screen.getByRole("group", { name: "Role presets for Omar Farouk" });
    fireEvent.click(readerGroup.querySelectorAll("button")[2]!); // Reader preset
    expect(fetchMock).not.toHaveBeenCalled();

    // Demoting an owner via switch asks for confirmation first.
    fireEvent.click(screen.getByRole("switch", { name: "Invite members for Maya Lin" }));
    expect(screen.getByRole("region", { name: "Confirm owner demotion" })).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("region", { name: "Confirm owner demotion" })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("switch", { name: "Invite members for Maya Lin" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm demote" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
  });

  it("transfers ownership to the selected member and stays as a Reader", async () => {
    const successor: Member = {
      ...editorMember,
      is_owner: true,
      flags: { ...ownerMember.flags },
      version: "5",
    };
    const transferredSpace: Space = {
      id: "s1",
      name: "Reading group",
      revision: "8",
      my_membership: {
        ...ownerMember,
        is_owner: false,
        flags: { ...readerMember.flags },
        version: "2",
      },
    };
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const req = input as Request;
      const path = new URL(req.url).pathname;
      if (req.method === "POST" && path === "/api/v1/spaces/s1/transfer-ownership") {
        expect(await req.json()).toEqual({
          revision: "7",
          target_user_id: "u-editor",
          target_version: "4",
          previous_owner_action: "reader",
        });
        return Response.json({ space: transferredSpace, successor });
      }
      throw new Error(`Unexpected ${req.method} ${path}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    const onMemberUpdated = vi.fn();
    const onOwnershipTransferred = vi.fn();
    const onRefresh = vi.fn();
    const onLeftSpace = vi.fn();
    render(
      <MembersPanel
        spaceId="s1"
        spaceRevision="7"
        members={[ownerMember, readerMember, editorMember]}
        currentUserId="u-owner"
        canManage
        onMemberUpdated={onMemberUpdated}
        onOwnershipTransferred={onOwnershipTransferred}
        onRefresh={onRefresh}
        onLeftSpace={onLeftSpace}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /transfer ownership/i }));
    fireEvent.click(screen.getByRole("combobox", { name: /new owner/i }));
    fireEvent.click(await screen.findByRole("option", { name: new RegExp(editorMember.profile.display_name, "i") }));
    expect(screen.getByRole("radio", { name: "Stay as a Reader" })).toBeChecked();
    fireEvent.click(screen.getByRole("button", { name: /confirm transfer/i }));

    await waitFor(() => {
      expect(onOwnershipTransferred).toHaveBeenCalledWith({
        space: transferredSpace,
        successor,
        previousOwnerAction: "reader",
      });
    });
    expect(onMemberUpdated).toHaveBeenCalledWith(successor);
    expect(onRefresh).toHaveBeenCalledTimes(1);
    expect(onLeftSpace).not.toHaveBeenCalled();
    expect(screen.queryByRole("region", { name: "Transfer ownership" })).not.toBeInTheDocument();
  });

  it("transfers ownership with leave and navigates away without refreshing members", async () => {
    const successor: Member = {
      ...readerMember,
      is_owner: true,
      flags: { ...ownerMember.flags },
      version: "3",
    };
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const req = input as Request;
      const path = new URL(req.url).pathname;
      if (req.method === "POST" && path === "/api/v1/spaces/s1/transfer-ownership") {
        expect(await req.json()).toEqual({
          revision: "7",
          target_user_id: "u-reader",
          target_version: "2",
          previous_owner_action: "leave",
        });
        return Response.json({ space: null, successor });
      }
      throw new Error(`Unexpected ${req.method} ${path}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    const onMemberUpdated = vi.fn();
    const onOwnershipTransferred = vi.fn();
    const onRefresh = vi.fn();
    const onLeftSpace = vi.fn();
    render(
      <MembersPanel
        spaceId="s1"
        spaceRevision="7"
        members={[ownerMember, readerMember, editorMember]}
        currentUserId="u-owner"
        canManage
        onMemberUpdated={onMemberUpdated}
        onOwnershipTransferred={onOwnershipTransferred}
        onRefresh={onRefresh}
        onLeftSpace={onLeftSpace}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /transfer ownership/i }));
    fireEvent.click(screen.getByRole("radio", { name: "Leave the space" }));
    fireEvent.click(screen.getByRole("button", { name: /confirm transfer/i }));

    await waitFor(() => expect(onLeftSpace).toHaveBeenCalledTimes(1));
    expect(onOwnershipTransferred).toHaveBeenCalledWith({
      space: null,
      successor,
      previousOwnerAction: "leave",
    });
    expect(onMemberUpdated).not.toHaveBeenCalled();
    expect(onRefresh).not.toHaveBeenCalled();
  });

  it("guides a solo owner from Leave space into transfer with leave preselected", async () => {
    const successor: Member = {
      ...readerMember,
      is_owner: true,
      flags: { ...ownerMember.flags },
      version: "3",
    };
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const req = input as Request;
      const path = new URL(req.url).pathname;
      if (req.method === "POST" && path === "/api/v1/spaces/s1/transfer-ownership") {
        expect(await req.json()).toEqual({
          revision: "7",
          target_user_id: "u-reader",
          target_version: "2",
          previous_owner_action: "leave",
        });
        return Response.json({ space: null, successor });
      }
      throw new Error(`Unexpected ${req.method} ${path}`);
    });
    vi.stubGlobal("fetch", fetchMock);
    const onLeftSpace = vi.fn();

    render(
      <MembersPanel
        spaceId="s1"
        spaceRevision="7"
        members={[ownerMember, readerMember]}
        currentUserId="u-owner"
        canManage
        onLeftSpace={onLeftSpace}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /leave space/i }));
    expect(screen.getByRole("region", { name: "Transfer ownership" })).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "Leave the space" })).toBeChecked();
    expect(fetchMock).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: /confirm transfer/i }));
    await waitFor(() => expect(onLeftSpace).toHaveBeenCalledTimes(1));
  });

  it("shows stale guidance, refreshes, and keeps the transfer open on stale_version", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json(
          {
            error: {
              code: "stale_version",
              message: "Stale",
              request_id: "req-stale-transfer",
              details: { current_version: "9" },
            },
          },
          { status: 409 },
        ),
      ),
    );
    const onRefresh = vi.fn();
    const onOwnershipTransferred = vi.fn();

    render(
      <MembersPanel
        spaceId="s1"
        spaceRevision="7"
        members={[ownerMember, readerMember]}
        currentUserId="u-owner"
        canManage
        onRefresh={onRefresh}
        onOwnershipTransferred={onOwnershipTransferred}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /transfer ownership/i }));
    fireEvent.click(screen.getByRole("radio", { name: "Stay as an Owner" }));
    fireEvent.click(screen.getByRole("button", { name: /confirm transfer/i }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/changed elsewhere/i);
    await waitFor(() => expect(onRefresh).toHaveBeenCalledTimes(1));
    expect(onOwnershipTransferred).not.toHaveBeenCalled();
    expect(screen.getByRole("region", { name: "Transfer ownership" })).toBeInTheDocument();
  });

  it("loads the current space revision when no spaceRevision prop is given", async () => {
    const successor: Member = {
      ...readerMember,
      is_owner: true,
      flags: { ...ownerMember.flags },
      version: "3",
    };
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const req = input as Request;
      const path = new URL(req.url).pathname;
      if (req.method === "GET" && path === "/api/v1/spaces/s1") {
        return Response.json({
          id: "s1",
          name: "Reading group",
          revision: "11",
          my_membership: ownerMember,
        });
      }
      if (req.method === "POST" && path === "/api/v1/spaces/s1/transfer-ownership") {
        expect(await req.json()).toEqual({
          revision: "11",
          target_user_id: "u-reader",
          target_version: "2",
          previous_owner_action: "stay_owner",
        });
        return Response.json({
          space: {
            id: "s1",
            name: "Reading group",
            revision: "12",
            my_membership: { ...ownerMember, version: "2" },
          },
          successor,
        });
      }
      throw new Error(`Unexpected ${req.method} ${path}`);
    });
    vi.stubGlobal("fetch", fetchMock);
    const onOwnershipTransferred = vi.fn();

    render(
      <MembersPanel
        spaceId="s1"
        members={[ownerMember, readerMember]}
        currentUserId="u-owner"
        canManage
        onOwnershipTransferred={onOwnershipTransferred}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /transfer ownership/i }));
    fireEvent.click(screen.getByRole("radio", { name: "Stay as an Owner" }));
    fireEvent.click(screen.getByRole("button", { name: /confirm transfer/i }));

    await waitFor(() => {
      expect(onOwnershipTransferred).toHaveBeenCalledWith({
        space: {
          id: "s1",
          name: "Reading group",
          revision: "12",
          my_membership: { ...ownerMember, version: "2" },
        },
        successor,
        previousOwnerAction: "stay_owner",
      });
    });
  });

  it("disables transfer confirmation when a solo owner has no other members", () => {
    render(
      <MembersPanel
        spaceId="s1"
        spaceRevision="7"
        members={[ownerMember]}
        currentUserId="u-owner"
        canManage
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /leave space/i }));
    expect(screen.getByText(/no other active members/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /confirm transfer/i })).toBeDisabled();
  });

  it("hides transfer from non-owners and keeps direct leave for a co-owner", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const req = input as Request;
      const path = new URL(req.url).pathname;
      if (req.method === "POST" && path === "/api/v1/spaces/s1/leave") {
        return new Response(null, { status: 204 });
      }
      throw new Error(`Unexpected ${req.method} ${path}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    const coOwnerMember: Member = {
      ...readerMember,
      is_owner: true,
      flags: { ...ownerMember.flags },
    };
    const onLeftSpace = vi.fn();
    const { rerender } = render(
      <MembersPanel
        spaceId="s1"
        spaceRevision="7"
        members={[ownerMember, readerMember]}
        currentUserId="u-reader"
        canManage={false}
        onLeftSpace={onLeftSpace}
      />,
    );
    expect(screen.queryByRole("button", { name: /transfer ownership/i })).not.toBeInTheDocument();

    rerender(
      <MembersPanel
        spaceId="s1"
        spaceRevision="7"
        members={[ownerMember, coOwnerMember]}
        currentUserId="u-owner"
        canManage
        onLeftSpace={onLeftSpace}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /leave space/i }));
    expect(screen.queryByRole("region", { name: "Transfer ownership" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /confirm leave/i }));
    await waitFor(() => expect(onLeftSpace).toHaveBeenCalledTimes(1));
  });
});

describe("InvitesPanel", () => {
  it("creates an invite with defaults, shows one-time URL warning, and revokes active invites", async () => {
    const activeInvite: Invite = {
      id: "inv-1",
      creator: "u-owner",
      created_at: "2026-12-20T00:00:00Z",
      expires_at: "2027-01-20T00:00:00Z",
      revoked_at: null,
      max_uses: 5,
      uses: 1,
    };
    const revokedInvite: Invite = {
      ...activeInvite,
      id: "inv-2",
      revoked_at: "2026-12-21T00:00:00Z",
    };

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const req = input as Request;
      const path = new URL(req.url).pathname;
      if (req.method === "POST" && path === "/api/v1/spaces/s1/invites") {
        expect(await req.json()).toEqual({ max_uses: 1, hours: 72 });
        return Response.json(
          {
            invite: { ...activeInvite, id: "inv-new", max_uses: 1, uses: 0 },
            join_url: "/join#token=secret-token-123",
          },
          { status: 201 },
        );
      }
      if (req.method === "DELETE" && path === "/api/v1/spaces/s1/invites/inv-1") {
        return new Response(null, { status: 204 });
      }
      throw new Error(`Unexpected ${req.method} ${path}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    const onInviteCreated = vi.fn();
    const onInviteRevoked = vi.fn();
    render(
      <InvitesPanel
        spaceId="s1"
        invites={[activeInvite, revokedInvite]}
        onInviteCreated={onInviteCreated}
        onInviteRevoked={onInviteRevoked}
      />,
    );

    expect(screen.getByLabelText(/max uses/i)).toHaveValue(1);
    expect(screen.getByLabelText(/expires in/i)).toHaveValue(72);
    expect(screen.getByText("Active")).toBeInTheDocument();
    expect(screen.getByText("Revoked")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /create invite link/i }));
    expect(await screen.findByText(/won't be shown again/i)).toBeInTheDocument();
    expect(screen.getByLabelText("Invite join URL")).toHaveValue(
      `${window.location.origin}/join#token=secret-token-123`,
    );
    expect(onInviteCreated).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: /revoke invite/i }));
    fireEvent.click(screen.getByRole("button", { name: /confirm revoke/i }));
    await waitFor(() => {
      expect(onInviteRevoked).toHaveBeenCalledWith("inv-1");
    });
  });

  it("clears the newly created invite card and copy action when that same invite is revoked", async () => {
    const newInvite: Invite = {
      id: "inv-new",
      creator: "u-owner",
      created_at: "2026-12-20T00:00:00Z",
      expires_at: "2027-01-20T00:00:00Z",
      revoked_at: null,
      max_uses: 1,
      uses: 0,
    };
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const req = input as Request;
      const path = new URL(req.url).pathname;
      if (req.method === "POST" && path === "/api/v1/spaces/s1/invites") {
        return Response.json(
          {
            invite: newInvite,
            join_url: "/join#token=secret-new-123",
          },
          { status: 201 },
        );
      }
      if (req.method === "DELETE" && path === "/api/v1/spaces/s1/invites/inv-new") {
        return new Response(null, { status: 204 });
      }
      throw new Error(`Unexpected ${req.method} ${path}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    const onInviteRevoked = vi.fn();
    const { rerender } = render(
      <InvitesPanel spaceId="s1" invites={[]} onInviteRevoked={onInviteRevoked} />,
    );

    fireEvent.click(screen.getByRole("button", { name: /create invite link/i }));
    expect(await screen.findByRole("region", { name: "New invite link" })).toBeInTheDocument();

    rerender(
      <InvitesPanel spaceId="s1" invites={[newInvite]} onInviteRevoked={onInviteRevoked} />,
    );

    fireEvent.click(screen.getByRole("button", { name: /copy link/i }));
    expect(await screen.findByRole("button", { name: /copied/i })).toBeInTheDocument();
    expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/join#token=secret-new-123`);

    fireEvent.click(screen.getByRole("button", { name: "Revoke invite (0/1 uses)" }));
    fireEvent.click(screen.getByRole("button", { name: /confirm revoke/i }));
    await waitFor(() => {
      expect(onInviteRevoked).toHaveBeenCalledWith("inv-new");
    });

    expect(screen.queryByRole("region", { name: "New invite link" })).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Invite join URL")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /copy link|copied/i })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /create invite link/i }));
    expect(await screen.findByRole("region", { name: "New invite link" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /copy link/i })).toBeInTheDocument();
  });

  it.each([
    {
      label: "revoked",
      patch: { revoked_at: "2026-12-22T00:00:00Z" },
    },
    {
      label: "exhausted",
      patch: { uses: 1, max_uses: 1 },
    },
    {
      label: "expired",
      patch: { expires_at: "2020-01-01T00:00:00Z" },
    },
  ])("clears the newly created invite card when refreshed invites mark it $label", async ({ patch }) => {
    const newInvite: Invite = {
      id: "inv-new",
      creator: "u-owner",
      created_at: "2026-12-20T00:00:00Z",
      expires_at: "2027-01-20T00:00:00Z",
      revoked_at: null,
      max_uses: 1,
      uses: 0,
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const req = input as Request;
        const path = new URL(req.url).pathname;
        if (req.method === "POST" && path === "/api/v1/spaces/s1/invites") {
          return Response.json(
            {
              invite: newInvite,
              join_url: "/join#token=secret-refresh-123",
            },
            { status: 201 },
          );
        }
        throw new Error(`Unexpected ${req.method} ${path}`);
      }),
    );

    const { rerender } = render(<InvitesPanel spaceId="s1" invites={[]} />);
    fireEvent.click(screen.getByRole("button", { name: /create invite link/i }));
    expect(await screen.findByRole("region", { name: "New invite link" })).toBeInTheDocument();

    rerender(<InvitesPanel spaceId="s1" invites={[{ ...newInvite, ...patch }]} />);
    expect(screen.queryByRole("region", { name: "New invite link" })).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Invite join URL")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /copy link/i })).not.toBeInTheDocument();

    // Ensure state was actually cleared (not just hidden) even if the row disappears later.
    rerender(<InvitesPanel spaceId="s1" invites={[]} />);
    expect(screen.queryByRole("region", { name: "New invite link" })).not.toBeInTheDocument();
  });

  it("preserves the newly created invite link card when revoking a different invite", async () => {
    const otherInvite: Invite = {
      id: "inv-other",
      creator: "u-owner",
      created_at: "2026-12-20T00:00:00Z",
      expires_at: "2027-01-20T00:00:00Z",
      revoked_at: null,
      max_uses: 5,
      uses: 1,
    };
    const newInvite: Invite = {
      ...otherInvite,
      id: "inv-new",
      max_uses: 1,
      uses: 0,
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const req = input as Request;
        const path = new URL(req.url).pathname;
        if (req.method === "POST" && path === "/api/v1/spaces/s1/invites") {
          return Response.json(
            {
              invite: newInvite,
              join_url: "/join#token=keep-this-link",
            },
            { status: 201 },
          );
        }
        if (req.method === "DELETE" && path === "/api/v1/spaces/s1/invites/inv-other") {
          return new Response(null, { status: 204 });
        }
        throw new Error(`Unexpected ${req.method} ${path}`);
      }),
    );

    const onInviteRevoked = vi.fn();
    const { rerender } = render(
      <InvitesPanel spaceId="s1" invites={[otherInvite]} onInviteRevoked={onInviteRevoked} />,
    );

    fireEvent.click(screen.getByRole("button", { name: /create invite link/i }));
    expect(await screen.findByLabelText("Invite join URL")).toHaveValue(
      `${window.location.origin}/join#token=keep-this-link`,
    );

    rerender(
      <InvitesPanel
        spaceId="s1"
        invites={[otherInvite, newInvite]}
        onInviteRevoked={onInviteRevoked}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Revoke invite (1/5 uses)" }));
    fireEvent.click(screen.getByRole("button", { name: /confirm revoke/i }));
    await waitFor(() => {
      expect(onInviteRevoked).toHaveBeenCalledWith("inv-other");
    });

    expect(screen.getByRole("region", { name: "New invite link" })).toBeInTheDocument();
    expect(screen.getByLabelText("Invite join URL")).toHaveValue(
      `${window.location.origin}/join#token=keep-this-link`,
    );
    expect(screen.getByRole("button", { name: /copy link/i })).toBeInTheDocument();

    rerender(
      <InvitesPanel
        spaceId="s1"
        invites={[
          { ...otherInvite, revoked_at: "2026-12-22T00:00:00Z" },
          newInvite,
        ]}
        onInviteRevoked={onInviteRevoked}
      />,
    );

    expect(screen.getByRole("region", { name: "New invite link" })).toBeInTheDocument();
    expect(screen.getByLabelText("Invite join URL")).toHaveValue(
      `${window.location.origin}/join#token=keep-this-link`,
    );
  });

  it("shows the error banner and preserves the newly created invite link card when revoke fails", async () => {
    const newInvite: Invite = {
      id: "inv-new",
      creator: "u-owner",
      created_at: "2026-12-20T00:00:00Z",
      expires_at: "2027-01-20T00:00:00Z",
      revoked_at: null,
      max_uses: 1,
      uses: 0,
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const req = input as Request;
        const path = new URL(req.url).pathname;
        if (req.method === "POST" && path === "/api/v1/spaces/s1/invites") {
          return Response.json(
            {
              invite: newInvite,
              join_url: "/join#token=stay-visible-on-error",
            },
            { status: 201 },
          );
        }
        if (req.method === "DELETE" && path === "/api/v1/spaces/s1/invites/inv-new") {
          return Response.json(
            {
              error: {
                code: "internal_error",
                message: "Could not revoke invite right now.",
                request_id: "req-err",
              },
            },
            { status: 500 },
          );
        }
        throw new Error(`Unexpected ${req.method} ${path}`);
      }),
    );

    const onInviteRevoked = vi.fn();
    const { rerender } = render(
      <InvitesPanel spaceId="s1" invites={[]} onInviteRevoked={onInviteRevoked} />,
    );

    fireEvent.click(screen.getByRole("button", { name: /create invite link/i }));
    expect(await screen.findByLabelText("Invite join URL")).toHaveValue(
      `${window.location.origin}/join#token=stay-visible-on-error`,
    );

    rerender(
      <InvitesPanel spaceId="s1" invites={[newInvite]} onInviteRevoked={onInviteRevoked} />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Revoke invite (0/1 uses)" }));
    fireEvent.click(screen.getByRole("button", { name: /confirm revoke/i }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Could not revoke invite right now.",
    );
    expect(onInviteRevoked).not.toHaveBeenCalled();

    expect(screen.getByRole("region", { name: "New invite link" })).toBeInTheDocument();
    expect(screen.getByLabelText("Invite join URL")).toHaveValue(
      `${window.location.origin}/join#token=stay-visible-on-error`,
    );
    expect(screen.getByRole("button", { name: /copy link/i })).toBeInTheDocument();
  });

  it("uses past-tense labels for revoked/expired invites and disables all Revoke buttons while revoking", async () => {
    const activeA: Invite = {
      id: "inv-a",
      creator: "u-owner",
      created_at: "2026-12-20T00:00:00Z",
      expires_at: "2027-01-20T00:00:00Z",
      revoked_at: null,
      max_uses: 2,
      uses: 0,
    };
    const activeB: Invite = { ...activeA, id: "inv-b", max_uses: 3 };
    const expiredInvite: Invite = {
      ...activeA,
      id: "inv-exp",
      expires_at: "2020-01-01T12:00:00Z",
    };
    const revokedInvite: Invite = {
      ...activeA,
      id: "inv-rev",
      revoked_at: "2026-12-21T12:00:00Z",
    };

    let resolveRevoke!: () => void;
    vi.stubGlobal(
      "fetch",
      vi.fn(
        () =>
          new Promise<Response>((resolve) => {
            resolveRevoke = () => resolve(new Response(null, { status: 204 }));
          }),
      ),
    );

    render(
      <InvitesPanel
        spaceId="s1"
        invites={[activeA, activeB, expiredInvite, revokedInvite]}
        hideHeading
      />,
    );

    expect(screen.queryByRole("heading", { level: 2, name: "Invites" })).not.toBeInTheDocument();
    expect(screen.getByText(/^Expired /)).toBeInTheDocument();
    expect(screen.getByText(/^Revoked /)).toBeInTheDocument();

    const revokeA = screen.getByRole("button", { name: "Revoke invite (0/2 uses)" });
    const revokeB = screen.getByRole("button", { name: "Revoke invite (0/3 uses)" });
    fireEvent.click(revokeA);
    fireEvent.click(screen.getByRole("button", { name: "Confirm revoke" }));

    expect(screen.getByRole("button", { name: "Revoking..." })).toBeDisabled();
    expect(revokeB).toBeDisabled();

    resolveRevoke();
    await waitFor(() => expect(revokeB).toBeEnabled());
  });

  it("shows creator display names, creation/revocation timestamps, active-only filter, revoke cancel, presets, and accessible auto-reset copy feedback", async () => {
    const activeInvite: Invite = {
      id: "inv-active",
      creator: "u-owner",
      created_at: "2026-12-20T10:00:00Z",
      expires_at: "2027-01-20T10:00:00Z",
      revoked_at: null,
      max_uses: 10,
      uses: 2,
    };
    const revokedInvite: Invite = {
      ...activeInvite,
      id: "inv-revoked",
      creator: "u-former",
      revoked_at: "2026-12-21T12:00:00Z",
    };
    const expiredInvite: Invite = {
      ...activeInvite,
      id: "inv-expired",
      expires_at: "2020-01-01T12:00:00Z",
    };
    const exhaustedInvite: Invite = {
      ...activeInvite,
      id: "inv-exhausted",
      uses: 10,
      max_uses: 10,
    };
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const req = input as Request;
      const path = new URL(req.url).pathname;
      if (req.method === "POST" && path === "/api/v1/spaces/s1/invites") {
        expect(await req.json()).toEqual({ max_uses: 10, hours: 168 });
        return Response.json(
          {
            invite: { ...activeInvite, id: "inv-preset", uses: 0 },
            join_url: "/join#token=preset-link-123",
          },
          { status: 201 },
        );
      }
      throw new Error(`Unexpected ${req.method} ${path}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    render(
      <InvitesPanel
        spaceId="s1"
        invites={[activeInvite, revokedInvite, expiredInvite, exhaustedInvite]}
        membersById={{ [ownerMember.profile.id]: ownerMember }}
      />,
    );

    // Creator display names and fallback
    expect(screen.getAllByText(/by Maya Lin/).length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText(/by Former member/)).toBeInTheDocument();
    expect(screen.getAllByText(/^Created /).length).toBe(4);
    expect(screen.getByText(/^Revoked /)).toBeInTheDocument();

    // Active-only filter hides revoked, expired, exhausted invites
    fireEvent.click(screen.getByRole("checkbox", { name: /active only \(1\)/i }));
    expect(screen.getByText("Active")).toBeInTheDocument();
    expect(screen.queryByText("Revoked")).not.toBeInTheDocument();
    expect(screen.queryByText("Expired")).not.toBeInTheDocument();
    expect(screen.queryByText("Exhausted")).not.toBeInTheDocument();

    // Cancel revoke confirmation does not call DELETE
    fireEvent.click(screen.getByRole("button", { name: "Revoke invite (2/10 uses)" }));
    expect(screen.getByText("Revoke this invite?")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByText("Revoke this invite?")).not.toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();

    // Quick preset populates inputs and creates matching invite
    fireEvent.click(screen.getByRole("button", { name: "Group · 10 uses · 7 days" }));
    expect(screen.getByLabelText(/max uses/i)).toHaveValue(10);
    expect(screen.getByLabelText(/expires in/i)).toHaveValue(168);
    fireEvent.click(screen.getByRole("button", { name: /create invite link/i }));
    expect(await screen.findByRole("region", { name: "New invite link" })).toBeInTheDocument();

    // Accessible copy feedback with aria-live announcement and auto-reset
    vi.useFakeTimers();
    try {
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: /copy link/i }));
        await Promise.resolve();
      });
      expect(screen.getByRole("button", { name: /copied/i })).toBeInTheDocument();
      expect(screen.getByRole("status")).toHaveTextContent("Invite link copied to clipboard.");

      await act(async () => {
        vi.advanceTimersByTime(2600);
      });
      expect(screen.getByRole("button", { name: /copy link/i })).toBeInTheDocument();
      expect(screen.getByRole("status")).toHaveTextContent("");
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("MembersPanel enhancements (#49)", () => {
  it("displays joined date, permission helper descriptions, search/filter, reading summary, and public-only portfolio links", () => {
    const publicMember: Member = {
      ...editorMember,
      profile: {
        ...editorMember.profile,
        handle: "grace-hopper",
        portfolio_public: true,
      },
    };
    const privateMember: Member = {
      ...readerMember,
      profile: {
        ...readerMember.profile,
        handle: "private-alan",
        portfolio_public: false,
      },
    };
    const onOpenPortfolio = vi.fn();

    render(
      <MembersPanel
        spaceId="s1"
        members={[ownerMember, publicMember, privateMember]}
        currentUserId={ownerMember.profile.id}
        canManage
        readingStatsByUserId={{
          [ownerMember.profile.id]: { inProgress: 2, finished: 1 },
          [publicMember.profile.id]: { inProgress: 1, finished: 0 },
        }}
        onOpenPortfolio={onOpenPortfolio}
      />,
    );

    // Joined dates and helper descriptions
    expect(screen.getAllByText(/^Joined /).length).toBe(3);
    expect(
      screen.getAllByText("Can add new books and editions to the shelf").length,
    ).toBeGreaterThanOrEqual(1);

    // Reading summaries
    expect(screen.getByText("2 reading · 1 finished")).toBeInTheDocument();
    expect(screen.getByText("1 reading")).toBeInTheDocument();
    expect(screen.getByText("No books in progress")).toBeInTheDocument();

    // Public portfolio link only for portfolio_public=true with handle
    const priyaLink = screen.getByRole("link", {
      name: "View Priya Nair's reading portfolio",
    });
    expect(priyaLink).toHaveAttribute("href", "/u/grace-hopper");
    expect(
      screen.queryByRole("link", { name: "View Omar Farouk's reading portfolio" }),
    ).not.toBeInTheDocument();
    expect(screen.queryByText("@private-alan")).not.toBeInTheDocument();

    fireEvent.click(priyaLink);
    expect(onOpenPortfolio).toHaveBeenCalledWith("grace-hopper");

    // Search/filter members by handle, clear search recovery
    const searchInput = screen.getByRole("searchbox", { name: "Search members" });
    fireEvent.change(searchInput, { target: { value: "grace-hopper" } });
    expect(screen.getByText("Showing 1 of 3 members (3/20 capacity).")).toBeInTheDocument();
    expect(screen.getByText("Priya Nair")).toBeInTheDocument();
    expect(screen.queryByText("Omar Farouk")).not.toBeInTheDocument();

    fireEvent.change(searchInput, { target: { value: "nonexistent" } });
    expect(screen.getByText(/No members match/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
    expect(screen.getByText("3 of 20 members in this space.")).toBeInTheDocument();
  });
});

describe("JoinSpacePage", () => {
  it("strips the URL token and stores it only for OAuth handoff", async () => {
    window.history.replaceState(null, "", "/join#token=tok-abc-xyz");
    const signInWithGoogle = vi.fn().mockResolvedValue(true);
    const auth = makeAuthValue({ status: "unauthenticated", signInWithGoogle });

    render(
      <AuthContext.Provider value={auth}>
        <JoinSpacePage />
      </AuthContext.Provider>,
    );

    const signInBtn = await screen.findByRole("button", { name: /sign in with google to join/i });
    expect(window.location.hash).toBe("");
    expect(sessionStorage.getItem(INVITE_STORAGE_KEY)).toBeNull();

    fireEvent.click(signInBtn);
    expect(signInWithGoogle).toHaveBeenCalledWith("/join", expect.any(AbortSignal));
    expect(sessionStorage.getItem(INVITE_STORAGE_KEY)).toBe("tok-abc-xyz");
  });

  it("clears the invite after a terminal sign-in error and retries from the original link", async () => {
    const originalLink = "/join#token=retry-invite";
    window.history.replaceState(null, "", originalLink);
    let attempts = 0;
    const navigate = vi.fn();
    const signInURL = "https://accounts.google.com/o/oauth2/v2/auth";
    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
      if (input === "/api/auth/get-session") return Response.json(null);
      if (input === "/api/auth/sign-in/social") {
        attempts += 1;
        expect(sessionStorage.getItem(INVITE_STORAGE_KEY)).toBe("retry-invite");
        return attempts === 1
          ? Response.json({ message: "Google sign-in could not start." }, { status: 400 })
          : Response.json({ url: signInURL, redirect: true });
      }
      throw new Error("Unexpected request");
    });

    const cancel = vi.fn();
    render(<AuthProvider onNavigate={navigate}><JoinSpacePage onCancel={cancel} /></AuthProvider>);

    fireEvent.click(await screen.findByRole("button", { name: /sign in with google to join/i }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Google sign-in could not start.");
    expect(sessionStorage.getItem(INVITE_STORAGE_KEY)).toBeNull();
    expect(screen.queryByRole("button", { name: /sign in with google to join/i })).toBeNull();

    window.history.replaceState(null, "", originalLink);
    fireEvent(window, new HashChangeEvent("hashchange"));
    fireEvent.click(await screen.findByRole("button", { name: /sign in with google to join/i }));
    await waitFor(() => expect(navigate).toHaveBeenCalledWith(signInURL));
    expect(window.location.hash).toBe("");
    expect(sessionStorage.getItem(INVITE_STORAGE_KEY)).toBe("retry-invite");

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(cancel).toHaveBeenCalledOnce();
    expect(sessionStorage.getItem(INVITE_STORAGE_KEY)).toBeNull();
  });

  it.each([false, true])("keeps the callback cancellation banner and drops the OAuth handoff (StrictMode: %s)",
    async (strict) => {
      sessionStorage.setItem(INVITE_STORAGE_KEY, "callback-invite");
      window.history.replaceState(null, "", "/join?error=access_denied&error_description=cancelled&neon_auth_session_verifier=old");
      const fetchMock = vi.fn();
      vi.stubGlobal("fetch", fetchMock);
      const join = <AuthProvider><JoinSpacePage /></AuthProvider>;
      render(strict ? <StrictMode>{join}</StrictMode> : join);

      expect(await screen.findByRole("alert")).toHaveTextContent("Google sign-in did not complete.");
      expect(sessionStorage.getItem(INVITE_STORAGE_KEY)).toBeNull();
      expect(window.location.search).toBe("");
      expect(screen.queryByRole("button", { name: /sign in with google to join/i })).toBeNull();
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  it("drops the captured invite when profile sync ends the session with a 401", async () => {
    sessionStorage.setItem(INVITE_STORAGE_KEY, "handoff-invite");
    window.history.replaceState(null, "", "/join");
    const onSignOut = vi.fn();
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      if (input === "/api/auth/get-session") {
        return Response.json({ session: { userId: "test-reader" }, user: { id: "test-reader" } });
      }
      if (input === "/api/auth/token") return Response.json({ token: validToken });
      if (input instanceof Request && new URL(input.url).pathname === "/api/v1/me/sync") {
        return Response.json({ error: { code: "unauthorized", message: "Unauthorized" } }, { status: 401 });
      }
      throw new Error(`Unexpected request: ${input}`);
    });
    vi.stubGlobal("fetch", fetchMock);
    render(<AuthProvider onSignOut={onSignOut}><JoinSpacePage /></AuthProvider>);

    await waitFor(() => expect(onSignOut).toHaveBeenCalledOnce());
    expect(await screen.findByRole("alert")).toHaveTextContent(/invalid, expired, or revoked/i);
    expect(screen.queryByRole("button", { name: /sign in with google to join/i })).toBeNull();
    expect(sessionStorage.getItem(INVITE_STORAGE_KEY)).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("drops the captured invite before bootstrap rehydrates a switched account", async () => {
    window.history.replaceState(null, "", "/join#token=old-account-invite");
    const newSubject = "switched-reader";
    const newToken = `hdr.${btoa(JSON.stringify({ sub: newSubject, exp: Math.floor(Date.now() / 1000) + 600 })).replace(/=+$/, "")}.sig`;
    const acceptInvite = vi.fn(() => Response.json(null, { status: 500 }));
    let bootstraps = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      if (input === "/api/auth/get-session") {
        bootstraps++;
        const userId = bootstraps === 1 ? "test-reader" : newSubject;
        return Response.json({ session: { userId }, user: { id: userId } });
      }
      if (input === "/api/auth/token") return Response.json({ token: newToken });
      if (input instanceof Request) {
        switch (new URL(input.url).pathname) {
          case "/api/v1/me/sync":
            expect(input.headers.get("Authorization")).toBe(`Bearer ${newToken}`);
            return Response.json({ id: newSubject, display_name: "Switched Reader", avatar_url: null });
          case "/api/v1/invites/accept":
            return acceptInvite();
        }
      }
      throw new Error(`Unexpected request: ${input}`);
    });
    vi.stubGlobal("fetch", fetchMock);
    function CurrentAccount() {
      const { profile } = useAuth();
      return <p>{profile?.display_name}</p>;
    }
    render(<AuthProvider><CurrentAccount /><JoinSpacePage /></AuthProvider>);

    await screen.findByText("Switched Reader");
    expect(await screen.findByRole("alert")).toHaveTextContent(/invalid, expired, or revoked/i);
    expect(bootstraps).toBe(2);
    expect(acceptInvite).not.toHaveBeenCalled();
    expect(window.location.hash).toBe("");
    expect(sessionStorage.getItem(INVITE_STORAGE_KEY)).toBeNull();
  });

  it("previews invite when signed in, requires explicit join click, calls onJoined, and clears sessionStorage", async () => {
    sessionStorage.setItem(INVITE_STORAGE_KEY, "tok-ready");
    const space: Space = {
      id: "s-joined",
      name: "Cozy Club",
      revision: "1",
      my_membership: readerMember,
    };
    const acceptCalls = vi.fn();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const req = input as Request;
        const path = new URL(req.url).pathname;
        if (path === "/api/v1/invites/preview") {
          expect(await req.json()).toEqual({ token: "tok-ready" });
          return Response.json({
            space_name: "Cozy Club",
            valid: true,
            expires_at: "2027-01-20T00:00:00Z",
          });
        }
        if (path === "/api/v1/invites/accept") {
          acceptCalls();
          expect(await req.json()).toEqual({ token: "tok-ready" });
          return Response.json(space);
        }
        throw new Error(`Unexpected ${req.method} ${path}`);
      }),
    );

    const onJoined = vi.fn();
    const auth = makeAuthValue({
      status: "authenticated",
      profile: readerMember.profile,
    });

    render(
      <AuthContext.Provider value={auth}>
        <JoinSpacePage onJoined={onJoined} />
      </AuthContext.Provider>,
    );

    expect(await screen.findByRole("heading", { name: "Cozy Club" })).toBeInTheDocument();
    expect(screen.getByText(/Valid invite · Expires/)).toBeInTheDocument();
    expect(acceptCalls).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Join Cozy Club" }));
    await waitFor(() => {
      expect(onJoined).toHaveBeenCalledWith(space);
    });
    expect(acceptCalls).toHaveBeenCalledOnce();
    expect(sessionStorage.getItem(INVITE_STORAGE_KEY)).toBeNull();
  });

  it("shows preview details to unauthenticated users before Google sign-in", async () => {
    window.history.replaceState(null, "", "/join#token=tok-preview-anon");
    const signInWithGoogle = vi.fn().mockResolvedValue(true);
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const req = input as Request;
        expect(new URL(req.url).pathname).toBe("/api/v1/invites/preview");
        expect(req.headers.get("Authorization")).toBeNull();
        expect(await req.json()).toEqual({ token: "tok-preview-anon" });
        return Response.json({
          space_name: "Midnight Readers",
          valid: true,
          expires_at: "2027-01-20T00:00:00Z",
        });
      }),
    );

    render(
      <AuthContext.Provider value={makeAuthValue({ status: "unauthenticated", signInWithGoogle })}>
        <JoinSpacePage />
      </AuthContext.Provider>,
    );

    expect(await screen.findByRole("heading", { name: "Midnight Readers" })).toBeInTheDocument();
    expect(screen.getByText(/Valid invite · Expires/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /sign in with google to join/i }));
    expect(signInWithGoogle).toHaveBeenCalledWith("/join", expect.any(AbortSignal));
  });

  it("shows clear message and clears sessionStorage on 404 invite_unavailable", async () => {
    window.history.replaceState(null, "", "/join#token=expired-tok");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json(
          {
            error: {
              code: "invite_unavailable",
              message: "Unavailable",
              request_id: "req-404",
            },
          },
          { status: 404 },
        ),
      ),
    );

    const auth = makeAuthValue({
      status: "authenticated",
      profile: readerMember.profile,
    });

    render(
      <AuthContext.Provider value={auth}>
        <JoinSpacePage />
      </AuthContext.Provider>,
    );

    expect(await screen.findByRole("alert")).toHaveTextContent(
      /invalid, expired, or revoked/i,
    );
    expect(screen.queryByRole("button", { name: /join/i })).not.toBeInTheDocument();
    expect(window.location.hash).toBe("");
    expect(sessionStorage.getItem(INVITE_STORAGE_KEY)).toBeNull();
  });
});
