import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { Copy, Trash2, X } from "lucide-react";
import type { PDFAnnotationStroke as Stroke } from "./api";
import {
  generateStrokeId, hitTestStroke, INK_COLORS, type AnnotationDocumentState,
} from "./annotations";
import { makeNoteStroke, MAX_NOTE_LENGTH, supportsNoteText } from "./handwriting";
import { highlightText, type PagePoint } from "./textHighlights";

type Pages = AnnotationDocumentState["pages"];
type Edit = (update: (previous: AnnotationDocumentState) => AnnotationDocumentState) => void;
type Selection =
  | { kind: "highlight"; marks: Pages; color: string }
  | { kind: "note"; page: number; id: string; tool: "pen" | "pencil"; color: string;
      u: number; v: number; text: string; original?: string };

export interface MarkHandlers {
  onInkTap?(spot: PagePoint, aspect: number, stroke?: Stroke): boolean;
  onHighlight?(marks: Pages): void;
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
  if (selection.kind === "note") {
    const { page, id } = selection;
    const before = pages[page] ?? [];
    const note = color ? makeNoteStroke({ ...selection, color }) : null;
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
      const candidates = pages[page]?.filter(s => writing ? !!s.note : s.tool === "highlighter") ?? [];
      const id = hitTestStroke(candidates, u, v, 0.006, undefined, aspect);
      const hit = candidates.find(s => s.id === id);
      if (writing) {
        setSelection({ kind: "note", page, id: hit?.id ?? generateStrokeId(),
          tool: (hit ?? stroke).tool === "pen" ? "pen" : "pencil",
          color: hit?.color ?? stroke.color, u: hit?.points[0]?.[0] ?? u, v: hit?.points[0]?.[1] ?? v,
          text: hit?.note ?? "", original: hit?.note });
      } else if (hit) {
        setSelection({ kind: "highlight", marks: selectHighlight(pages, page, hit), color: hit.color });
      } else return false;
      return true;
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
    if (selection?.kind !== "note") { setDraft(null); return; }
    const timer = window.setTimeout(() => setDraft(selection), 140);
    return () => clearTimeout(timer);
  }, [selection]);
  const preview = useMemo(() => draft?.kind === "note" && supportsNoteText(draft.text)
    ? updateSelection(pages, draft, draft.color) : pages, [draft, pages]);

  function finish(color?: string) {
    if (!selection) return;
    const unchanged = selection.kind === "highlight"
      ? color === selection.color : color && selection.original === selection.text;
    if (!unchanged) {
      edit.current?.(prev => ({ ...prev, pages: updateSelection(prev.pages, selection, color) }));
    }
    setSelection(null);
  }
  const editor = enabled && selection && doc.current && (
    <MarkEditor doc={doc.current} selection={selection} onChange={setSelection}
      cancel={() => setSelection(null)} finish={finish} />
  );
  return { handlers, preview: enabled && selection?.kind === "note" ? preview : pages, editor };
}

function MarkEditor({ doc, selection, onChange, cancel, finish }: {
  doc: PDFDocumentProxy; selection: Selection;
  onChange(value: Selection): void; cancel(): void; finish(color?: string): void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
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
  const note = selection.kind === "note";
  const count = note ? Array.from(selection.text).length : 0;
  const label = note ? "Handwritten note" : "Edit highlight";
  // Leave the writing visible when typing near the foot of the page.
  const position = note && selection.v > 0.5
    ? "bottom-auto top-[max(1rem,env(safe-area-inset-top))]"
    : "top-auto bottom-[max(1rem,env(safe-area-inset-bottom))]";
  const button = "flex items-center justify-center gap-1 rounded-lg px-3 py-2 hover:bg-white/10 disabled:opacity-50";
  return (
    <dialog ref={ref} data-page-mark aria-label={label} onCancel={cancel}
      onClick={event => {
        if (event.target !== ref.current) return;
        if (note && supportsNoteText(selection.text)) finish(selection.color);
        else cancel();
      }}
      className={`fixed inset-x-0 ${position} mx-auto w-[min(24rem,94vw)] max-h-[85dvh] overflow-auto rounded-2xl border border-amber-100/20 bg-[#251f15] text-sm text-amber-50 shadow-2xl backdrop:bg-black/10`}>
      <div className="space-y-3 p-4">
        <div className="flex items-center justify-between">
          <strong>{label}</strong>
          <button aria-label="Cancel edit" className={button} onClick={cancel}><X size={16} /></button>
        </div>
        {note ? <>
          <textarea aria-label="Note text" dir="auto" rows={3}
            value={selection.text} placeholder="Type on the page…"
            onChange={e => onChange({ ...selection, text: Array.from(e.target.value).slice(0, MAX_NOTE_LENGTH).join("") })}
            onKeyDown={e => {
              if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && supportsNoteText(selection.text)) finish(selection.color);
            }}
            className="block w-full resize-none rounded-lg border border-amber-100/20 bg-black/20 p-2 text-base" />
          <div className="text-right text-xs text-amber-100/70">{count} / {MAX_NOTE_LENGTH}</div>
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
            className={button + " ml-auto bg-amber-100/15"} onClick={() => finish(selection.color)}>Save note</button>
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
