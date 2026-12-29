import type { components } from "@/api/generated/schema";
import { fetchShelf } from "@/api/client";

import { PUBLIC_SPACE } from "@/router/publicSpace";
export { PUBLIC_SPACE };
export const guest = {
  id: "library-guest",
  display_name: "Guest",
  avatar_url: null,
};
export function publicSpace(
  profile: components["schemas"]["Profile"],
): components["schemas"]["Space"] {
  return {
    id: PUBLIC_SPACE,
    name: "Midnight Shelf · Public",
    revision: "1",
    my_membership: {
      profile,
      is_owner: false,
      version: "1",
      joined_at: "2026-01-01T00:00:00Z",
      room_slot: 0,
      flags: {
        can_track_progress: true,
        can_add_books: false,
        can_edit_books: false,
        can_delete_books: false,
        can_invite: false,
      },
    },
  };
}

import { validateCatalog, type PublicEdition, type Catalog } from "./schema";
export { validateCatalog, type PublicEdition, type Catalog } from "./schema";
export function bookId(book: PublicEdition) {
  // Immutable stream URL identifies the edition across edits and rearrangements.
  let a = 2166136261,
    b = 5381;
  for (const c of book.streamUrl) {
    a = Math.imul(a ^ c.charCodeAt(0), 16777619);
    b = Math.imul(b, 33) ^ c.charCodeAt(0);
  }
  return "open-" + (a >>> 0).toString(36) + "-" + (b >>> 0).toString(36);
}
export async function accountRequest(
  path: string,
  signal: AbortSignal,
  body?: unknown,
) {
  signal.throwIfAborted();
  const response = await fetchShelf(
    new Request(location.origin + "/api/v1/library/" + path, {
      signal,
      method: body ? "PUT" : "GET",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      redirect: "error",
      cache: "no-store",
    }),
  );
  return response.json();
}
let loaded: Promise<Catalog> | undefined;
export function catalog(): Promise<Catalog> {
  return (loaded ??= (async () => {
    const res = await fetch("/api/v1/library", {
      credentials: "omit",
      redirect: "error",
    });
    const data: Catalog | null =
      res.ok && res.headers.get("content-type")?.includes("application/json")
        ? await res.json()
        : null;
    if (!res.ok && res.status !== 404 && !import.meta.env.DEV)
      throw Error("Library is temporarily unavailable");
    const result = data ?? {
      name: "Midnight Shelf",
      owner: false,
      version: 1,
      catalog: await (await fetch("/midnight-shelf.json")).json(),
    };
    validateCatalog(result.catalog);
    return result;
  })().catch((err) => {
    loaded = undefined;
    throw err;
  }));
}
export async function edition(id: string) {
  const b = (await catalog()).catalog.find((x) => bookId(x) === id);
  if (!b) throw Error("Edition unavailable");
  return b;
}
