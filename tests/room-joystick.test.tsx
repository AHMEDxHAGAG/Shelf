import { fireEvent, render } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { RoomJoystick } from "@/features/library/RoomJoystick";

it("tracks the initiating thumb only and stops on cancellation, focus loss and unmount", () => {
  const move = vi.fn();
  const { getByRole, unmount } = render(<RoomJoystick onMove={move} />);
  const stick = getByRole("group", { name: "Movement joystick" });
  stick.setPointerCapture = vi.fn();
  vi.spyOn(stick, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 100, 100));
  const press = { pointerId: 1, button: 0, clientX: 50, clientY: 12 };
  fireEvent.pointerDown(stick, press);
  expect(move).toHaveBeenLastCalledWith(0, -1);
  fireEvent.pointerUp(stick, { pointerId: 2 });
  expect(move).toHaveBeenCalledTimes(1);
  fireEvent.pointerMove(stick, { ...press, clientX: 69, clientY: 50 });
  expect(move).toHaveBeenLastCalledWith(.5, 0);
  fireEvent.pointerCancel(stick, press);
  expect(move).toHaveBeenLastCalledWith(0, 0);
  fireEvent.pointerDown(stick, press);
  fireEvent.blur(window);
  expect(move).toHaveBeenLastCalledWith(0, 0);
  fireEvent.pointerDown(stick, press);
  unmount();
  expect(move).toHaveBeenLastCalledWith(0, 0);
});
