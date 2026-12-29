import "@testing-library/jest-dom/vitest";
import { expect, it } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import * as T from "three";
import { localGain, useAtmosphere } from "@/features/library/RoomAtmosphere";
import { moods, transitionMood } from "@/features/library/roomMood";
function Room({ user }: { user: string }) {
  return useAtmosphere(user, false, false).controls;
}
it("restores only the current reader’s room and never starts the mixer on load", () => {
  const r = render(<Room user="alice" />);
  fireEvent.click(screen.getByText("Rainy evening"));
  r.rerender(<Room user="bob" />);
  expect(screen.getByText("Golden hour")).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  r.rerender(<Room user="alice" />);
  expect(screen.getByText("Rainy evening")).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  expect(screen.getByText("Play ambience")).toHaveAttribute(
    "aria-pressed",
    "false",
  );
  expect(localGain(80, true, true)).toBe(0);
  expect(localGain(80, false, true)).toBeCloseTo(0.184);
});
it.each([false, true])(
  "crossfades without allocating more lights, high=%s",
  (high) => {
    const scene = new T.Scene(),
      hemi = new T.HemisphereLight(),
      key = new T.DirectionalLight(),
      fill = new T.DirectionalLight(),
      win = new T.PointLight();
    scene.add(hemi, key, fill, win);
    const intensities = new Set();
    for (const mood of moods) {
      const fade = transitionMood(scene, hemi, key, fill, win, mood, high);
      expect(fade(0.25)).toBe(true);
      const partial = scene.environmentIntensity;
      expect(fade(0.6)).toBe(false);
      expect(scene.environmentIntensity).not.toBe(partial);
      intensities.add(scene.environmentIntensity);
    }
    expect(intensities.size).toBe(4);
    expect(scene.children).toHaveLength(4);
  },
);
