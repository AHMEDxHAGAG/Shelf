import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { AlignCenter, AlignLeft, AlignRight, Copy, Trash2, X } from "lucide-react";
import type { PDFAnnotationStroke as Stroke } from "./api";
import {
  clampNorm, hitTestStroke, INK_COLORS, type AnnotationDocumentState,
} from "./annotations";
import { MAX_NOTE_LENGTH, supportsNoteText } from "./handwriting";
import { labelFonts, labelLayout, loadHandFont } from "./textLabel";
import { highlightText, type PagePoint } from "./textHighlights";

type Pages = AnnotationDocumentState["pages"];
type Edit = (update: (previous: AnnotationDocumentState) => AnnotationDocumentState) => void;
export type LabelAnchor = { x: number; y: number; height: number };
type Label = {
  anchor: LabelAnchor; aspect: number;
  kind: "label"; page: number; id: string; u: number; v: number; text: string;
  color: string; width: number; opacity: number; label: NonNullable<Stroke["label"]>;
  original?: Stroke;
};

function makeLabelStroke({ id, u, v, text, color, width, opacity, label }: Label): Stroke {
  return { id, tool: "pen", color, width, opacity, label, note: text, points: [[u, v], [u, v]] };
}

type Selection =
  | Label
  | { kind: "highlight"; marks: Pages; color: string };

export interface MarkHandlers {
  onInkTap?(spot: PagePoint, aspect: number, stroke?: Stroke, anchor?: LabelAnchor): boolean;
  onHighlight?(marks: Pages): void;
  onMoveLabel?(from: PagePoint, to: PagePoint, aspect: number): void;
}

function selectHighlight(pages: Pages, page: number, stroke: Stroke): Pages {
  if (!stroke.group) return { [page]: [stroke] };
  const marks: Pages = {};
  for (const n of [page - 1, page, page + 1]) {
    const group = pages[n]?.filter(s => s.group === stroke.group);
    if (group?.length) marks[n] = group;
  }
  return marks;
}

// Replace a note in place so editing it never changes the order of overlapping ink.
function updateSelection(pages: Pages, selection: Selection, color?: string): Pages {
  const next = { ...pages };
  if (selection.kind !== "highlight") {
    const { page, id } = selection;
    const before = pages[page] ?? [];
    const note = color ? makeLabelStroke(selection) : null;
    const strokes = before.filter(s => s.id !== id);
    if (note) {
      const index = before.findIndex(s => s.id === id);
      strokes.splice(index < 0 ? strokes.length : index, 0, note);
    }
    if (strokes.length) next[page] = strokes;
    else delete next[page];
  } else {
    for (const [page, marks] of Object.entries(selection.marks)) {
      const ids = new Set(marks.map(s => s.id));
      const strokes = (pages[page] ?? []).flatMap(s => !ids.has(s.id) ? [s] : color ? [{ ...s, color }] : []);
      if (strokes.length) next[page] = strokes;
      else delete next[page];
    }
  }
  return next;
}

export function usePageMarks(doc: RefObject<PDFDocumentProxy | null>, pages: Pages,
  edit: RefObject<Edit | null>, enabled: boolean) {
  const [selection, setSelection] = useState<Selection | null>(null);
  const defaults = useRef<Pick<Label, "width" | "color" | "opacity" | "label"> | null>(null);
  const current = useRef({ pages, enabled });
  current.current = { pages, enabled };
  useEffect(() => { setSelection(null); }, [enabled, pages]);
  const handlers = useMemo<Required<MarkHandlers>>(() => ({
    onInkTap({ page, u, v }, aspect, stroke, anchor) {
      const { pages, enabled } = current.current;
      if (!enabled || (stroke && !stroke.label && stroke.tool !== "highlighter")) return false;
      const candidates = pages[page]?.filter(s => stroke?.label ? !!s.note :
        s.tool === "highlighter" || (!stroke && !!s.note)) ?? [];
      const id = hitTestStroke(candidates, u, v, 0.006, undefined, aspect);
      const hit = candidates.find(s => s.id === id);
      const source = hit ?? stroke;
      if (source && (source.label || source.note) && anchor) {
        const x = hit?.points[0]?.[0] ?? u, y = hit?.points[0]?.[1] ?? v;
        setSelection({ kind: "label", page, id: source.id, u: x, v: y, aspect,
          anchor: { x: anchor.x + (x - u) * aspect * anchor.height,
            y: anchor.y + (y - v) * anchor.height, height: anchor.height },
          text: hit?.note ?? "", original: hit, color: source.color,
          width: source.label ? source.width : 0.022,
          opacity: source.opacity, label: source.label ?? { font: "hand", align: "left" },
          ...(!hit && defaults.current) });
      } else if (hit) {
        setSelection({ kind: "highlight", marks: selectHighlight(pages, page, hit), color: hit.color });
      } else return false;
      return true;
    },
    onMoveLabel(from, to, aspect) {
      if (!current.current.enabled || from.page !== to.page) return;
      const labels = current.current.pages[from.page]?.filter(s => s.note) ?? [];
      const id = hitTestStroke(labels, from.u, from.v, 0.006, undefined, aspect);
      if (!id) return;
      edit.current?.(prev => {
        const marks = prev.pages[from.page];
        const label = marks?.find(s => s.id === id && s.note);
        const anchor = label?.points[0];
        if (!marks || !label || !anchor) return prev;
        // Start at the visible anchor, since layout may shift text away from the page edge.
        let [x, y] = [anchor[0]!, anchor[1]!];
        if (label.label) {
          const box = labelLayout(label, aspect);
          const offset = { left: 0, center: 0.5, right: 1 }[label.label.align];
          x = (box.x + offset * box.width) / Math.min(1, aspect);
          y = box.y / Math.min(1, 1 / aspect);
        }
        const u = clampNorm(x + (to.u - from.u));
        const v = clampNorm(y + (to.v - from.v));
        if (anchor[0] === u && anchor[1] === v) return prev;
        const moved = { ...label, points: [[u, v], [u, v]] };
        return { ...prev, pages: { ...prev.pages, [from.page]: marks.map(s => s === label ? moved : s) } };
      });
    },
    onHighlight(marks) {
      edit.current?.(prev => {
        const next = { ...prev.pages };
        for (const [page, lines] of Object.entries(marks)) {
          next[page] = [...(next[page] ?? []), ...lines];
        }
        return { ...prev, pages: next };
      });
    },
  }), [edit]);

  // Hide the saved copy under the inline field without mutating history.
  const [fontReady, setFontReady] = useState(false);
  useEffect(() => { void loadHandFont().then(setFontReady); }, []);
  const original = selection?.kind === "label" ? selection.original : undefined;
  const editingPage = selection?.kind === "label" ? selection.page : undefined;
  const preview = useMemo(() => {
    const next = { ...pages };
    for (const [key, marks] of Object.entries(pages)) {
      if (original && String(editingPage) === key) next[key] = marks.filter(s => s !== original);
      else if (fontReady && marks.some(s => s.label?.font === "hand")) next[key] = [...marks];
    }
    return next;
  }, [pages, original, editingPage, fontReady]);

  function finish(color?: string) {
    if (!selection) return;
    let unchanged = false;
    if (selection.kind === "highlight") unchanged = color === selection.color;
    else if (color && selection.original) {
      const before = selection.original;
      unchanged = before.note === selection.text && before.color === color &&
        (before.label ? before.width : 0.022) === selection.width && before.opacity === selection.opacity &&
        (before.label?.font ?? "hand") === selection.label.font && (before.label?.align ?? "left") === selection.label.align;
    }
    if (selection.kind === "label" && color) {
      const { width, opacity, label } = selection;
      defaults.current = { width, color, opacity, label };
    }
    if (!unchanged) {
      edit.current?.(prev => ({ ...prev, pages: updateSelection(prev.pages, selection, color) }));
    }
    setSelection(null);
  }
  const typing = enabled && selection?.kind === "label";
  const editor = typing ? (
    <InlineLabel key={selection.id} value={selection} onChange={setSelection}
      cancel={() => setSelection(null)} finish={finish} />
  ) : enabled && selection?.kind === "highlight" && doc.current && (
    <HighlightEditor doc={doc.current} selection={selection}
      cancel={() => setSelection(null)} finish={finish} />
  );
  return { handlers, preview, editor, typing };
}

type Actions = { cancel(): void; finish(color?: string): void };

function InlineLabel({ value, onChange, cancel, finish }: Actions & {
  value: Label; onChange(value: Label): void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const bar = useRef<HTMLDivElement>(null);
  const valid = supportsNoteText(value.text);
  const rgb = parseInt(value.color.slice(1), 16);
  const brightness = (rgb >> 16) + 2 * ((rgb >> 8) & 255) + (rgb & 255);
  const commit = () => valid ? finish(value.color) : cancel();
  useLayoutEffect(() => {
    const input = field.current!;
    input.focus({ preventScroll: true });
    input.select();
  }, []);
  useLayoutEffect(() => {
    const input = field.current!;
    const host = root.current!;
    function place() {
      const rect = host.getBoundingClientRect();
      const pageSize = value.anchor.height * Math.max(1, value.aspect);
      const fontSize = Math.min(96, value.width * Math.max(740, pageSize));
      const factor = { left: 0, center: 0.5, right: 1 }[value.label.align];
      const ctx = document.createElement("canvas").getContext("2d");
      if (ctx) ctx.font = fontSize + "px " + labelFonts[value.label.font];
      const measured = value.text.split("\n").map(line => ctx?.measureText(line).width ?? line.length * fontSize);
      const width = Math.min(rect.width - 16, Math.max(96, Math.max(...measured) + 20));
      input.style.fontSize = fontSize + "px";
      input.style.width = width + "px";
      input.style.height = "auto";
      const visible = window.visualViewport;
      const bottom = Math.min(rect.bottom, visible ? visible.offsetTop + visible.height : rect.bottom);
      bar.current!.style.bottom = Math.max(0, rect.bottom - bottom) + "px";
      const available = bottom - rect.top - bar.current!.offsetHeight - 12;
      const height = Math.min(Math.max(36, available), input.scrollHeight + 4);
      input.style.height = height + "px";
      input.style.left = Math.max(8, Math.min(rect.width - width - 8,
        value.anchor.x - rect.left - factor * width - (1 - 2 * factor) * 5)) + "px";
      input.style.top = Math.max(4, Math.min(available - height, value.anchor.y - rect.top - 3)) + "px";
    }
    place();
    window.visualViewport?.addEventListener("resize", place);
    window.visualViewport?.addEventListener("scroll", place);
    window.addEventListener("resize", place);
    return () => {
      window.visualViewport?.removeEventListener("resize", place);
      window.visualViewport?.removeEventListener("scroll", place);
      window.removeEventListener("resize", place);
    };
  }, [value]);
  useEffect(() => {
    function outside(event: PointerEvent) {
      if (root.current?.contains(event.target as Node)) return;
      // End this edit before accepting a new placement or page turn.
      if (event.target instanceof HTMLCanvasElement && root.current?.parentElement?.contains(event.target)) {
        event.stopPropagation();
        event.preventDefault();
      }
      commit();
    }
    document.addEventListener("pointerdown", outside, true);
    return () => document.removeEventListener("pointerdown", outside, true);
  });
  return (
    <div ref={root} data-inline-label role="group" aria-label="Text label"
      className="pointer-events-none absolute inset-0 z-40"
      onKeyDown={e => {
        if (e.nativeEvent.isComposing) return;
        if (e.key === "Escape") { e.preventDefault(); cancel(); }
        if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); commit(); }
      }}>
      <textarea ref={field} aria-label="Label text" dir="auto" rows={1} placeholder="Text"
        className="pointer-events-auto absolute resize-none selection:bg-blue-200 selection:text-slate-900 rounded-sm border border-blue-500 px-1 py-0.5 leading-[1.35]"
        style={{ outline: "none", textAlign: value.label.align, fontFamily: labelFonts[value.label.font], color: value.color,
          backgroundColor: brightness > 650 ? "#24211d" : "#fffdf8" }}
        value={value.text} onChange={e => onChange({ ...value, text: Array.from(e.target.value).slice(0, MAX_NOTE_LENGTH).join("") })} />
      <div ref={bar} className="pointer-events-auto absolute inset-x-0 bottom-0 flex flex-wrap items-center justify-center gap-2 border-t border-white/15 bg-[#251f15] p-2 pb-[max(.5rem,env(safe-area-inset-bottom))] text-sm text-amber-50"
        onMouseDown={e => { if ((e.target as Element).closest("button")) e.preventDefault(); }}>
        <div className="flex min-w-0 items-center gap-2 overflow-x-auto overscroll-x-contain [scrollbar-width:thin] [&>*]:shrink-0">
          <LabelControls value={value} onChange={onChange} />
        </div>
        <div className="flex items-center gap-2">
          <span className="text-xs tabular-nums">{Array.from(value.text).length}/{MAX_NOTE_LENGTH}</span>
          {value.original && <button aria-label="Remove" className="p-2" onClick={() => finish()}><Trash2 size={17}/></button>}
          <button aria-label="Cancel edit" className="p-2" onClick={cancel}><X size={17}/></button>
          <button disabled={!valid} className="rounded-lg bg-amber-100 px-3 py-2 text-stone-900 disabled:opacity-50" onClick={commit}>Save label</button>
        </div>
      </div>
    </div>
  );
}

function HighlightEditor({ doc, selection, cancel, finish }: Actions & {
  doc: PDFDocumentProxy; selection: Extract<Selection, {kind: "highlight"}>;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const backdropPress = useRef(false);
  const [quote, setQuote] = useState<string | null>(null);
  const [status, setStatus] = useState("");
  useEffect(() => {
    const el = ref.current!;
    el.showModal();
    return () => el.close();
  }, []);
  useEffect(() => {
    let active = true;
    void highlightText(doc, selection.marks).catch(() => "").then(text => {
      if (active) setQuote(text);
    });
    return () => { active = false; };
  }, [doc, selection]);
  const button = "flex items-center justify-center gap-1 rounded-lg px-3 py-2 hover:bg-white/10 disabled:opacity-50";
  return (
    <dialog ref={ref} data-page-mark aria-label="Edit highlight" onCancel={cancel}
      // A touch that opened this dialog can dispatch its click on the new backdrop.
      onPointerDown={event => { backdropPress.current = event.target === ref.current; }}
      onClick={event => {
        if (!backdropPress.current || event.target !== ref.current) return;
        cancel();
      }}
      className={`fixed inset-x-0 top-auto bottom-[max(1rem,env(safe-area-inset-bottom))] mx-auto w-[min(24rem,94vw)] max-h-[85dvh] overflow-auto rounded-2xl border border-amber-100/20 bg-[#251f15] text-sm text-amber-50 shadow-2xl backdrop:bg-black/10`}>
      <div className="space-y-3 p-4">
        <div className="flex items-center justify-between">
          <strong>Edit highlight</strong>
          <button aria-label="Cancel edit" className={button} onClick={cancel}><X size={16} /></button>
        </div>
        <div dir="auto" className="max-h-24 select-text overflow-auto text-amber-100/80">
          {quote === null ? "Reading selection…" : quote || "No selectable text here."}
        </div>
        <div className="flex justify-between">
          {INK_COLORS.map(c => <button key={c.value} className="rounded-full p-2 hover:bg-white/10"
            aria-label={`Highlight ${c.label}`} aria-pressed={selection.color === c.value}
            onClick={() => finish(c.value)}>
            <span className="block size-5 rounded-full ring-1 ring-white/40" style={{ backgroundColor: c.value }} />
          </button>)}
        </div>
        <div className="flex items-center justify-between">
          <button className={button} onClick={() => finish()}>
            <Trash2 size={15} /> Remove
          </button>
          <button className={button} disabled={!quote} onClick={async () => {
            try { await navigator.clipboard.writeText(quote!); setStatus("Copied"); }
            catch { setStatus("Select the text above to copy it manually."); }
          }}><Copy size={15} /> Copy text</button>
        </div>
        {status && <div role="status">{status}</div>}
      </div>
    </dialog>
  );
}

const sizes = [["S", 0.015], ["M", 0.022], ["L", 0.03], ["XL", 0.04]] as const;
const alignments = [["left", AlignLeft], ["center", AlignCenter], ["right", AlignRight]] as const;

function LabelControls({ value, onChange }: { value: Label; onChange(value: Label): void }) {
  const option = "flex min-h-10 min-w-8 px-2 items-center justify-center rounded-md hover:bg-white/10 aria-pressed:bg-amber-100 aria-pressed:text-stone-900";
  const { label } = value;
  const group = "flex rounded-lg bg-black/20 p-0.5";
  return (
    <>
      <div role="group" aria-label="Font family" className={group}>
        {(["sans", "serif", "mono", "hand"] as const).map(font => <button key={font} className={option}
          style={{ fontFamily: labelFonts[font] }} aria-pressed={label.font === font}
          onClick={() => onChange({ ...value, label: { ...label, font } })}>
          {font === "hand" ? "Handwriting" : font[0]!.toUpperCase() + font.slice(1)}
        </button>)}
      </div>
      <div role="group" aria-label="Text color" className="flex items-center justify-between">
        {INK_COLORS.map(c => <button key={c.value} aria-label={`Text ${c.label}`}
          aria-pressed={value.color === c.value} onClick={() => onChange({ ...value, color: c.value })}
          className="flex h-10 min-w-8 flex-1 items-center justify-center rounded-lg hover:bg-white/10">
          <span className={`size-5 rounded-md ring-white/50 ${value.color === c.value ? "ring-2 ring-offset-2 ring-offset-stone-900" : "ring-1"}`}
            style={{ backgroundColor: c.value }} />
        </button>)}
        <input aria-label="Custom text color" type="color" value={value.color}
          className="size-9 cursor-pointer rounded-md bg-transparent"
          onChange={e => onChange({ ...value, color: e.target.value })} />
      </div>
      <div className="flex gap-2">
        <div role="group" aria-label="Font size" className={group}>
          {sizes.map(([name, width]) => <button key={name} className={option}
            aria-pressed={value.width === width} onClick={() => onChange({ ...value, width })}>{name}</button>)}
        </div>
        <div role="group" aria-label="Text alignment" className={group}>
          {alignments.map(([align, Icon]) => <button key={align} className={option}
            aria-label={`Align ${align}`} aria-pressed={label.align === align}
            onClick={() => onChange({ ...value, label: { ...label, align } })}>
            <Icon size={17} />
          </button>)}
        </div>
      </div>
      <label className="flex w-44 items-center gap-2 text-xs">
        Opacity
        <input aria-label="Opacity" type="range" min="10" max="100" step="1"
          value={Math.round(value.opacity * 100)} className="h-8 min-w-0 flex-1 accent-amber-100"
          onChange={e => onChange({ ...value, opacity: e.target.valueAsNumber / 100 })} />
        <span className="w-9 text-right tabular-nums">{Math.round(value.opacity * 100)}%</span>
      </label>
    </>
  );
}
