import { expect, it, vi } from "vitest";
import { markdown, type ExportInput } from "./markdown";
vi.mock("./textHighlights", () => ({ highlightText: async () => "كتاب\nTwo" }));
it("exports ordered bookmarks, annotations and only this member's edition notes", async () => {
  const input = {
    user: "me",
    title: 'Book "A"',
    author: "Author",
    edition: {
      id: "ed",
      chapters: [{ title: "First", position: 0, start_page: 2 }],
    },
    marks: {
      bookmarks: [{ page: 13, label: "Bookmark" }],
      pages: {
        4: [
          { tool: "pen", note: "note 4" },
          { tool: "highlighter", color: "#aaa" },
        ],
      },
    },
    doc: {},
  } as unknown as ExportInput;
  const output = await markdown(
    input,
    [
      { edition_id: "ed", user_id: "me", body: "my note", page_number: 2 },
      { user_id: "other", body: "shared" },
      { edition_id: "other", user_id: "me", body: "wrong edition" },
    ] as Parameters<typeof markdown>[1],
    4,
    new AbortController().signal,
  );
  expect(output).toContain('title: "Book \\"A\\""');
  expect(output).toMatch(
    /First · Page 2[\s\S]*my note[\s\S]*note 4[\s\S]*كتاب[\s\S]*#aaa[\s\S]*Page 13/,
  );
  expect(output).not.toMatch(/shared|wrong edition/);
});
