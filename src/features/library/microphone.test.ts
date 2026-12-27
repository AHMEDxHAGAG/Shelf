import { afterEach, expect, it, vi } from "vitest";
import { openMicrophone, stereoFriendlyInput } from "./microphone";

const headset = { kind: "audioinput", deviceId: "default", label: "Headset (Bluetooth Hands-Free)" };
const internal = { kind: "audioinput", deviceId: "laptop", label: "Internal Microphone" };
afterEach(() => vi.unstubAllGlobals());

it("avoids a Bluetooth default without overriding an external desk microphone", () => {
  expect(stereoFriendlyInput([headset, internal])).toBe("laptop");
  expect(stereoFriendlyInput([{ ...headset, label: "USB Studio" }, internal])).toBeUndefined();
  expect(stereoFriendlyInput([headset])).toBeUndefined();
});

it("releases the initial headset track before publishing when labels appear after permission", async () => {
  const first = { label: headset.label, stop: vi.fn() };
  const second = { label: internal.label, stop: vi.fn() };
  const getUserMedia = vi.fn().mockResolvedValueOnce({ getAudioTracks: () => [first] })
    .mockResolvedValueOnce({ getAudioTracks: () => [second] });
  const enumerateDevices = vi.fn().mockResolvedValueOnce([]).mockResolvedValue([headset, internal]);
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia, enumerateDevices } });
  expect(await openMicrophone("auto", () => true, vi.fn())).toBe(second);
  expect(first.stop).toHaveBeenCalledOnce();
  expect(getUserMedia.mock.calls[1]![0].audio.deviceId).toEqual({ exact: "laptop" });
});

it("respects explicit device selection and stops stale permission results", async () => {
  const track = { stop: vi.fn() };
  let active = true;
  const getUserMedia = vi.fn(async () => {
    active = false;
    return { getAudioTracks: () => [track] };
  });
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia, enumerateDevices: async () => [headset, internal] } });
  expect(await openMicrophone("usb", () => active, vi.fn())).toBeUndefined();
  expect(getUserMedia).toHaveBeenCalledWith({ audio: expect.objectContaining({ deviceId: { exact: "usb" } }), video: false });
  expect(track.stop).toHaveBeenCalledOnce();
});
