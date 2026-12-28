import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { ErrorBoundary, ToastProvider } from "@/ui";
import { PublicLibraryApp } from "@/features/publicLibrary/PublicLibraryApp";
import "./styles.css";

const root = document.getElementById("root");
if (!root) throw new Error("Public library root element is missing");

createRoot(root).render(
  <StrictMode>
    <ErrorBoundary>
      <ToastProvider>
        <PublicLibraryApp />
      </ToastProvider>
    </ErrorBoundary>
  </StrictMode>,
);
