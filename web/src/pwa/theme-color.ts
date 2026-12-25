import { normalizeVisualStyle, type VisualStyle } from "@shared/contracts.ts";
import type { ResolvedTheme } from "../design-system/theme.ts";

/**
 * Resolved page background colours matching `tokens.css`, `themes/*.css`,
 * and `index.html`. Kept as a lookup table so theme switching avoids forcing
 * a synchronous `getComputedStyle(root)` style recalculation on every toggle.
 */
export const VISUAL_STYLE_BACKGROUND_COLORS: Readonly<
    Record<VisualStyle, Readonly<{ light: string; dark: string }>>
> = {
    standard: { light: "#F4F4F6", dark: "#0B0C10" },
    vivid: { light: "#F5F5F3", dark: "#0E0F13" },
    nocturne: { light: "#F2EFE9", dark: "#11100F" },
    retro: { light: "#F1F2F4", dark: "#07080A" },
};

export const THEME_BACKGROUND_COLORS = {
    light: VISUAL_STYLE_BACKGROUND_COLORS.standard.light,
    dark: VISUAL_STYLE_BACKGROUND_COLORS.standard.dark,
    "high-contrast-light": "#FFFFFF",
    "high-contrast-dark": "#000000",
} as const;

const HEX_COLOR_RE = /^#[0-9a-f]{6}$/i;
const CHROME_EDGE_BG_PROP = "--chrome-edge-bg";

export interface SyncThemeColorOptions {
    /** Optional wallpaper top-edge `#rrggbb` colour for image-wallpaper views. */
    edgeColor?: string | null;
    /** Optional explicit visual style overriding `root.dataset.visualStyle`. */
    visualStyle?: VisualStyle;
}

function resolveThemeColor(
    root: HTMLElement,
    resolved?: ResolvedTheme,
    options?: SyncThemeColorOptions,
): string {
    const scheme = resolved?.scheme ??
        (root.dataset.theme === "light" || root.dataset.theme === "dark"
            ? root.dataset.theme
            : undefined);
    if (scheme) {
        const highContrast = resolved
            ? resolved.highContrast
            : root.dataset.contrast === "more";
        if (highContrast) {
            return scheme === "dark"
                ? THEME_BACKGROUND_COLORS["high-contrast-dark"]
                : THEME_BACKGROUND_COLORS["high-contrast-light"];
        }
        const style = options?.visualStyle ??
            normalizeVisualStyle(root.dataset.visualStyle);
        return VISUAL_STYLE_BACKGROUND_COLORS[style][scheme];
    }
    return getComputedStyle(root).getPropertyValue("--background").trim();
}

/**
 * Keeps the browser chrome colour aligned with the active theme (or wallpaper
 * top edge on image-wallpaper views) and mirrors the edge colour into
 * `--chrome-edge-bg` for CSS-sampling browsers and overscroll backdrops.
 *
 * `index.html` ships a media-scoped pair for the first paint; once JS runs we
 * collapse to a single media-less `<meta name="theme-color">` and replace the
 * node on colour changes so mobile browsers reliably repaint their toolbar.
 */
export function syncThemeColor(
    root: HTMLElement,
    resolved?: ResolvedTheme,
    options?: SyncThemeColorOptions,
): void {
    const highContrast = resolved
        ? resolved.highContrast
        : root.dataset.contrast === "more";
    const effectiveEdgeColor = !highContrast &&
            typeof options?.edgeColor === "string" &&
            HEX_COLOR_RE.test(options.edgeColor)
        ? options.edgeColor
        : null;
    const color = effectiveEdgeColor ??
        resolveThemeColor(root, resolved, options);
    if (!color) return;

    if (effectiveEdgeColor) {
        root.style.setProperty(CHROME_EDGE_BG_PROP, effectiveEdgeColor);
    } else {
        root.style.removeProperty(CHROME_EDGE_BG_PROP);
    }

    const doc = root.ownerDocument ??
        (typeof document !== "undefined" ? document : undefined);
    if (!doc) return;
    const metas = [
        ...doc.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]'),
    ];
    if (
        metas.length === 1 &&
        !metas[0].hasAttribute("media") &&
        metas[0].content === color
    ) {
        return;
    }
    const next = doc.createElement("meta");
    next.name = "theme-color";
    next.content = color;
    const first = metas[0];
    if (first?.parentNode) {
        first.parentNode.insertBefore(next, first);
    } else if (doc.head) {
        doc.head.appendChild(next);
    }
    for (const meta of metas) {
        meta.remove();
    }
}
