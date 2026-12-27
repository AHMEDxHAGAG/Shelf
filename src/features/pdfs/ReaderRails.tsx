import { useRef, useState } from "react";
import { ChevronDown, ChevronUp, Minus, Plus } from "lucide-react";
import "./readerRails.css";

interface Props {
  page: number;
  count: number;
  pageLabel: string;
  zoom: number;
  flat: boolean;
  canAdvance: boolean;
  rtl: boolean;
  onZoom(zoom: number): void;
  onToggleFit(): void;
  onJump(page: number): void;
  onStep(direction: 1 | -1): void;
}

const MIN = 50;
const MAX = 600;

export function ReaderRails({ page, count, pageLabel, zoom, flat, canAdvance, rtl, onZoom, onToggleFit, onJump, onStep }: Props) {
  const [draft, setDraft] = useState<string | null>(null);
  const [preview, setPreview] = useState<number | null>(null);
  const dragging = useRef(false);
  const cancelling = useRef(false);
  const percent = Math.round(zoom * 100);
  const shown = preview ?? page;
  const fitLabel = zoom > 1.01 ? (flat ? "Fit page" : "Fit spread") : "Zoom to page";

  function submit(value: string) {
    setDraft(null);
    if (!/^\d+$/.test(value)) return;
    const target = Math.max(1, Math.min(count, Number(value)));
    if (target !== page) onJump(target);
  }

  return (
    <>
      <div role="group" aria-label="Magnification" className="reader-rail reader-zoom">
        <button type="button" aria-label={fitLabel} title={fitLabel} onClick={onToggleFit}>
          {percent}%
        </button>
        <button type="button" aria-label="Zoom in" title="Zoom in" disabled={percent >= MAX}
          onClick={() => onZoom(Math.min(MAX, percent + (percent >= 200 ? 50 : 25)) / 100)}>
          <Plus size={17} />
        </button>
        <input type="range" aria-label="Zoom level" aria-orientation="vertical" dir="rtl"
          min={MIN} max={MAX} step={1} value={percent} aria-valuetext={percent + "%"}
          onChange={e => onZoom(e.currentTarget.valueAsNumber / 100)} />
        <button type="button" aria-label="Zoom out" title="Zoom out" disabled={percent <= MIN}
          onClick={() => onZoom(Math.max(MIN, percent - (percent > 200 ? 50 : 25)) / 100)}>
          <Minus size={17} />
        </button>
      </div>
      <div role="group" aria-label="Page navigation" className="reader-rail reader-pages">
        <span className="sr-only" aria-live="polite">{pageLabel}</span>
        <input type="text" inputMode="numeric" enterKeyHint="go" aria-label="Current page"
          title={`${pageLabel} · Enter a page number`} value={draft ?? String(shown)}
          onFocus={e => e.currentTarget.select()}
          onChange={e => setDraft(e.currentTarget.value)}
          onBlur={e => {
            if (!cancelling.current && draft !== null) submit(e.currentTarget.value);
          }}
          onKeyDown={e => {
            if (e.key === "Escape") {
              e.preventDefault();
              cancelling.current = true;
              setDraft(null);
              e.currentTarget.blur();
              cancelling.current = false;
            } else if (e.key === "Enter") {
              e.preventDefault();
              e.currentTarget.blur();
            }
          }} />
        <span className="reader-total" aria-hidden="true">/ {count}</span>
        <input type="range" aria-label="Page slider" aria-orientation="vertical" dir="ltr"
          min={1} max={count} value={shown} disabled={count <= 1}
          aria-valuetext={`Page ${shown} of ${count}`}
          onPointerDown={e => {
            if (e.button !== 0) return;
            dragging.current = true;
            e.currentTarget.setPointerCapture(e.pointerId);
          }}
          onChange={e => {
            const next = e.currentTarget.valueAsNumber;
            if (dragging.current) setPreview(next);
            else onJump(next);
          }}
          onPointerUp={e => {
            if (!dragging.current) return;
            dragging.current = false;
            setPreview(null);
            onJump(e.currentTarget.valueAsNumber);
          }}
          onLostPointerCapture={() => { dragging.current = false; setPreview(null); }} />
        <button type="button" aria-label="Previous" title="Previous" disabled={page <= 1}
          aria-keyshortcuts={rtl ? "ArrowRight" : "ArrowLeft"} onClick={() => onStep(-1)}>
          <ChevronUp size={19} />
        </button>
        <button type="button" aria-label="Next" title="Next" disabled={!canAdvance}
          aria-keyshortcuts={rtl ? "ArrowLeft" : "ArrowRight"} onClick={() => onStep(1)}>
          <ChevronDown size={19} />
        </button>
      </div>
    </>
  );
}
