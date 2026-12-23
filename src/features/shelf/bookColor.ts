const clothColors = [
  { cloth: "#54262e", ink: "#f1d59d" },
  { cloth: "#253b4c", ink: "#e8e2ce" },
  { cloth: "#3c4d3b", ink: "#eee0b8" },
  { cloth: "#9c7447", ink: "#211710" },
  { cloth: "#554453", ink: "#f0d5b9" },
  { cloth: "#28504e", ink: "#e7dcc3" },
  { cloth: "#6a4234", ink: "#ffe6b2" },
  { cloth: "#27282a", ink: "#e9dbba" },
  { cloth: "#a99b81", ink: "#2c211a" },
  { cloth: "#723932", ink: "#f6dfba" },
  { cloth: "#c7b895", ink: "#30251b" },
  { cloth: "#3d5365", ink: "#f3e5c7" },
  { cloth: "#73765c", ink: "#fff6de" },
  { cloth: "#937d71", ink: "#211912" },
  { cloth: "#30433b", ink: "#e8dab0" },
  { cloth: "#804855", ink: "#ffe9cb" },
  { cloth: "#524536", ink: "#efdebe" },
  { cloth: "#684d30", ink: "#fff0c8" },
  { cloth: "#596367", ink: "#fff1d8" },
  { cloth: "#ae9975", ink: "#2f2216" },
] as const;

export function bookAppearance(bookId: string) {
  let seed = 2166136261;
  for (const character of bookId) {
    seed = Math.imul(seed ^ character.charCodeAt(0), 16777619);
  }
  seed >>>= 0;
  return { ...(clothColors[seed % clothColors.length] ?? clothColors[0]), seed };
}

export function bookColor(bookId: string): string {
  return bookAppearance(bookId).cloth;
}
