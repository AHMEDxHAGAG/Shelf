import type { components } from "@/api/generated/schema";

type Member = components["schemas"]["Member"];

/**
 * Editor+ deletion access: owners, editors (can_edit_books), and members
 * with explicit can_delete_books may manage trash and globally purge books.
 */
export function canDeleteSpaceBooks(
  membership: Pick<Member, "is_owner" | "flags"> | null | undefined,
): boolean {
  if (!membership) return false;
  return Boolean(
    membership.is_owner ||
      membership.flags.can_edit_books ||
      membership.flags.can_delete_books,
  );
}
