import { createContext, useContext, useId, useState, useSyncExternalStore, type ReactNode } from "react";
import { Button } from "@/ui/Button";
import { useOnlineStatus } from "@/ui/OfflineBanner";
import { Dialog } from "@/ui/Dialog";
import { suggestedTier, type GraphicsTier } from "./graphicsSettings";

const choices = [
  ["low", "Low", "Lighter on battery and older devices."],
  ["medium", "Medium", "Sharper shadows and more lamps, with an adaptive reader."],
  ["high", "High", "Rich lighting, textured surfaces and full-resolution page turns. Best on a fast GPU."],
] as const;

const Account = createContext("guest");
const memory = new Map<string, GraphicsTier>();

function saved(key: string): GraphicsTier | undefined {
  if (memory.has(key)) return memory.get(key);
  try {
    const value = localStorage.getItem(key);
    return choices.find(([tier]) => tier === value)?.[0];
  } catch { return undefined; }
}

function subscribe(sync: () => void) {
  window.addEventListener("storage", sync);
  window.addEventListener("shelf-graphics", sync);
  return () => {
    window.removeEventListener("storage", sync);
    window.removeEventListener("shelf-graphics", sync);
  };
}

// Quality depends on this device. Keep accounts on shared computers independent.
export function useGraphics() {
  const key = "shelf.graphics." + useContext(Account);
  const stored = useSyncExternalStore(subscribe, () => saved(key), () => undefined);
  const [initial] = useState(() => stored ?? suggestedTier());
  function choose(value: GraphicsTier) {
    try {
      localStorage.setItem(key, value);
      memory.delete(key);
    } catch { memory.set(key, value); }
    window.dispatchEvent(new Event("shelf-graphics"));
  }
  return { tier: stored ?? initial, choose, configured: !!stored };
}

export function GraphicsSelector({ value, onChange }: {
  value: GraphicsTier;
  onChange: (tier: GraphicsTier) => void;
}) {
  const name = useId();
  return (
    <fieldset className="min-w-0 space-y-2">
      <legend className="text-sm font-medium">Graphics</legend>
      <div className="grid grid-cols-3 gap-1 rounded-xl border border-line bg-canvas p-1">
        {choices.map(([tier, label]) => (
          <label key={tier} className="cursor-pointer">
            <input type="radio" className="peer sr-only" name={name} value={tier}
              checked={value === tier} onChange={() => onChange(tier)} aria-describedby={name} />
            <span className="flex min-h-11 items-center justify-center rounded-lg text-sm peer-checked:bg-accent peer-checked:text-canvas peer-focus-visible:outline-2 peer-focus-visible:outline-accent">
              {label}
            </span>
          </label>
        ))}
      </div>
      <p id={name} className="text-xs leading-relaxed text-muted">{choices.find(([tier]) => tier === value)?.[2]}</p>
    </fieldset>
  );
}

export function GraphicsSettings() {
  const { tier, choose } = useGraphics();
  return <GraphicsSelector value={tier} onChange={choose} />;
}

function FirstChoice({ children }: { children: ReactNode }) {
  const { tier, configured, choose } = useGraphics();
  const [selection, setSelection] = useState(tier);
  const online = useOnlineStatus();
  // Reconnecting should never unmount an in-progress offline reading session.
  const [startedOffline] = useState(!online);
  const prompt = online && !configured;
  return (
    <>
      {(!prompt || startedOffline) && children}
      {prompt && (
        <Dialog open dismissible={false} onClose={() => {}} title="How should Shelf look on this device?"
          className="[&>header>button:disabled]:hidden"
          description="You can change this later in Account settings or under More in the library."
          footer={<Button variant="primary" onClick={() => choose(selection)}>Continue</Button>}>
          <GraphicsSelector value={selection} onChange={setSelection} />
        </Dialog>
      )}
    </>
  );
}

export function GraphicsProvider({ userId, children }: { userId: string | undefined; children: ReactNode }) {
  if (!userId) return <>{children}</>;
  return <Account.Provider key={userId} value={userId}><FirstChoice>{children}</FirstChoice></Account.Provider>;
}
