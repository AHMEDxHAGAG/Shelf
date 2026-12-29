import { useEffect, useState } from "react";
import { Globe, Lock } from "lucide-react";
import type { components } from "@/api/generated/schema";
import {
  loadPublicCatalog,
  type PublicEdition,
} from "../publicLibrary/publicCatalog";

export type Community = components["schemas"]["Community"];
export type Rights = Community["defaults"];
export const languages = [
  "English",
  "Arabic",
  "French",
  "Spanish",
  "German",
  "Italian",
  "Portuguese",
  "Turkish",
  "Japanese",
  "Chinese",
  "Hindi",
  "Other",
];
export const categories = [
  "General",
  "Study",
  "Computer science",
  "Mathematics",
  "Science",
  "Literature",
  "Philosophy",
  "Languages",
  "Other",
];
export const defaults: Community = {
  public: false,
  slug: "",
  language: "English",
  category: "General",
  description: "",
  defaults: {
    chat: true,
    emotes: true,
    board: false,
    radio: false,
    mic: false,
    camera: false,
  },
};
const labels = {
  chat: "Chat",
  emotes: "Emotes",
  board: "Edit whiteboard",
  radio: "Control radio",
  mic: "Microphone",
  camera: "Camera",
};
export function RightsFields({
  value,
  onChange,
  publicDefaults = false,
}: {
  value: Rights;
  publicDefaults?: boolean;
  onChange: (v: Rights) => void;
}) {
  return (
    <div className="grid grid-cols-2 gap-2 text-sm">
      {(Object.keys(labels) as (keyof typeof labels)[])
        .filter((k) => !publicDefaults || k === "chat" || k === "emotes")
        .map((k) => (
          <label key={k} className="flex items-center gap-2 py-1">
            <input
              type="checkbox"
              checked={value[k]}
              onChange={(e) => onChange({ ...value, [k]: e.target.checked })}
            />
            {labels[k]}
          </label>
        ))}
    </div>
  );
}
export const inputStyle =
  "w-full min-w-0 rounded-lg border border-line bg-canvas px-3 py-2 text-sm text-ink";
export function CommunityFields({
  value: c,
  onChange: set,
  manage = false,
}: {
  value: Community;
  onChange: (v: Community) => void;
  manage?: boolean;
}) {
  return (
    <fieldset className="grid min-w-0 gap-3 text-sm">
      <legend className="mb-2 font-medium">Visibility</legend>
      <div className="grid grid-cols-2 gap-2">
        {[false, true].map((pub) => (
          <button
            type="button"
            key={String(pub)}
            aria-pressed={c.public === pub}
            onClick={() => set({ ...c, public: pub })}
            className="rounded-lg border border-line p-3 text-left aria-pressed:border-accent aria-pressed:bg-accent/10"
          >
            <span className="flex items-center gap-2 font-medium">
              {pub ? <Globe size={16} /> : <Lock size={16} />}
              {pub ? "Public" : "Private"}
            </span>
            <span className="mt-1 block text-xs text-muted">
              {pub ? "Anyone can find and join" : "By invitation only"}
            </span>
          </button>
        ))}
      </div>
      {c.public && (
        <>
          <label>
            About this space
            <textarea
              className={inputStyle + " mt-1"}
              maxLength={320}
              rows={2}
              value={c.description}
              placeholder="What are you reading or working on?"
              onChange={(e) => set({ ...c, description: e.target.value })}
            />
          </label>
          <div className="grid grid-cols-2 gap-3">
            {(["category", "language"] as const).map((k) => (
              <label className="min-w-0" key={k}>
                {k === "category" ? "Category" : "Language"}
                <select
                  className={inputStyle + " mt-1"}
                  value={c[k]}
                  onChange={(e) => set({ ...c, [k]: e.target.value })}
                >
                  {(k === "language" ? languages : categories).map((v) => (
                    <option key={v}>{v}</option>
                  ))}
                </select>
              </label>
            ))}
          </div>
          <label className="grid gap-1">
            Public curator credit (optional)
            <input
              className={inputStyle}
              maxLength={60}
              value={c.curator ?? ""}
              placeholder="Pen name or group"
              onChange={(e) => set({ ...c, curator: e.target.value })}
            />
          </label>
          <p className="text-xs leading-relaxed text-muted">
            Up to 500 members, with 36 in the room at once. Visitors can preview
            open editions. Anyone who joins can access all shared PDFs,
            including past uploads.
          </p>
        </>
      )}
      {(c.public || c.slug) && (
        <details open={manage}>
          <summary className="cursor-pointer font-medium">
            Member permissions
          </summary>
          <p className="my-2 text-xs text-muted">
            {c.public
              ? "Readers earn these permissions after one day and a saved page or checked chapter. Only individual grants enable voice, camera, radio or board editing."
              : "Applies to readers without individual overrides. Voice requires opting in."}
          </p>
          <RightsFields
            publicDefaults={c.public}
            value={c.defaults}
            onChange={(v) => set({ ...c, defaults: v })}
          />
        </details>
      )}
    </fieldset>
  );
}

export function useOpenBooks(enabled = true) {
  const [books, set] = useState<PublicEdition[]>([]);
  const [failed, error] = useState(false);
  useEffect(() => {
    if (!enabled) return;
    const ac = new AbortController();
    loadPublicCatalog(ac.signal)
      .then((list) => {
        if (!ac.signal.aborted) set(list);
      })
      .catch(() => {
        if (!ac.signal.aborted) error(true);
      });
    return () => ac.abort();
  }, [enabled]);
  return { books, failed };
}
export function CollectionPicker({
  selected,
  onChange,
}: {
  selected: string[];
  onChange: (ids: string[]) => void;
}) {
  const { books, failed } = useOpenBooks();
  const [preset, setPreset] = useState(
    selected.length ? "Custom selection" : "Empty library",
  );
  const [query, search] = useState("");
  const [subject, filter] = useState("");
  const options = [
    "Empty library",
    "All open editions",
    "Classics",
    "Computer science",
    "Mathematics",
    "Science",
    "Philosophy",
    "Custom selection",
  ];
  const visible = books.filter(
    (b) =>
      (!subject || subject === b.subject) &&
      (b.author + " " + b.title)
        .toLowerCase()
        .includes(query.toLowerCase().trim()),
  );
  return (
    <fieldset className="grid min-w-0 gap-2 text-sm">
      <legend className="mb-2 font-medium">Starting collection</legend>
      <select
        aria-label="Starting collection"
        className={inputStyle}
        value={preset}
        disabled={!books.length}
        onChange={(e) => {
          const p = e.target.value;
          setPreset(p);
          if (p !== "Custom selection")
            onChange(
              books
                .filter(
                  (b) =>
                    p === "All open editions" ||
                    (p === "Classics" ? b.format === "xhtml" : b.subject === p),
                )
                .map((b) => b.id),
            );
        }}
      >
        {options.map((o) => (
          <option key={o}>{o}</option>
        ))}
      </select>
      {failed && (
        <p role="alert">Could not load the open editions. Try again later.</p>
      )}
      {preset !== "Empty library" && (
        <>
          <p className="text-xs text-muted">
            {selected.length} selected · Read from the original publisher
            without using Drive storage.
          </p>
          {preset === "Custom selection" && (
            <>
              <input
                className={inputStyle}
                type="search"
                placeholder="Title or author"
                aria-label="Filter open books"
                value={query}
                onChange={(e) => search(e.target.value)}
              />
              <div className="flex items-center gap-2">
                <select
                  className={inputStyle}
                  aria-label="Subject"
                  value={subject}
                  onChange={(e) => filter(e.target.value)}
                >
                  <option value="">All subjects</option>
                  {[...new Set(books.map((b) => b.subject))].sort().map((s) => (
                    <option key={s}>{s}</option>
                  ))}
                </select>
                <button
                  type="button"
                  className="shrink-0 text-accent"
                  onClick={() =>
                    onChange([
                      ...new Set([...selected, ...visible.map((b) => b.id)]),
                    ])
                  }
                >
                  Select all
                </button>
                <button
                  type="button"
                  className="text-muted"
                  onClick={() => onChange([])}
                >
                  Clear
                </button>
              </div>
            </>
          )}
          <div className="max-h-52 overflow-auto rounded-lg border border-line">
            {(preset === "Custom selection"
              ? visible
              : books.filter((b) => selected.includes(b.id))
            ).map((b) => (
              <label
                key={b.id}
                className="flex items-center gap-3 border-b border-line p-2 last:border-0"
              >
                <input
                  type="checkbox"
                  checked={selected.includes(b.id)}
                  onChange={(e) => {
                    setPreset("Custom selection");
                    onChange(
                      e.target.checked
                        ? [...selected, b.id]
                        : selected.filter((id) => id !== b.id),
                    );
                  }}
                />
                {b.art && (
                  <img
                    width={32}
                    height={46}
                    loading="lazy"
                    src={b.art}
                    alt=""
                  />
                )}
                <span>
                  {b.title}
                  <small className="block text-muted">{b.author}</small>
                </span>
              </label>
            ))}
          </div>
        </>
      )}
    </fieldset>
  );
}
