// Generate the server's metadata allowlist from the same validated editions as the reader.
import { readFileSync, writeFileSync } from "node:fs";
import { validatePublicCatalog } from "../src/features/publicLibrary/publicCatalog.ts";
const raw = JSON.parse(readFileSync("public/classics.json", "utf8"));
const books = validatePublicCatalog(raw);
if (books.length !== raw.length) throw Error("Invalid open editions");
const index = books.map(
  ({ id, title, author, publisher, displaySubject, license, chapters }, i) => ({
    id,
    title,
    author,
    publisher,
    subject: displaySubject,
    license,
    pages: raw[i].pages,
    chapters: chapters?.map((c) =>
      c.replaceAll("-", " ").replace(/^./, (x) => x.toUpperCase()),
    ),
  }),
);
writeFileSync(
  "internal/spaces/open.json",
  JSON.stringify(index, null, 2) + "\n",
);
