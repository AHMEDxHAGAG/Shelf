import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { AlignCenter, AlignLeft, AlignRight, Copy, Trash2, X } from "lucide-react";
import type { PDFAnnotationStroke as Stroke } from "./api";
import {
  clampNorm, generateStrokeId, hitTestStroke, INK_COLORS, type AnnotationDocumentState,
} from "./annotations";
import { makeNoteStroke, MAX_NOTE_LENGTH, supportsNoteText } from "./handwriting";
import { labelFonts, labelLayout } from "./textLabel";
import { highlightText, type PagePoint } from "./textHighlights";

type Pages = AnnotationDocumentState["pages"];
type Edit = (update: (previous: AnnotationDocumentState) => AnnotationDocumentState) => void;
type Label = {
  kind: "label"; page: number; id: string; u: number; v: number; text: string;
  color: string; width: number; opacity: number; label: NonNullable<Stroke["label"]>;
  original?: Stroke;
};

function makeLabelStroke({ id, u, v, text, color, width, opacity, label }: Label): Stroke {
  return { id, tool: "pen", color, width, opacity, label, note: text, points: [[u, v], [u, v]] };
}

type Selection =
  | Label
  | { kind: "highlight"; marks: Pages; color: string }
  | { kind: "note"; page: number; id: string; tool: "pen" | "pencil"; color: string;
      u: number; v: number; text: string; original?: string };

export interface MarkHandlers {
  onInkTap?(spot: PagePoint, aspect: number, stroke?: Stroke): boolean;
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
    const note = !color ? null : selection.kind === "label"
      ? makeLabelStroke(selection) : makeNoteStroke({ ...selection, color });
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
  const current = useRef({ pages, enabled });
  current.current = { pages, enabled };
  useEffect(() => { setSelection(null); }, [enabled, pages]);
  const handlers = useMemo<Required<MarkHandlers>>(() => ({
    onInkTap({ page, u, v }, aspect, stroke) {
      const { pages, enabled } = current.current;
      if (!enabled) return false;
      const writing = stroke?.tool === "pen" || stroke?.tool === "pencil";
      const candidates = pages[page]?.filter(s => {
        if (stroke?.label) return !!s.label;
        if (writing) return !!s.note && !s.label;
        return s.tool === "highlighter" || (!stroke && !!s.label);
      }) ?? [];
      const id = hitTestStroke(candidates, u, v, 0.006, undefined, aspect);
      const hit = candidates.find(s => s.id === id);
      const source = hit ?? stroke;
      if (source?.label) {
        setSelection({ kind: "label", page, id: source.id,
          u: hit?.points[0]?.[0] ?? u, v: hit?.points[0]?.[1] ?? v,
          text: hit?.note ?? "", original: hit, color: source.color, width: source.width,
          opacity: source.opacity, label: source.label });
      } else if (writing) {
        setSelection({ kind: "note", page, id: hit?.id ?? generateStrokeId(),
          tool: (hit ?? stroke).tool === "pen" ? "pen" : "pencil",
          color: hit?.color ?? stroke.color, u: hit?.points[0]?.[0] ?? u, v: hit?.points[0]?.[1] ?? v,
          text: hit?.note ?? "", original: hit?.note });
      } else if (hit) {
        setSelection({ kind: "highlight", marks: selectHighlight(pages, page, hit), color: hit.color });
      } else return false;
      return true;
    },
    onMoveLabel(from, to, aspect) {
      if (!current.current.enabled || from.page !== to.page) return;
      const labels = current.current.pages[from.page]?.filter(s => s.label) ?? [];
      const id = hitTestStroke(labels, from.u, from.v, 0.006, undefined, aspect);
      if (!id) return;
      edit.current?.(prev => {
        const marks = prev.pages[from.page];
        const label = marks?.find(s => s.id === id && s.label);
        const anchor = label?.points[0];
        if (!marks || !label?.label || !anchor) return prev;
        // Start at the visible anchor, since layout may shift text away from the page edge.
        const box = labelLayout(label, aspect);
        const offset = { left: 0, center: 0.5, right: 1 }[label.label.align];
        const x = (box.x + offset * box.width) / Math.min(1, aspect);
        const y = box.y / Math.min(1, 1 / aspect);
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

  // Folio traces system fonts for scripts outside its hand-drawn alphabet.
  // Let fast typing settle before rebuilding the page texture.
  const [draft, setDraft] = useState<Selection | null>(null);
  useEffect(() => {
    if (!selection || selection.kind === "highlight") { setDraft(null); return; }
    const timer = window.setTimeout(() => setDraft(selection), 140);
    return () => clearTimeout(timer);
  }, [selection]);
  const preview = useMemo(() => draft && draft.kind !== "highlight" && supportsNoteText(draft.text)
    ? updateSelection(pages, draft, draft.color) : pages, [draft, pages]);

  function finish(color?: string) {
    if (!selection) return;
    let unchanged = false;
    if (selection.kind === "highlight") unchanged = color === selection.color;
    else if (selection.kind === "note") unchanged = !!color && selection.original === selection.text;
    else if (color && selection.original) {
      const before = selection.original;
      unchanged = before.note === selection.text && before.color === color &&
        before.width === selection.width && before.opacity === selection.opacity &&
        before.label?.font === selection.label.font && before.label.align === selection.label.align;
    }
    if (!unchanged) {
      edit.current?.(prev => ({ ...prev, pages: updateSelection(prev.pages, selection, color) }));
    }
    setSelection(null);
  }
  const editor = enabled && selection && doc.current && (
    <MarkEditor doc={doc.current} selection={selection} onChange={setSelection}
      cancel={() => setSelection(null)} finish={finish} />
  );
  return { handlers, preview: enabled && selection && selection.kind !== "highlight" ? preview : pages, editor };
}

function MarkEditor({ doc, selection, onChange, cancel, finish }: {
  doc: PDFDocumentProxy; selection: Selection;
  onChange(value: Selection): void; cancel(): void; finish(color?: string): void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const backdropPress = useRef(false);
  const [quote, setQuote] = useState<string | null>(null);
  const [status, setStatus] = useState("");
  useEffect(() => {
    const el = ref.current!;
    el.showModal();
    el.querySelector("textarea")?.focus();
    return () => el.close();
  }, []);
  useEffect(() => {
    if (selection.kind !== "highlight") return;
    let active = true;
    void highlightText(doc, selection.marks).catch(() => "").then(text => {
      if (active) setQuote(text);
    });
    return () => { active = false; };
  }, [doc, selection]);
  const note = selection.kind !== "highlight";
  const count = note ? Array.from(selection.text).length : 0;
  const label = selection.kind === "label" ? "Text label" : note ? "Handwritten note" : "Edit highlight";
  // Leave the writing visible when typing near the foot of the page.
  const position = note && selection.v > 0.5
    ? "bottom-auto top-[max(1rem,env(safe-area-inset-top))]"
    : "top-auto bottom-[max(1rem,env(safe-area-inset-bottom))]";
  const button = "flex items-center justify-center gap-1 rounded-lg px-3 py-2 hover:bg-white/10 disabled:opacity-50";
  return (
    <dialog ref={ref} data-page-mark aria-label={label} onCancel={cancel}
      // A touch that opened this dialog can dispatch its click on the new backdrop.
      onPointerDown={event => { backdropPress.current = event.target === ref.current; }}
      onClick={event => {
        if (!backdropPress.current || event.target !== ref.current) return;
        if (note && supportsNoteText(selection.text)) finish(selection.color);
        else cancel();
      }}
      className={`fixed inset-x-0 ${position} mx-auto w-[min(24rem,94vw)] max-h-[85dvh] overflow-auto rounded-2xl border border-amber-100/20 bg-[#251f15] text-sm text-amber-50 shadow-2xl backdrop:bg-black/10`}>
      <div className={selection.kind === "label" ? "space-y-1.5 p-3" : "space-y-3 p-4"}>
        <div className="flex items-center justify-between">
          <strong>{label}</strong>
          <button aria-label="Cancel edit" className={button} onClick={cancel}><X size={16} /></button>
        </div>
        {note ? <>
          <textarea aria-label={selection.kind === "label" ? "Label text" : "Note text"} dir="auto"
            rows={selection.kind === "label" ? 2 : 3}
            style={selection.kind === "label" ? { textAlign: selection.label.align, fontFamily: labelFonts[selection.label.font] } : undefined}
            value={selection.text} placeholder="Type on the page…"
            onChange={e => onChange({ ...selection, text: Array.from(e.target.value).slice(0, MAX_NOTE_LENGTH).join("") })}
            onKeyDown={e => {
              if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && supportsNoteText(selection.text)) finish(selection.color);
            }}
            className="block w-full resize-none rounded-lg border border-amber-100/20 bg-black/20 p-2 text-base" />
          <div className="text-right text-xs text-amber-100/70">{count} / {MAX_NOTE_LENGTH}</div>
          {selection.kind === "label" && <LabelControls value={selection} onChange={onChange} />}
        </> : <>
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
        </>}
        <div className="flex items-center justify-between">
          {(!note || selection.original) && <button className={button} onClick={() => finish()}>
            <Trash2 size={15} /> Remove
          </button>}
          {note ? <button disabled={!supportsNoteText(selection.text)}
            className={button + " ml-auto bg-amber-100/15"} onClick={() => finish(selection.color)}>{selection.kind === "label" ? "Save label" : "Save note"}</button>
          : <button className={button} disabled={!quote} onClick={async () => {
            try { await navigator.clipboard.writeText(quote!); setStatus("Copied"); }
            catch { setStatus("Select the text above to copy it manually."); }
          }}><Copy size={15} /> Copy text</button>}
        </div>
        {status && <div role="status">{status}</div>}
      </div>
    </dialog>
  );
}

const sizes = [["S", 0.015], ["M", 0.022], ["L", 0.03], ["XL", 0.04]] as const;
const alignments = [["left", AlignLeft], ["center", AlignCenter], ["right", AlignRight]] as const;

function LabelControls({ value, onChange }: { value: Label; onChange(value: Label): void }) {
  const option = "flex min-h-10 flex-1 items-center justify-center rounded-md hover:bg-white/10 aria-pressed:bg-amber-100 aria-pressed:text-stone-900";
  const { label } = value;
  const group = "flex rounded-lg bg-black/20 p-0.5";
  return (
    <>
      <div role="group" aria-label="Text color" className="flex items-center justify-between">
        {INK_COLORS.map(c => <button key={c.value} aria-label={`Text ${c.label}`}
          aria-pressed={value.color === c.value} onClick={() => onChange({ ...value, color: c.value })}
          className="flex h-10 flex-1 items-center justify-center rounded-lg hover:bg-white/10">
          <span className={`size-5 rounded-md ring-white/50 ${value.color === c.value ? "ring-2 ring-offset-2 ring-offset-stone-900" : "ring-1"}`}
            style={{ backgroundColor: c.value }} />
        </button>)}
        <input aria-label="Custom text color" type="color" value={value.color}
          className="size-9 cursor-pointer rounded-md bg-transparent"
          onChange={e => onChange({ ...value, color: e.target.value })} />
      </div>
      <div role="group" aria-label="Font family" className={group}>
        {(["sans", "serif", "mono"] as const).map(font => <button key={font} className={option}
          style={{ fontFamily: labelFonts[font] }} aria-pressed={label.font === font}
          onClick={() => onChange({ ...value, label: { ...label, font } })}>
          {font[0]!.toUpperCase() + font.slice(1)}
        </button>)}
      </div>
      <div className="grid grid-cols-[4fr_3fr] gap-2">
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
      <label className="flex items-center gap-3 text-xs">
        Opacity
        <input aria-label="Opacity" type="range" min="10" max="100" step="1"
          value={Math.round(value.opacity * 100)} className="h-8 min-w-0 flex-1 accent-amber-100"
          onChange={e => onChange({ ...value, opacity: e.target.valueAsNumber / 100 })} />
        <span className="w-9 text-right tabular-nums">{Math.round(value.opacity * 100)}%</span>
      </label>
    </>
  );
}
