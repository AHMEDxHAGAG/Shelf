import "./features/library/excalidrawAssets";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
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
          <App />
        </AuthProvider>
      </ToastProvider>
    </ErrorBoundary>
  </StrictMode>,
);
