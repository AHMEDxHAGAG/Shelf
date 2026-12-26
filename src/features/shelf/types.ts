import type { components } from "../../api/generated/schema";
import type { SpinePalette } from "./bookColor";

export type Card = components["schemas"]["Card"];
export type Member = components["schemas"]["Member"];
export type Reader = components["schemas"]["Reader"];
export type { SpinePalette };

export interface BookLaunchOrigin {
  fromHands?: boolean;
  book: Card;
  rect: { left: number; top: number; width: number; height: number };
  cloth: string;
  ink: string;
  foil?: string;
}

export interface Shelf3DProps {
  books: Card[];
  selectedBookId?: string | null;
  onSelectBook: (id: string, origin?: BookLaunchOrigin) => void;
  onBookSound?: () => void;
  membersById?: Readonly<Record<string, Member>>;
  resetKey?: string;
}
