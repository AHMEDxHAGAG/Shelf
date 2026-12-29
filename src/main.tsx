import "./features/library/excalidrawAssets";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { OfflineGate } from "./features/pdfs/OfflineShelf";

if (import.meta.env.PROD && "serviceWorker" in navigator) {
  void navigator.serviceWorker.register("/sw.js").catch(() => { /* Online-only browser. */ });
}
import { AuthProvider } from "./auth";
import { ErrorBoundary, ToastProvider } from "./ui";
import "./styles.css";

const root = document.getElementById("root");
if (!root) throw new Error("Shelf root element is missing");

createRoot(root).render(
  <StrictMode>
    <ErrorBoundary>
      <ToastProvider>
        <AuthProvider>
          <OfflineGate><App /></OfflineGate>
        </AuthProvider>
      </ToastProvider>
    </ErrorBoundary>
  </StrictMode>,
);
