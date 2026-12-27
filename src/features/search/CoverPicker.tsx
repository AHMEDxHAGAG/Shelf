import { useCallback, useEffect, useId, useRef, useState, type ChangeEvent } from "react";
import { ImagePlus, Loader2, RefreshCw, Sparkles, Type } from "lucide-react";
import { ApiError, api } from "@/api/client";
import type { components } from "@/api/generated/schema";
import { CoverImageError, resizeCover } from "@/lib/images";
import { BookCover, Button, ErrorBanner, cx } from "@/ui";
import { providerCoverPreviewUrl } from "./coverPreview";

type Cover = components["schemas"]["Cover"];

export interface ProviderCoverOption {
  provider: "ol" | "google";
  cover_ref: string;
}

export interface CoverPickerProps {
  spaceId: string;
  bookId?: string;
  title: string;
  value: Cover | null;
  onChange: (cover: Cover | null) => void;
  providerCover?: ProviderCoverOption | null;
  onSkip?: () => void;
  onBusyChange?: (busy: boolean) => void;
  disabled?: boolean;
  className?: string;
}

function isAbortError(error: unknown): boolean {
  return (
    (error instanceof DOMException && error.name === "AbortError") ||
    (error instanceof Error && error.name === "AbortError")
  );
}

function formatError(error: unknown, fallback: string): string {
  if (error instanceof CoverImageError) return error.message;
  if (error instanceof ApiError) return error.message;
  if (error instanceof Error && error.message) return error.message;
  return fallback;
}

export function CoverPicker({
  spaceId,
  bookId = "draft-cover",
  title,
  value,
  onChange,
  providerCover = null,
  onSkip,
  onBusyChange,
  disabled = false,
  className,
}: CoverPickerProps) {
  const inputId = useId();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const copyAbortRef = useRef<AbortController | null>(null);
  const uploadAbortRef = useRef<AbortController | null>(null);
  const requestSeqRef = useRef(0);
  const previewUrlRef = useRef<string | null>(null);
  const autoCopiedKeyRef = useRef<string | null>(null);

  const [isCopying, setIsCopying] = useState(false);
  const [copyError, setCopyError] = useState<{ message: string; retryable: boolean } | null>(null);
  const [isUploading, setIsUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [localPreviewUrl, setLocalPreviewUrl] = useState<string | null>(null);
  const [lastFile, setLastFile] = useState<File | null>(null);
  const [useTextFallback, setUseTextFallback] = useState(false);

  const providerKey = providerCover?.cover_ref
    ? `${providerCover.provider}:${providerCover.cover_ref}`
    : null;
  const providerPreviewUrl = providerCover
    ? providerCoverPreviewUrl(providerCover.provider, providerCover.cover_ref)
    : null;

  const providerName = providerCover?.provider === "google" ? "Google Books" : "Open Library";

  useEffect(() => {
    onBusyChange?.(isCopying || isUploading);
  }, [isCopying, isUploading, onBusyChange]);

  useEffect(() => () => onBusyChange?.(false), [onBusyChange]);

  const revokeLocalPreview = useCallback(() => {
    if (previewUrlRef.current) {
      if (typeof URL.revokeObjectURL === "function") {
        URL.revokeObjectURL(previewUrlRef.current);
      }
      previewUrlRef.current = null;
    }
    setLocalPreviewUrl(null);
  }, []);

  useEffect(() => {
    return () => {
      copyAbortRef.current?.abort();
      uploadAbortRef.current?.abort();
      revokeLocalPreview();
    };
  }, [revokeLocalPreview]);

  const handleCopyProviderCover = useCallback(async () => {
    if (!providerCover?.cover_ref || disabled || uploadAbortRef.current || copyAbortRef.current) return;

    const controller = new AbortController();
    copyAbortRef.current = controller;
    const seq = (requestSeqRef.current += 1);

    setUseTextFallback(false);
    setIsCopying(true);
    setCopyError(null);
    setUploadError(null);

    try {
      const { data } = await api.POST("/spaces/{spaceId}/covers/copy", {
        params: { path: { spaceId } },
        body: {
          provider: providerCover.provider,
          cover_ref: providerCover.cover_ref,
        },
        signal: controller.signal,
      });
      if (controller.signal.aborted || seq !== requestSeqRef.current) return;
      if (!data) {
        throw new Error("Missing cover response from server.");
      }
      revokeLocalPreview();
      setLastFile(null);
      onChange(data);
    } catch (error) {
      if (controller.signal.aborted || isAbortError(error)) return;
      if (seq !== requestSeqRef.current) return;
      const missing = error instanceof ApiError && error.status === 404;
      const retryable = !(error instanceof ApiError) || error.status === 429 || error.status >= 500;
      const baseMessage = formatError(
        error,
        "Could not save the provider cover. You can keep the text cover or upload an image.",
      );
      setCopyError({
        message: missing
          ? `${providerName} has no image for this cover. You can upload one or keep the text cover.`
          : retryable && !/upload|text cover/i.test(baseMessage)
            ? `${baseMessage} You can retry, upload one, or keep the text cover.`
            : baseMessage,
        retryable,
      });
    } finally {
      if (copyAbortRef.current === controller) {
        copyAbortRef.current = null;
        setIsCopying(false);
      }
    }
  }, [disabled, onChange, providerCover, providerName, revokeLocalPreview, spaceId]);

  // Automatically stage the search-result cover so real cover art is primary, not text fallback.
  useEffect(() => {
    if (!providerKey) {
      autoCopiedKeyRef.current = null;
      return;
    }
    if (disabled || value || useTextFallback) return;
    if (autoCopiedKeyRef.current === providerKey) return;
    const start = window.setTimeout(() => {
      autoCopiedKeyRef.current = providerKey;
      void handleCopyProviderCover();
    }, 0);
    return () => window.clearTimeout(start);
  }, [disabled, handleCopyProviderCover, providerKey, useTextFallback, value]);

  const uploadFile = useCallback(
    async (file: File) => {
      if (disabled) return;

      copyAbortRef.current?.abort();
      copyAbortRef.current = null;
      setIsCopying(false);

      uploadAbortRef.current?.abort();
      const controller = new AbortController();
      uploadAbortRef.current = controller;
      const seq = (requestSeqRef.current += 1);

      setUseTextFallback(false);
      setLastFile(file);
      setIsUploading(true);
      setUploadError(null);
      setCopyError(null);

      try {
        const resized = await resizeCover(file);
        if (controller.signal.aborted || seq !== requestSeqRef.current) return;

        if (typeof URL.createObjectURL === "function") {
          revokeLocalPreview();
          const url = URL.createObjectURL(resized.blob);
          previewUrlRef.current = url;
          setLocalPreviewUrl(url);
        }

        const { data } = await api.POST("/spaces/{spaceId}/covers/upload", {
          params: { path: { spaceId } },
          body: resized.blob as unknown as string,
          bodySerializer: () => resized.blob,
          headers: { "Content-Type": resized.mime },
          signal: controller.signal,
        });
        if (controller.signal.aborted || seq !== requestSeqRef.current) return;
        if (!data) {
          throw new Error("Missing cover response from server.");
        }
        revokeLocalPreview();
        onChange(data);
      } catch (error) {
        if (controller.signal.aborted || isAbortError(error)) return;
        if (seq !== requestSeqRef.current) return;
        revokeLocalPreview();
        setUploadError(
          formatError(
            error,
            "Could not upload this cover image. Try again or use a text cover instead.",
          ),
        );
      } finally {
        if (uploadAbortRef.current === controller) {
          uploadAbortRef.current = null;
          setIsUploading(false);
        }
      }
    },
    [disabled, onChange, revokeLocalPreview, spaceId],
  );

  const handleFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    // Reset input value so selecting the same file again retriggers onChange.
    event.target.value = "";
    if (!file) return;
    void uploadFile(file);
  };

  const handleUseManualText = () => {
    copyAbortRef.current?.abort();
    copyAbortRef.current = null;
    uploadAbortRef.current?.abort();
    uploadAbortRef.current = null;
    requestSeqRef.current += 1;
    revokeLocalPreview();
    setLastFile(null);
    setCopyError(null);
    setUploadError(null);
    setIsCopying(false);
    setIsUploading(false);
    setUseTextFallback(true);
    onChange(null);
  };

  const hasImageCover = Boolean(
    localPreviewUrl || value || (!useTextFallback && !copyError && providerPreviewUrl && isCopying),
  );

  const previewCover: Cover | null = localPreviewUrl
    ? { id: "local-preview", public_url: localPreviewUrl }
    : value
      ? value
      : !useTextFallback && !copyError && providerPreviewUrl
        ? { id: "provider-preview", public_url: providerPreviewUrl }
        : null;

  const displayTitle = title.trim() || "Untitled book";

  return (
    <div
      className={cx(
        "rounded-xl border border-line bg-surface p-4 shadow-[var(--shelf-shadow-sm)]",
        className,
      )}
    >
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center">
        <div className="relative shrink-0 self-start">
          <BookCover
            id={bookId}
            title={displayTitle}
            cover={previewCover}
            size="md"
            className="h-32 w-[5.5rem] rounded-[4px] shadow-[var(--shelf-shadow-popover)]"
          />
          {isUploading || isCopying ? (
            <div
              role="status"
              aria-live="polite"
              className="absolute inset-0 flex items-center justify-center rounded-[4px] bg-canvas/70 backdrop-blur-[1px]"
            >
              <Loader2
                className="h-5 w-5 text-accent motion-safe:animate-spin"
                aria-hidden="true"
              />
              <span className="sr-only">
                {isCopying ? "Saving cover image..." : "Uploading cover..."}
              </span>
            </div>
          ) : null}
        </div>

        <div className="min-w-0 flex-1 space-y-3">
          <div>
            <p className="text-sm font-semibold text-ink">Book cover</p>
            <p className="mt-0.5 text-xs text-muted">
              {isCopying
                ? `Saving ${providerName} cover automatically…`
                : isUploading
                  ? "Resizing and uploading your cover…"
                  : hasImageCover
                    ? "Cover image ready. You can upload a different image or fall back to a text cover."
                    : "Using text cover fallback. Upload an image to replace it."}
            </p>
          </div>

          <input
            ref={fileInputRef}
            id={inputId}
            type="file"
            accept="image/jpeg,image/png,image/webp"
            tabIndex={-1}
            aria-hidden="true"
            disabled={disabled || isUploading}
            onChange={handleFileChange}
            className="sr-only"
          />

          <div className="flex flex-wrap gap-2">
            <Button
              variant="secondary"
              size="sm"
              disabled={disabled || isUploading}
              onClick={() => fileInputRef.current?.click()}
            >
              {isUploading ? (
                <>
                  <Loader2 className="h-4 w-4 motion-safe:animate-spin" aria-hidden="true" />
                  Uploading...
                </>
              ) : (
                <>
                  <ImagePlus className="h-4 w-4" aria-hidden="true" />
                  Upload cover
                </>
              )}
            </Button>

            {hasImageCover ? (
              <Button
                variant="secondary"
                size="sm"
                disabled={disabled}
                onClick={handleUseManualText}
              >
                <Type className="h-4 w-4" aria-hidden="true" />
                Use text cover
              </Button>
            ) : null}

            {providerCover?.cover_ref && (copyError ? copyError.retryable : useTextFallback) ? (
              <Button
                variant="ghost"
                size="sm"
                disabled={disabled || isCopying || isUploading}
                onClick={() => void handleCopyProviderCover()}
                className="text-accent"
              >
                {copyError ? (
                  <>
                    <RefreshCw className="h-4 w-4" aria-hidden="true" />
                    Retry {providerName} cover
                  </>
                ) : (
                  <>
                    <Sparkles className="h-4 w-4" aria-hidden="true" />
                    Use {providerName} cover
                  </>
                )}
              </Button>
            ) : null}

            {onSkip ? (
              <Button variant="ghost" size="sm" disabled={disabled} onClick={onSkip}>
                Continue without cover
              </Button>
            ) : null}
          </div>

          {copyError && (
            <p role="status" className="text-xs leading-relaxed text-muted">
              {copyError.message}
            </p>
          )}

          {uploadError ? (
            <ErrorBanner
              title="Upload failed"
              message={uploadError}
              onRetry={lastFile ? () => void uploadFile(lastFile) : undefined}
              onDismiss={() => setUploadError(null)}
            />
          ) : null}
        </div>
      </div>
    </div>
  );
}
