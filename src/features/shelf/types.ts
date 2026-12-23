import type { components } from "../../api/generated/schema";

export type Card = components["schemas"]["Card"];
export type Member = components["schemas"]["Member"];
export type Reader = components["schemas"]["Reader"];

export interface Shelf3DProps {
  books: Card[];
  selectedBookId?: string | null;
  onSelectBook: (id: string) => void;
  onBookSound?: () => void;
  membersById?: Readonly<Record<string, Member>>;
}
