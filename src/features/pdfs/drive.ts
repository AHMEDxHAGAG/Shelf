import { api } from "@/api/client";
import type { components } from "@/api/generated/schema";

export type DriveStorage = components["schemas"]["DriveStorage"];
export const driveClient = import.meta.env.VITE_DRIVE_CLIENT_ID as string | undefined;
export const driveEnabled = Boolean(driveClient);
export const driveScope = "https://www.googleapis.com/auth/drive.file";

function base64url(bytes: Uint8Array) {
  return btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
}

export async function authorizeDrive(signal: AbortSignal) {
  const popup = window.open("about:blank", "_blank", "popup,width=500,height=650");
  if (!popup) throw new Error("Allow pop-ups to connect Google Drive.");
  try {
    const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)));
    const state = crypto.randomUUID();
    const challenge = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
    const callback = location.origin + "/drive-return.html";
    const query = new URLSearchParams({
      client_id: driveClient!,
      response_type: "code",
      redirect_uri: callback,
      scope: driveScope,
      access_type: "offline",
      prompt: "consent",
      state,
      code_challenge_method: "S256",
      code_challenge: base64url(new Uint8Array(challenge)),
    });
    popup.location.replace("https://accounts.google.com/o/oauth2/v2/auth?" + query);
    const deadline = Date.now() + 180000;
    while (!popup.closed && Date.now() < deadline) {
      signal.throwIfAborted();
      await new Promise((resolve) => setTimeout(resolve, 250));
      let url: URL;
      try {
        url = new URL(popup.location.href);
      } catch {
        continue;
      } // Still on Google.
      if (url.origin + url.pathname !== callback) continue;
      const code = url.searchParams.get("code");
      if (!code || url.searchParams.get("state") !== state) break;
      popup.close();
      return { code, verifier };
    }
    throw new Error("Google Drive connection cancelled. You can try again.");
  } finally {
    popup.close();
  }
}

export async function connectDrive(spaceId: string, signal: AbortSignal) {
  const body = await authorizeDrive(signal);
  const { data } = await api.POST("/spaces/{spaceId}/drive/connect", {
    params: { path: { spaceId } }, body, signal,
  });
  if (!data) throw new Error("Could not connect Drive.");
  return data;
}

export async function migrateBook(spaceId: string, status: DriveStorage, signal: AbortSignal) {
  const { next: pdf, book_id: bookId } = status;
  if (!pdf || !bookId) throw new Error("Refresh the list of books.");
  const options = { params: { path: { spaceId } }, body: { pdf_id: pdf.id }, signal };
  const { data } = await api.POST("/spaces/{spaceId}/drive/copy", options);
  if (!data) throw new Error("Could not prepare a copy.");
  if (!data.upload) return data; // A previous transfer already finished.
  const { downloadPrivatePdfBytes } = await import("./exportPdf");
  const bytes = await downloadPrivatePdfBytes({ spaceId, bookId, editionId: pdf.edition_id, pdf, signal });
  const response = await fetch(data.upload.url, {
    method: "PUT",
    headers: { "Content-Type": /\.epub$/i.test(pdf.original_filename) ? "application/epub+zip" : "application/pdf" },
    body: bytes.buffer as ArrayBuffer,
    credentials: "omit",
    cache: "no-store",
    referrerPolicy: "no-referrer",
    signal,
  });
  if (!response.ok && response.status !== 409)
    throw new Error("Drive could not save this book. Check available space and retry.");
  const result = await api.POST("/spaces/{spaceId}/drive/verify", options);
  if (!result.data) throw new Error("Could not verify the copy.");
  return result.data;
}
