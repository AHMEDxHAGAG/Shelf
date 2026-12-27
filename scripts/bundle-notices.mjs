import { readFileSync, writeFileSync } from "node:fs";
const read = file => readFileSync(file, "utf8");
const { version } = JSON.parse(read("package.json"));
const header = [
  "Shelf " + version + " · GPL-3.0-only · provided without warranty",
  "Source repository https://github.com/AHMEDxHAGAG/Shelf",
  "See the matching release for source and build instructions.",
].join("\n");
writeFileSync("dist/licenses.txt", [header, ...["LICENSE","THIRD_PARTY_NOTICES.md","DEPENDENCIES.md"].map(read)].join("\n\n"));
