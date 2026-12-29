import { useEffect, useState } from "react";
import { api, ApiError } from "@/api/client";
import type { Collection } from "@/features/collections/useCollections";
import { Button, Dialog } from "@/ui";
import type { ShelfLabel, planShelfLabels } from "./shelfPlan";

const empty: ShelfLabel[] = [];

export function useShelfLabels(spaceId?: string, revision?: string) {
  const [state, setState] = useState<{ spaceId: string; revision: string; labels: ShelfLabel[] }>();
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    if (!spaceId || !revision) return;
    setFailed(false);
    const controller = new AbortController();
    const { signal } = controller;
    void api.GET("/spaces/{spaceId}/shelf/labels", {
      params: { path: { spaceId } }, cache: "no-store", signal,
    }).then(({ data }) => {
      if (!signal.aborted && Array.isArray(data)) setState({ spaceId, revision, labels: data });
    }).catch(() => {
      if (!signal.aborted) setFailed(true);
    });
    return () => controller.abort();
  }, [spaceId, revision, retry]);

  const active = state?.spaceId === spaceId ? state : undefined;
  const labels = active?.labels ?? empty;
  const ready = !!active && active.revision === revision;
  function saved(item: ShelfLabel) {
    if (!spaceId || !revision) return;
    const next = labels.filter(l => l.target !== item.target);
    if (item.label || item.collection_id) next.push(item);
    setState({ spaceId, revision, labels: next });
  }
  return { labels, ready, failed, saved, reload: () => setRetry(v => v + 1) };
}

interface ShelfJumpProps {
  jumps: ReturnType<typeof planShelfLabels>["jumps"];
  focus: (bayId: string, rowId?: string) => void;
}

export function ShelfJump({ jumps, focus }: ShelfJumpProps) {
  if (!jumps.length) return null;
  return (
    <select className="move-volume-select text-sm" value="" aria-label="Jump to a labelled shelf"
      onChange={e => {
        const selected = jumps.find(item => item.target === e.target.value);
        if (selected) focus(selected.bayId, selected.rowId);
      }}>
      <option value="" disabled>Jump to a labelled shelf…</option>
      {jumps.map(item => <option key={item.target} value={item.target}>{item.title}</option>)}
    </select>
  );
}

interface EditorProps {
  spaceId: string;
  revision: string;
  bay: { id: string; label: string };
  rowId: string;
  rowNumber: number;
  labels: ShelfLabel[];
  collections: Collection[];
  close: () => void;
  saved: (item: ShelfLabel) => void;
  refresh: () => void;
}

export function ShelfLabelDialog(props: EditorProps) {
  const { bay, rowId, rowNumber, labels, collections, spaceId, close, refresh } = props;
  const [revision] = useState(props.revision);
  const [draft, setDraft] = useState(() => getDraft(bay.id));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const collection = collections.find(c => c.id === draft.collection_id);
  const exists = labels.some(l => l.target === draft.target);
  const label = draft.label?.trim() || null;
  function getDraft(target: string): ShelfLabel {
    return labels.find(l => l.target === target) ?? { target, label: null, collection_id: null, auto_shelve: false };
  }
  async function submit(remove: boolean) {
    if (saving) return;
    const item = remove ? { target: draft.target, label: null, collection_id: null, auto_shelve: false } : { ...draft, label };
    setSaving(true);
    setError("");
    try {
      await api.PUT("/spaces/{spaceId}/shelf/labels", {
        params: { path: { spaceId } }, body: { ...item, revision },
      });
      props.saved(item);
      refresh();
      close();
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) {
        refresh();
        setError("The shelf changed. Close the editor and reopen it to check the latest labels.");
      } else {
        setError("Couldn’t save the label. Please try again.");
      }
      setSaving(false);
    }
  }
  return (
    <Dialog open title="Label this shelf" description={bay.label} size="sm" onClose={close} dismissible={!saving}
      footer={<div className="flex items-center gap-2">
        {exists && <Button variant="ghost" disabled={saving} onClick={() => void submit(true)}>Remove label</Button>}
        <Button className="ml-auto" variant="primary" disabled={saving || (!label && !collection)} onClick={() => void submit(false)}>
          {saving ? "Saving…" : "Save label"}
        </Button>
      </div>}>
      <fieldset className="space-y-4 text-sm" disabled={saving}>
        <label className="block">Placement
          <select className="move-volume-select" value={draft.target} onChange={e => setDraft(getDraft(e.target.value))}>
            <option value={bay.id}>Whole bay</option>
            <option value={rowId}>Row {rowNumber}</option>
          </select>
        </label>
        <label className="block">Collection
          <select className="move-volume-select" value={draft.collection_id ?? ""} onChange={e => {
            const id = e.target.value || null;
            setDraft({ ...draft, collection_id: id, auto_shelve: !!id && draft.auto_shelve });
          }}>
            <option value="">Custom label only</option>
            {collections.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </label>
        <label className="block">Label text
          <input type="text" className="move-volume-select" maxLength={32} dir="auto"
            value={draft.label ?? ""} placeholder={collection?.name ?? "e.g. World history"}
            onChange={e => setDraft({ ...draft, label: e.target.value })} />
        </label>
        {collection && <>
          <label className="flex items-center gap-2"><input type="checkbox" checked={draft.auto_shelve}
            onChange={e => setDraft({ ...draft, auto_shelve: e.target.checked })} />
            Auto-shelve by collection
          </label>
          <p className="text-xs leading-relaxed text-muted">
            Unplaced books in this collection will fill available slots here. Manually placed books stay where they are.
          </p>
        </>}
        {error && <p role="alert" className="text-sm text-danger">{error}</p>}
      </fieldset>
    </Dialog>
  );
}
