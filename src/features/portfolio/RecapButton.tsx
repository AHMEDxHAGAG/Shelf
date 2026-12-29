import { Download, Image as ImageIcon } from "lucide-react";
import { useState } from "react";
import { Button, SegmentedControl } from "@/ui";
import { Dialog } from "@/ui/Dialog";

const sizes = [
  { value: "landscape", label: "16:9 · X" },
  { value: "portrait", label: "4:5 · Story" },
] as const;

const rows = [
  { value: "featured", label: "Featured" },
  { value: "finished", label: "Finished" },
  { value: "reading", label: "Reading" },
] as const;

export function RecapButton({ handle, shareReading }: { handle: string; shareReading: boolean }) {
  const [open, setOpen] = useState(false);
  const [format, setFormat] = useState<(typeof sizes)[number]["value"]>("landscape");
  const [row, setRow] = useState<(typeof rows)[number]["value"]>("featured");
  const [loaded, setLoaded] = useState("");
  const [failed, setFailed] = useState("");
  const selected = !shareReading && row === "reading" ? "featured" : row;
  const path = `/api/v1/portfolios/${encodeURIComponent(handle)}/recap.png?format=${format}&row=${selected}`;

  return (
    <>
      <Button variant="secondary" size="sm" className="min-h-9 px-3 text-xs"
        onClick={() => { setFailed(""); setLoaded(""); setOpen(true); }}>
        <ImageIcon className="size-4" aria-hidden="true" />
        Reading recap
      </Button>
      <Dialog open={open} onClose={() => setOpen(false)} title="Reading recap" size="lg"
        description="Only visible books from public spaces appear. Study time appears when you share both your stats and study time.">
        <div className="flex flex-wrap justify-between gap-3">
          <SegmentedControl ariaLabel="Shelf row" options={shareReading ? rows : rows.slice(0, 2)}
            value={selected} onChange={setRow} />
          <SegmentedControl ariaLabel="Card dimensions" options={sizes} value={format} onChange={setFormat} />
        </div>
        <div className="my-4 grid min-h-24 place-items-center rounded-xl bg-surface">
          {failed === path ? (
            <p role="alert" className="p-4 text-sm">Couldn’t load your recap. Check your public link and reopen the preview.</p>
          ) : (
            <>
              {loaded !== path && <p role="status" className="p-4 text-sm text-muted">Preparing your card…</p>}
              <img key={path} src={path} alt={`@${handle}’s public reading recap`}
                onLoad={() => setLoaded(path)} onError={() => setFailed(path)}
                className={loaded === path ? "max-h-[45dvh] max-w-full rounded-lg object-contain" : "hidden"} />
            </>
          )}
        </div>
        <div className="flex items-center justify-between gap-3">
          <span className="text-xs text-muted">{format === "landscape" ? "2400 × 1350" : "2400 × 3000"} px</span>
          {loaded === path && failed !== path && (
            <a href={path} download={`shelf-${handle}-${selected}-${format}.png`}
              className="inline-flex min-h-10 items-center gap-2 rounded-lg bg-accent px-4 text-sm font-semibold text-surface">
              <Download className="size-4" aria-hidden="true" /> Download PNG
            </a>
          )}
        </div>
      </Dialog>
    </>
  );
}
