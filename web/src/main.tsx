import React from "react";
import { createRoot } from "react-dom/client";
import { RouterProvider } from "react-router-dom";
import { AiCostDialog } from "./app/AiCostDialog.tsx";
import { createAppRouter } from "./App.tsx";
import { EscapeLayerProvider } from "./components/ui/escape-layer-stack.tsx";
import { installFocusRecovery } from "./components/ui/focus-recovery.ts";
import { installScrollActivity } from "./design-system/scroll-activity.ts";
import "./features/home-layouts/home-layouts.css";
import "./styles/global.css";
// Subsetted self-hosted web fonts generated manually by scripts/subset-fonts.py.
// Keep `fonts.css` after `global.css` and before component stylesheets.
import "./styles/fonts.css";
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
const router = createAppRouter();
createRoot(root).render(
    <React.StrictMode>
        <EscapeLayerProvider>
            <RouterProvider router={router} />
            <AiCostDialog />
        </EscapeLayerProvider>
    </React.StrictMode>,
);
