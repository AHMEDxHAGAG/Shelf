import "./setup-jest-dom";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DARK_MEDIA_QUERY,
  THEME_STORAGE_KEY,
  applyTheme,
  getSystemTheme,
  parseThemePreference,
  readThemePreference,
  resetThemeState,
  resolveTheme,
  setThemePreference,
  writeThemePreference,
} from "../src/lib/theme";
import { ThemeSwitcher } from "../src/ui/ThemeSwitcher";
import { SpaceSwitcher } from "../src/features/spaces/SpaceSwitcher";

interface MockMediaController {
  setMatches: (next: boolean) => void;
  getListenerCount: () => number;
}

function mockColorScheme(initialDark: boolean): MockMediaController {
  let matches = initialDark;
  const listeners = new Set<(event: MediaQueryListEvent) => void>();

  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: vi.fn((query: string) => ({
      get matches() {
        return query === DARK_MEDIA_QUERY ? matches : false;
      },
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn((type: string, cb: EventListenerOrEventListenerObject) => {
        if (type === "change" && typeof cb === "function") {
          listeners.add(cb as (event: MediaQueryListEvent) => void);
        }
      }),
      removeEventListener: vi.fn((type: string, cb: EventListenerOrEventListenerObject) => {
        if (type === "change" && typeof cb === "function") {
          listeners.delete(cb as (event: MediaQueryListEvent) => void);
        }
      }),
      dispatchEvent: vi.fn(),
    })),
  });

  return {
    setMatches(next: boolean) {
      matches = next;
      const event = { matches: next, media: DARK_MEDIA_QUERY } as MediaQueryListEvent;
      for (const listener of [...listeners]) {
        listener(event);
      }
    },
    getListenerCount() {
      return listeners.size;
    },
  };
}

function extractInlineThemeScript(): string {
  const html = readFileSync(resolve(process.cwd(), "index.html"), "utf8");
  const match = html.match(/<script>([\s\S]*?)<\/script>/);
  if (!match?.[1]) {
    throw new Error("Expected inline theme boot script in index.html");
  }
  return match[1];
}

function clearRootTheme() {
  delete document.documentElement.dataset.theme;
  document.documentElement.classList.remove("dark");
  document.documentElement.style.colorScheme = "";
}

beforeEach(() => {
  localStorage.clear();
  clearRootTheme();
  resetThemeState();
});

afterEach(() => {
  cleanup();
  resetThemeState();
  vi.restoreAllMocks();
});

describe("theme helpers", () => {
  it("parses valid preferences and falls back to system", () => {
    expect(parseThemePreference("light")).toBe("light");
    expect(parseThemePreference("dark")).toBe("dark");
    expect(parseThemePreference("system")).toBe("system");
    expect(parseThemePreference(null)).toBe("system");
    expect(parseThemePreference(undefined)).toBe("system");
    expect(parseThemePreference("sepia")).toBe("system");
  });

  it("resolves light, dark, and system against OS preference", () => {
    expect(resolveTheme("light", "dark")).toBe("light");
    expect(resolveTheme("light", "light")).toBe("light");
    expect(resolveTheme("dark", "light")).toBe("dark");
    expect(resolveTheme("dark", "dark")).toBe("dark");
    expect(resolveTheme("system", "dark")).toBe("dark");
    expect(resolveTheme("system", "light")).toBe("light");
  });

  it("detects system theme safely when matchMedia is absent", () => {
    const original = window.matchMedia;
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      writable: true,
      value: undefined,
    });
    expect(getSystemTheme()).toBe("light");

    mockColorScheme(true);
    expect(getSystemTheme()).toBe("dark");

    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      writable: true,
      value: original,
    });
  });

  it("persists theme preferences to localStorage and handles storage errors", () => {
    expect(readThemePreference()).toBe("system");
    writeThemePreference("dark");
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe("dark");
    expect(readThemePreference()).toBe("dark");

    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("Blocked");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("Quota");
    });

    expect(readThemePreference()).toBe("system");
    expect(() => writeThemePreference("light")).not.toThrow();
  });

  it("applies data-theme, dark class, and color-scheme on documentElement", () => {
    applyTheme("dark");
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    expect(document.documentElement.style.colorScheme).toBe("dark");

    applyTheme("light");
    expect(document.documentElement.dataset.theme).toBe("light");
    expect(document.documentElement.classList.contains("dark")).toBe(false);
    expect(document.documentElement.style.colorScheme).toBe("light");
  });
});

describe("index.html inline theme script", () => {
  const script = extractInlineThemeScript();

  it.each([
    { stored: null, osDark: false, expected: "light" },
    { stored: null, osDark: true, expected: "dark" },
    { stored: "system", osDark: true, expected: "dark" },
    { stored: "system", osDark: false, expected: "light" },
    { stored: "light", osDark: true, expected: "light" },
    { stored: "dark", osDark: false, expected: "dark" },
    { stored: "invalid", osDark: true, expected: "dark" },
  ])("resolves stored=$stored osDark=$osDark to $expected before first paint", ({ stored, osDark, expected }) => {
    if (stored !== null) localStorage.setItem(THEME_STORAGE_KEY, stored);
    mockColorScheme(osDark);

    // eslint-disable-next-line no-new-func
    new Function(script)();

    expect(document.documentElement.dataset.theme).toBe(expected);
    expect(document.documentElement.classList.contains("dark")).toBe(expected === "dark");
    expect(document.documentElement.style.colorScheme).toBe(expected);
  });
});

describe("ThemeSwitcher", () => {
  it("opens, selects Dark/Light/System, and persists to localStorage", () => {
    mockColorScheme(false);
    render(<ThemeSwitcher />);

    const trigger = screen.getByRole("button", { name: /appearance: system/i });
    fireEvent.click(trigger);

    expect(screen.getByRole("menuitemradio", { name: "Light" })).toHaveAttribute("aria-checked", "false");
    expect(screen.getByRole("menuitemradio", { name: "Dark" })).toHaveAttribute("aria-checked", "false");
    expect(screen.getByRole("menuitemradio", { name: "System" })).toHaveAttribute("aria-checked", "true");

    fireEvent.click(screen.getByRole("menuitemradio", { name: "Dark" }));
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe("dark");
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    expect(document.documentElement.style.colorScheme).toBe("dark");
    expect(screen.getByRole("button", { name: /appearance: dark/i })).toHaveFocus();

    fireEvent.click(screen.getByRole("button", { name: /appearance: dark/i }));
    fireEvent.click(screen.getByRole("menuitemradio", { name: "Light" }));
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe("light");
    expect(document.documentElement.dataset.theme).toBe("light");
    expect(document.documentElement.classList.contains("dark")).toBe(false);
    expect(document.documentElement.style.colorScheme).toBe("light");
  });

  it("updates live on matchMedia changes when set to System, and ignores them when explicit", () => {
    const media = mockColorScheme(false);
    render(<ThemeSwitcher />);

    expect(document.documentElement.dataset.theme).toBe("light");
    expect(media.getListenerCount()).toBe(1);

    act(() => {
      media.setMatches(true);
    });
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(document.documentElement.classList.contains("dark")).toBe(true);

    act(() => {
      setThemePreference("light");
    });
    expect(document.documentElement.dataset.theme).toBe("light");

    act(() => {
      media.setMatches(true);
    });
    expect(document.documentElement.dataset.theme).toBe("light");

    act(() => {
      media.setMatches(false);
    });
    expect(document.documentElement.dataset.theme).toBe("light");

    act(() => {
      setThemePreference("dark");
    });
    expect(document.documentElement.dataset.theme).toBe("dark");
    act(() => {
      media.setMatches(false);
    });
    expect(document.documentElement.dataset.theme).toBe("dark");
  });

  it("supports keyboard navigation and Escape dismissal", () => {
    mockColorScheme(false);
    render(<ThemeSwitcher />);

    const trigger = screen.getByRole("button", { name: /appearance: system/i });
    fireEvent.keyDown(trigger, { key: "ArrowDown" });

    const light = screen.getByRole("menuitemradio", { name: "Light" });
    const dark = screen.getByRole("menuitemradio", { name: "Dark" });
    const system = screen.getByRole("menuitemradio", { name: "System" });

    light.focus();
    fireEvent.keyDown(light, { key: "ArrowDown" });
    expect(dark).toHaveFocus();
    fireEvent.keyDown(dark, { key: "End" });
    expect(system).toHaveFocus();
    fireEvent.keyDown(system, { key: "Home" });
    expect(light).toHaveFocus();
    fireEvent.keyDown(light, { key: "ArrowUp" });
    expect(system).toHaveFocus();

    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(trigger).toHaveFocus();
  });

  it("syncs across tabs via storage events", () => {
    mockColorScheme(false);
    render(<ThemeSwitcher />);

    expect(document.documentElement.dataset.theme).toBe("light");
    localStorage.setItem(THEME_STORAGE_KEY, "dark");

    act(() => {
      window.dispatchEvent(
        new StorageEvent("storage", {
          key: THEME_STORAGE_KEY,
          newValue: "dark",
        }),
      );
    });

    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(screen.getByRole("button", { name: /appearance: dark/i })).toBeInTheDocument();
  });

  it("renders inside SpaceSwitcher header", () => {
    mockColorScheme(false);
    render(
      <SpaceSwitcher
        spaces={[]}
        currentSpaceId={null}
        onSelectSpace={vi.fn()}
        profile={{ id: "u1", display_name: "Ada", avatar_url: null }}
        onSignOut={vi.fn()}
      />,
    );

    const trigger = screen.getByRole("button", { name: /appearance: system/i });
    expect(trigger).toBeInTheDocument();
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole("menuitemradio", { name: "Dark" }));
    expect(document.documentElement.dataset.theme).toBe("dark");
  });
});
