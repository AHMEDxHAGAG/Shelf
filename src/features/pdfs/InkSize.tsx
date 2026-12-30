import { useEffect, useRef, useState } from "react";
import { RotateCcw } from "lucide-react";
import { TOOL_DEFAULTS, type AnnotationTool } from "./annotations";

type Tool = Exclude<AnnotationTool, "read" | "select" | "text">;
// One unit is 1/1000 of the longer page edge, regardless of zoom or raster DPI.
const defaults = {
  pen: TOOL_DEFAULTS.pen.width * 1000,
  pencil: TOOL_DEFAULTS.pencil.width * 1000,
  highlighter: TOOL_DEFAULTS.highlighter.width * 1000,
  eraser: 36,
};
const presets = {
  pen: [1, 2, 3.5, 6, 12],
  pencil: [0.5, 1.5, 2.8, 5, 9],
  highlighter: [8, 16, 28, 44, 64],
  eraser: [5, 15, 36, 64, 100],
};
const limit = (tool: Tool) => tool === "eraser" ? 160 : 80;
const storageKey = "shelf.pdf.toolSizes";

export function useInkSizes() {
  const [sizes, setSizes] = useState(() => {
    const result = { ...defaults };
    try {
      const saved = JSON.parse(localStorage.getItem(storageKey) ?? "{}");
      for (const key of Object.keys(result) as Tool[]) {
        const value = saved?.[key];
        if (Number.isFinite(value) && value >= 0.5 && value <= limit(key)) result[key] = value;
      }
    } catch { /* Keep defaults when storage is unavailable. */ }
    return result;
  });
  const latest = useRef(sizes);
  latest.current = sizes;
  useEffect(() => {
    function save() {
      try { localStorage.setItem(storageKey, JSON.stringify(latest.current)); } catch { /* Session only. */ }
    }
    window.addEventListener("pagehide", save);
    return () => {
      window.removeEventListener("pagehide", save);
      save();
    };
  }, []);
  return { sizes, resize: (tool: Tool, size: number) => setSizes(old => ({ ...old, [tool]: size })) };
}

export function InkSize({ tool, value, onChange, color }: {
  tool: Tool; value: number; onChange: (size: number) => void; color: string;
}) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<string>();
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const max = limit(tool);
  const label = tool[0]!.toUpperCase() + tool.slice(1) + " size";
  useEffect(() => {
    if (!open) return;
    root.current?.querySelector<HTMLInputElement>("input[type=range]")?.focus({ preventScroll: true });
    const outside = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) {
        root.current?.querySelector<HTMLInputElement>("input[type=number]")?.blur();
        setOpen(false);
      }
    };
    document.addEventListener("pointerdown", outside, true);
    return () => document.removeEventListener("pointerdown", outside, true);
  }, [open]);

  function commit() {
    if (draft && Number.isFinite(Number(draft))) {
      onChange(Math.min(max, Math.max(0.5, Math.round(Number(draft) * 10) / 10)));
    }
    setDraft(undefined);
  }
  function close() {
    setOpen(false);
    setDraft(undefined);
    trigger.current?.focus({ preventScroll: true });
  }
  return (
    <div ref={root} data-ink-size onKeyDown={event => {
      if (event.key === "Escape" && open) { event.preventDefault(); close(); }
    }}>
      <button ref={trigger} type="button" aria-label={label} title={label} aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="flex h-8 items-center gap-1.5 rounded-full bg-white/10 px-2 text-xs tabular-nums hover:bg-white/15">
        <span className="grid w-4 place-items-center" aria-hidden="true">
          <span className="rounded-full bg-current" style={{ width: 16, height: Math.min(14, Math.sqrt(value) * 1.8) }} />
        </span>
        {value}
      </button>
      {open && <div role="group" aria-label={label + " controls"}
        className="absolute bottom-full left-1/2 mb-2 max-h-[calc(100dvh-10rem)] overflow-y-auto overscroll-contain w-[min(18rem,94vw)] -translate-x-1/2 rounded-2xl border border-[#f7dec536] bg-[#241f17] p-3 text-[#faf3e6] shadow-xl">
        <div className="flex items-center gap-2">
          <span className="flex-1 text-sm font-medium">{label}</span>
          <input type="number" inputMode="decimal" min={0.5} max={max} step={0.1}
            aria-label={label + " value"} value={draft ?? value} onFocus={e => e.currentTarget.select()}
            onChange={e => {
              setDraft(e.currentTarget.value);
              const next = e.currentTarget.valueAsNumber;
              if (next >= 0.5 && next <= max) onChange(Math.round(next * 10) / 10);
            }} onBlur={commit}
            onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); commit(); close(); } }}
            className="h-8 w-20 rounded-md border border-white/20 bg-black/20 px-2 text-center tabular-nums" />
          <button type="button" title="Reset size" aria-label="Reset size" onClick={() => onChange(defaults[tool])}
            className="grid size-8 place-items-center rounded-full text-[#ebca90] hover:bg-white/10"><RotateCcw size={15} /></button>
        </div>
        <div className="mt-2 grid h-10 place-items-center overflow-hidden rounded-md bg-[#f6edda]" aria-hidden="true">
          <span style={{ height: Math.max(1, 38 * Math.pow(value / max, 0.72)), background: tool === "eraser" ? "transparent" : color,
            opacity: tool === "eraser" ? 1 : TOOL_DEFAULTS[tool].opacity }}
            className={tool === "eraser" ? "aspect-square rounded-full border border-dashed border-stone-700" :
              tool === "highlighter" ? "w-4/5" : "w-4/5 rounded-full"} />
        </div>
        <input type="range" min={0.5} max={max} step={0.1} value={value} aria-label={label}
          className="block h-9 w-full cursor-pointer accent-[#ebca90]" onChange={e => onChange(e.currentTarget.valueAsNumber)} />
        <div className="flex gap-1">
          {presets[tool].map(size => (
            <button type="button" key={size} aria-pressed={value === size} onClick={() => onChange(size)}
              className="h-8 flex-1 rounded-lg bg-white/5 text-xs tabular-nums hover:bg-white/10 aria-pressed:bg-[#ebca90] aria-pressed:text-[#241f17]">
              {size}
            </button>
          ))}
        </div>
      </div>}
    </div>
  );
}
