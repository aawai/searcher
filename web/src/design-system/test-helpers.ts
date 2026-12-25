import { readdir, readFile } from "node:fs/promises";

export type Rgb = readonly [number, number, number];
export type Scheme = "light" | "dark";
export type VisualStyleName = "standard" | "vivid" | "nocturne" | "retro";
export interface ThemeMode {
    label: string;
    scheme: Scheme;
    highContrast: boolean;
}

async function loadDesignSystemCss(): Promise<string> {
    const base = await readFile(
        new URL("./tokens.css", import.meta.url),
        "utf8",
    );
    const themeNames: string[] = [];
    try {
        const entries = await readdir(new URL("./themes/", import.meta.url), {
            withFileTypes: true,
        });
        for (const entry of entries) {
            if (entry.isFile() && entry.name.endsWith(".css")) {
                themeNames.push(entry.name);
            }
        }
    } catch {
        // No themes directory present.
    }
    themeNames.sort();
    const parts = [base];
    for (const name of themeNames) {
        parts.push(
            await readFile(
                new URL(`./themes/${name}`, import.meta.url),
                "utf8",
            ),
        );
    }
    return parts.join("\n");
}

export const tokensCss = await loadDesignSystemCss();

export function resolveLightDark(value: string, scheme: Scheme): string {
    if (!value.startsWith("light-dark(") || !value.endsWith(")")) return value;
    const inner = value.slice("light-dark(".length, -1);
    let depth = 0;
    for (let i = 0; i < inner.length; i++) {
        if (inner[i] === "(") depth++;
        else if (inner[i] === ")") depth--;
        else if (inner[i] === "," && depth === 0) {
            return (scheme === "light" ? inner.slice(0, i) : inner.slice(i + 1))
                .trim();
        }
    }
    return value;
}

export function declarationsFrom(
    source: string,
    selector: string,
): Map<string, string> {
    const stripped = source.replace(/\/\*[\s\S]*?\*\//g, "");
    const blocks = /(?:^|\n)([^\s@{}][^{}]*?)\s*\{([^}]*)\}/g;
    const normalizedTarget = selector.replace(/\s+/g, " ").trim();
    const result = new Map<string, string>();
    for (const block of stripped.matchAll(blocks)) {
        const normalizedHeader = block[1].replace(/\s+/g, " ").trim();
        const selectors = block[1].split(",").map((part) => part.trim());
        if (
            normalizedHeader !== normalizedTarget &&
            !selectors.includes(selector)
        ) {
            continue;
        }
        for (
            const declaration of block[2].matchAll(
                /(?:^|\n)\s*((?:--)?[\w-]+)\s*:\s*([^;]+);/g,
            )
        ) {
            result.set(declaration[1], declaration[2].trim());
        }
    }
    return result;
}

export function declarations(selector: string): Map<string, string> {
    return declarationsFrom(tokensCss, selector);
}

export function cascadeTheme(mode: ThemeMode): Map<string, string> {
    const layers = [
        declarations(":root"),
        declarations(`[data-theme="${mode.scheme}"]`),
    ];
    if (mode.highContrast) {
        layers.push(declarations('[data-contrast="more"]'));
        if (mode.scheme === "dark") {
            layers.push(
                declarations('[data-theme="dark"][data-contrast="more"]'),
            );
        }
    }
    return new Map(
        layers.flatMap((layer) => [...layer]).map(([name, value]) => [
            name,
            resolveLightDark(value, mode.scheme),
        ]),
    );
}

export function cascadeVisualTheme(
    visualStyle: VisualStyleName,
    scheme: Scheme,
    accent: string,
    highContrast = false,
): Map<string, string> {
    const layers = [
        declarations(":root"),
        declarations(`[data-theme="${scheme}"]`),
        declarations(`[data-accent="${accent}"]`),
    ];
    if (visualStyle !== "standard") {
        layers.push(
            declarations(`[data-visual-style="${visualStyle}"]`),
            declarations(
                `[data-visual-style="${visualStyle}"][data-accent="${accent}"]`,
            ),
        );
        if (scheme === "dark") {
            layers.push(
                declarations(
                    `[data-theme="dark"][data-visual-style="${visualStyle}"]`,
                ),
                declarations(
                    `[data-theme="dark"][data-visual-style="${visualStyle}"][data-accent="${accent}"]`,
                ),
            );
        }
    }
    if (highContrast) {
        layers.push(declarations('[data-contrast="more"]'));
        if (scheme === "dark") {
            layers.push(
                declarations('[data-theme="dark"][data-contrast="more"]'),
            );
        }
        if (visualStyle !== "standard") {
            layers.push(
                declarations(
                    `[data-visual-style="${visualStyle}"][data-contrast="more"]`,
                ),
            );
            if (scheme === "dark") {
                layers.push(
                    declarations(
                        `[data-theme="dark"][data-visual-style="${visualStyle}"][data-contrast="more"]`,
                    ),
                );
            }
        }
    }
    return new Map(
        layers.flatMap((layer) => [...layer]).map(([name, value]) => [
            name,
            resolveLightDark(value, scheme),
        ]),
    );
}

export function resolveToken(
    tokens: Map<string, string>,
    name: string,
): string {
    const value = tokens.get(name);
    if (value === undefined) throw new Error(`missing token ${name}`);
    const ref = value.match(/^var\((--[\w-]+)\)$/);
    return ref ? resolveToken(tokens, ref[1]) : value;
}

export function hex(value: string): Rgb {
    const match = value.match(/^#([0-9a-f]{6})$/i);
    if (!match) throw new Error(`expected #RRGGBB, got ${value}`);
    const n = parseInt(match[1], 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export function compositeRgb(fg: Rgb, alpha: number, bg: Rgb): Rgb {
    return [
        fg[0] * alpha + bg[0] * (1 - alpha),
        fg[1] * alpha + bg[1] * (1 - alpha),
        fg[2] * alpha + bg[2] * (1 - alpha),
    ];
}

export function linearizeChannel(v: number): number {
    const s = v / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

export function luminance([r, g, b]: Rgb): number {
    return 0.2126 * linearizeChannel(r) + 0.7152 * linearizeChannel(g) +
        0.0722 * linearizeChannel(b);
}

export function contrast(a: Rgb, b: Rgb): number {
    const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (hi + 0.05) / (lo + 0.05);
}

export function parsePercentage(value: string): number {
    const match = value.match(/^(-?\d+(?:\.\d+)?)%$/);
    if (!match) throw new Error(`expected percentage, got ${value}`);
    return Number(match[1]);
}
