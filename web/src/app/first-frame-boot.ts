// Inlined before <title> and stylesheets by web/vite-first-frame.ts, so it
// runs unblocked before first paint and before WebView chrome reads metadata.
import {
    applyStoredFirstFrame,
    type CoreFontPreloads,
} from "./appearance-first-frame.ts";

declare const __CORE_FONT_PRELOADS__: CoreFontPreloads | undefined;

applyStoredFirstFrame(
    document,
    typeof __CORE_FONT_PRELOADS__ === "undefined"
        ? undefined
        : __CORE_FONT_PRELOADS__,
);
