import "@testing-library/jest-dom/vitest";
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render, fireEvent, screen } from "@testing-library/react";
import { AddToShelf } from "@/features/spaces/AddToShelf";
const mocks = vi.hoisted(() => ({ GET: vi.fn(), POST: vi.fn() }));
vi.mock("@/api/client", () => ({
  api: mocks,
  ApiError: class extends Error {},
}));
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});
const space = (id: string, pub = false, add = true) => ({
  id,
  name: id,
  community: { public: pub },
  my_membership: { flags: { can_add_books: add } },
});
const begin = () => {
  render(<AddToShelf id="open-example" from="source" />);
  fireEvent.click(screen.getByText("Add to my shelf"));
};
it("uses the only private writable destination across pages and sends only a catalog id", async () => {
  mocks.GET.mockResolvedValueOnce({
    data: [
      space("source"),
      space("listed", true),
      space("reader", false, false),
    ],
    response: new Response(null, { headers: { "X-Next-Cursor": "more" } }),
  }).mockResolvedValueOnce({ data: [space("mine")], response: new Response() });
  mocks.POST.mockResolvedValue({});
  begin();
  expect(await screen.findByRole("status")).toHaveTextContent("mine");
  expect(mocks.POST).toHaveBeenCalledWith(
    "/spaces/{spaceId}/open-books",
    expect.objectContaining({
      body: { open_books: ["open-example"], private_only: true },
      params: { path: { spaceId: "mine" } },
    }),
  );
});
it("waits for a choice when multiple spaces qualify", async () => {
  mocks.GET.mockResolvedValue({
    data: [space("one"), space("two")],
    response: new Response(),
  });
  begin();
  const target = await screen.findByRole("combobox");
  expect(mocks.POST).not.toHaveBeenCalled();
  fireEvent.change(target, { target: { value: "two" } });
  expect(await screen.findByRole("status")).toHaveTextContent("two");
});
it("offers to create a private shelf when all destinations are public", async () => {
  mocks.GET.mockResolvedValue({
    data: [space("listed", true)],
    response: new Response(),
  });
  begin();
  expect(await screen.findByRole("link")).toHaveAttribute(
    "href",
    "/spaces?view=private",
  );
  expect(mocks.POST).not.toHaveBeenCalled();
});
