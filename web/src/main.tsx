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
// Self-hosted Inter Variable Latin (single woff2, weight 100-900, unicode-range & size-adjust scoped in Vite).
import "@fontsource-variable/inter/wght.css";
// Self-hosted Space Grotesk Variable Latin for vivid display headings only (no preload; zero download in standard mode).
import "@fontsource-variable/space-grotesk/wght.css";
// Self-hosted Newsreader Variable Latin for nocturne display headings only (no preload; zero download outside nocturne).
import "@fontsource-variable/newsreader/wght.css";
// Self-hosted Silkscreen 400/700 Latin for pure numeric/badge retro accents (no preload; zero download outside retro).
import "@fontsource/silkscreen/400.css";
import "@fontsource/silkscreen/700.css";
// Self-hosted Fusion Pixel 12px Proportional SC (single on-demand woff2; zero download outside retro).
import "@fontsource/fusion-pixel-12px-proportional-sc/400.css";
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
