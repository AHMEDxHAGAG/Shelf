import "./setup-jest-dom";
import { LibraryGuide } from "@/features/library/LibraryGuide";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi, afterEach } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { buildLibraryCatalogLayout } from "@/features/library/layout";
import { validateRoomManifest } from "@/features/library/manifest";
import {
  buildPublicLibraryPlan,
  validatePublicCatalog,
} from "@/features/publicLibrary/publicCatalog";
import {
  extractSafeXhtmlText,
  PublicBookReader,
} from "@/features/publicLibrary/PublicBookReader";

const manifestJson = JSON.parse(
  readFileSync(resolve(process.cwd(), "public/library/manifest.json"), "utf8"),
);
const classicsJson = JSON.parse(
  readFileSync(resolve(process.cwd(), "public/classics.json"), "utf8"),
);

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("public library catalog & shelf layout", () => {
  it("keeps saved edition IDs stable across catalog sorting and in the server index", () => {
    const ids = validatePublicCatalog(classicsJson).map((b) => b.id);
    const server = JSON.parse(
      readFileSync(resolve(process.cwd(), "internal/spaces/open.json"), "utf8"),
    );
    expect(server.map((b: { id: string }) => b.id)).toEqual(ids);
    expect(new Set(ids).size).toBe(ids.length);
    expect(
      validatePublicCatalog([...classicsJson].reverse())
        .map((b) => b.id)
        .reverse(),
    ).toEqual(ids);
  });

  it("validates all 254 verified editions and rejects unapproved sources", () => {
    const editions = validatePublicCatalog([
      ...classicsJson,
      {
        title: "Untrusted PDF",
        author: "Nobody",
        publisher: "Evil",
        subject: "Fiction",
        license: "CC BY 4.0",
        evidence: "https://example.com/license",
        source: "https://example.com/book.pdf",
        size: 1024,
        format: "pdf",
      },
    ]);
    expect(editions.length).toBe(254);
    expect(editions.some((e) => e.title === "Untrusted PDF")).toBe(false);
    expect(new Set(editions.map((e) => e.source)).size).toBe(editions.length);
  });

  it("places all 254 books cleanly by subject onto Shelf's 3D room shelves with unnumbered shelf-edge labels", () => {
    const manifest = validateRoomManifest(manifestJson);
    const editions = validatePublicCatalog(classicsJson);
    const plan = buildPublicLibraryPlan(editions, manifest);
    const layout = buildLibraryCatalogLayout(plan.cards, manifest, undefined, {
      faceOutBookIds: plan.faceOutBookIds,
    });

    // Every verified edition is placed in section 0 (single walkable room, no overflow sections).
    expect(plan.cards.length).toBe(editions.length);
    expect(layout.totalBooks).toBe(editions.length);
    expect(layout.sectionsCount).toBe(1);

    // Every subject row contains strictly one subject (zero mixed-subject shelves).
    const subjectsByRow = new Map<string, Set<string>>();
    for (const placement of layout.placements) {
      const edition = plan.editionById.get(placement.bookId);
      expect(edition).toBeDefined();
      const set =
        subjectsByRow.get(placement.address.rowId) ?? new Set<string>();
      set.add(edition!.subject);
      subjectsByRow.set(placement.address.rowId, set);
    }
    for (const [, subjects] of subjectsByRow) {
      expect(subjects.size).toBe(1);
    }

    // Every stocked row features a face-out cover book without exceeding shelf bounds.
    expect(plan.faceOutBookIds.size).toBe(subjectsByRow.size);
    const faceOutPlacements = layout.placements.filter((p) => p.faceOut);
    expect(faceOutPlacements.length).toBe(plan.faceOutBookIds.size);

    // Shelf-edge category labels exist for every subject with clean, unnumbered names.
    const uniqueSubjects = new Set(editions.map((e) => e.subject));
    expect(plan.shelfLabels.length).toBe(uniqueSubjects.size);
    for (const label of plan.shelfLabels) {
      expect(label.label).not.toMatch(/\d+\s*\/\s*\d+/);
      expect(label.label).not.toMatch(/\s+\d+$/);
      expect(label.label.trim().length).toBeGreaterThan(0);
    }
  });
});

describe("public book reader safe source streaming", () => {
  it("extracts plain text from XHTML while stripping scripts, styles, and images", () => {
    const text = extractSafeXhtmlText(
      '<html xmlns="http://www.w3.org/1999/xhtml"><body><script>alert(1)</script><style>body{}</style><h1>Act I</h1><p>To be, or not to be.</p><img src="/api/private"/></body></html>',
    );
    expect(text).toContain("Act I");
    expect(text).toContain("To be, or not to be.");
    expect(text).not.toContain("alert(1)");
  });

  it("streams directly from verified source with credentials omitted and returns on close", async () => {
    const editions = validatePublicCatalog(classicsJson);
    const hamlet = editions.find((e) => e.title === "Hamlet");
    expect(hamlet).toBeDefined();

    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(
        new Response(
          '<html xmlns="http://www.w3.org/1999/xhtml"><body><p>Who is there?</p><img src="/api/v1/private"/></body></html>',
          { status: 200 },
        ),
      );

    const onClose = vi.fn();
    render(<PublicBookReader edition={hamlet!} onClose={onClose} />);

    await waitFor(() => {
      expect(screen.getByText("Who is there?")).toBeInTheDocument();
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, options] = fetchMock.mock.calls[0]!;
    expect(String(url)).toMatch(
      /^https:\/\/raw\.githubusercontent\.com\/standardebooks\/william-shakespeare_hamlet\//,
    );
    expect(options?.credentials).toBe("omit");
    expect(options?.redirect).toBe("error");
    expect(options?.cache).toBe("no-store");
    expect(
      document.querySelector(
        '[data-testid="public-book-reader"] img[src*="private"]',
      ),
    ).toBeNull();

    fireEvent.click(
      screen.getByRole("button", { name: /back to 3d library/i }),
    );
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe("library tour", () => {
  it("keeps multiplayer prompts in shared rooms and the personal timer in solo reading", () => {
    const props = {
      walking: false, carrying: true, seated: true, reading: true, moved: false,
      actionKey: "E" as const, hasBooks: true, upstairs: false, hidden: false,
      close: vi.fn(), walk: vi.fn(), people: vi.fn(), goRadio: vi.fn(), stairs: vi.fn(),
    };
    const view = render(<LibraryGuide {...props} shared={false} />);
    expect(screen.queryByText(/your mic/i)).toBeNull();
    for (const name of ["Voice", "Radio", "Together"]) {
      expect(screen.queryByRole("button", { name })).toBeNull();
    }
    fireEvent.click(screen.getByRole("button", { name: "Study" }));
    expect(screen.getByText(/personal timer/i)).toBeVisible();
    view.rerender(<LibraryGuide {...props} reading={false} shared />);
    fireEvent.click(screen.getByRole("button", { name: "Voice" }));
    fireEvent.click(screen.getByRole("button", { name: "Open People" }));
    expect(props.people).toHaveBeenCalledOnce();
  });
});
