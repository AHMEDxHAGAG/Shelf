import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { AuthProvider } from "./auth";
import { clearInviteToken } from "./features/invites/inviteStorage";
import "./styles.css";

const root = document.getElementById("root");
if (!root) throw new Error("Shelf root element is missing");

createRoot(root).render(
  <StrictMode>
    <AuthProvider onSignOut={clearInviteToken}>
      <App />
    </AuthProvider>
  </StrictMode>,
);
