import "./setup-jest-dom";
import { cleanup } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createBookSounds } from "../src/lib/audio";

function makeMockAudioContext(state: AudioContextState = "running") {
  const created = {
    state,
    sampleRate: 44100,
    currentTime: 1,
    destination: {},
    resume: vi.fn(() => Promise.reject(new Error("Autoplay blocked"))),
    close: vi.fn(() => Promise.resolve()),
    createGain: vi.fn(() => ({
      gain: {
        value: 1,
        setValueAtTime: vi.fn(),
        linearRampToValueAtTime: vi.fn(),
        exponentialRampToValueAtTime: vi.fn(),
        setTargetAtTime: vi.fn(),
      },
      connect: vi.fn(function (this: unknown) {
        return this;
      }),
      disconnect: vi.fn(),
    })),
    createBuffer: vi.fn((_channels: number, length: number) => ({
      duration: length / 44100,
      getChannelData: () => new Float32Array(length),
    })),
    createBufferSource: vi.fn(() => {
      const node = {
        buffer: null as unknown,
        onended: null as (() => void) | null,
        connect: vi.fn((target: unknown) => target),
        start: vi.fn(),
        stop: vi.fn(),
      };
      return node;
    }),
    createBiquadFilter: vi.fn(() => ({
      type: "bandpass",
      Q: { value: 1 },
      frequency: {
        setValueAtTime: vi.fn(),
        exponentialRampToValueAtTime: vi.fn(),
      },
      connect: vi.fn((target: unknown) => target),
    })),
    createOscillator: vi.fn(() => ({
      type: "sine",
      frequency: {
        setValueAtTime: vi.fn(),
        exponentialRampToValueAtTime: vi.fn(),
      },
      connect: vi.fn((target: unknown) => target),
      start: vi.fn(),
      stop: vi.fn(),
    })),
  };
  return created;
}

function mockMatchMedia(reducedMotion: boolean) {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: vi.fn((query: string) => ({
      matches: query === "(prefers-reduced-motion: reduce)" ? reducedMotion : false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("createBookSounds", () => {
  it("defaults to OFF and does not create an AudioContext", () => {
    mockMatchMedia(false);
    const ctorSpy = vi.fn();
    vi.stubGlobal("AudioContext", ctorSpy);

    const sounds = createBookSounds();
    expect(sounds.isEnabled()).toBe(false);
    sounds.prepare();
    sounds.tap();
    sounds.pull();
    sounds.push();
    sounds.footstep(false);
    expect(ctorSpy).not.toHaveBeenCalled();
    sounds.dispose();
  });

  it("stays silent when prefers-reduced-motion: reduce matches even if enabled", () => {
    mockMatchMedia(true);
    const ctorSpy = vi.fn();
    vi.stubGlobal("AudioContext", ctorSpy);

    const sounds = createBookSounds({ enabled: true });
    sounds.prepare();
    sounds.tap();
    sounds.pull();
    sounds.push();
    sounds.footstep(false);
    expect(ctorSpy).not.toHaveBeenCalled();
    sounds.dispose();
  });

  it("plays sounds when enabled, rate-limits tap, and ignores suspended resume rejection", () => {
    mockMatchMedia(false);
    const mockCtx = makeMockAudioContext("suspended");
    const ctorSpy = vi.fn(function () {
      return mockCtx;
    });
    vi.stubGlobal("AudioContext", ctorSpy);

    const sounds = createBookSounds({ enabled: true });
    expect(() => {
      sounds.prepare();
      sounds.tap();
      sounds.tap(); // Same currentTime => rate limited
      sounds.pull();
      sounds.push();
    }).not.toThrow();

    expect(ctorSpy).toHaveBeenCalledOnce();
    expect(mockCtx.resume).toHaveBeenCalled();
    // 1 tap (2nd skipped) + 3 pull bursts + 3 push bursts = 7 buffer sources
    expect(mockCtx.createBufferSource).toHaveBeenCalledTimes(7);
    // 1 pull body + 1 push body = 2 oscillators
    expect(mockCtx.createOscillator).toHaveBeenCalledTimes(2);

    sounds.footstep(false);
    expect(mockCtx.createBufferSource).toHaveBeenCalledTimes(7);
    mockCtx.state = "running";
    sounds.footstep(false);
    sounds.footstep(true);
    expect(mockCtx.createBufferSource).toHaveBeenCalledTimes(11);
    expect(mockCtx.createOscillator).toHaveBeenCalledTimes(4);
    sounds.setEnabled(false);
    sounds.footstep(false);
    expect(mockCtx.createOscillator).toHaveBeenCalledTimes(4);
    sounds.dispose();
    expect(mockCtx.close).toHaveBeenCalledOnce();
  });
});
