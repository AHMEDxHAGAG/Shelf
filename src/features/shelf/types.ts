import type { components } from "../../api/generated/schema";

export type Card = components["schemas"]["Card"];
export type Member = components["schemas"]["Member"];
export type Reader = components["schemas"]["Reader"];

export interface BookLaunchOrigin {
  book: Card;
  rect: { left: number; top: number; width: number; height: number };
  cloth: string;
  ink: string;
}

export interface Shelf3DProps {
  books: Card[];
  selectedBookId?: string | null;
  onSelectBook: (id: string, origin?: BookLaunchOrigin) => void;
  onBookSound?: () => void;
  membersById?: Readonly<Record<string, Member>>;
}
