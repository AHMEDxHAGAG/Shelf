import "../../../tests/setup-jest-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { api } from "@/api/client";
import type { components } from "@/api/generated/schema";
import { MembersPanel } from "./MembersPanel";
import {
  ROLE_DEFAULT_FLAGS,
  canKickOrBan,
  canManageBans,
  canManageRoleChange,
  canSoftModerate,
  canToggleModerate,
  derivePreset,
  isChatMuted,
  isVoiceMuted,
  type SpaceRole,
} from "./presets";

type Member = components["schemas"]["Member"];

function makeMember(
  id: string,
  name: string,
  role: SpaceRole,
  overrides: Partial<Member> = {},
): Member {
  return {
    profile: { id, display_name: name, avatar_url: null },
    is_owner: role === "owner",
    role,
    can_moderate: role === "owner" || role === "co_owner",
    flags: { ...ROLE_DEFAULT_FLAGS[role] },
    version: "1",
    joined_at: "2026-01-01T00:00:00Z",
    room_slot: 0,
    ...overrides,
  };
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("space role helpers", () => {
  it("enforces strict rank hierarchy for role changes and moderation", () => {
    expect(canManageRoleChange("owner", "co_owner", "editor")).toBe(true);
    expect(canManageRoleChange("owner", "editor", "co_owner")).toBe(true);
    expect(canManageRoleChange("owner", "owner", "member")).toBe(false);
    expect(canManageRoleChange("owner", "editor", "owner")).toBe(false);

    expect(canManageRoleChange("co_owner", "editor", "member")).toBe(true);
    expect(canManageRoleChange("co_owner", "member", "co_owner")).toBe(false);
    expect(canManageRoleChange("co_owner", "co_owner", "editor")).toBe(false);
    expect(canManageRoleChange("co_owner", "owner", "member")).toBe(false);

    expect(canManageRoleChange("editor", "member", "guest")).toBe(false);

    expect(canToggleModerate("owner", "editor")).toBe(true);
    expect(canToggleModerate("co_owner", "editor")).toBe(true);
    expect(canToggleModerate("co_owner", "co_owner")).toBe(false);
    expect(canToggleModerate("owner", "member")).toBe(false);

    expect(canSoftModerate("owner", "co_owner")).toBe(true);
    expect(canSoftModerate("co_owner", "editor")).toBe(true);
    expect(canSoftModerate("co_owner", "co_owner")).toBe(false);
    expect(canSoftModerate("editor", "member")).toBe(true);
    expect(canSoftModerate("editor", "guest")).toBe(true);
    expect(canSoftModerate("editor", "editor")).toBe(false);
    expect(canSoftModerate("member", "guest")).toBe(false);

    expect(canKickOrBan("owner", true, "co_owner")).toBe(true);
    expect(canKickOrBan("co_owner", true, "editor")).toBe(true);
    expect(canKickOrBan("co_owner", true, "co_owner")).toBe(false);
    expect(canKickOrBan("editor", false, "guest")).toBe(false);
    expect(canKickOrBan("editor", true, "guest")).toBe(true);
    expect(canKickOrBan("editor", true, "editor")).toBe(false);

    expect(canManageBans("owner", true)).toBe(true);
    expect(canManageBans("co_owner", true)).toBe(true);
    expect(canManageBans("editor", true)).toBe(true);
    expect(canManageBans("editor", false)).toBe(false);
    expect(canManageBans("member", false)).toBe(false);
  });

  it("derives role labels and restriction expiry state", () => {
    expect(derivePreset(true, ROLE_DEFAULT_FLAGS.owner, "owner")).toBe("Owner");
    expect(derivePreset(false, ROLE_DEFAULT_FLAGS.co_owner, "co_owner")).toBe("Co-Owner");
    expect(derivePreset(false, ROLE_DEFAULT_FLAGS.editor, "editor")).toBe("Editor");
    expect(derivePreset(false, ROLE_DEFAULT_FLAGS.member, "member")).toBe("Member");
    expect(derivePreset(false, ROLE_DEFAULT_FLAGS.guest, "guest")).toBe("Guest");

    const future = new Date(Date.now() + 60 * 60_000).toISOString();
    const past = new Date(Date.now() - 60_000).toISOString();
    expect(
      isVoiceMuted({
        voice_muted_until: future,
        voice_muted_forever: false,
        chat_muted_until: null,
        chat_muted_forever: false,
        whiteboard_locked: false,
        radio_locked: false,
      }),
    ).toBe(true);
    expect(
      isChatMuted({
        voice_muted_until: null,
        voice_muted_forever: false,
        chat_muted_until: past,
        chat_muted_forever: false,
        whiteboard_locked: false,
        radio_locked: false,
      }),
    ).toBe(false);
  });
});

describe("MembersPanel role hierarchy and moderation UX", () => {
  const spaceId = "11111111-1111-4111-8111-111111111111";

  it("shows rank-gated role buttons, restriction badges, and Co-Owner toggle for primary Owner", () => {
    const members: Member[] = [
      makeMember("u-owner", "Alice", "owner"),
      makeMember("u-co", "Maya", "co_owner"),
      makeMember("u-ed", "Noor", "editor", { can_moderate: true }),
      makeMember("u-mem", "Sam", "member", {
        restrictions: {
          voice_muted_until: null,
          voice_muted_forever: true,
          chat_muted_until: null,
          chat_muted_forever: true,
          whiteboard_locked: true,
          radio_locked: true,
          reason: "noisy mic",
        },
      }),
      makeMember("u-guest", "Leo", "guest"),
    ];

    render(
      <MembersPanel
        spaceId={spaceId}
        members={members}
        currentUserId="u-owner"
        canManage
      />,
    );

    expect(screen.getAllByText("Owner").length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText("Co-Owner").length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText("Editor").length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText("Member").length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText("Guest").length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText("Mod")).toBeInTheDocument();
    expect(screen.getByText("Voice muted")).toBeInTheDocument();
    expect(screen.getByText("Chat muted")).toBeInTheDocument();
    expect(screen.getByText("WB locked")).toBeInTheDocument();
    expect(screen.getByText("Radio locked")).toBeInTheDocument();

    expect(screen.getAllByRole("button", { name: "Co-Owner" }).length).toBeGreaterThanOrEqual(1);
    expect(screen.getByRole("switch", { name: "Allow Noor to kick and ban lower ranks" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: /Banned users/i })).toBeInTheDocument();
  });

  it("hides Co-Owner promotion and equal/higher rank controls from Co-Owner", () => {
    const members: Member[] = [
      makeMember("u-owner", "Alice", "owner"),
      makeMember("u-co1", "Maya", "co_owner"),
      makeMember("u-co2", "Omar", "co_owner"),
      makeMember("u-mem", "Sam", "member"),
    ];

    render(
      <MembersPanel
        spaceId={spaceId}
        members={members}
        currentUserId="u-co1"
        canManage
      />,
    );

    expect(screen.queryByRole("button", { name: "Co-Owner" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Moderate Alice" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Moderate Omar" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Moderate Sam" })).toBeInTheDocument();
  });

  it("allows Editor without can_moderate to soft-moderate Members without Kick/Ban or Bans tab", async () => {
    const putSpy = vi.spyOn(api, "PUT").mockResolvedValue({
      data: makeMember("u-mem", "Sam", "member", {
        restrictions: {
          voice_muted_until: null,
          voice_muted_forever: true,
          chat_muted_until: null,
          chat_muted_forever: false,
          whiteboard_locked: false,
          radio_locked: false,
          reason: "calm down",
        },
      }),
      response: new Response(null, { status: 200 }),
    } as never);

    const members: Member[] = [
      makeMember("u-owner", "Alice", "owner"),
      makeMember("u-ed", "Noor", "editor", { can_moderate: false }),
      makeMember("u-mem", "Sam", "member"),
    ];

    render(
      <MembersPanel
        spaceId={spaceId}
        members={members}
        currentUserId="u-ed"
        canManage={false}
      />,
    );

    expect(screen.queryByRole("tab", { name: /Banned users/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Moderate Alice" })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Moderate Sam" }));
    expect(screen.queryByRole("button", { name: "Kick" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Ban/i })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Until unmuted" }));
    fireEvent.change(screen.getByPlaceholderText("Add a brief note..."), {
      target: { value: "calm down" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Mute voice" }));

    await waitFor(() => {
      expect(putSpy).toHaveBeenCalledWith(
        "/spaces/{spaceId}/members/{userId}/restrictions",
        expect.objectContaining({
          params: { path: { spaceId, userId: "u-mem" } },
          body: expect.objectContaining({
            voice_muted_forever: true,
            voice_muted_until: null,
            reason: "calm down",
          }),
        }),
      );
    });
  });

  it("loads Banned users tab and unbans a user", async () => {
    const getSpy = vi.spyOn(api, "GET").mockResolvedValue({
      data: [
        {
          user_id: "u-bad",
          display_name: "Trouble",
          avatar_url: null,
          banned_by: "u-owner",
          banned_by_name: "Alice",
          reason: "spam",
          created_at: "2026-01-01T00:00:00Z",
          expires_at: null,
        },
      ],
      response: new Response(null, { status: 200 }),
    } as never);
    const deleteSpy = vi.spyOn(api, "DELETE").mockResolvedValue({
      response: new Response(null, { status: 204 }),
    } as never);

    render(
      <MembersPanel
        spaceId={spaceId}
        members={[makeMember("u-owner", "Alice", "owner")]}
        currentUserId="u-owner"
        canManage
      />,
    );

    fireEvent.click(screen.getByRole("tab", { name: /Banned users/i }));
    await waitFor(() => {
      expect(getSpy).toHaveBeenCalledWith("/spaces/{spaceId}/bans", {
        params: { path: { spaceId } },
      });
      expect(screen.getByText("Trouble")).toBeInTheDocument();
      expect(screen.getByText("Reason: spam")).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole("button", { name: "Unban" }));
    await waitFor(() => {
      expect(deleteSpy).toHaveBeenCalledWith("/spaces/{spaceId}/bans/{userId}", {
        params: { path: { spaceId, userId: "u-bad" } },
      });
      expect(screen.queryByText("Trouble")).not.toBeInTheDocument();
    });
  });
});
