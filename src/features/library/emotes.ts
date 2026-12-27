import type { components } from "@/api/generated/schema";
import type { RoomPose } from "./navigation";
import type { PresenceEntry } from "./useRoomPresence";

export type EmoteKind = components["schemas"]["EmoteKind"];
export type EmoteInput = components["schemas"]["EmoteInput"];
export type EmoteEvent = components["schemas"]["EmoteEvent"];

export const EMOTE_COOLDOWN_MS = 3_000;
export const EMOTE_DURATION_MS: Readonly<Record<EmoteKind, number>> = {
  wave: 1_700,
  cheer: 1_850,
  shush: 1_650,
  bonk: 1_550,
};
export const MAX_BONK_DISTANCE_M = 3.6;
export const EMOTE_TTL_MS = 4_000;

export interface EmoteDefinition {
  kind: EmoteKind;
  label: string;
  symbol: string;
  pastTense: string;
  description: string;
}

export const EMOTE_LIST: readonly EmoteDefinition[] = [
  {
    kind: "wave",
    label: "Wave",
    symbol: "👋",
    pastTense: "waved",
    description: "Friendly wave to the room",
  },
  {
    kind: "cheer",
    label: "Cheer",
    symbol: "🎉",
    pastTense: "cheered",
    description: "Celebrate with a little cheer",
  },
  {
    kind: "shush",
    label: "Shush",
    symbol: "🤫",
    pastTense: "shushed",
    description: "Playful librarian shhh",
  },
  {
    kind: "bonk",
    label: "Book bonk",
    symbol: "📕",
    pastTense: "gave a playful book bonk to",
    description: "Playful comic book bonk to a nearby friend",
  },
] as const;

export const EMOTE_BY_KIND: Readonly<Record<EmoteKind, EmoteDefinition>> = {
  wave: EMOTE_LIST[0]!,
  cheer: EMOTE_LIST[1]!,
  shush: EMOTE_LIST[2]!,
  bonk: EMOTE_LIST[3]!,
};

export interface BonkTargetResolution {
  userId: string | null;
  distance: number | null;
  reason: "ok" | "no_pose" | "no_friends_nearby" | "opted_out";
  blockedUserId?: string;
}

export function isSameFloor(a: Pick<RoomPose, "zone">, b: Pick<RoomPose, "zone">): boolean {
  return (a.zone === "gallery") === (b.zone === "gallery");
}

export function emoteDistance(
  a: Pick<RoomPose, "x" | "z" | "zone">,
  b: Pick<RoomPose, "x" | "z" | "zone">,
): number {
  if (!isSameFloor(a, b)) return Infinity;
  return Math.hypot(a.x - b.x, a.z - b.z);
}

/**
 * Finds the closest eligible browsing friend on the same floor within bonk reach.
 * Reports when the closest nearby friend has opted out so the UI can explain it calmly.
 */
export function findNearestBonkTarget(
  selfId: string,
  selfPose: RoomPose | undefined,
  roster: readonly PresenceEntry[],
): BonkTargetResolution {
  if (!selfPose || selfPose.stair !== undefined) {
    return { userId: null, distance: null, reason: "no_pose" };
  }

  let bestEligible: { userId: string; distance: number } | null = null;
  let closestOptedOut: { userId: string; distance: number } | null = null;

  for (const entry of roster) {
    if (entry.user_id === selfId || entry.state !== "browsing" || !entry.pose || entry.pose.stair !== undefined) {
      continue;
    }
    const dist = emoteDistance(selfPose, entry.pose);
    if (dist > MAX_BONK_DISTANCE_M) continue;

    if (entry.no_bonks) {
      if (!closestOptedOut || dist < closestOptedOut.distance) {
        closestOptedOut = { userId: entry.user_id, distance: dist };
      }
      continue;
    }

    if (!bestEligible || dist < bestEligible.distance) {
      bestEligible = { userId: entry.user_id, distance: dist };
    }
  }

  if (bestEligible) {
    return { userId: bestEligible.userId, distance: bestEligible.distance, reason: "ok" };
  }
  if (closestOptedOut) {
    return {
      userId: null,
      distance: closestOptedOut.distance,
      reason: "opted_out",
      blockedUserId: closestOptedOut.userId,
    };
  }
  return { userId: null, distance: null, reason: "no_friends_nearby" };
}

export function emoteOptOutStorageKey(userId: string): string {
  return `shelf.emotes.noBonks.${userId}`;
}

export function loadEmoteOptOut(userId: string): boolean {
  try {
    return localStorage.getItem(emoteOptOutStorageKey(userId)) === "1";
  } catch {
    return false;
  }
}

export function saveEmoteOptOut(userId: string, blocked: boolean): void {
  try {
    if (blocked) localStorage.setItem(emoteOptOutStorageKey(userId), "1");
    else localStorage.removeItem(emoteOptOutStorageKey(userId));
  } catch {
    // Session-only fallback when storage is unavailable.
  }
}

/**
 * Tracks seen server emote IDs with bounded TTL pruning so ephemeral emotes
 * never replay on repeated polls, BroadcastChannel echoes, or tab returns.
 */
export class EmoteDeduplicator {
  private readonly seen = new Map<string, number>();

  constructor(private readonly maxEntries = 128) {}

  reset(): void {
    this.seen.clear();
  }

  accept(id: string, untilMs: number, nowMs: number): boolean {
    this.prune(nowMs);
    if (!id || !Number.isFinite(untilMs) || untilMs <= nowMs) return false;
    if (this.seen.has(id)) return false;
    if (this.seen.size >= this.maxEntries) {
      const oldest = this.seen.keys().next().value;
      if (oldest !== undefined) this.seen.delete(oldest);
    }
    this.seen.set(id, untilMs + 10_000);
    return true;
  }

  private prune(nowMs: number): void {
    for (const [id, expiresAt] of this.seen) {
      if (expiresAt <= nowMs) this.seen.delete(id);
    }
  }
}

export function formatEmoteAnnouncement(
  actorName: string,
  emote: EmoteEvent,
  targetName?: string,
): string {
  const def = EMOTE_BY_KIND[emote.kind];
  if (emote.kind === "bonk") {
    return `${actorName} ${def.pastTense} ${targetName ?? "a friend"}!`;
  }
  return `${actorName} ${def.pastTense}.`;
}
