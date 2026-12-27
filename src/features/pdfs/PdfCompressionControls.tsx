import { useEffect, useId, useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import { Switch } from "@/ui/Switch";
import { MAX_PDF_BYTES } from "./api";
import {
  PDF_COMPRESSION_PRESETS,
  PDF_COMPRESSION_PRESET_ORDER,
  compressPdfFile,
  formatPdfSize,
  isAbortError,
  type PdfCompressionPreset,
  type PdfCompressionProgress,
  type PdfCompressionResult,
} from "./pdfCompress";

export interface PdfCompressionControlsProps {
  file: File;
  disabled?: boolean;
  onEffectiveFileChange: (file: File) => void;
  onBusyChange?: (busy: boolean) => void;
}

export function PdfCompressionControls({
  file,
  disabled = false,
  onEffectiveFileChange,
  onBusyChange,
}: PdfCompressionControlsProps) {
  const labelId = useId();
  const [enabled, setEnabled] = useState(false);
  const [preset, setPreset] = useState<PdfCompressionPreset>("balanced");
  const [compressing, setCompressing] = useState(false);
  const [progress, setProgress] = useState<PdfCompressionProgress | null>(null);
  const [result, setResult] = useState<PdfCompressionResult | null>(null);
  const [cancelled, setCancelled] = useState(false);

  const controllerRef = useRef<AbortController | null>(null);
  const runIdRef = useRef(0);
  const fileChangeRef = useRef(onEffectiveFileChange);
  const busyChangeRef = useRef(onBusyChange);
  fileChangeRef.current = onEffectiveFileChange;
  busyChangeRef.current = onBusyChange;

  function abortActive() {
    runIdRef.current += 1;
    if (controllerRef.current) {
      controllerRef.current.abort();
      controllerRef.current = null;
    }
  }

  function startCompression(nextPreset: PdfCompressionPreset) {
    abortActive();
    const runId = runIdRef.current;
    const controller = new AbortController();
    controllerRef.current = controller;

    setCancelled(false);
    setResult(null);
    setProgress({
      stage: "loading",
      current: 0,
      total: 1,
      message: "Reading PDF locally…",
    });
    setCompressing(true);
    busyChangeRef.current?.(true);

    void compressPdfFile(file, {
      preset: nextPreset,
      signal: controller.signal,
      onProgress: (nextProgress) => {
        if (controller.signal.aborted || runIdRef.current !== runId) return;
        setProgress(nextProgress);
      },
    })
      .then((nextResult) => {
        if (controller.signal.aborted || runIdRef.current !== runId) return;
        controllerRef.current = null;
        setResult(nextResult);
        setProgress(null);
        setCompressing(false);
        busyChangeRef.current?.(false);
        fileChangeRef.current(nextResult.file);
      })
      .catch((cause: unknown) => {
        if (controller.signal.aborted || runIdRef.current !== runId || isAbortError(cause)) {
          return;
        }
        controllerRef.current = null;
        const fallback: PdfCompressionResult = {
          file,
          originalBytes: file.size,
          finalBytes: file.size,
          savedBytes: 0,
          savedPercent: 0,
          preset: nextPreset,
          imagesOptimized: 0,
          imagesSkipped: 0,
          streamsCompressed: 0,
          usedOriginal: true,
          fallbackReason: "error",
          message: "Could not compress PDF locally. Using original file.",
          exceedsLimit: file.size > MAX_PDF_BYTES,
        };
        setResult(fallback);
        setProgress(null);
        setCompressing(false);
        busyChangeRef.current?.(false);
        fileChangeRef.current(file);
      });
  }

  // Reset and abort any active compression whenever the source file changes or component unmounts.
  useEffect(() => {
    setEnabled(false);
    setPreset("balanced");
    setCompressing(false);
    setProgress(null);
    setResult(null);
    setCancelled(false);
    busyChangeRef.current?.(false);

    return () => {
      abortActive();
      busyChangeRef.current?.(false);
    };
  }, [file]);

  function handleToggle() {
    if (disabled) return;
    if (enabled) {
      abortActive();
      setEnabled(false);
      setCompressing(false);
      setProgress(null);
      setResult(null);
      setCancelled(false);
      busyChangeRef.current?.(false);
      fileChangeRef.current(file);
      return;
    }
    setEnabled(true);
    startCompression(preset);
  }

  function handleCancel() {
    abortActive();
    setEnabled(false);
    setCompressing(false);
    setProgress(null);
    setResult(null);
    setCancelled(true);
    busyChangeRef.current?.(false);
    fileChangeRef.current(file);
  }

  function handlePresetSelect(nextPreset: PdfCompressionPreset) {
    if (disabled || (nextPreset === preset && !compressing && result)) return;
    setPreset(nextPreset);
    startCompression(nextPreset);
  }

  const effectiveSize = result ? result.finalBytes : file.size;
  const originalExceedsLimit = file.size > MAX_PDF_BYTES;
  const effectiveExceedsLimit = !compressing && effectiveSize > MAX_PDF_BYTES;
  const activePreset = PDF_COMPRESSION_PRESETS[preset];

  return (
    <div className="space-y-2 rounded-lg border border-line/70 bg-canvas/40 p-2.5 text-xs">
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
            <span id={labelId} className="font-medium text-ink">
              Compress locally
            </span>
            <span className="tabular-nums text-muted">
              {result && !result.usedOriginal
                ? `${formatPdfSize(result.finalBytes)} (−${result.savedPercent}%)`
                : formatPdfSize(file.size)}
            </span>
          </div>
          <p className="mt-0.5 text-[11px] text-muted">
            Optional, in your browser only — no external upload. Preserves text, links, and outlines.
          </p>
        </div>

        <Switch
          checked={enabled}
          disabled={disabled}
          ariaLabel="Compress PDF locally"
          onToggle={handleToggle}
        />
      </div>

      {enabled ? (
        <div className="space-y-2 border-t border-line/60 pt-2">
          <div
            role="group"
            aria-label="Compression quality"
            className="grid grid-cols-3 gap-1"
          >
            {PDF_COMPRESSION_PRESET_ORDER.map((id) => {
              const option = PDF_COMPRESSION_PRESETS[id];
              const selected = preset === id;
              return (
                <button
                  key={id}
                  type="button"
                  disabled={disabled}
                  aria-pressed={selected}
                  onClick={() => handlePresetSelect(id)}
                  className="min-h-8 rounded-md border border-line px-2 py-1 text-[11px] font-medium text-muted transition-colors hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent aria-pressed:border-accent aria-pressed:bg-accent/10 aria-pressed:text-accent disabled:opacity-50"
                >
                  {option.label}
                </button>
              );
            })}
          </div>
          <p className="text-[11px] text-muted">{activePreset.description}</p>
        </div>
      ) : null}

      {compressing ? (
        <div className="flex items-center justify-between gap-2 pt-0.5" aria-live="polite">
          <span className="inline-flex min-w-0 items-center gap-1.5 text-[11px] text-ink/85">
            <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-accent" aria-hidden="true" />
            <span className="truncate">{progress?.message ?? "Compressing PDF locally…"}</span>
          </span>
          <button
            type="button"
            onClick={handleCancel}
            className="shrink-0 font-medium text-accent hover:underline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent"
          >
            Cancel compression
          </button>
        </div>
      ) : null}

      {!compressing && result ? (
        <p
          aria-live="polite"
          className={`text-[11px] ${
            result.exceedsLimit
              ? "text-danger-text"
              : result.usedOriginal
                ? "text-muted"
                : "text-ink/85"
          }`}
        >
          {result.message}
        </p>
      ) : null}

      {!compressing && cancelled ? (
        <p aria-live="polite" className="text-[11px] text-muted">
          Compression cancelled — using original file ({formatPdfSize(file.size)}).
        </p>
      ) : null}

      {effectiveExceedsLimit ? (
        <p role="alert" className="text-[11px] font-medium text-danger-text">
          {result && !result.usedOriginal
            ? `Still ${formatPdfSize(result.finalBytes)} — exceeds the 50 MiB limit. Try Smaller or choose a smaller PDF.`
            : originalExceedsLimit
              ? `Exceeds the 50 MiB limit (${formatPdfSize(file.size)}). Enable Compress locally or choose a smaller PDF.`
              : null}
        </p>
      ) : null}
    </div>
  );
}
