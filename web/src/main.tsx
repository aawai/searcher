import React from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import { EscapeLayerProvider } from "./components/ui/escape-layer-stack.tsx";
import { installFocusRecovery } from "./components/ui/focus-recovery.ts";
import { installScrollActivity } from "./design-system/scroll-activity.ts";
import "./features/home-layouts/home-layouts.css";
import "./styles/global.css";
// Self-hosted Noto Serif SC 600 for `--font-serif`: @font-face declarations only,
// each unicode-range slice downloads when a registered serif role first uses it.
import "@fontsource/noto-serif-sc/600.css";
// Self-hosted Inter Latin 400/500/600 (woff2 only, unicode-range scoped in Vite).
import "@fontsource/inter/latin-400.css";
import "@fontsource/inter/latin-500.css";
import "@fontsource/inter/latin-600.css";
import "./components/ui/primitives.css";
import "./components/wallpaper/wallpaper.css";
import "./components/searcher/search.css";
import "./components/searcher/apps.css";
import "./components/searcher/conflict-dialog.css";
import "./components/searcher/launcher.css";
import "./components/searcher/pane-resize-handle.css";
import "./components/searcher/semantic.css";
import "./components/illustrations/illustrations.css";
installScrollActivity();
installFocusRecovery();
const root = document.getElementById("root");
if (!root) throw new Error("Missing app root");
createRoot(root).render(
    <React.StrictMode>
        <EscapeLayerProvider>
            <App />
        </EscapeLayerProvider>
    </React.StrictMode>,
);
