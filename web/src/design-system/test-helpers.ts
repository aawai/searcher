export type Rgb = readonly [number, number, number];
export type Scheme = "light" | "dark";
export interface ThemeMode {
    label: string;
    scheme: Scheme;
    highContrast: boolean;
}

export const tokensCss = await Deno.readTextFile(
    new URL("./tokens.css", import.meta.url),
);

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
        layers.flatMap((layer) => [...layer]).map(([name, value]) => {
            const pair = value.match(/^light-dark\(([^,]+), ([^)]+)\)$/);
            return [
                name,
                pair ? pair[mode.scheme === "light" ? 1 : 2] : value,
            ];
        }),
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
