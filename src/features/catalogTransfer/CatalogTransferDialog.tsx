import { Textarea } from "@/ui/Fields";
import { useId, useRef, useState, type ChangeEvent, type RefObject } from "react";
import {
  AlertCircle,
  CheckCircle2,
  Download,
  FileJson,
  FileSpreadsheet,
  SkipForward,
  Upload,
} from "lucide-react";
import { ApiError, api } from "@/api/client";
import { PostImportTocFill, type ImportedBookTarget } from "@/features/chapters";
import { Button, Dialog, ErrorBanner, LoadingState, useToast } from "@/ui";
import { handleTabKeys } from "@/ui/tabKeys";
import {
  MAX_IMPORT_BATCH_SIZE,
  formatMatchReason,
  formatReadingStatusLabel,
  parseExportFilename,
  parseImportInput,
  type ImportBookInput,
  type ImportBooksResponse,
  type ImportRowResult,
  type ParsedImportResult,
} from "./parseImport";

export type CatalogTransferTab = "import" | "export";

export interface CatalogTransferDialogProps {
  open: boolean;
  spaceId: string;
  spaceName: string;
  canImport: boolean;
  canExport: boolean;
  canTrackProgress: boolean;
  initialTab?: CatalogTransferTab;
  returnFocusRef?: RefObject<HTMLElement | null>;
  onClose: () => void;
  onImported: () => void;
  onOpenBulkPdfImport?: () => void;
}

type ImportStep = "upload" | "preview" | "results";

function triggerDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.style.display = "none";
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

function outcomeBadge(outcome: ImportRowResult["outcome"]) {
  switch (outcome) {
    case "added":
    case "would_add":
      return {
        label: outcome === "added" ? "Added" : "Ready",
        className: "border-[var(--shelf-reader-self-ring)]/35 bg-[var(--shelf-reader-self-soft)] text-[var(--shelf-reader-self-text)]",
        Icon: CheckCircle2,
      };
    case "skipped_duplicate":
      return {
        label: "Duplicate",
        className: "border-warning-border bg-warning-soft text-warning-text",
        Icon: SkipForward,
      };
    case "failed":
      return {
        label: "Failed",
        className: "border-danger-border bg-danger-soft text-danger-text",
        Icon: AlertCircle,
      };
  }
}

export function CatalogTransferDialog({
  open,
  spaceId,
  spaceName,
  canImport,
  canExport,
  canTrackProgress,
  initialTab,
  returnFocusRef,
  onClose,
  onImported,
  onOpenBulkPdfImport,
}: CatalogTransferDialogProps) {
  const { showToast } = useToast();
  const defaultTab: CatalogTransferTab =
    initialTab === "export" && canExport
      ? "export"
      : initialTab === "import" && canImport
        ? "import"
        : canImport
          ? "import"
          : "export";

  const [activeTab, setActiveTab] = useState<CatalogTransferTab>(defaultTab);
  const effectiveTab: CatalogTransferTab =
    activeTab === "import" && canImport
      ? "import"
      : activeTab === "export" && canExport
        ? "export"
        : canImport
          ? "import"
          : "export";

  const [step, setStep] = useState<ImportStep>("upload");
  const [rawInput, setRawInput] = useState("");
  const [fileName, setFileName] = useState<string>();
  const [parsed, setParsed] = useState<ParsedImportResult>();
  const [batchBooks, setBatchBooks] = useState<ImportBookInput[]>([]);
  const [previewResponse, setPreviewResponse] = useState<ImportBooksResponse>();
  const [commitResponse, setCommitResponse] = useState<ImportBooksResponse>();
  const [busy, setBusy] = useState<"preview" | "commit" | "json" | "csv" | null>(null);
  const [error, setError] = useState<string>();
  const [exportMessage, setExportMessage] = useState<string>();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const pasteId = useId();
  const importTabId = useId();
  const exportTabId = useId();

  function resetImport() {
    setStep("upload");
    setRawInput("");
    setFileName(undefined);
    setParsed(undefined);
    setBatchBooks([]);
    setPreviewResponse(undefined);
    setCommitResponse(undefined);
    setError(undefined);
    if (fileInputRef.current) fileInputRef.current.value = "";
  }

  async function runPreview(booksToPreview: ImportBookInput[]) {
    setBusy("preview");
    setError(undefined);
    try {
      const { data } = await api.POST("/spaces/{spaceId}/books/import", {
        params: { path: { spaceId } },
        body: { dry_run: true, books: booksToPreview },
      });
      if (!data) throw new Error("Could not preview import batch.");
      setBatchBooks(booksToPreview);
      setPreviewResponse(data);
      setStep("preview");
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.message : "Could not preview import batch.");
    } finally {
      setBusy(null);
    }
  }

  async function handleParseAndPreview(sourceText = rawInput, sourceFile = fileName) {
    setError(undefined);
    let result: ParsedImportResult;
    try {
      result = parseImportInput(sourceText, sourceFile);
    } catch (cause) {
      setParsed(undefined);
      setError(cause instanceof Error ? cause.message : "Could not parse the import file.");
      return;
    }
    setParsed(result);
    if (result.exceedsBatchLimit) {
      setBatchBooks([]);
      setPreviewResponse(undefined);
      return;
    }
    await runPreview(result.books);
  }

  async function handleFileChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) return;
    setError(undefined);
    try {
      const text = await file.text();
      setFileName(file.name);
      setRawInput(text);
      await handleParseAndPreview(text, file.name);
    } catch {
      setError("Could not read the selected file.");
    }
  }

  async function handleCommit() {
    if (!batchBooks.length || busy) return;
    setBusy("commit");
    setError(undefined);
    try {
      const { data } = await api.POST("/spaces/{spaceId}/books/import", {
        params: { path: { spaceId } },
        body: { dry_run: false, books: batchBooks },
      });
      if (!data) throw new Error("Could not import books.");
      setCommitResponse(data);
      setStep("results");
      if (data.added > 0) {
        onImported();
        showToast(`Imported ${data.added} ${data.added === 1 ? "book" : "books"}`);
      }
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.message : "Could not import books.");
    } finally {
      setBusy(null);
    }
  }

  async function handleExport(format: "json" | "csv") {
    if (busy) return;
    setBusy(format);
    setError(undefined);
    setExportMessage(undefined);
    try {
      const { data, response } = await api.GET("/spaces/{spaceId}/export", {
        params: {
          path: { spaceId },
          query: { format },
        },
        parseAs: "blob",
      });
      if (!(data instanceof Blob)) {
        throw new Error("Could not export catalog.");
      }
      const fallback = `${spaceName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "shelf"}-catalog.${format}`;
      const downloadName = parseExportFilename(response.headers.get("Content-Disposition"), fallback);
      triggerDownload(data, downloadName);
      setExportMessage(`Downloaded ${downloadName}`);
      showToast(`Exported catalog as ${format.toUpperCase()}`);
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.message : "Could not export catalog.");
    } finally {
      setBusy(null);
    }
  }

  const hasStatuses = batchBooks.some((book) => Boolean(book.status));
  const title =
    canImport && canExport
      ? "Import & export"
      : canExport
        ? "Export catalog"
        : "Import books";

  return (
    <Dialog
      open={open}
      onClose={onClose}
      returnFocusRef={returnFocusRef}
      title={title}
      description={
        canImport && canExport
          ? `Bulk import books into ${spaceName} or download the full catalog.`
          : canExport
            ? `Download the full ${spaceName} catalog as JSON or CSV.`
            : `Bulk import books into ${spaceName} from CSV or JSON.`
      }
      size="xl"
    >
      {canImport && canExport && (
        <div
          role="tablist"
          aria-label="Catalog transfer options"
          onKeyDown={handleTabKeys}
          className="mb-6 flex gap-1 border-b border-line"
        >
          <button
            id={importTabId}
            type="button"
            role="tab"
            aria-selected={effectiveTab === "import"}
            tabIndex={effectiveTab === "import" ? 0 : -1}
            onClick={() => {
              setActiveTab("import");
              setError(undefined);
            }}
            className={
              effectiveTab === "import"
                ? "border-b-2 border-accent px-4 py-2.5 text-sm font-medium text-accent"
                : "border-b-2 border-transparent px-4 py-2.5 text-sm font-medium text-muted hover:text-ink"
            }
          >
            Import books
          </button>
          <button
            id={exportTabId}
            type="button"
            role="tab"
            aria-selected={effectiveTab === "export"}
            tabIndex={effectiveTab === "export" ? 0 : -1}
            onClick={() => {
              setActiveTab("export");
              setError(undefined);
            }}
            className={
              effectiveTab === "export"
                ? "border-b-2 border-accent px-4 py-2.5 text-sm font-medium text-accent"
                : "border-b-2 border-transparent px-4 py-2.5 text-sm font-medium text-muted hover:text-ink"
            }
          >
            Export catalog
          </button>
        </div>
      )}

      {error && <ErrorBanner className="mb-5" message={error} onDismiss={() => setError(undefined)} />}

      {effectiveTab === "import" && canImport && (
        <div role="tabpanel" aria-labelledby={canExport ? importTabId : undefined} className="space-y-5">
          {step === "upload" && (
            <>
              <div className="rounded-xl border border-dashed border-line bg-surface/60 p-6 text-center">
                <Upload size={24} className="mx-auto mb-2.5 text-muted" aria-hidden="true" />
                <p className="text-sm font-medium text-ink">
                  Upload a Goodreads CSV, StoryGraph CSV, or JSON file
                </p>
                <p className="mt-1 text-xs text-muted">
                  Maps title, author, ISBN-13, page count, and optional reading status. Up to{" "}
                  {MAX_IMPORT_BATCH_SIZE} books per batch.
                </p>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".csv,.json,text/csv,application/json"
                  aria-label="Choose CSV or JSON file"
                  onChange={handleFileChange}
                  className="sr-only"
                />
                <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
                  <Button
                    type="button"
                    variant="secondary"
                    disabled={busy === "preview"}
                    onClick={() => fileInputRef.current?.click()}
                  >
                    Choose file
                  </Button>
                  {fileName && (
                    <span className="text-xs text-muted" aria-live="polite">
                      {fileName}
                    </span>
                  )}
                </div>
                {onOpenBulkPdfImport && (
                  <p className="mt-3 text-xs text-muted">
                    Adding private PDF files instead?{" "}
                    <button
                      type="button"
                      onClick={onOpenBulkPdfImport}
                      className="font-medium text-accent hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                    >
                      Bulk import private PDFs
                    </button>
                  </p>
                )}
              </div>

              {parsed?.exceedsBatchLimit && (
                <div
                  role="alert"
                  className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-warning-border bg-warning-soft px-4 py-3 text-sm text-ink"
                >
                  <p>
                    Found <strong>{parsed.totalRows}</strong> rows in {parsed.formatLabel}. The maximum
                    per batch is <strong>{MAX_IMPORT_BATCH_SIZE}</strong> books.
                  </p>
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    disabled={busy === "preview"}
                    onClick={() => void runPreview(parsed.books.slice(0, MAX_IMPORT_BATCH_SIZE))}
                  >
                    Preview first {MAX_IMPORT_BATCH_SIZE} rows
                  </Button>
                </div>
              )}

              <div>
                <label htmlFor={pasteId} className="mb-1.5 block text-xs font-medium text-muted">
                  Or paste CSV / JSON directly
                </label>
                <Textarea
                  id={pasteId}
                  rows={6}
                  value={rawInput}
                  onChange={(event) => {
                    setRawInput(event.target.value);
                    setFileName(undefined);
                    setParsed(undefined);
                  }}
                  placeholder={`Title,Author,ISBN13,Number of Pages,Exclusive Shelf\nDune,Frank Herbert,="9780441172719",688,read`}
                  className="w-full bg-surface font-mono"
                />
              </div>

              {busy === "preview" ? (
                <LoadingState compact label="Checking rows and duplicates..." />
              ) : (
                <div className="flex justify-end gap-2">
                  <Button type="button" variant="ghost" onClick={onClose}>
                    Cancel
                  </Button>
                  <Button
                    type="button"
                    variant="primary"
                    disabled={!rawInput.trim()}
                    onClick={() => void handleParseAndPreview()}
                  >
                    Preview import
                  </Button>
                </div>
              )}
            </>
          )}

          {step === "preview" && previewResponse && (
            <>
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line bg-surface/70 px-4 py-3">
                <div className="space-y-0.5">
                  <p className="text-sm font-medium text-ink">
                    Detected format: <span className="text-accent">{parsed?.formatLabel ?? "Import"}</span>
                  </p>
                  <p className="text-xs text-muted tabular-nums">
                    {previewResponse.total} total · {previewResponse.added} ready to add ·{" "}
                    {previewResponse.skipped} duplicates skipped · {previewResponse.failed} invalid
                  </p>
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={busy === "commit"}
                  onClick={() => {
                    setStep("upload");
                    setPreviewResponse(undefined);
                  }}
                >
                  Change file
                </Button>
              </div>

              {parsed?.warnings.map((warning) => (
                <p key={warning} className="rounded-lg border border-warning-border bg-warning-soft px-3.5 py-2 text-xs text-ink">
                  {warning}
                </p>
              ))}

              {hasStatuses && !canTrackProgress && (
                <p className="rounded-lg border border-line bg-surface/70 px-3.5 py-2 text-xs text-muted">
                  Your account does not have progress tracking permission in this space. Books will be
                  added without setting reading status.
                </p>
              )}

              <ImportResultsTable results={previewResponse.results} books={batchBooks} />

              {busy === "commit" ? (
                <LoadingState compact label={`Importing ${previewResponse.added} books...`} />
              ) : (
                <div className="flex flex-wrap items-center justify-end gap-2">
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={() => {
                      setStep("upload");
                      setPreviewResponse(undefined);
                    }}
                  >
                    Back
                  </Button>
                  <Button
                    type="button"
                    variant="primary"
                    disabled={previewResponse.added === 0}
                    onClick={() => void handleCommit()}
                  >
                    {previewResponse.added === 0
                      ? "No new books to import"
                      : `Import ${previewResponse.added} ${previewResponse.added === 1 ? "book" : "books"}`}
                  </Button>
                </div>
              )}
            </>
          )}

          {step === "results" && commitResponse && (
            <>
              <div
                role="status"
                aria-live="polite"
                className="rounded-xl border border-line bg-surface/70 px-4 py-3.5"
              >
                <p className="text-sm font-semibold text-ink">Import complete</p>
                <p className="mt-0.5 text-xs text-muted tabular-nums">
                  {commitResponse.added} added · {commitResponse.skipped} skipped duplicate ·{" "}
                  {commitResponse.failed} failed
                </p>
              </div>

              <PostImportTocFill
                spaceId={spaceId}
                books={commitResponse.results
                  .filter((row): row is ImportRowResult & { book_id: string } =>
                    row.outcome === "added" && Boolean(row.book_id),
                  )
                  .map((row): ImportedBookTarget => {
                    const source = batchBooks[row.index];
                    return {
                      bookId: row.book_id,
                      title: row.title,
                      author: row.author,
                      isbn13: source?.isbn13 ?? null,
                      olWorkId: source?.ol_work_id ?? null,
                      olEditionId: source?.ol_edition_id ?? null,
                    };
                  })}
                onCompleted={onImported}
              />

              <ImportResultsTable results={commitResponse.results} books={batchBooks} />

              <div className="flex justify-end gap-2">
                <Button type="button" variant="secondary" onClick={resetImport}>
                  Import another file
                </Button>
                <Button type="button" variant="primary" onClick={onClose}>
                  Done
                </Button>
              </div>
            </>
          )}
        </div>
      )}

      {effectiveTab === "export" && canExport && (
        <div role="tabpanel" aria-labelledby={canImport ? exportTabId : undefined} className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="flex flex-col justify-between rounded-xl border border-line bg-surface/70 p-5">
              <div>
                <FileJson size={22} className="mb-2.5 text-accent" aria-hidden="true" />
                <h3 className="font-serif text-lg text-ink">JSON catalog</h3>
                <p className="mt-1 text-xs leading-relaxed text-muted">
                  Full structured backup with books, descriptions, editions, ISBNs, chapter counts,
                  and member reading progress. Can be re-imported directly.
                </p>
              </div>
              <Button
                type="button"
                variant="primary"
                className="mt-4 w-full"
                disabled={busy !== null}
                onClick={() => void handleExport("json")}
              >
                <Download size={15} aria-hidden="true" />
                {busy === "json" ? "Exporting JSON..." : "Export JSON"}
              </Button>
            </div>

            <div className="flex flex-col justify-between rounded-xl border border-line bg-surface/70 p-5">
              <div>
                <FileSpreadsheet size={22} className="mb-2.5 text-accent" aria-hidden="true" />
                <h3 className="font-serif text-lg text-ink">CSV spreadsheet</h3>
                <p className="mt-1 text-xs leading-relaxed text-muted">
                  One row per edition with titles, authors, ISBNs, pages, chapter counts, and member
                  progress. Escaped and formula-neutralized for spreadsheet safety.
                </p>
              </div>
              <Button
                type="button"
                variant="secondary"
                className="mt-4 w-full"
                disabled={busy !== null}
                onClick={() => void handleExport("csv")}
              >
                <Download size={15} aria-hidden="true" />
                {busy === "csv" ? "Exporting CSV..." : "Export CSV"}
              </Button>
            </div>
          </div>

          {exportMessage && (
            <p role="status" aria-live="polite" className="text-xs font-medium text-accent">
              {exportMessage}
            </p>
          )}
        </div>
      )}
    </Dialog>
  );
}

function ImportResultsTable({
  results,
  books,
}: {
  results: ImportRowResult[];
  books: ImportBookInput[];
}) {
  return (
    <div className="max-h-96 overflow-auto rounded-xl border border-line bg-surface/50">
      <table className="w-full min-w-[540px] text-left text-xs">
        <thead className="sticky top-0 border-b border-line bg-surface text-muted">
          <tr>
            <th className="px-3 py-2 font-medium">#</th>
            <th className="px-3 py-2 font-medium">Book</th>
            <th className="px-3 py-2 font-medium">Details</th>
            <th className="px-3 py-2 font-medium">Status</th>
            <th className="px-3 py-2 font-medium">Outcome</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-line/60">
          {results.map((row) => {
            const source = books[row.index];
            const badge = outcomeBadge(row.outcome);
            const BadgeIcon = badge.Icon;
            const detailParts: string[] = [];
            if (source?.isbn13) detailParts.push(`ISBN ${source.isbn13}`);
            if (typeof source?.pages === "number" && source.pages > 0) detailParts.push(`${source.pages}p`);
            return (
              <tr key={row.index} className="align-top">
                <td className="px-3 py-2.5 text-muted tabular-nums">{row.index + 1}</td>
                <td className="px-3 py-2.5">
                  <p className="font-medium text-ink">{row.title || "(Missing title)"}</p>
                  <p className="text-muted">{row.author || "(Missing author)"}</p>
                  {row.message && (
                    <p className="mt-1 text-[11px] text-muted">
                      {row.outcome === "skipped_duplicate" && row.matched_by
                        ? `${formatMatchReason(row.matched_by)}: ${row.message}`
                        : row.message}
                      {row.existing_title ? ` ("${row.existing_title}")` : ""}
                    </p>
                  )}
                </td>
                <td className="px-3 py-2.5 text-muted tabular-nums">
                  {detailParts.length > 0 ? detailParts.join(" · ") : "—"}
                </td>
                <td className="px-3 py-2.5 text-muted">
                  {source?.status ? formatReadingStatusLabel(source.status) : "—"}
                </td>
                <td className="px-3 py-2.5">
                  <span
                    className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium ${badge.className}`}
                  >
                    <BadgeIcon size={12} aria-hidden="true" />
                    {badge.label}
                  </span>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
