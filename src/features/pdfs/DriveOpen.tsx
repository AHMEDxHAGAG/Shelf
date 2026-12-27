/// <reference types="google.accounts" />
/// <reference types="gapi" />
/// <reference types="google.picker" />
import { useEffect, useRef, useState } from "react";
import { api, onSessionInvalidated } from "@/api/client";
import { driveClient, driveEnabled, driveScope, pickerKey } from "./drive";
import { MAX_PDF_BYTES, type EditionPDF } from "./api";

const scripts = new Map<string, Promise<void>>();
function load(src: string) {
  const existing = scripts.get(src);
  if (existing) return existing;
  const pending = new Promise<void>((resolve, reject) => {
    const script = document.createElement("script");
    script.src = src;
    script.onload = () => resolve();
    script.onerror = () => {
      scripts.delete(src);
      script.remove();
      reject(new Error("Could not load Google Drive. Check your connection and reopen the book."));
    };
    document.head.appendChild(script);
  });
  scripts.set(src, pending);
  return pending;
}

let cached: { token: string; expires: number; subject: string } | undefined;
onSessionInvalidated(() => {
  cached = undefined;
});

function authorize(subject: string, signal: AbortSignal) {
  if (cached && cached.subject === subject && cached.expires > Date.now())
    return Promise.resolve(cached.token);
  return new Promise<string>((resolve, reject) => {
    const cancel = () => reject(new Error("Choose a Google account to open this book."));
    google.accounts.oauth2
      .initTokenClient({
        client_id: driveClient!,
        scope: driveScope,
        include_granted_scopes: false,
        error_callback: cancel,
        callback: (result) => {
          if (signal.aborted || !result.access_token) return cancel();
          if (subject)
            cached = {
              token: result.access_token,
              subject,
              expires: Date.now() + (Number(result.expires_in) - 90) * 1000,
            };
          resolve(result.access_token);
        },
      })
      .requestAccessToken();
  });
}

// Picker checks the embedding origin against the API key's website restrictions.
// Its frame is created asynchronously after setVisible. Permit only the origin
// during startup, then restore Shelf's policy even if Picker fails or is closed.
function allowPickerOrigin() {
  const meta = document.querySelector<HTMLMetaElement>('meta[name="referrer"]');
  if (!meta || meta.content !== "no-referrer") return () => {};
  const restore = () => {
    observer.disconnect();
    clearTimeout(timer);
    if (meta.content === "strict-origin") meta.content = "no-referrer";
  };
  const observer = new MutationObserver(() => {
    if (document.querySelector('iframe[src^="https://docs.google.com/picker"]')) restore();
  });
  const timer = setTimeout(restore, 5000);
  observer.observe(document.body, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["src"],
  });
  meta.content = "strict-origin";
  return restore;
}

async function selectBook(id: string, token: string, signal: AbortSignal) {
  await load("https://apis.google.com/js/api.js");
  await new Promise<void>((resolve, reject) =>
    gapi.load("picker", {
      callback: resolve,
      onerror: () => reject(new Error("Could not start the Drive file picker.")),
      timeout: 15000,
      ontimeout: () => reject(new Error("Drive timed out. Try again.")),
    }),
  );
  signal.throwIfAborted();
  await new Promise<void>((resolve, reject) => {
    const cancel = () => {
      restore();
      picker.dispose();
      reject(new Error("Select this book in Drive to continue."));
    };
    const picker = new google.picker.PickerBuilder()
      .setDeveloperKey(pickerKey!)
      .setAppId(driveClient!.split("-")[0]!)
      .setOAuthToken(token)
      .setOrigin(location.origin)
      .setTitle("Allow Shelf to open this book")
      .addView(new google.picker.DocsView().setFileIds(id))
      .setCallback((result) => {
        restore();
        if (String(result.action) === "loaded") return;
        signal.removeEventListener("abort", cancel);
        if (result.action !== google.picker.Action.PICKED || result.docs?.[0]?.id !== id) return cancel();
        picker.dispose();
        resolve();
      })
      .build();
    signal.addEventListener("abort", cancel, { once: true });
    const restore = allowPickerOrigin();
    try {
      picker.setVisible(true);
    } catch (error) {
      signal.removeEventListener("abort", cancel);
      restore();
      picker.dispose();
      reject(error);
    }
  });
}

export async function verifiedBytes(response: Response, pdf: Pick<EditionPDF, "byte_size" | "sha256">) {
  if (!response.ok || !response.body || pdf.byte_size > MAX_PDF_BYTES)
    throw new Error("Could not download this book from Drive.");
  const reader = response.body.getReader();
  const bytes = new Uint8Array(pdf.byte_size);
  let cursor = 0;
  const changed = new Error("This PDF changed in Drive. Ask the space creator to restore the original.");
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (cursor + value.length > bytes.length) throw changed;
      bytes.set(value, cursor);
      cursor += value.length;
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  if (cursor !== bytes.length) throw changed;
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  const hex = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
  if (hex !== pdf.sha256) throw changed;
  return bytes;
}

export function DriveOpen({
  spaceId,
  subject,
  pdf,
  ready,
}: {
  spaceId: string;
  subject: string;
  pdf: EditionPDF;
  ready: (bytes: Uint8Array) => void;
}) {
  const [busy, setBusy] = useState("Preparing Google Drive…");
  const [error, setError] = useState("");
  const controller = useRef<AbortController | null>(null);
  useEffect(() => {
    const current = new AbortController();
    controller.current = current;
    if (!driveEnabled) setError("Drive access is unavailable. Please contact the Shelf administrator.");
    else
      void load("https://accounts.google.com/gsi/client").then(
        () => setBusy(""),
        (e) => setError(e.message),
      );
    return () => current.abort();
  }, []);

  async function open() {
    const signal = controller.current!.signal;
    setBusy("Waiting for Google…");
    setError("");
    try {
      const token = await authorize(subject, signal);
      signal.throwIfAborted();
      setBusy("Opening PDF from Drive…");
      const { data } = await api.POST("/spaces/{spaceId}/drive/read", {
        params: { path: { spaceId } },
        body: { pdf_id: pdf.id, access_token: token },
        signal,
      });
      const id = data?.file_id;
      if (!id) throw new Error("Could not open this book.");
      const request = () =>
        fetch("https://www.googleapis.com/drive/v3/files/" + encodeURIComponent(id) + "?alt=media", {
          headers: { Authorization: "Bearer " + token },
          signal,
          cache: "no-store",
          credentials: "omit",
          referrerPolicy: "no-referrer",
        });
      let response = await request();
      if (response.status === 403 || response.status === 404) {
        await selectBook(id, token, signal);
        response = await request();
      }
      const bytes = await verifiedBytes(response, pdf);
      if (!signal.aborted) ready(bytes);
    } catch (cause) {
      if (signal.aborted) return;
      cached = undefined;
      setBusy("");
      setError(cause instanceof Error ? cause.message : "Unable to open Google Drive.");
    }
  }

  return (
    <div className="max-w-sm space-y-4 px-6 text-center leading-relaxed">
      <p>
        This PDF is stored on Google Drive. The owner and readers may see each other’s Google names and
        emails. Use the same account each time.
      </p>
      {error && <p role="alert">{error}</p>}
      {!busy ? (
        <button className="rounded-lg border border-current px-4 py-2 hover:bg-white/10" onClick={open}>
          Continue with Google Drive
        </button>
      ) : (
        !error && <p role="status">{busy}</p>
      )}
    </div>
  );
}
