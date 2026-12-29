import { bookId, validateCatalog } from "../src/features/publicLibrary/schema.ts";
import { readFileSync, writeFileSync } from "node:fs";

const incoming = JSON.parse(
  readFileSync(process.argv[2] ?? "public/midnight-shelf.json", "utf8"),
);
const entries = Array.isArray(incoming)
  ? incoming
  : (incoming.books ?? incoming.catalog);
const catalog = validateCatalog(entries);
console.log("Validated", catalog.length, "editions");

if (process.argv.includes("--write")) {
  writeFileSync(
    "public/midnight-shelf.json",
    "[\n" + catalog.map((b) => JSON.stringify(b)).join(",\n") + "\n]\n",
  );
  const allowlist = catalog.map((b) => ({
    ...(b.id ? { id: b.id } : {}),
    bookId: bookId(b),
    streamUrl: b.streamUrl,
    coverUrl: b.coverUrl,
    format: b.format,
    ...(typeof b.size === "number" && b.size > 0 ? { size: b.size } : {}),
  }));
  writeFileSync(
    "internal/app/public_library_allowlist.json",
    JSON.stringify(allowlist, null, 2) + "\n",
  );
  console.log("Wrote public/midnight-shelf.json and internal/app/public_library_allowlist.json");
}
