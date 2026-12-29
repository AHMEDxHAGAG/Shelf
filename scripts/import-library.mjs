import { validateCatalog } from "../src/features/publicLibrary/schema.ts";
import { readFileSync, writeFileSync } from "node:fs";
const incoming = JSON.parse(
  readFileSync(process.argv[2] ?? "public/classics.json", "utf8"),
);
const catalog = validateCatalog(
  Array.isArray(incoming) ? incoming : (incoming.books ?? incoming.catalog),
);
console.log("Validated", catalog.length, "editions");
if (process.argv.includes("--write"))
  writeFileSync(
    "public/classics.json",
    "[\n" + catalog.map((b) => JSON.stringify(b)).join(",\n") + "\n]\n",
  );
