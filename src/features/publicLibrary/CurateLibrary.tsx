import { useEffect, useState, useRef } from "react";
import { accountRequest, type Catalog, validateCatalog } from "./libraryCatalog";

export function CurateLibrary() {
  const dialog = useRef<HTMLDialogElement>(null);
  const [record, setRecord] = useState<Catalog>();
  const [index, setIndex] = useState(0);
  const [source, setSource] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    void accountRequest("manage", controller.signal)
      .then((value) => {
        if (value?.owner) {
          setRecord(value);
          setSource(JSON.stringify(value.catalog[0], null, 2));
        }
      })
      .catch(() => {});
    return () => controller.abort();
  }, []);
  if (!record) return null;
  const { catalog } = record;
  function select(i: number, books = catalog) {
    setIndex(i);
      setSource(
        JSON.stringify(
          books[i] ?? {
            title: "",
            author: "",
            subject: "",
            license: "",
            sourceUrl: "",
            streamUrl: "",
            coverUrl: "",
            format: "pdf",
            pages: 1,
            chapters: [],
          },
          null,
          2,
        ),
      );
    setError("");
  }
  function change(action: "remove" | "up" | "down" | "apply") {
    try {
      const next = catalog.slice();
      if (action === "remove") next.splice(index, 1);
      else next[index] = JSON.parse(source);
      validateCatalog(next);
      let i = Math.min(index, next.length - 1);
      if (action === "up" || action === "down") {
        const target = i + (action === "up" ? -1 : 1);
        next.splice(target, 0, next.splice(i, 1)[0]!);
        i = target;
      }
      setRecord({ ...record!, catalog: next });
      select(i, next);
    } catch (e) {
      setError(String(e));
    }
  }
  async function publish() {
    setBusy(true);
    try {
      const { version, name, catalog } = record!;
      await accountRequest("manage", new AbortController().signal, {
        version,
        name,
        catalog,
      });
      location.reload();
    } catch {
      setError(
        "Unable to publish. Check the manifest or reload if the other owner made changes.",
      );
      setBusy(false);
    }
  }
  return (
    <>
      <button
        className="text-xs underline"
        onClick={() => dialog.current?.showModal()}
      >
        Curate
      </button>
      <dialog
        ref={dialog}
        className="m-auto w-[min(94vw,46rem)] rounded-xl bg-surface p-5 text-ink backdrop:bg-black/50"
      >
        <h2 className="font-serif text-xl">Curate public space</h2>
        <label>
          Space name
          <input
            className="block w-full border p-2"
            value={record.name}
            onChange={(e) => setRecord({ ...record, name: e.target.value })}
          />
        </label>
        <select
          className="my-2 w-full border p-2"
          aria-label="Edition"
          value={index}
          onChange={(e) => select(Number(e.target.value))}
        >
          {catalog.map((b, i) => (
            <option key={i} value={i}>
              {b.subject} · {b.title}
            </option>
          ))}
          <option value={catalog.length}>Add a book…</option>
        </select>
        <p className="text-sm">
          Subject sets the shelf plaque. Books appear in catalog order within
          each subject. Apply each edit before publishing.
        </p>
        <textarea
          aria-label="Edition metadata"
          className="my-2 h-[42vh] w-full border p-2 font-mono text-xs"
          value={source}
          onChange={(e) => setSource(e.target.value)}
        />
        <div className="flex flex-wrap gap-4 text-sm [&_button]:underline [&_button:disabled]:opacity-40">
          <button onClick={() => change("apply")}>Apply edit</button>
          <button disabled={!index} onClick={() => change("up")}>
            Move up
          </button>
          <button
            disabled={index >= catalog.length - 1}
            onClick={() => change("down")}
          >
            Move down
          </button>
          <button
            disabled={index === catalog.length}
            onClick={() => change("remove")}
          >
            Remove
          </button>
          <button onClick={() => dialog.current?.close()}>Close</button>
          <button
            disabled={
              busy || source !== JSON.stringify(catalog[index], null, 2)
            }
            onClick={publish}
          >
            Publish changes
          </button>
        </div>
        {error && <p role="alert">{error}</p>}
      </dialog>
    </>
  );
}
