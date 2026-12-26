import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

it("uses the dark palette before startup regardless of saved or OS theme", () => {
  const html = readFileSync("index.html", "utf8");
  const doc = new DOMParser().parseFromString(html, "text/html");
  expect(doc.documentElement.dataset.theme).toBe("dark");
  expect(doc.querySelector('meta[name=color-scheme]')?.getAttribute("content")).toBe("dark");
  expect(html).not.toContain("shelf.theme");
  expect(html).not.toContain("prefers-color-scheme");
});
