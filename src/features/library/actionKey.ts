export type ActionKey = "E" | "F" | "R";
export function savedActionKey(): ActionKey {
  try {
    const key = localStorage.getItem("shelf.interact");
    if (key === "F" || key === "R") return key;
  } catch { /* Private browsing may disable storage. */ }
  return "E";
}
