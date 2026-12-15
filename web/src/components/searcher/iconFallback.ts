export interface IconFallbackStyle {
    background: string;
    color: string;
    boxShadow: string;
    fontWeight: number;
}

/** Website identity surface, independent of path or display name.
 * Low-chroma cool-gray paper tint with hairline inner rim and 600 monogram;
 * light and dark pairs keep every hue above WCAG AA. */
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
    const hue = (hash >>> 0) % 360;
    return {
        background: `light-dark(hsl(${hue} 10% 93%), hsl(${hue} 10% 21%))`,
        color: "var(--foreground)",
        boxShadow:
            "inset 0 0 0 1px var(--border), var(--shadow-elevation-glyph)",
        fontWeight: 600,
    };
}
