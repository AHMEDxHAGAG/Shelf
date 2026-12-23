import { useCallback, useEffect, useId, useRef, useState, type ChangeEvent } from "react";
import { ImagePlus, Loader2, RefreshCw, Sparkles, Trash2 } from "lucide-react";
import { ApiError, api } from "@/api/client";
import type { components } from "@/api/generated/schema";
import { CoverImageError, resizeCover } from "@/lib/images";
import { BookCover, Button, ErrorBanner, cx } from "@/ui";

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

  const [isCopying, setIsCopying] = useState(false);
  const [copyError, setCopyError] = useState<string | null>(null);
  const [isUploading, setIsUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [localPreviewUrl, setLocalPreviewUrl] = useState<string | null>(null);
  const [lastFile, setLastFile] = useState<File | null>(null);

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
    if (!providerCover?.cover_ref || disabled || uploadAbortRef.current) return;

    copyAbortRef.current?.abort();
    const controller = new AbortController();
    copyAbortRef.current = controller;
    const seq = (requestSeqRef.current += 1);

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
      setCopyError(
        formatError(
          error,
          "Could not fetch the provider cover. Try again, upload an image, or continue without a cover.",
        ),
      );
    } finally {
      if (copyAbortRef.current === controller) {
        copyAbortRef.current = null;
        setIsCopying(false);
      }
    }
  }, [disabled, onChange, providerCover, revokeLocalPreview, spaceId]);

  const uploadFile = useCallback(
    async (file: File) => {
      if (disabled || copyAbortRef.current) return;

      uploadAbortRef.current?.abort();
      const controller = new AbortController();
      uploadAbortRef.current = controller;
      const seq = (requestSeqRef.current += 1);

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
            "Could not upload this cover image. Try again or continue without a cover.",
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

  const handleRemoveCover = () => {
    copyAbortRef.current?.abort();
    uploadAbortRef.current?.abort();
    requestSeqRef.current += 1;
    revokeLocalPreview();
    setLastFile(null);
    setCopyError(null);
    setUploadError(null);
    setIsCopying(false);
    setIsUploading(false);
    onChange(null);
  };

  const previewCover: Cover | null = localPreviewUrl
    ? { id: "local-preview", public_url: localPreviewUrl }
    : value;
  const providerName = providerCover?.provider === "google" ? "Google Books" : "Open Library";

  return (
    <div
      className={cx(
        "rounded-xl border border-line bg-surface/70 p-4",
        className,
      )}
    >
      <div className="flex flex-col gap-4 sm:flex-row sm:items-start">
        <div className="relative shrink-0 self-start">
          <BookCover
            id={bookId}
            title={title.trim() || "Untitled book"}
            cover={previewCover}
            size="md"
          />
          {isUploading || isCopying ? (
            <div
              role="status"
              aria-live="polite"
              className="absolute inset-0 flex items-center justify-center rounded-[4px] bg-canvas/75"
            >
              <Loader2
                className="h-5 w-5 text-accent motion-safe:animate-spin"
                aria-hidden="true"
              />
              <span className="sr-only">
                {isCopying ? "Fetching provider cover..." : "Uploading cover..."}
              </span>
            </div>
          ) : null}
        </div>

        <div className="min-w-0 flex-1 space-y-3">
          <div>
            <p className="text-sm font-medium text-ink">Book cover</p>
            <p className="mt-0.5 text-xs text-muted">
              Optional — images are resized in your browser to WebP or JPEG under 480 KB.
            </p>
          </div>

          <div className="flex flex-wrap gap-2">
            {providerCover?.cover_ref ? (
              <Button
                variant="secondary"
                disabled={disabled || isCopying || isUploading}
                onClick={() => void handleCopyProviderCover()}
              >
                {isCopying ? (
                  <>
                    <Loader2 className="h-4 w-4 motion-safe:animate-spin" aria-hidden="true" />
                    Fetching cover...
                  </>
                ) : copyError ? (
                  <>
                    <RefreshCw className="h-4 w-4" aria-hidden="true" />
                    Retry provider cover
                  </>
                ) : (
                  <>
                    <Sparkles className="h-4 w-4" aria-hidden="true" />
                    Use {providerName} cover
                  </>
                )}
              </Button>
            ) : null}

            <input
              ref={fileInputRef}
              id={inputId}
              type="file"
              accept="image/jpeg,image/png,image/webp"
              disabled={disabled || isCopying || isUploading}
              onChange={handleFileChange}
              className="sr-only"
            />
            <Button
              variant="secondary"
              disabled={disabled || isCopying || isUploading}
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

            {value || localPreviewUrl ? (
              <Button variant="ghost" disabled={disabled} onClick={handleRemoveCover}>
                <Trash2 className="h-4 w-4" aria-hidden="true" />
                Remove cover
              </Button>
            ) : null}

            {onSkip ? (
              <Button variant="ghost" disabled={disabled} onClick={onSkip}>
                Continue without cover
              </Button>
            ) : null}
          </div>

          {copyError ? (
            <ErrorBanner
              title="Provider cover unavailable"
              message={copyError}
              onRetry={() => void handleCopyProviderCover()}
              onDismiss={() => setCopyError(null)}
            />
          ) : null}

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
