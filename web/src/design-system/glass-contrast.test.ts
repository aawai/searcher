import { assert } from "@std/assert";
import {
    cascadeTheme,
    compositeRgb,
    contrast,
    declarations,
    declarationsFrom,
    hex,
    parsePercentage,
    resolveToken,
    type Rgb,
    type Scheme,
    type ThemeMode,
} from "./test-helpers.ts";

const semanticCss = await Deno.readTextFile(
    new URL("../components/searcher/semantic.css", import.meta.url),
);

const SCHEMES: readonly Scheme[] = ["light", "dark"];
const THEME_MODES: readonly ThemeMode[] = [
    { label: "light", scheme: "light", highContrast: false },
    { label: "dark", scheme: "dark", highContrast: false },
    { label: "light-hc", scheme: "light", highContrast: true },
    { label: "dark-hc", scheme: "dark", highContrast: true },
];
const WCAG_AA_TEXT = 4.5;
const OPAQUE_SURFACES = [
    "--background",
    "--surface",
    "--surface-soft",
] as const;
const STATUS_BANNER_TONES = ["info", "error", "warning", "success"] as const;
const GLASS_TIERS = ["off", "soft", "regular", "clear"] as const;

function resolveColorValue(tokens: Map<string, string>, expr: string): Rgb {
    const trimmed = expr.trim();
    const varRef = trimmed.match(/^var\((--[\w-]+)\)$/);
    if (varRef) {
        return resolveColorValue(tokens, resolveToken(tokens, varRef[1]));
    }
    const mixMatch = trimmed.match(
        /^color-mix\(in srgb,\s*(.+?)\s+(\d+(?:\.\d+)?)%,\s*(.+?)\)$/,
    );
    if (mixMatch) {
        return compositeRgb(
            resolveColorValue(tokens, mixMatch[1]),
            Number(mixMatch[2]) / 100,
            resolveColorValue(tokens, mixMatch[3]),
        );
    }
    return hex(trimmed);
}

function parseBlurPx(value: string): number {
    if (value === "none") return 0;
    const match = value.match(/blur\((\d+(?:\.\d+)?)px\)/);
    if (!match) throw new Error(`expected blur(Npx), got ${value}`);
    return Number(match[1]);
}

function assertContrastAA(fg: Rgb, bg: Rgb, label: string): void {
    const ratio = contrast(fg, bg);
    assert(
        ratio >= WCAG_AA_TEXT,
        `${label} contrast ${ratio.toFixed(2)}:1 < ${WCAG_AA_TEXT}`,
    );
}

for (const scheme of SCHEMES) {
    Deno.test(`base ${scheme}: --foreground and --muted hold WCAG AA (4.5:1) on opaque surfaces`, () => {
        const tokens = cascadeTheme({
            label: scheme,
            scheme,
            highContrast: false,
        });
        const fg = hex(resolveToken(tokens, "--foreground"));
        const muted = hex(resolveToken(tokens, "--muted"));

        for (const surfaceToken of OPAQUE_SURFACES) {
            const bg = hex(resolveToken(tokens, surfaceToken));
            assertContrastAA(
                fg,
                bg,
                `${scheme} --foreground on ${surfaceToken}`,
            );
            assertContrastAA(muted, bg, `${scheme} --muted on ${surfaceToken}`);
        }
    });
}

Deno.test("glass tiers form a monotonic, clearly separated progression with translucent clear material and readable floating", () => {
    const lightSheenPeak = parsePercentage(
        resolveToken(declarations(":root"), "--glass-sheen-peak"),
    ) / 100;

    type TierMetrics = {
        regularLight: number;
        regularDark: number;
        thickLight: number;
        thickDark: number;
        windowShellLight: number;
        windowShellDark: number;
        blurLight: number;
        blurDark: number;
        topWhiteLightPct: number;
    };

    const tiers = Object.fromEntries(
        GLASS_TIERS.map((tier) => {
            const d = declarations(`[data-glass="${tier}"]`);
            const regularLight = parsePercentage(
                d.get("--glass-regular-light")!,
            );
            const regularDark = parsePercentage(d.get("--glass-regular-dark")!);
            const thickLight = parsePercentage(d.get("--glass-thick-light")!);
            const thickDark = parsePercentage(d.get("--glass-thick-dark")!);
            const windowShellLight = parsePercentage(
                d.get("--window-shell-glass-light")!,
            );
            const windowShellDark = parsePercentage(
                d.get("--window-shell-glass-dark")!,
            );
            const sheenScale = Number(d.get("--material-regular-sheen-scale")!);
            const blurLight = parseBlurPx(
                d.get("--glass-regular-filter-light")!,
            );
            const blurDark = parseBlurPx(d.get("--glass-regular-filter-dark")!);
            // Composite white opacity at top edge: 1 - (1 - sheen) * (1 - fill)
            const topWhiteLightPct = (1 -
                (1 - lightSheenPeak * sheenScale) * (1 - regularLight / 100)) *
                100;
            return [
                tier,
                {
                    regularLight,
                    regularDark,
                    thickLight,
                    thickDark,
                    windowShellLight,
                    windowShellDark,
                    blurLight,
                    blurDark,
                    topWhiteLightPct,
                },
            ];
        }),
    ) as Record<(typeof GLASS_TIERS)[number], TierMetrics>;

    for (let i = 0; i < GLASS_TIERS.length - 1; i++) {
        const hiName = GLASS_TIERS[i];
        const loName = GLASS_TIERS[i + 1];
        const hi = tiers[hiName];
        const lo = tiers[loName];
        assert(
            hi.regularLight > lo.regularLight,
            `expected ${hiName} light fill (${hi.regularLight}%) > ${loName} (${lo.regularLight}%)`,
        );
        assert(
            hi.regularDark > lo.regularDark,
            `expected ${hiName} dark fill (${hi.regularDark}%) > ${loName} (${lo.regularDark}%)`,
        );
        assert(
            hi.topWhiteLightPct - lo.topWhiteLightPct >= 10,
            `expected >=10pp light top-edge gap between ${hiName} (${
                hi.topWhiteLightPct.toFixed(1)
            }%) and ${loName} (${lo.topWhiteLightPct.toFixed(1)}%)`,
        );
        assert(
            hi.windowShellLight > lo.windowShellLight,
            `expected ${hiName} window shell light fill (${hi.windowShellLight}%) > ${loName} (${lo.windowShellLight}%)`,
        );
        assert(
            hi.windowShellDark > lo.windowShellDark,
            `expected ${hiName} window shell dark fill (${hi.windowShellDark}%) > ${loName} (${lo.windowShellDark}%)`,
        );
    }

    assert(
        tiers.off.windowShellLight === 100 &&
            tiers.off.windowShellDark === 100,
        "window shell glass off tier must be 100% opaque",
    );
    assert(
        tiers.clear.windowShellLight >= 60 && tiers.clear.windowShellDark >= 60,
        "window shell glass clear tier must stay >=60% opaque",
    );

    assert(tiers.clear.regularLight <= 20);
    assert(tiers.clear.regularDark <= 25);
    assert(tiers.clear.topWhiteLightPct <= 30);

    assert(tiers.off.blurLight === 0 && tiers.off.blurDark === 0);
    assert(
        tiers.soft.blurLight > tiers.regular.blurLight &&
            tiers.regular.blurLight > tiers.clear.blurLight,
    );
    assert(
        tiers.soft.blurDark > tiers.regular.blurDark &&
            tiers.regular.blurDark > tiers.clear.blurDark,
    );
    assert(tiers.clear.blurLight <= 8 && tiers.clear.blurDark <= 8);

    for (const tier of GLASS_TIERS) {
        assert(
            tiers[tier].thickLight >= 85 && tiers[tier].thickDark >= 85,
            `floating tier ${tier} must stay >=85% opaque`,
        );
    }
});

for (const scheme of SCHEMES) {
    Deno.test(`vibrancy sidebar ${scheme}: --material-vibrancy holds WCAG AA (4.5:1) across all glass tiers`, () => {
        const tokens = cascadeTheme({
            label: scheme,
            scheme,
            highContrast: false,
        });
        const fg = resolveColorValue(tokens, "var(--foreground)");
        const grouped = resolveColorValue(
            tokens,
            "var(--surface-grouped-canvas)",
        );
        const worstBackdrop: Rgb = scheme === "light"
            ? [0, 0, 0]
            : [255, 255, 255];

        for (const tier of GLASS_TIERS) {
            const fillPct = parsePercentage(
                declarations(`[data-glass="${tier}"]`).get(
                    scheme === "light"
                        ? "--glass-thick-light"
                        : "--glass-thick-dark",
                )!,
            );
            const composited = compositeRgb(
                grouped,
                fillPct / 100,
                worstBackdrop,
            );
            assertContrastAA(
                fg,
                composited,
                `${scheme} --foreground on --material-vibrancy (glass=${tier}, ${fillPct}% over worst backdrop)`,
            );
        }
    });
}

for (const mode of THEME_MODES) {
    Deno.test(`StatusBanner ${mode.label}: all tones hold WCAG AA (4.5:1) on inline, opaque, and floating surfaces`, () => {
        const tokens = cascadeTheme(mode);
        const baseBgExpr = declarationsFrom(semanticCss, ".status-banner").get(
            "background",
        );
        assert(baseBgExpr, "missing .status-banner background declaration");

        const surfaceL3 = resolveColorValue(tokens, "var(--surface-l3)");
        const worstBackdrop: Rgb = mode.scheme === "light"
            ? [0, 0, 0]
            : [255, 255, 255];

        for (const tone of STATUS_BANNER_TONES) {
            const toneDecl = tone === "info"
                ? new Map<string, string>()
                : declarationsFrom(
                    semanticCss,
                    `.status-banner[data-tone="${tone}"]`,
                );
            const fg = resolveColorValue(
                tokens,
                toneDecl.get("color") ?? "var(--foreground)",
            );
            const inlineBg = resolveColorValue(
                tokens,
                toneDecl.get("background") ?? baseBgExpr,
            );
            assertContrastAA(
                fg,
                inlineBg,
                `${mode.label} inline StatusBanner[data-tone="${tone}"]`,
            );

            for (const surfaceToken of OPAQUE_SURFACES) {
                assertContrastAA(
                    fg,
                    resolveColorValue(tokens, `var(${surfaceToken})`),
                    `${mode.label} StatusBanner[data-tone="${tone}"] on ${surfaceToken}`,
                );
            }

            // Floating StatusBanner uses --material-thick (surface-l3 at thick fill over backdrop).
            // High-contrast mode forces 100% opaque fill across all glass tiers.
            for (const tier of GLASS_TIERS) {
                const fillPct = mode.highContrast ? 100 : parsePercentage(
                    declarations(`[data-glass="${tier}"]`).get(
                        mode.scheme === "light"
                            ? "--glass-thick-light"
                            : "--glass-thick-dark",
                    )!,
                );
                assertContrastAA(
                    fg,
                    compositeRgb(surfaceL3, fillPct / 100, worstBackdrop),
                    `${mode.label} floating StatusBanner[data-tone="${tone}"] (glass=${tier}, ${fillPct}% over worst backdrop)`,
                );
            }
        }
    });
}
