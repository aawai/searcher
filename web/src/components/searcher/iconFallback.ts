import type { CSSProperties } from "react";

export type IconFallbackStyle = CSSProperties & {
    "--icon-fallback-bg": string;
    "--icon-fallback-fg": string;
    "--icon-fallback-border": string;
};

/**
 * Curated Morandi paper-tint hues avoiding muddy yellow-greens while offering
 * distinct visual anchors across both light and dark themes.
 */
export const ICON_FALLBACK_HUES: readonly number[] = [
    15,
    32,
    48,
    152,
    178,
    202,
    224,
    248,
    272,
    305,
    336,
    352,
];

/**
 * Domain-stable Morandi paper fallback palette delivered purely through CSS
 * custom properties so high-contrast and forced-color stylesheets override
 * `.webapp-glyph[data-fallback="true"]` cleanly without `!important`.
 */
export function iconFallback(url: string): IconFallbackStyle {
    let domain: string;
    try {
        domain = new URL(url).hostname.toLowerCase();
    } catch {
        domain = url.toLowerCase();
    }
    let hash = 2166136261;
    for (const char of domain) {
        hash = Math.imul(hash ^ char.charCodeAt(0), 16777619);
    }
    const hue = ICON_FALLBACK_HUES[(hash >>> 0) % ICON_FALLBACK_HUES.length];
    return {
        "--icon-fallback-bg":
            `light-dark(oklch(0.945 0.030 ${hue}), oklch(0.245 0.032 ${hue}))`,
        "--icon-fallback-fg":
            `light-dark(oklch(0.36 0.085 ${hue}), oklch(0.86 0.060 ${hue}))`,
        "--icon-fallback-border":
            `light-dark(oklch(0.86 0.038 ${hue} / 0.72), oklch(0.40 0.042 ${hue} / 0.56))`,
    };
}
