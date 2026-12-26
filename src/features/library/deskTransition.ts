import { createContext } from "react";

// Readers outside the live room can open immediately.
export const DeskReadyContext = createContext(true);
