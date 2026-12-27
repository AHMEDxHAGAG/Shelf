import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import * as THREE from "three";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LibraryEmoteAnimator, type EmoteRig } from "@/features/library/emoteAnimator";
import {
  EMOTE_COOLDOWN_MS,
  EmoteDeduplicator,
  MAX_BONK_DISTANCE_M,
  findNearestBonkTarget,
  formatEmoteAnnouncement,
  loadEmoteOptOut,
  saveEmoteOptOut,
} from "@/features/library/emotes";
import { EmotePicker } from "@/features/library/EmotePicker";
import type { RoomPresenceValue } from "@/features/library/useRoomPresence";

function makeRig(userId: string, x: number, z: number): EmoteRig {
  const root = new THREE.Group();
  root.position.set(x, 0, z);
  const model = new THREE.Group();
  const headNode = new THREE.Group();
  const armsNode = new THREE.Group();
  const grip = new THREE.Group();
  armsNode.add(grip);
  model.add(headNode, armsNode);
  root.add(model);
  return { userId, root, model, headNode, armsNode, grip, state: "browsing", distant: false };
}

function makeMember(id: string, name: string) {
  return {
    profile: { id, display_name: name, avatar_url: null },
    is_owner: id === "u1",
    joined_at: "2026-01-01T00:00:00Z",
    flags: {
      can_add_books: true,
      can_edit_books: true,
      can_delete_books: true,
      can_invite: true,
      can_track_progress: true,
    },
    version: "1",
    room_slot: id === "u1" ? 0 : 1,
  };
}

describe("library avatar emotes helpers", () => {
  afterEach(() => {
    localStorage.clear();
  });

  it("finds the closest eligible browsing friend on the same floor and reports opt-out", () => {
    const selfPose = { x: 5, z: 5, yaw: 0, zone: "desks" as const };
    const roster = [
      { user_id: "u1", state: "browsing" as const, slot: 0, pose: selfPose },
      { user_id: "u2", state: "browsing" as const, slot: 1, pose: { x: 5.8, z: 5, yaw: 0, zone: "desks" as const }, no_bonks: true },
      { user_id: "u3", state: "browsing" as const, slot: 2, pose: { x: 5 + MAX_BONK_DISTANCE_M, z: 5, yaw: 0, zone: "stacks" as const } },
      { user_id: "u4", state: "reading" as const, slot: 3, pose: { x: 5.2, z: 5, yaw: 0, zone: "desks" as const } },
      { user_id: "u5", state: "browsing" as const, slot: 4, pose: { x: 5.1, z: 5, yaw: 0, zone: "gallery" as const } },
    ];
    expect(findNearestBonkTarget("u1", selfPose, roster)).toMatchObject({ userId: "u3", reason: "ok" });

    expect(findNearestBonkTarget("u1", selfPose, roster.filter((r) => r.user_id !== "u3"))).toMatchObject({
      userId: null,
      reason: "opted_out",
      blockedUserId: "u2",
    });

    expect(findNearestBonkTarget("u1", selfPose, [roster[0]!, roster[3]!, roster[4]!])).toMatchObject({
      userId: null,
      reason: "no_friends_nearby",
    });
  });

  it("deduplicates ephemeral emote IDs and drops expired events", () => {
    const dedup = new EmoteDeduplicator(2);
    expect(dedup.accept("e1", 5000, 1000)).toBe(true);
    expect(dedup.accept("e1", 5000, 1500)).toBe(false);
    expect(dedup.accept("expired", 900, 1000)).toBe(false);
    expect(dedup.accept("e2", 5000, 1000)).toBe(true);
    expect(dedup.accept("e3", 5000, 1000)).toBe(true);
    // e1 evicted due to bound, reset clears everything
    dedup.reset();
    expect(dedup.accept("e2", 5000, 1000)).toBe(true);
  });

  it("persists per-user opt-out preference safely", () => {
    expect(loadEmoteOptOut("u1")).toBe(false);
    saveEmoteOptOut("u1", true);
    expect(loadEmoteOptOut("u1")).toBe(true);
    expect(loadEmoteOptOut("u2")).toBe(false);
    saveEmoteOptOut("u1", false);
    expect(loadEmoteOptOut("u1")).toBe(false);
  });

  it("formats accessible announcements", () => {
    expect(formatEmoteAnnouncement("Nadia", { id: "1", kind: "wave" })).toBe("Nadia waved.");
    expect(formatEmoteAnnouncement("Nadia", { id: "2", kind: "bonk", target_user_id: "u1" }, "you")).toBe(
      "Nadia gave a playful book bonk to you!",
    );
  });
});

describe("LibraryEmoteAnimator", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("animates bonk book prop and comic star puff with zero root displacement and cleans up", () => {
    const host = document.createElement("div");
    document.body.append(host);
    const played: string[] = [];
    const animator = new LibraryEmoteAnimator({
      host,
      onEmotePlayed: (_actor, emote) => played.push(emote.kind),
    });

    const alice = makeRig("alice", 4, 4);
    const bob = makeRig("bob", 5.2, 4);
    const rigs = new Map([
      ["alice", alice],
      ["bob", bob],
    ]);

    const serverTime = "2026-12-27T12:00:00Z";
    const roster = [
      {
        user_id: "alice",
        state: "browsing" as const,
        slot: 0,
        emote: { id: "bonk-1", kind: "bonk" as const, target_user_id: "bob" },
        emote_until: "2026-12-27T12:00:04Z",
      },
      { user_id: "bob", state: "browsing" as const, slot: 1 },
    ];

    expect(animator.syncRoster(roster, serverTime, (id) => rigs.get(id))).toBe(true);
    // Repeated poll with same event ID must NOT replay.
    expect(animator.syncRoster(roster, serverTime, (id) => rigs.get(id))).toBe(false);
    expect(played).toEqual(["bonk"]);
    expect(alice.grip?.getObjectByName("EmoteBonkBook")).toBeDefined();
    expect(host.querySelector(".library-emote-badge--bonk")?.textContent).toContain("BONK!");

    // Advance past impact frame (~50% of 1.55s) to spawn comic star puff + target wobble.
    for (let i = 0; i < 10; i++) animator.update(0.09, (id) => rigs.get(id));
    expect(animator.puffCount).toBe(1);
    expect(bob.headNode?.rotation.z).not.toBe(0);

    // Zero root displacement or forced movement for either player.
    expect(alice.root.position.toArray()).toEqual([4, 0, 4]);
    expect(bob.root.position.toArray()).toEqual([5.2, 0, 4]);

    // Finish animation and verify prop, badge, and puff are completely released.
    for (let i = 0; i < 30; i++) animator.update(0.09, (id) => rigs.get(id));
    expect(animator.activeCount).toBe(0);
    expect(animator.puffCount).toBe(0);
    expect(alice.grip?.getObjectByName("EmoteBonkBook")).toBeUndefined();
    expect(alice.model.rotation.toArray().slice(0, 3)).toEqual([0, 0, 0]);
    expect(bob.headNode?.rotation.z).toBe(0);
    expect(host.querySelector(".library-emote-badge")).toBeNull();

    animator.dispose();
  });

  it("respects reduced motion and suppresses bonks targeted at an opted-out viewer", () => {
    const host = document.createElement("div");
    document.body.append(host);
    const animator = new LibraryEmoteAnimator({ host });
    animator.setReducedMotion(true);
    animator.setViewerPreferences("bob", true);

    const alice = makeRig("alice", 4, 4);
    const bob = makeRig("bob", 5, 4);
    const rigs = new Map([
      ["alice", alice],
      ["bob", bob],
    ]);
    const serverTime = "2026-12-27T12:00:00Z";

    // Opted-out viewer skips bonk aimed at them.
    expect(
      animator.syncRoster(
        [
          {
            user_id: "alice",
            state: "browsing",
            slot: 0,
            emote: { id: "bonk-blocked", kind: "bonk", target_user_id: "bob" },
            emote_until: "2026-12-27T12:00:04Z",
          },
        ],
        serverTime,
        (id) => rigs.get(id),
      ),
    ).toBe(false);
    expect(animator.activeCount).toBe(0);

    // Cheer under reduced motion shows static badge without bouncing or spawning particles.
    expect(
      animator.syncRoster(
        [
          {
            user_id: "alice",
            state: "browsing",
            slot: 0,
            emote: { id: "cheer-rm", kind: "cheer" },
            emote_until: "2026-12-27T12:00:04Z",
          },
        ],
        serverTime,
        (id) => rigs.get(id),
      ),
    ).toBe(true);
    animator.update(0.5, (id) => rigs.get(id));
    expect(alice.model.position.y).toBe(0);
    expect(animator.puffCount).toBe(0);
    expect(host.querySelector('.library-emote-badge[data-reduced="true"]')).toBeInTheDocument();
    animator.dispose();
  });
});

describe("EmotePicker", () => {
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it("opens accessibly, triggers emotes with cooldown, toggles opt-out, and closes on Escape", async () => {
    const sendEmote = vi.fn(async () => true);
    const setBlockTargetedEmotes = vi.fn();
    const members = { u1: makeMember("u1", "Ahmed"), u2: makeMember("u2", "Nadia") };
    const presence: RoomPresenceValue = {
      roster: [
        { user_id: "u1", state: "browsing", slot: 0, pose: { x: 4, z: 4, yaw: 0, zone: "desks" } },
        { user_id: "u2", state: "browsing", slot: 1, pose: { x: 5.2, z: 4, yaw: 0, zone: "desks" } },
      ],
      onlineCount: 2,
      status: "live",
      myState: "browsing",
      manualReading: false,
      pdfReading: false,
      serverTime: "2026-12-27T12:00:00Z",
      startManualReading: vi.fn(),
      stopManualReading: vi.fn(),
      setPdfReadingActive: vi.fn(),
      sendEmote,
      blockTargetedEmotes: false,
      setBlockTargetedEmotes,
      retry: vi.fn(),
    };

    render(
      <EmotePicker
        presence={presence}
        members={members}
        currentUserId="u1"
        hidden={false}
        announcement="Nadia waved."
      />,
    );

    expect(screen.getByRole("status")).toHaveTextContent("Nadia waved.");
    const launcher = screen.getByRole("button", { name: "Library emotes" });
    fireEvent.click(launcher);
    expect(screen.getByRole("dialog", { name: "Library emotes" })).toBeInTheDocument();

    // Opt-out switch works.
    const toggle = screen.getByRole("switch", { name: "Allow playful bonks" });
    expect(toggle).toHaveAttribute("aria-checked", "true");
    fireEvent.click(toggle);
    expect(setBlockTargetedEmotes).toHaveBeenCalledWith(true);

    // Bonk targets nearby friend Nadia.
    const bonkBtn = screen.getByRole("button", { name: "Book bonk Nadia" });
    expect(bonkBtn).toBeEnabled();
    await act(async () => {
      fireEvent.click(bonkBtn);
    });
    expect(sendEmote).toHaveBeenCalledWith({ kind: "bonk", target_user_id: "u2" });

    // Cooldown disables emote buttons immediately.
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Wave" })).toBeDisabled();
    });
    expect(EMOTE_COOLDOWN_MS).toBe(3000);

    // Escape closes popover and returns focus to launcher.
    fireEvent.keyDown(screen.getByRole("dialog", { name: "Library emotes" }), { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "Library emotes" })).toBeNull();
  });

  it("explains when the nearby friend opted out of bonks", () => {
    const members = { u1: makeMember("u1", "Ahmed"), u2: makeMember("u2", "Nadia") };
    const presence: RoomPresenceValue = {
      roster: [
        { user_id: "u1", state: "browsing", slot: 0, pose: { x: 4, z: 4, yaw: 0, zone: "desks" } },
        { user_id: "u2", state: "browsing", slot: 1, pose: { x: 5.2, z: 4, yaw: 0, zone: "desks" }, no_bonks: true },
      ],
      onlineCount: 2,
      status: "live",
      myState: "browsing",
      manualReading: false,
      pdfReading: false,
      serverTime: null,
      startManualReading: vi.fn(),
      stopManualReading: vi.fn(),
      setPdfReadingActive: vi.fn(),
      sendEmote: vi.fn(async () => true),
      blockTargetedEmotes: false,
      setBlockTargetedEmotes: vi.fn(),
      retry: vi.fn(),
    };

    render(<EmotePicker presence={presence} members={members} currentUserId="u1" hidden={false} />);
    fireEvent.click(screen.getByRole("button", { name: "Library emotes" }));
    expect(screen.getByRole("button", { name: "Book bonk" })).toBeDisabled();
    expect(screen.getByText("Nadia turned off bonks")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Wave" })).toBeEnabled();
  });
});
