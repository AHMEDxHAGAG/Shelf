import React from "react";
import { createRoot } from "react-dom/client";
import { confirmSession, setAccessToken } from "../../src/api/client";
import { GraphicsProvider, GraphicsSelector, useGraphics } from "../../src/features/library/GraphicsPreferences";
import { suggestedTier } from "../../src/features/library/graphicsSettings";
import "../../src/styles.css";

// Probe consumer: shows the tier LiveLibraryView/readers would receive and
// renders the same selector used in Account settings and the room menu.
function Probe() {
  const { tier, configured, choose } = useGraphics();
  return (
    <main id="probe" data-tier={tier} data-configured={String(configured)}>
      <p>
        Graphics tier: <span id="probe-tier">{tier}</span>
      </p>
      <p>Configured: <span id="probe-configured">{String(configured)}</span></p>
      <GraphicsSelector value={tier} onChange={choose} />
    </main>
  );
}

const params = new URLSearchParams(location.search);
const guest = params.has("guest");
const user = params.get("user") ?? "alice";

// Isolated mocked sign-in (same pattern as mobile-reader fixture): a fake
// JWT session for this user only; no network or real account is involved.
if (!guest) {
  const claims = btoa(JSON.stringify({ sub: user, exp: Math.floor(Date.now() / 1000) + 600 })).replace(/=+$/, "");
  confirmSession(user, setAccessToken(`header.${claims}.signature`, user));
}

createRoot(document.getElementById("root")!).render(
  guest
    ? <Probe />
    : (
      <GraphicsProvider userId={user}>
        <Probe />
      </GraphicsProvider>
    ),
);

type Result = Record<string, unknown>;
const store = {
  get(key: string): string | null {
    try { return sessionStorage.getItem(key); } catch { return null; }
  },
  set(key: string, value: string) {
    try { sessionStorage.setItem(key, value); } catch { /* reload steps then report defaults */ }
  },
};

function loadResult(): Result {
  try { return JSON.parse(store.get("gc-result") ?? "{}") as Result; } catch { return {}; }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(label: string, check: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (check()) return;
    await sleep(50);
  }
  throw new Error(`Timed out waiting for ${label}`);
}

const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');
const probeTier = () => document.getElementById("probe-tier")?.textContent ?? null;

async function waitForTier(expected: string, scope: ParentNode = document) {
  await waitFor(`tier ${expected}`, () => probeTier() === expected);
  void scope;
}

function dialogInput(tier: string): HTMLInputElement {
  const input = dialog()?.querySelector<HTMLInputElement>(`input[value="${tier}"]`);
  if (!input) throw new Error(`No ${tier} choice inside the graphics dialog`);
  return input;
}

async function chooseInDialog(tier: string) {
  dialogInput(tier).click();
  await waitFor(`${tier} radio checked`, () => dialogInput(tier).checked);
  const button = [...(dialog()?.querySelectorAll("button") ?? [])]
    .find((candidate) => candidate.textContent?.trim() === "Continue");
  if (!button) throw new Error("Continue button missing from graphics dialog");
  button.click();
  await waitFor("dialog to close", () => !dialog());
}

async function sampleDialogPresence(ms: number): Promise<boolean> {
  const seen = dialog() !== null;
  await sleep(ms);
  return seen || dialog() !== null;
}

async function drive() {
  const result = loadResult();
  const step = Number(store.get("gc-step") ?? "0");
  const advance = (next: number, url: string) => {
    store.set("gc-result", JSON.stringify(result));
    store.set("gc-step", String(next));
    location.href = url;
  };

  if (guest) {
    await waitFor("guest probe", () => probeTier() !== null);
    result.guestDialogPresent = await sampleDialogPresence(1200);
    result.guestTier = probeTier();
    result.guestExpectedTier = suggestedTier();
    result.guestConfigured = document.getElementById("probe-configured")?.textContent ?? null;
    result.guestStored = localStorage.getItem("shelf.graphics.guest");
  } else if (user === "alice" && step === 0) {
    await waitFor("first graphics dialog", () => dialog() !== null);
    result.aliceDialogFirst = true;
    result.aliceStoredBefore = localStorage.getItem("shelf.graphics.alice");
    await chooseInDialog("high");
    await waitForTier("high");
    result.aliceStoredAfterDialog = localStorage.getItem("shelf.graphics.alice");
    result.aliceTierAfterDialog = probeTier();
    // The in-room/settings selector changes the applied tier immediately.
    document.querySelector<HTMLInputElement>('#probe input[value="medium"]')?.click();
    await waitForTier("medium");
    result.aliceStoredAfterSelector = localStorage.getItem("shelf.graphics.alice");
    advance(1, location.pathname + "?user=alice");
    return;
  } else if (user === "alice" && step === 1) {
    await waitFor("probe after reload", () => probeTier() !== null);
    result.aliceDialogAfterReload = await sampleDialogPresence(800);
    result.aliceTierAfterReload = probeTier();
    result.aliceStoredAfterReload = localStorage.getItem("shelf.graphics.alice");
    advance(2, location.pathname + "?user=bob");
    return;
  } else if (user === "bob" && step === 2) {
    await waitFor("bob graphics dialog", () => dialog() !== null);
    result.bobDialogFirst = true;
    result.bobStoredBefore = localStorage.getItem("shelf.graphics.bob");
    result.aliceStoredForBob = localStorage.getItem("shelf.graphics.alice");
    await chooseInDialog("low");
    await waitForTier("low");
    result.bobStoredAfterDialog = localStorage.getItem("shelf.graphics.bob");
    result.aliceStoredAfterBob = localStorage.getItem("shelf.graphics.alice");
    advance(3, location.pathname + "?user=bob");
    return;
  } else if (user === "bob" && step === 3) {
    await waitFor("bob probe after reload", () => probeTier() !== null);
    result.bobDialogAfterReload = await sampleDialogPresence(800);
    result.bobTierAfterReload = probeTier();
    advance(4, location.pathname + "?guest=1");
    return;
  } else {
    throw new Error(`Unexpected graphics fixture state user=${user} step=${step}`);
  }

  store.set("gc-step", "0");
  store.set("gc-result", "{}");
  const output = document.createElement("pre");
  output.id = "browser-result";
  output.textContent = JSON.stringify(result);
  document.body.appendChild(output);
}

drive().catch((error: unknown) => {
  const output = document.createElement("pre");
  output.id = "browser-result";
  output.textContent = JSON.stringify({ error: String(error) });
  document.body.appendChild(output);
});
