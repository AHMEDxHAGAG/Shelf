import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { OwnershipRequest } from "./OwnershipRequest";

const { get, post, authorize } = vi.hoisted(() => ({
  get: vi.fn(), post: vi.fn(), authorize: vi.fn(),
}));
vi.mock("@/api/client", () => ({ api: { GET: get, POST: post } }));
vi.mock("@/features/pdfs/drive", () => ({ driveEnabled: true, authorizeDrive: authorize }));

const offer = { id: "offer", target: "reader", total: 1, copied: 0, connected: false, finished: false };
afterEach(() => { cleanup(); vi.resetAllMocks(); });

it("lets only the recipient authorize, then reports success after verification", async () => {
  get.mockResolvedValue({ data: offer });
  authorize.mockResolvedValue({ code: "one-use", verifier: "proof" });
  post.mockResolvedValueOnce({ data: { ...offer, connected: true } })
    .mockResolvedValueOnce({ data: { ...offer, connected: true, copied: 1 } })
    .mockResolvedValueOnce({ data: { ...offer, connected: true, copied: 1, finished: true } });
  render(<OwnershipRequest spaceId="space" userId="reader" version={0} />);
  fireEvent.click(await screen.findByRole("button", { name: /accept and connect/i }));
  await screen.findByText(/you now own/i);
  expect(authorize).toHaveBeenCalledTimes(1);
  expect(post.mock.calls.map(call => call[1].body)).toEqual([
    { id: "offer", action: "accept", code: "one-use", verifier: "proof" },
    { id: "offer", action: "next" },
    { id: "offer", action: "next" },
  ]);
});

it("lets the current owner cancel without authorizing the recipient’s Drive", async () => {
  get.mockResolvedValue({ data: offer });
  post.mockResolvedValue({ data: {} });
  render(<OwnershipRequest spaceId="space" userId="owner" version={0} />);
  const cancel = await screen.findByRole("button", { name: /cancel transfer/i });
  expect(screen.queryByRole("button", { name: /accept/i })).toBeNull();
  fireEvent.click(cancel);
  await waitFor(() => expect(cancel.isConnected).toBe(false));
  expect(post.mock.calls[0]![1].body).toEqual({ action: "cancel", id: "offer" });
  expect(authorize).not.toHaveBeenCalled();
});
