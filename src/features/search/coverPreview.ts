export function providerCoverPreviewUrl(
  provider: "ol" | "google",
  coverRef: string | null | undefined,
): string | null {
  if (!coverRef) return null;
  const trimmed = coverRef.trim();
  if (!trimmed) return null;
  if (provider === "ol") {
    return /^[1-9][0-9]*$/.test(trimmed)
      ? `https://covers.openlibrary.org/b/id/${trimmed}-M.jpg?default=false`
      : null;
  }
  if (provider === "google") {
    return /^[A-Za-z0-9_-]{1,128}$/.test(trimmed)
      ? `https://books.google.com/books/content?id=${encodeURIComponent(trimmed)}&printsec=frontcover&img=1&zoom=1`
      : null;
  }
  return null;
}
