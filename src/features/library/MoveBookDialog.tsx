import { ChevronLeft, ChevronRight } from "lucide-react";
import { useState } from "react";
import { api, ApiError } from "@/api/client";
import { BookCover, Button, Dialog } from "@/ui";
import type { LibraryCatalogLayout, BookPlacement } from "./layout";
import type { RoomManifest } from "./manifest";

interface Props {
  spaceId: string;
  revision: string;
  layout: LibraryCatalogLayout;
  manifest: RoomManifest;
  book: BookPlacement;
  close: () => void;
  refresh: () => void;
  moved: (bayId: string, rowId: string, label: string) => void;
}

export function MoveBookDialog({ spaceId, revision, layout, manifest, book, close, refresh, moved }: Props) {
  const { address, card } = book;
  const [bayId, setBay] = useState(address.bayId);
  const [rowId, setRow] = useState(address.rowId);
  const [position, setPosition] = useState<number | null>(address.slotIndex);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const bays = [...manifest.bays].sort((a, b) => a.fill_order - b.fill_order);
  const bay = bays.find(b => b.id === bayId)!;
  const rows = [...bay.rows].sort((a, b) => b.start[1] - a.start[1]);
  const index = rows.findIndex(r => r.id === rowId);
  const capacity = (row: typeof rows[number]) => Math.floor(row.usable_width / manifest.slot_summary.nominal_pitch_m);
  const order: Record<string, string[]> = {};
  for (const item of layout.getSectionPlacements(address.section)) {
    if (item.bookId !== book.bookId) (order[item.address.rowId] ??= []).push(item.bookId);
  }
  const others = order[rowId] ?? [];
  const at = Math.min(position ?? others.length, others.length);
  const full = others.length >= capacity(rows[index]!);
  const unchanged = address.rowId === rowId && address.slotIndex === at;
  const destination = `${bay.label} · Row ${index + 1} · Position ${at + 1}`;

  const origin = bays.find(b => b.id === address.bayId)!;
  const originalRow = [...origin.rows].sort((a,b) => b.start[1] - a.start[1]).findIndex(r => r.id === address.rowId);
  const preview = [others[at - 1], book.bookId, others[at]];

  async function save() {
    if (saving || full || unchanged) return;
    setSaving(true);
    setError("");
    const ids = [...others];
    ids.splice(at, 0, book.bookId);
    try {
      await api.PUT("/spaces/{spaceId}/shelf", {
        params: { path: { spaceId } },
        body: { revision, section: address.section, rows: { ...order, [rowId]: ids } },
      });
      refresh();
      moved(bayId, rowId, destination);
    } catch (cause) {
      setSaving(false);
      if (cause instanceof ApiError && cause.status === 409) {
        refresh();
        setError("The shelf changed. Check the updated order and try again.");
      } else {
        setError(cause instanceof ApiError ? cause.message : "Couldn’t save the move. Try again.");
      }
    }
  }

  return (
    <Dialog open size="sm" title="Move book" onClose={saving ? () => {} : close} dismissible={!saving}
      footer={<div className="flex justify-end gap-2">
        <Button variant="ghost" disabled={saving} onClick={close}>Cancel</Button>
        <Button variant="primary" disabled={saving || full || unchanged} onClick={save}>
          {saving ? "Moving…" : "Move book"}
        </Button>
      </div>}>
      <div className="space-y-4">
        <div className="flex items-center gap-3">
          <BookCover id={card.id} title={card.title} cover={card.cover} size="sm" decorative className="h-14 w-10 shrink-0" />
          <div className="min-w-0"><p className="truncate font-serif text-lg">{card.title}</p>
            <p className="text-xs text-muted">{origin.label} · Row {originalRow + 1} · #{address.slotIndex + 1}</p></div>
        </div>
        <label className="block text-sm font-medium">Bay
          <select className="move-volume-select" value={bayId} disabled={saving} onChange={e => {
            const next = bays.find(b => b.id === e.target.value)!;
            const sorted = [...next.rows].sort((a,b) => b.start[1] - a.start[1]);
            setBay(next.id);
            setRow((sorted[index] ?? sorted[0]!).id);
            setPosition(null);
          }}>
            {bays.map(b => <option key={b.id} value={b.id}>{b.label}</option>)}
          </select>
        </label>
        <fieldset disabled={saving}>
          <legend className="mb-2 text-sm font-medium">Row</legend>
          <div className="flex gap-1.5">
            {rows.map((r, i) => {
              const count = order[r.id]?.length ?? 0;
              const max = capacity(r);
              return <button key={r.id} type="button" aria-pressed={r.id === rowId}
                aria-label={`Row ${i + 1}, ${count === max ? "full" : `${max - count} spaces available`}`}
                className="move-volume-row" onClick={() => {if (rowId !== r.id) { setRow(r.id); setPosition(null); }}}>
                {i + 1}
                <span className="move-meter"><span style={{width: `${count/max*100}%`}} /></span>
                <span className="block text-xs">{count === max ? "Full" : `${max-count} free`}</span>
              </button>;
            })}
          </div>
        </fieldset>
        {full ? <p role="status" className="text-sm text-muted">This row is full. Choose another row or bay.</p> :
          <div>
            <div className="mb-2 flex justify-between text-sm font-medium">
              <label htmlFor="move-position">Position</label>
              <span className="tabular-nums text-accent" aria-live="polite">{at + 1} of {others.length + 1}</span>
            </div>
            <div className="move-preview">
              <button aria-label="Move left" disabled={saving || at === 0} onClick={() => setPosition(at - 1)}><ChevronLeft size={18}/></button>
              {preview.map((id,i) => {
                const item = id ? layout.byBookId.get(id)?.card : null;
                return <div key={i} className="min-w-0 text-center">
                  {item && <>
                    <BookCover id={item.id} cover={item.cover} title={item.title} size="sm" decorative className="mx-auto"/>
                    <p className="mt-2 truncate text-xs" title={item.title}>{item.title}</p>
                  </>}
                </div>;
              })}
              <button aria-label="Move right" disabled={saving || at === others.length} onClick={() => setPosition(at + 1)}><ChevronRight size={18}/></button>
            </div>
            {others.length > 0 ?
              <input id="move-position" type="range" className="mt-2 block h-6 w-full accent-accent"
                min={0} max={others.length} value={at} disabled={saving} aria-valuetext={others[at] ? `Before ${layout.byBookId.get(others[at]!)!.card.title}` : "End of row"}
                onChange={e => setPosition(Number(e.target.value))} />
              : <p className="mt-2 text-center text-xs text-muted">First book in this row</p>}
          </div>}
        {error && <p role="alert" className="text-sm text-danger-text">{error}</p>}
      </div>
    </Dialog>
  );
}
