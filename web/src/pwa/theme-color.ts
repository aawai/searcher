import type { ResolvedTheme } from "../design-system/theme.ts";

/**
 * Resolved page background colours matching `tokens.css` and `index.html`.
 * Kept as a lookup table so theme switching avoids forcing a synchronous
 * `getComputedStyle(root)` style recalculation on every toggle.
 */
export const THEME_BACKGROUND_COLORS = {
    light: "#F4F4F6",
    dark: "#0B0C10",
    "high-contrast-light": "#FFFFFF",
    "high-contrast-dark": "#000000",
} as const;

function resolveThemeColor(
    root: HTMLElement,
    resolved?: ResolvedTheme,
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
        return THEME_BACKGROUND_COLORS[scheme];
    }
    return getComputedStyle(root).getPropertyValue("--background").trim();
}

/**
 * The installed app's title bar follows the resolved theme's page background.
 * `index.html` and the manifest carry the same values for the first paint.
 */
export function syncThemeColor(
    root: HTMLElement,
    resolved?: ResolvedTheme,
): void {
    const color = resolveThemeColor(root, resolved);
    if (!color) return;
    const doc = root.ownerDocument ??
        (typeof document !== "undefined" ? document : undefined);
    if (!doc) return;
    for (
        const meta of doc.querySelectorAll<HTMLMetaElement>(
            'meta[name="theme-color"]',
        )
    ) {
        if (meta.content !== color) {
            meta.content = color;
        }
    }
}
