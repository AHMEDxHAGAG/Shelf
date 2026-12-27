import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { components } from "@/api/generated/schema";
import { api } from "@/api/client";
import { RoomChat } from "@/features/library/RoomChat";
import { useRoomPresence, type RoomPresenceValue } from "@/features/library/useRoomPresence";

type Member = components["schemas"]["Member"];

function makeMember(id: string, name: string): Member {
  return {
    profile: { id, display_name: name, avatar_url: null },
    is_owner: id === "u1",
    joined_at: "2026-01-01T00:00:00Z",
    flags: {
      can_add_books: true,
      can_edit_books: true,
      can_delete_books: true,
      can_invite: true,
      can_track_progress: true,
    },
    version: "1",
    room_slot: id === "u1" ? 0 : 1,
  };
}

function makePresence(overrides: Partial<RoomPresenceValue> = {}): RoomPresenceValue {
  return {
    roster: [],
    onlineCount: 2,
    status: "live",
    myState: "browsing",
    manualReading: false,
    pdfReading: false,
    serverTime: "2026-12-27T12:00:00Z",
    startManualReading: vi.fn(),
    stopManualReading: vi.fn(),
    setPdfReadingActive: vi.fn(),
    sendMessage: vi.fn(async () => true),
    setTyping: vi.fn(),
    retry: vi.fn(),
    ...overrides,
  };
}

const members = { u1: makeMember("u1", "Ahmed"), u2: makeMember("u2", "Nadia") };

describe("RoomChat keyboard contract and ephemeral typing", () => {
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("opens and focuses on Enter, sends on Enter, and closes on Escape", async () => {
    const sendMessage = vi.fn(async () => true);
    const setTyping = vi.fn();
    render(
      <RoomChat
        presence={makePresence({ sendMessage, setTyping })}
        members={members}
        currentUserId="u1"
        hidden={false}
      />,
    );

    expect(screen.queryByRole("region", { name: "Room chat" })).toBeNull();

    // Enter from body opens chat and focuses the composer input.
    fireEvent.keyDown(document.body, { key: "Enter" });
    const input = await screen.findByRole("textbox", { name: "Message the room" });
    await waitFor(() => expect(input).toHaveFocus());

    // Typing emits only boolean true (never the draft text).
    fireEvent.change(input, { target: { value: "Secret draft text" } });
    expect(setTyping).toHaveBeenCalledWith(true);
    expect(setTyping).not.toHaveBeenCalledWith("Secret draft text");

    // Plain Enter sends the message and clears draft while keeping focus.
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(sendMessage).toHaveBeenCalledWith("Secret draft text"));
    await waitFor(() => expect(input).toHaveValue(""));
    expect(input).toHaveFocus();

    // Escape closes chat and restores focus to launcher.
    fireEvent.keyDown(input, { key: "Escape" });
    expect(screen.queryByRole("region", { name: "Room chat" })).toBeNull();
    expect(setTyping).toHaveBeenLastCalledWith(false);
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Chat in this library" })).toHaveFocus(),
    );
  });

  it("respects other inputs, interactive controls, overlays, modifiers, and IME", async () => {
    const sendMessage = vi.fn(async () => true);
    const setTyping = vi.fn();
    render(
      <div>
        <input aria-label="Search books" />
        <button type="button">Other action</button>
        <div role="dialog" aria-modal="true" data-testid="modal">
          <span>Modal</span>
        </div>
        <RoomChat
          presence={makePresence({ sendMessage, setTyping })}
          members={members}
          currentUserId="u1"
          hidden={false}
        />
      </div>,
    );

    // Blocked while an aria-modal dialog is open.
    fireEvent.keyDown(document.body, { key: "Enter" });
    expect(screen.queryByRole("region", { name: "Room chat" })).toBeNull();
    screen.getByTestId("modal").remove();

    // Blocked in another input, on a button, with Shift/Ctrl, repeat, or IME.
    fireEvent.keyDown(screen.getByLabelText("Search books"), { key: "Enter" });
    fireEvent.keyDown(screen.getByRole("button", { name: "Other action" }), { key: "Enter" });
    fireEvent.keyDown(document.body, { key: "Enter", shiftKey: true });
    fireEvent.keyDown(document.body, { key: "Enter", ctrlKey: true });
    fireEvent.keyDown(document.body, { key: "Enter", repeat: true });
    fireEvent.keyDown(document.body, { key: "Enter", isComposing: true });
    fireEvent.keyDown(document.body, { key: "Enter", keyCode: 229 });
    expect(screen.queryByRole("region", { name: "Room chat" })).toBeNull();

    // Open chat and verify IME protects both Enter and Escape.
    fireEvent.keyDown(document.body, { key: "Enter" });
    const input = await screen.findByRole("textbox", { name: "Message the room" });
    fireEvent.change(input, { target: { value: "こんにちは" } });

    fireEvent.keyDown(input, { key: "Enter", isComposing: true });
    fireEvent.keyDown(input, { key: "Enter", keyCode: 229 });
    fireEvent.compositionStart(input);
    fireEvent.keyDown(input, { key: "Enter" });
    fireEvent.keyDown(input, { key: "Escape" });
    expect(sendMessage).not.toHaveBeenCalled();
    expect(screen.getByRole("region", { name: "Room chat" })).toBeInTheDocument();

    fireEvent.compositionEnd(input);
    fireEvent.keyDown(input, { key: "Escape", isComposing: true });
    expect(screen.getByRole("region", { name: "Room chat" })).toBeInTheDocument();

    // Escape from outside panel closes chat when no other input or modal is active.
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("region", { name: "Room chat" })).toBeNull();
  });

  it("stops typing after inactivity or clearing draft, and expires incoming typing status locally", async () => {
    vi.useFakeTimers();
    const now = Date.parse("2026-12-27T12:00:00Z");
    vi.setSystemTime(now);
    const setTyping = vi.fn();
    const view = render(
      <RoomChat
        presence={makePresence({
          setTyping,
          serverTime: new Date(now).toISOString(),
          roster: [
            { user_id: "u1", state: "browsing", slot: 0, typing_until: new Date(now + 4000).toISOString() },
            { user_id: "u2", state: "browsing", slot: 1, typing_until: new Date(now + 4000).toISOString() },
          ],
        })}
        members={members}
        currentUserId="u1"
        hidden={false}
      />,
    );

    fireEvent.keyDown(document.body, { key: "Enter" });
    const input = screen.getByRole("textbox", { name: "Message the room" });
    expect(screen.getByText("Nadia is typing…")).toBeInTheDocument();

    fireEvent.change(input, { target: { value: "H" } });
    expect(setTyping).toHaveBeenLastCalledWith(true);

    // Idle timeout emits false.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_600);
    });
    expect(setTyping).toHaveBeenLastCalledWith(false);

    // Clearing draft emits false immediately.
    fireEvent.change(input, { target: { value: "Hi" } });
    expect(setTyping).toHaveBeenLastCalledWith(true);
    fireEvent.change(input, { target: { value: "" } });
    expect(setTyping).toHaveBeenLastCalledWith(false);

    // Incoming typing status expires locally even without another roster update.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_500);
    });
    expect(screen.queryByText(/is typing/i)).toBeNull();

    view.unmount();
  });

  it("throttles boolean typing updates in useRoomPresence without sharing draft text", async () => {
    vi.useFakeTimers();
    const response = {
      data: { members: [], server_time: "2026-12-27T12:00:00Z", lease_ttl_seconds: 45 },
      response: new Response(null, { status: 200 }),
    } as never;
    const put = vi.spyOn(api, "PUT").mockResolvedValue(response);
    vi.spyOn(api, "DELETE").mockResolvedValue(response);
    vi.spyOn(api, "GET").mockResolvedValue(response);

    const { result } = renderHook(() => useRoomPresence({ spaceId: "sp-typing", enabled: true }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10);
    });
    put.mockClear();

    // Multiple calls within 2s coalesce into one initial PUT and one trailing refresh.
    act(() => {
      result.current.setTyping?.(true);
      result.current.setTyping?.(true);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10);
    });
    expect(put).toHaveBeenCalledTimes(1);
    const putBody = (index: number) =>
      (put.mock.calls[index]?.[1] as { body?: Record<string, unknown> } | undefined)?.body;
    const firstBody = putBody(0);
    expect(firstBody).toMatchObject({ state: "browsing", typing: true });
    expect(firstBody).not.toHaveProperty("message");

    // Trailing refresh fires after 2s while still typing.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_050);
    });
    expect(put).toHaveBeenCalledTimes(2);
    expect(putBody(1)).toMatchObject({ typing: true });

    // Explicit clear sends typing: false.
    act(() => {
      result.current.setTyping?.(false);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10);
    });
    expect(put).toHaveBeenCalledTimes(3);
    expect(putBody(2)).toMatchObject({ typing: false });
  });
});
