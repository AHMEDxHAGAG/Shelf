const clothColors = [
  "#723d42",
  "#394e67",
  "#53604a",
  "#705238",
  "#5a4963",
  "#305b59",
  "#654b35",
  "#423f52",
] as const;

export function bookColor(bookId: string): string {
  let hash = 0;
  for (const character of bookId) {
    hash = Math.imul(hash, 31) + character.charCodeAt(0);
  }
  return clothColors[(hash >>> 0) % clothColors.length] ?? clothColors[0];
}
