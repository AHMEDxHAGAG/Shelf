import "./setup-jest-dom";
import {
  cleanup,
  render,
  screen,
  fireEvent,
  waitFor,
} from "@testing-library/react";
import { afterEach, it, vi, expect } from "vitest";
import OpenBookPanel from "@/features/publicLibrary/OpenBookPanel";
import { edition } from "@/features/publicLibrary/libraryCatalog";
import { openPublicDocument } from "@/features/publicLibrary/stream";

vi.mock("@/features/publicLibrary/libraryCatalog", async (load) => ({
  ...(await load<typeof import("@/features/publicLibrary/libraryCatalog")>()),
  edition: vi.fn(),
}));
vi.mock("@/features/publicLibrary/stream", () => ({
  openPublicDocument: vi.fn(),
}));
vi.mock("@/features/notes/PrivateNotesBoard", () => ({
  PrivateNotesBoard: ({
    spaceId,
    bookId,
    subject,
  }: {
    spaceId: string;
    bookId: string;
    subject: string;
  }) => <span>{[spaceId, bookId, subject].join("/")}</span>,
}));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.resetAllMocks();
});

it.each(["pdf", "epub", "xhtml"] as const)(
  "saves a copied %s to local chapter IDs, keeping its open stream and private notes separate",
  async (format) => {
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    const destroy = vi.fn();
    vi.mocked(edition).mockResolvedValue({
      title: "Open title",
      author: "Writer",
      subject: "Literature",
      license: "CC BY",
      sourceUrl: "https://example.org",
      streamUrl: "https://example.org/stream",
      coverUrl: "/cover-test.jpg",
      format,
      chapters: [
        { title: "First", page: 1 },
        { title: "Second", page: 4 },
      ],
    });
    vi.mocked(openPublicDocument).mockResolvedValue({
      doc: {
        numPages: 8,
        getPage: async () => ({
          getViewport: () => ({ width: 400, height: 500 }),
          cleanup: vi.fn(),
          render: () => ({ promise: Promise.resolve() }),
        }),
      } as unknown as import("pdfjs-dist").PDFDocumentProxy,
      destroy,
    });
    const sync = vi.fn().mockResolvedValue(undefined);
    render(
      <OpenBookPanel
        id="open-stable"
        bookId="private-copy"
        user="member"
        spaceId="private-space"
        chapterIds={["ch-one", "ch-two"]}
        initialChapter={0}
        initialPage={3}
        sync={sync}
      />,
    );
    fireEvent.click(await screen.findByText("Read open edition"));
    await waitFor(() =>
      expect(screen.getByTestId("public-reader-page-status")).toHaveTextContent(
        "Page 3 of 8",
      ),
    );
    expect(openPublicDocument).toHaveBeenCalledWith(
      "open-stable",
      expect.any(AbortSignal),
    );
    fireEvent.click(screen.getByText("Next"));
    fireEvent.click(screen.getByText("Save page"));
    await waitFor(() =>
      expect(sync).toHaveBeenCalledWith(4, { targetChapterId: "ch-two" }),
    );
    fireEvent.click(screen.getByText("Private notes"));
    expect(
      screen.getByText("private-space/private-copy/member"),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByText("Back to library"));
    expect(destroy).toHaveBeenCalledOnce();
  },
);
