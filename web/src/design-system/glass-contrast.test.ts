import { readFile } from "node:fs/promises";
import { test } from "vitest";
import { assert } from "@std/assert";
import {
    cascadeTheme,
    cascadeVisualTheme,
    compositeRgb,
    contrast,
    declarations,
    declarationsFrom,
    hex,
    linearizeChannel,
    parsePercentage,
    resolveToken,
    type Rgb,
    type Scheme,
    type ThemeMode,
    type VisualStyleName,
} from "./test-helpers.ts";

const semanticCss = await readFile(
    new URL("../components/searcher/semantic.css", import.meta.url), "utf8");
const settingsCss = await readFile(
    new URL("../app/settings.css", import.meta.url), "utf8");
const primitivesCss = await readFile(
    new URL("../components/ui/primitives.css", import.meta.url), "utf8");
const windowFrameCss = await readFile(
    new URL("../features/windowing/window-frame.css", import.meta.url), "utf8");
const documentsWorkspaceCss = await readFile(
    new URL("../features/workspace/documents-workspace.css", import.meta.url),
    "utf8",
);
const askWorkspaceCss = await readFile(
    new URL("../features/ask/ask-workspace.css", import.meta.url),
    "utf8",
);
const launcherCss = await readFile(
    new URL("../components/searcher/launcher.css", import.meta.url),
    "utf8",
);
const retroCss = await readFile(
    new URL("./themes/retro.css", import.meta.url), "utf8");
const vividCss = await readFile(
    new URL("./themes/vivid.css", import.meta.url), "utf8");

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
const GLASS_TIERS = ["off", "clear"] as const;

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

function assertContrastAA(
    fg: Rgb, bg: Rgb, label: string, minimum = WCAG_AA_TEXT,
): void {
    const ratio = contrast(fg, bg);
    assert(
        ratio >= minimum,
        `${label} contrast ${ratio.toFixed(4)}:1 < ${minimum}`,
    );
}

for (const scheme of SCHEMES) {
    test(`base ${scheme}: --foreground and --muted hold WCAG AA (4.5:1) on opaque surfaces`, () => {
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

test("glass tiers form a monotonic, clearly separated progression with translucent clear material and readable floating", () => {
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
    assert(tiers.clear.blurLight <= 8 && tiers.clear.blurDark <= 8);

    for (const tier of GLASS_TIERS) {
        assert(
            tiers[tier].thickLight >= 85 && tiers[tier].thickDark >= 85,
            `floating tier ${tier} must stay >=85% opaque`,
        );
    }
});

for (const scheme of SCHEMES) {
    test(`vibrancy sidebar ${scheme}: --material-vibrancy holds WCAG AA (4.5:1) across all glass tiers`, () => {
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
    test(`StatusBanner ${mode.label}: all tones hold WCAG AA (4.5:1) on inline, opaque, and floating surfaces`, () => {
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

const VIVID_PRESETS = [
    "blue",
    "teal",
    "violet",
    "orange",
    "rose",
    "mono",
    "wallpaper",
] as const;

const WCAG_AAA_TEXT = 7.0;
const WCAG_GRAPHIC = 3.0;
const APCA_INTERACTIVE_MIN = 60;
const ROSE_DANGER_OKLAB_MIN = 0.08;
const STATIC_PRESETS = [
    "blue",
    "teal",
    "violet",
    "orange",
    "rose",
    "mono",
] as const;
const ALL_VISUAL_STYLES: readonly VisualStyleName[] = [
    "standard",
    "vivid",
    "pebble",
    "retro",
];

function srgbToOklab([r, g, b]: Rgb): readonly [number, number, number] {
    const lr = linearizeChannel(r);
    const lg = linearizeChannel(g);
    const lb = linearizeChannel(b);
    const l = Math.cbrt(
        0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb,
    );
    const m = Math.cbrt(
        0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb,
    );
    const s = Math.cbrt(
        0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb,
    );
    return [
        0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s,
        1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s,
        0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s,
    ];
}

function oklabDistance(a: Rgb, b: Rgb): number {
    const [la, aa, ba] = srgbToOklab(a);
    const [lb, ab, bb] = srgbToOklab(b);
    return Math.hypot(la - lb, aa - ab, ba - bb);
}

/** APCA-W3 0.0.98G-4g signed lightness contrast (`Lc`). */
function apcaLc(txtRgb: Rgb, bgRgb: Rgb): number {
    const srgbToY = ([r, g, b]: Rgb) =>
        0.2126729 * (r / 255) ** 2.4 +
        0.7151522 * (g / 255) ** 2.4 +
        0.0721750 * (b / 255) ** 2.4;
    let yTxt = srgbToY(txtRgb);
    let yBg = srgbToY(bgRgb);
    if (yTxt < 0.022) yTxt += (0.022 - yTxt) ** 1.414;
    if (yBg < 0.022) yBg += (0.022 - yBg) ** 1.414;
    if (Math.abs(yBg - yTxt) < 0.0005) return 0;
    if (yBg > yTxt) {
        const sapc = (yBg ** 0.56 - yTxt ** 0.57) * 1.14;
        return sapc < 0.1 ? 0 : (sapc - 0.027) * 100;
    }
    const sapc = (yBg ** 0.65 - yTxt ** 0.62) * 1.14;
    return sapc > -0.1 ? 0 : (sapc + 0.027) * 100;
}

function accentSoftColor(tokens: Map<string, string>): Rgb {
    const accent = resolveColorValue(tokens, "var(--accent)");
    const surface = resolveColorValue(tokens, "var(--surface)");
    const mixPct = parsePercentage(resolveToken(tokens, "--accent-soft-mix"));
    return compositeRgb(accent, mixPct / 100, surface);
}

for (const scheme of SCHEMES) {
    test(`standard ${scheme}: all 7 accents hold WCAG AA (4.5:1) across surfaces, interactive states, and masthead veil`, () => {
        const veil: Rgb = scheme === "light" ? [176, 176, 177] : [65, 65, 66];
        for (const preset of VIVID_PRESETS) {
            const tokens = cascadeVisualTheme("standard", scheme, preset);
            const accent = resolveColorValue(tokens, "var(--accent)");
            const hover = resolveColorValue(tokens, "var(--accent-hover)");
            const active = resolveColorValue(tokens, "var(--accent-active)");
            const fg = resolveColorValue(tokens, "var(--accent-foreground)");
            const masthead = resolveColorValue(
                tokens,
                "var(--masthead-accent-text)",
            );
            for (const surfaceToken of OPAQUE_SURFACES) {
                assertContrastAA(
                    accent,
                    resolveColorValue(tokens, `var(${surfaceToken})`),
                    `standard ${scheme}/${preset} --accent on ${surfaceToken}`,
                );
            }
            assertContrastAA(
                accent,
                accentSoftColor(tokens),
                `standard ${scheme}/${preset} --accent on --accent-soft`,
            );
            assertContrastAA(
                fg,
                accent,
                `standard ${scheme}/${preset} --accent-foreground on --accent`,
            );
            assertContrastAA(
                fg,
                hover,
                `standard ${scheme}/${preset} --accent-foreground on --accent-hover`,
            );
            assertContrastAA(
                fg,
                active,
                `standard ${scheme}/${preset} --accent-foreground on --accent-active`,
            );
            assertContrastAA(
                masthead,
                veil,
                `standard ${scheme}/${preset} --masthead-accent-text on veil`,
            );
        }
    });

    test(`standard ${scheme} high-contrast: all 7 accents hold AAA (7:1) on neutral surfaces and fills`, () => {
        const hcSurfaces = [
            "--background",
            "--surface",
            "--surface-soft",
            "--surface-highlight",
            "--surface-grouped-canvas",
        ] as const;
        for (const preset of VIVID_PRESETS) {
            const tokens = cascadeVisualTheme(
                "standard",
                scheme,
                preset,
                true,
            );
            const accent = resolveColorValue(tokens, "var(--accent)");
            const hover = resolveColorValue(tokens, "var(--accent-hover)");
            const active = resolveColorValue(tokens, "var(--accent-active)");
            const fg = resolveColorValue(tokens, "var(--accent-foreground)");
            for (const surfaceToken of hcSurfaces) {
                const bg = resolveColorValue(tokens, `var(${surfaceToken})`);
                const ratio = contrast(accent, bg);
                assert(
                    ratio >= WCAG_AAA_TEXT,
                    `standard-hc ${scheme}/${preset} --accent on ${surfaceToken} ${
                        ratio.toFixed(2)
                    }:1 < ${WCAG_AAA_TEXT}`,
                );
            }
            assertContrastAA(
                accent,
                accentSoftColor(tokens),
                `standard-hc ${scheme}/${preset} --accent on --accent-soft`,
            );
            for (
                const [slot, fill] of [
                    ["--accent", accent],
                    ["--accent-hover", hover],
                    ["--accent-active", active],
                ] as const
            ) {
                const ratio = contrast(fg, fill);
                assert(
                    ratio >= WCAG_AAA_TEXT,
                    `standard-hc ${scheme}/${preset} --accent-foreground on ${slot} ${
                        ratio.toFixed(2)
                    }:1 < ${WCAG_AAA_TEXT}`,
                );
            }
        }
    });

    test(`vivid ${scheme}: --foreground, --muted, --vivid-ink-border, and dual-ink fills hold WCAG AA (4.5:1)`, () => {
        for (const preset of VIVID_PRESETS) {
            const tokens = cascadeVisualTheme("vivid", scheme, preset);
            const fg = resolveColorValue(tokens, "var(--foreground)");
            const muted = resolveColorValue(tokens, "var(--muted)");
            const inkBorder = resolveColorValue(
                tokens,
                "var(--vivid-ink-border)",
            );
            assertContrastAA(
                resolveColorValue(tokens, "var(--surface-user-note-ink)"),
                resolveColorValue(tokens, "var(--surface-user-note)"),
                `vivid ${scheme}/${preset} question text on annotation paper`,
            );
            for (
                const surfaceToken of [
                    "--background",
                    "--surface",
                    "--surface-l3",
                ] as const
            ) {
                const bg = resolveColorValue(tokens, `var(${surfaceToken})`);
                assertContrastAA(
                    fg,
                    bg,
                    `vivid ${scheme}/${preset} --foreground on ${surfaceToken}`,
                );
                assertContrastAA(
                    muted,
                    bg,
                    `vivid ${scheme}/${preset} --muted on ${surfaceToken}`,
                );
                assertContrastAA(
                    inkBorder,
                    bg,
                    `vivid ${scheme}/${preset} --vivid-ink-border on ${surfaceToken}`,
                );
            }
            const fill = resolveColorValue(tokens, "var(--vivid-fill)");
            const fillInk = resolveColorValue(tokens, "var(--vivid-fill-ink)");
            assertContrastAA(
                fillInk,
                fill,
                `vivid ${scheme}/${preset} --vivid-fill-ink on --vivid-fill`,
            );
            const accent = resolveColorValue(tokens, "var(--accent)");
            const hover = resolveColorValue(tokens, "var(--accent-hover)");
            const active = resolveColorValue(tokens, "var(--accent-active)");
            const accentFg = resolveColorValue(
                tokens,
                "var(--accent-foreground)",
            );
            for (const surfaceToken of OPAQUE_SURFACES) {
                assertContrastAA(
                    accent,
                    resolveColorValue(tokens, `var(${surfaceToken})`),
                    `vivid ${scheme}/${preset} --accent on ${surfaceToken}`,
                );
            }
            assertContrastAA(
                accent,
                accentSoftColor(tokens),
                `vivid ${scheme}/${preset} --accent on --accent-soft`,
            );
            assertContrastAA(
                accentFg,
                accent,
                `vivid ${scheme}/${preset} --accent-foreground on --accent`,
            );
            assertContrastAA(
                accentFg,
                hover,
                `vivid ${scheme}/${preset} --accent-foreground on --accent-hover`,
            );
            assertContrastAA(
                accentFg,
                active,
                `vivid ${scheme}/${preset} --accent-foreground on --accent-active`,
            );

            const secondary = resolveColorValue(
                tokens,
                "var(--vivid-secondary)",
            );
            const secondaryInk = resolveColorValue(
                tokens,
                "var(--vivid-secondary-ink)",
            );
            assertContrastAA(
                secondaryInk,
                secondary,
                `vivid ${scheme}/${preset} --vivid-secondary-ink on --vivid-secondary`,
            );

            if (scheme === "dark") {
                const bg = resolveColorValue(tokens, "var(--background)");
                const darkShadowAccent = resolveColorValue(
                    tokens,
                    "var(--vivid-dark-shadow-accent)",
                );
                const shadowRatio = contrast(darkShadowAccent, bg);
                assert(
                    shadowRatio >= WCAG_GRAPHIC,
                    `vivid dark/${preset} --vivid-dark-shadow-accent on --background ${
                        shadowRatio.toFixed(2)
                    }:1 < ${WCAG_GRAPHIC}`,
                );
                if (preset !== "wallpaper") {
                    const fillRatio = contrast(fill, bg);
                    assert(
                        fillRatio >= WCAG_GRAPHIC,
                        `vivid dark/${preset} --vivid-fill on --background ${
                            fillRatio.toFixed(2)
                        }:1 < ${WCAG_GRAPHIC}`,
                    );
                    const lc = Math.abs(apcaLc(fillInk, fill));
                    assert(
                        lc >= APCA_INTERACTIVE_MIN,
                        `vivid dark/${preset} --vivid-fill-ink on --vivid-fill APCA |Lc| ${
                            lc.toFixed(1)
                        } < ${APCA_INTERACTIVE_MIN}`,
                    );
                    const hoverFill = compositeRgb(fill, 0.88, [255, 255, 255]);
                    assertContrastAA(
                        fillInk,
                        hoverFill,
                        `vivid dark/${preset} --vivid-fill-ink on --dock-active-bg-hover`,
                    );
                    const hoverLc = Math.abs(apcaLc(fillInk, hoverFill));
                    assert(
                        hoverLc >= APCA_INTERACTIVE_MIN,
                        `vivid dark/${preset} --vivid-fill-ink on --dock-active-bg-hover APCA |Lc| ${
                            hoverLc.toFixed(1)
                        } < ${APCA_INTERACTIVE_MIN}`,
                    );
                }
            }
        }
    });

    test(`vivid ${scheme} high-contrast: --foreground and all 7 accents hold AAA (7:1) on neutral surfaces and fills`, () => {
        const hcSurfaces = [
            "--background",
            "--surface",
            "--surface-soft",
            "--surface-highlight",
            "--surface-grouped-canvas",
        ] as const;
        for (const preset of VIVID_PRESETS) {
            const tokens = cascadeVisualTheme("vivid", scheme, preset, true);
            const fg = resolveColorValue(tokens, "var(--foreground)");
            const muted = resolveColorValue(tokens, "var(--muted)");
            const accent = resolveColorValue(tokens, "var(--accent)");
            const hover = resolveColorValue(tokens, "var(--accent-hover)");
            const active = resolveColorValue(tokens, "var(--accent-active)");
            const accentFg = resolveColorValue(
                tokens,
                "var(--accent-foreground)",
            );
            for (
                const surfaceToken of [
                    "--background",
                    "--surface",
                    "--surface-l3",
                ] as const
            ) {
                const bg = resolveColorValue(tokens, `var(${surfaceToken})`);
                const fgRatio = contrast(fg, bg);
                assert(
                    fgRatio >= WCAG_AAA_TEXT,
                    `vivid-hc ${scheme}/${preset} --foreground on ${surfaceToken} ${
                        fgRatio.toFixed(2)
                    }:1 < ${WCAG_AAA_TEXT}`,
                );
                assertContrastAA(
                    muted,
                    bg,
                    `vivid-hc ${scheme}/${preset} --muted on ${surfaceToken}`,
                );
            }
            for (const surfaceToken of hcSurfaces) {
                const bg = resolveColorValue(tokens, `var(${surfaceToken})`);
                const ratio = contrast(accent, bg);
                assert(
                    ratio >= WCAG_AAA_TEXT,
                    `vivid-hc ${scheme}/${preset} --accent on ${surfaceToken} ${
                        ratio.toFixed(2)
                    }:1 < ${WCAG_AAA_TEXT}`,
                );
            }
            assertContrastAA(
                accent,
                accentSoftColor(tokens),
                `vivid-hc ${scheme}/${preset} --accent on --accent-soft`,
            );
            for (
                const [slot, fill] of [
                    ["--accent", accent],
                    ["--accent-hover", hover],
                    ["--accent-active", active],
                ] as const
            ) {
                const ratio = contrast(accentFg, fill);
                assert(
                    ratio >= WCAG_AAA_TEXT,
                    `vivid-hc ${scheme}/${preset} --accent-foreground on ${slot} ${
                        ratio.toFixed(2)
                    }:1 < ${WCAG_AAA_TEXT}`,
                );
            }
        }
    });

    test(`pebble ${scheme}: --foreground, --muted, and derived accents hold AA; fixed minerals hold 4.75:1 and APCA |Lc| >= 62.1`, () => {
        for (const preset of VIVID_PRESETS) {
            const tokens = cascadeVisualTheme("pebble", scheme, preset);
            const fg = resolveColorValue(tokens, "var(--foreground)");
            const muted = resolveColorValue(tokens, "var(--muted)");
            for (
                const surfaceToken of [
                    "--background",
                    "--surface",
                    "--surface-soft",
                    "--surface-l3",
                    "--surface-document-paper",
                ] as const
            ) {
                const bg = resolveColorValue(tokens, `var(${surfaceToken})`);
                assertContrastAA(
                    fg,
                    bg,
                    `pebble ${scheme}/${preset} --foreground on ${surfaceToken}`,
                );
                assertContrastAA(
                    muted,
                    bg,
                    `pebble ${scheme}/${preset} --muted on ${surfaceToken}`,
                );
            }
            assertContrastAA(
                resolveColorValue(tokens, "var(--surface-user-note-ink)"),
                resolveColorValue(tokens, "var(--surface-user-note)"),
                `pebble ${scheme}/${preset} user note`,
            );
            const minimum = preset === "wallpaper" ? WCAG_AA_TEXT : 4.75;
            const accent = resolveColorValue(tokens, "var(--accent)");
            const hover = resolveColorValue(tokens, "var(--accent-hover)");
            const active = resolveColorValue(tokens, "var(--accent-active)");
            const accentFg = resolveColorValue(
                tokens,
                "var(--accent-foreground)",
            );
            for (const surfaceToken of OPAQUE_SURFACES) {
                assertContrastAA(
                    accent,
                    resolveColorValue(tokens, `var(${surfaceToken})`),
                    `pebble ${scheme}/${preset} --accent on ${surfaceToken}`,
                    minimum,
                );
            }
            assertContrastAA(
                accent,
                accentSoftColor(tokens),
                `pebble ${scheme}/${preset} --accent on --accent-soft`,
                minimum,
            );
            assertContrastAA(
                accentFg,
                accent,
                `pebble ${scheme}/${preset} --accent-foreground on --accent`,
                minimum,
            );
            assertContrastAA(
                accentFg,
                hover,
                `pebble ${scheme}/${preset} --accent-foreground on --accent-hover`,
                minimum,
            );
            assertContrastAA(
                accentFg,
                active,
                `pebble ${scheme}/${preset} --accent-foreground on --accent-active`,
                minimum,
            );
            const faint = resolveColorValue(tokens, "var(--ink-faint)");
            for (const surface of ["--surface-soft", "--surface-l3"]) {
                assertContrastAA(
                    faint,
                    resolveColorValue(tokens, `var(${surface})`),
                    `pebble ${scheme}/${preset} faint ink on ${surface}`,
                );
            }
            const keyInk = resolveColorValue(tokens, "var(--pebble-key-ink)");
            const dockInk = resolveColorValue(tokens, "var(--dock-active-ink)");
            for (const [ink, fill] of [
                [keyInk, "--pebble-key-bg"],
                [keyInk, "--pebble-key-hover"],
                [keyInk, "--pebble-key-active"],
                [dockInk, "--dock-active-bg"],
                [dockInk, "--dock-active-bg-hover"],
            ] as const) {
                const bg = resolveColorValue(tokens, `var(${fill})`);
                const label = `pebble ${scheme}/${preset} ink on ${fill}`;
                assertContrastAA(ink, bg, label, minimum);
                if (preset !== "wallpaper") {
                    assert(Math.abs(apcaLc(ink, bg)) >= 62.1, label + " APCA");
                }
            }
            assertContrastAA(
                resolveColorValue(tokens, "var(--dock-active-bg)"),
                resolveColorValue(tokens, "var(--surface-solid)"),
                `pebble ${scheme}/${preset} active Dock against its tray`,
                WCAG_GRAPHIC,
            );
            if (preset !== "wallpaper") {
                const lc = Math.abs(apcaLc(accentFg, accent));
                assert(
                    lc >= 62.1,
                    `pebble ${scheme}/${preset} APCA |Lc| ${
                        lc.toFixed(3)
                    } < 62.1`,
                );
            }
        }
    });

    test(`pebble ${scheme} high-contrast: --foreground holds AAA (7:1) and --muted holds AA (4.5:1)`, () => {
        const tokens = cascadeVisualTheme("pebble", scheme, "orange", true);
        const fg = resolveColorValue(tokens, "var(--foreground)");
        const muted = resolveColorValue(tokens, "var(--muted)");
        for (
            const surfaceToken of [
                "--background",
                "--surface",
                "--surface-l3",
                "--surface-document-paper",
            ] as const
        ) {
            const bg = resolveColorValue(tokens, `var(${surfaceToken})`);
            const fgRatio = contrast(fg, bg);
            assert(
                fgRatio >= WCAG_AAA_TEXT,
                `pebble-hc ${scheme} --foreground on ${surfaceToken} ${
                    fgRatio.toFixed(2)
                }:1 < ${WCAG_AAA_TEXT}`,
            );
            assertContrastAA(
                muted,
                bg,
                `pebble-hc ${scheme} --muted on ${surfaceToken}`,
            );
        }
    });

    test(`retro ${scheme}: --foreground, --muted, --retro-ink-border, and 7 handheld accents hold WCAG AA (4.5:1)`, () => {
        for (const preset of VIVID_PRESETS) {
            const tokens = cascadeVisualTheme("retro", scheme, preset);
            const fg = resolveColorValue(tokens, "var(--foreground)");
            const muted = resolveColorValue(tokens, "var(--muted)");
            const border = resolveColorValue(tokens, "var(--retro-ink-border)");
            for (
                const surfaceToken of [
                    "--background",
                    "--surface",
                    "--surface-soft",
                    "--surface-l3",
                    "--surface-document-paper",
                ] as const
            ) {
                const bg = resolveColorValue(tokens, `var(${surfaceToken})`);
                assertContrastAA(
                    fg,
                    bg,
                    `retro ${scheme}/${preset} --foreground on ${surfaceToken}`,
                );
                assertContrastAA(
                    muted,
                    bg,
                    `retro ${scheme}/${preset} --muted on ${surfaceToken}`,
                );
                assertContrastAA(
                    border,
                    bg,
                    `retro ${scheme}/${preset} --retro-ink-border on ${surfaceToken}`,
                );
            }
            const accent = resolveColorValue(tokens, "var(--accent)");
            const hover = resolveColorValue(tokens, "var(--accent-hover)");
            const active = resolveColorValue(tokens, "var(--accent-active)");
            const accentFg = resolveColorValue(
                tokens,
                "var(--accent-foreground)",
            );
            const surface = resolveColorValue(tokens, "var(--surface)");
            for (const surfaceToken of OPAQUE_SURFACES) {
                assertContrastAA(
                    accent,
                    resolveColorValue(tokens, `var(${surfaceToken})`),
                    `retro ${scheme}/${preset} --accent on ${surfaceToken}`,
                );
            }
            assertContrastAA(
                accent,
                accentSoftColor(tokens),
                `retro ${scheme}/${preset} --accent on --accent-soft`,
            );
            assertContrastAA(
                accentFg,
                accent,
                `retro ${scheme}/${preset} --accent-foreground on --accent`,
            );
            assertContrastAA(
                accentFg,
                hover,
                `retro ${scheme}/${preset} --accent-foreground on --accent-hover`,
            );
            assertContrastAA(
                accentFg,
                active,
                `retro ${scheme}/${preset} --accent-foreground on --accent-active`,
            );
            if (preset !== "wallpaper") {
                const invertBg = resolveColorValue(
                    tokens,
                    "var(--retro-invert-bg)",
                );
                const ledOnInvert = resolveColorValue(
                    tokens,
                    "var(--retro-led-on-invert)",
                );
                assertContrastAA(
                    ledOnInvert,
                    invertBg,
                    `retro ${scheme}/${preset} --retro-led-on-invert on --retro-invert-bg`,
                );
            }
            const danger = resolveColorValue(tokens, "var(--danger)");
            assertContrastAA(
                danger,
                surface,
                `retro ${scheme}/${preset} --danger on --surface`,
            );
            const dangerInk = hex(
                scheme === "light" ? "#FFFFFF" : "#07080A",
            );
            assertContrastAA(
                dangerInk,
                danger,
                `retro ${scheme}/${preset} .button--danger ink on --danger`,
            );
            const userNoteBg = resolveColorValue(
                tokens,
                "var(--surface-user-note)",
            );
            const userNoteInk = resolveColorValue(
                tokens,
                "var(--surface-user-note-ink)",
            );
            assertContrastAA(
                userNoteInk,
                userNoteBg,
                `retro ${scheme}/${preset} --surface-user-note-ink on --surface-user-note`,
            );
        }
    });

    test(`retro ${scheme} high-contrast: --foreground holds AAA (7:1) and --muted holds AA (4.5:1)`, () => {
        const tokens = cascadeVisualTheme("retro", scheme, "rose", true);
        const fg = resolveColorValue(tokens, "var(--foreground)");
        const muted = resolveColorValue(tokens, "var(--muted)");
        for (
            const surfaceToken of [
                "--background",
                "--surface",
                "--surface-l3",
                "--surface-document-paper",
            ] as const
        ) {
            const bg = resolveColorValue(tokens, `var(${surfaceToken})`);
            const fgRatio = contrast(fg, bg);
            assert(
                fgRatio >= WCAG_AAA_TEXT,
                `retro-hc ${scheme} --foreground on ${surfaceToken} ${
                    fgRatio.toFixed(2)
                }:1 < ${WCAG_AAA_TEXT}`,
            );
            assertContrastAA(
                muted,
                bg,
                `retro-hc ${scheme} --muted on ${surfaceToken}`,
            );
        }
        const danger = resolveColorValue(tokens, "var(--danger)");
        const dangerSoft = resolveColorValue(tokens, "var(--danger-soft)");
        const dangerInk = hex(scheme === "light" ? "#FFFFFF" : "#000000");
        for (const surfaceToken of ["--background", "--surface"] as const) {
            const bg = resolveColorValue(tokens, `var(${surfaceToken})`);
            const dangerRatio = contrast(danger, bg);
            assert(
                dangerRatio >= WCAG_AAA_TEXT,
                `retro-hc ${scheme} --danger on ${surfaceToken} ${
                    dangerRatio.toFixed(2)
                }:1 < ${WCAG_AAA_TEXT}`,
            );
        }
        assertContrastAA(
            danger,
            dangerSoft,
            `retro-hc ${scheme} --danger on --danger-soft`,
        );
        const dangerInkRatio = contrast(dangerInk, danger);
        assert(
            dangerInkRatio >= WCAG_AAA_TEXT,
            `retro-hc ${scheme} .button--danger ink on --danger ${
                dangerInkRatio.toFixed(2)
            }:1 < ${WCAG_AAA_TEXT}`,
        );
        const dockActiveBg = resolveColorValue(tokens, "var(--dock-active-bg)");
        const dockActiveInk = resolveColorValue(
            tokens,
            "var(--dock-active-ink)",
        );
        const dockLed = resolveColorValue(
            tokens,
            "var(--retro-led-on-invert)",
        );
        const dockInkRatio = contrast(dockActiveInk, dockActiveBg);
        const dockLedRatio = contrast(dockLed, dockActiveBg);
        assert(
            dockInkRatio >= WCAG_AAA_TEXT,
            `retro-hc ${scheme} --dock-active-ink on --dock-active-bg ${
                dockInkRatio.toFixed(2)
            }:1 < ${WCAG_AAA_TEXT}`,
        );
        assert(
            dockLedRatio >= WCAG_AAA_TEXT,
            `retro-hc ${scheme} --retro-led-on-invert on --dock-active-bg ${
                dockLedRatio.toFixed(2)
            }:1 < ${WCAG_AAA_TEXT}`,
        );
    });
}

test("retro light [data-ink-polarity=dark] avoids light-dark() double inversion and keeps all 6 accents readable on #07080A", () => {
    const darkPolaritySelector =
        ':root:not([data-theme="dark"])[data-visual-style="retro"]:not([data-glass="off"]):not([data-contrast="more"]) :is(.home-masthead__column, .home-masthead__stamp)[data-ink-polarity="dark"]';
    const selectorIndex = retroCss.indexOf(darkPolaritySelector);
    assert(selectorIndex >= 0, "missing retro [data-ink-polarity=dark] rule");
    const openBrace = retroCss.indexOf("{", selectorIndex);
    const closeBrace = retroCss.indexOf("}", openBrace);
    assert(
        openBrace > selectorIndex && closeBrace > openBrace,
        "malformed retro [data-ink-polarity=dark] rule block",
    );
    const decls = new Map<string, string>();
    for (
        const match of retroCss.slice(openBrace + 1, closeBrace).matchAll(
            /(?:^|\n)\s*((?:--)?[\w-]+)\s*:\s*([^;]+);/g,
        )
    ) {
        decls.set(match[1], match[2].trim());
    }
    assert(
        decls.get("color-scheme") === "dark",
        "retro [data-ink-polarity=dark] must set color-scheme: dark",
    );
    assert(
        decls.get("--accent") !== "var(--retro-led-on-invert)",
        "retro [data-ink-polarity=dark] must not override --accent with inverted --retro-led-on-invert",
    );
    assert(
        decls.get("--masthead-accent-text") !== "var(--retro-led-on-invert)",
        "retro [data-ink-polarity=dark] must not override --masthead-accent-text with inverted --retro-led-on-invert",
    );
    const cushionBg = hex(decls.get("--masthead-cushion-base") ?? "#07080A");
    for (const preset of STATIC_PRESETS) {
        const tokens = cascadeVisualTheme("retro", "dark", preset);
        assertContrastAA(
            resolveColorValue(tokens, "var(--accent)"),
            cushionBg,
            `retro light+dark-wallpaper/${preset} --accent on ${
                decls.get("--masthead-cushion-base")
            }`,
        );
        assertContrastAA(
            resolveColorValue(tokens, "var(--masthead-accent-text)"),
            cushionBg,
            `retro light+dark-wallpaper/${preset} --masthead-accent-text on ${
                decls.get("--masthead-cushion-base")
            }`,
        );
    }
});

test("vivid light [data-ink-polarity=dark] keeps all 6 accents and neutrals readable on #0E0F13", () => {
    const darkPolaritySelector =
        ':root:not([data-theme="dark"])[data-visual-style="vivid"]:not([data-glass="off"]):not([data-contrast="more"]) :is(.home-masthead__column, .home-masthead__stamp)[data-ink-polarity="dark"]';
    const selectorIndex = vividCss.indexOf(darkPolaritySelector);
    assert(selectorIndex >= 0, "missing vivid [data-ink-polarity=dark] rule");
    const openBrace = vividCss.indexOf("{", selectorIndex);
    const closeBrace = vividCss.indexOf("}", openBrace);
    assert(
        openBrace > selectorIndex && closeBrace > openBrace,
        "malformed vivid [data-ink-polarity=dark] rule block",
    );
    const decls = new Map<string, string>();
    for (
        const match of vividCss.slice(openBrace + 1, closeBrace).matchAll(
            /(?:^|\n)\s*((?:--)?[\w-]+)\s*:\s*([^;]+);/g,
        )
    ) {
        decls.set(match[1], match[2].trim());
    }
    assert(
        decls.get("color-scheme") === "dark",
        "vivid [data-ink-polarity=dark] must set color-scheme: dark",
    );
    const cushionBg = hex(decls.get("--masthead-cushion-base") ?? "#0E0F13");
    assertContrastAA(
        hex(decls.get("--foreground") ?? "#F4F4F5"),
        cushionBg,
        "vivid light+dark-wallpaper --foreground on #0E0F13",
    );
    assertContrastAA(
        hex(decls.get("--muted") ?? "#D4D4D8"),
        cushionBg,
        "vivid light+dark-wallpaper --muted on #0E0F13",
    );
    for (const preset of STATIC_PRESETS) {
        const tokens = cascadeVisualTheme("vivid", "dark", preset);
        assertContrastAA(
            resolveColorValue(tokens, "var(--accent)"),
            cushionBg,
            `vivid light+dark-wallpaper/${preset} --accent on #0E0F13`,
        );
        assertContrastAA(
            resolveColorValue(tokens, "var(--masthead-accent-text)"),
            cushionBg,
            `vivid light+dark-wallpaper/${preset} --masthead-accent-text on #0E0F13`,
        );
    }

    // Dark canvas stationary block shadow (#3D414D) stays neutral graphite and perceptually distinct from #0E0F13.
    const darkTokens = cascadeVisualTheme("vivid", "dark", "rose");
    const canvasShadowMatch = (darkTokens.get("--vivid-canvas-shadow-md") ?? "")
        .match(/#([0-9a-fA-F]{6})/);
    assert(canvasShadowMatch, "missing dark --vivid-canvas-shadow-md hex");
    const shadowRgb = hex(`#${canvasShadowMatch![1]}`);
    const bgRgb = resolveColorValue(darkTokens, "var(--background)");
    const spread = Math.max(shadowRgb[0], shadowRgb[1], shadowRgb[2]) -
        Math.min(shadowRgb[0], shadowRgb[1], shadowRgb[2]);
    assert(
        spread <= 20,
        `dark --vivid-canvas-shadow-md should stay neutral graphite (spread=${spread})`,
    );
    assert(
        contrast(shadowRgb, bgRgb) >= 1.25,
        `dark --vivid-canvas-shadow-md contrast ${
            contrast(shadowRgb, bgRgb).toFixed(2)
        }:1 < 1.25:1`,
    );
    const smShadowMatch = (darkTokens.get("--vivid-shadow-sm") ?? "").match(
        /#([0-9a-fA-F]{6})/,
    );
    assert(smShadowMatch, "missing dark --vivid-shadow-sm hex");
    const smShadowRgb = hex(`#${smShadowMatch![1]}`);
    const surfaceRgb = resolveColorValue(darkTokens, "var(--surface)");
    assert(
        contrast(smShadowRgb, surfaceRgb) >= 1.5,
        `dark --vivid-shadow-sm on --surface contrast ${
            contrast(smShadowRgb, surfaceRgb).toFixed(2)
        }:1 < 1.5:1`,
    );
    const quietBorder = resolveColorValue(
        darkTokens,
        "var(--vivid-ink-border-quiet)",
    );
    for (
        const surfaceToken of [
            "--background",
            "--surface",
            "--surface-l3",
            "--surface-soft",
        ] as const
    ) {
        const bg = resolveColorValue(darkTokens, `var(${surfaceToken})`);
        const ratio = contrast(quietBorder, bg);
        assert(
            ratio >= WCAG_GRAPHIC,
            `vivid dark --vivid-ink-border-quiet on ${surfaceToken} ${
                ratio.toFixed(2)
            }:1 < ${WCAG_GRAPHIC}`,
        );
    }
});

test("all visual styles keep rose accent perceptually distinct from --danger in light and dark schemes", () => {
    for (const style of ALL_VISUAL_STYLES) {
        for (const scheme of SCHEMES) {
            const tokens = cascadeVisualTheme(style, scheme, "rose");
            const rose = resolveColorValue(tokens, "var(--accent)");
            const danger = resolveColorValue(tokens, "var(--danger)");
            const dist = oklabDistance(rose, danger);
            assert(
                dist >= ROSE_DANGER_OKLAB_MIN,
                `${style}/${scheme} rose vs --danger OKLab distance ${
                    dist.toFixed(3)
                } < ${ROSE_DANGER_OKLAB_MIN}`,
            );
        }
    }
});

test("anti-regression guardrails: wallpaper fallback ink-blue vs blue swatch and pebble rose vs danger remain separated", () => {
    for (
        const [scheme, minDist] of [
            ["light", 0.06],
            ["dark", 0.045],
        ] as const
    ) {
        const wallpaperTokens = cascadeVisualTheme(
            "standard",
            scheme,
            "wallpaper",
        );
        const blueTokens = cascadeVisualTheme("standard", scheme, "blue");
        const fallbackBlue = resolveColorValue(
            wallpaperTokens,
            "var(--accent)",
        );
        const presetBlue = resolveColorValue(blueTokens, "var(--accent)");
        const dist = oklabDistance(fallbackBlue, presetBlue);
        assert(
            dist >= minDist,
            `standard ${scheme} wallpaper fallback vs blue OKLab distance ${
                dist.toFixed(3)
            } < ${minDist}`,
        );
    }

    for (const scheme of SCHEMES) {
        const tokens = cascadeVisualTheme("pebble", scheme, "rose");
        const rose = resolveColorValue(tokens, "var(--accent)");
        const danger = resolveColorValue(tokens, "var(--danger)");
        const dist = oklabDistance(rose, danger);
        assert(
            dist >= 0.0846,
            `pebble ${scheme} rose vs --danger OKLab distance ${
                dist.toFixed(6)
            } < 0.0846`,
        );
    }
});

test("vivid Risograph --syntax-* tokens meet WCAG AA on --surface-code-well across all static accents", () => {
    const syntaxTokens = [
        "--syntax-keyword",
        "--syntax-title",
        "--syntax-string",
        "--syntax-number",
        "--syntax-attr",
        "--syntax-builtin",
        "--syntax-meta",
        "--syntax-comment",
        "--syntax-addition",
        "--syntax-deletion",
    ] as const;
    for (const scheme of SCHEMES) {
        for (const preset of STATIC_PRESETS) {
            const tokens = cascadeVisualTheme("vivid", scheme, preset);
            const wellBg = resolveColorValue(
                tokens,
                "var(--surface-code-well)",
            );
            for (const token of syntaxTokens) {
                const fg = resolveColorValue(tokens, `var(${token})`);
                assertContrastAA(
                    fg,
                    wellBg,
                    `vivid/${scheme}/${preset} ${token} on --surface-code-well`,
                );
            }
        }
    }
});

test("pebble syntax holds 5.55:1 on the code well across all static accents", () => {
    const syntaxTokens = [
        "--syntax-keyword",
        "--syntax-title",
        "--syntax-string",
        "--syntax-number",
        "--syntax-attr",
        "--syntax-builtin",
        "--syntax-meta",
        "--syntax-comment",
        "--syntax-addition",
        "--syntax-deletion",
    ] as const;
    for (const scheme of SCHEMES) {
        for (const preset of STATIC_PRESETS) {
            const tokens = cascadeVisualTheme("pebble", scheme, preset);
            const wellBg = resolveColorValue(
                tokens,
                "var(--surface-code-well)",
            );
            for (const token of syntaxTokens) {
                const fg = resolveColorValue(tokens, `var(${token})`);
                assertContrastAA(
                    fg,
                    wellBg,
                    `pebble/${scheme}/${preset} ${token} on --surface-code-well`,
                    5.55,
                );
            }
        }
    }
});

test("retro industrial dual-ink --syntax-* tokens meet WCAG AA on --surface-code-well across all static accents", () => {
    const syntaxTokens = [
        "--syntax-keyword",
        "--syntax-title",
        "--syntax-string",
        "--syntax-number",
        "--syntax-attr",
        "--syntax-builtin",
        "--syntax-meta",
        "--syntax-comment",
        "--syntax-addition",
        "--syntax-deletion",
    ] as const;
    for (const scheme of SCHEMES) {
        for (const preset of STATIC_PRESETS) {
            const tokens = cascadeVisualTheme("retro", scheme, preset);
            const wellBg = resolveColorValue(
                tokens,
                "var(--surface-code-well)",
            );
            for (const token of syntaxTokens) {
                const fg = resolveColorValue(tokens, `var(${token})`);
                assertContrastAA(
                    fg,
                    wellBg,
                    `retro/${scheme}/${preset} ${token} on --surface-code-well`,
                );
            }
        }
    }
});

test("retro pixel font-size guardrails keep semantic appearance controls at 12px and settings title at 24px", () => {
    assert(
        /\.appearance-picker-mode\s+\.radio-item[\s\S]*?font-size:\s*12px/.test(
            semanticCss,
        ),
        "semantic.css must keep retro .appearance-picker-mode .radio-item at 12px",
    );
    assert(
        /\.appearance-picker-dark-mode\s+\.radio-item[\s\S]*?font-size:\s*12px/
            .test(semanticCss),
        "semantic.css must keep retro .appearance-picker-dark-mode .radio-item at 12px",
    );
    assert(
        /\.appearance-picker-more[\s\S]*?font-size:\s*12px/.test(semanticCss),
        "semantic.css must keep retro .appearance-picker-more at 12px",
    );
    assert(
        /\[data-visual-style="retro"\]\s+\.settings-panel-header\s+\.page-title\s*\{[^}]*font-size:\s*24px/
            .test(settingsCss),
        "settings.css must keep retro .settings-panel-header .page-title at 24px",
    );
});

test("retro high-contrast tooltip, notes window border width, and summary row/tag chip active contrast regressions", () => {
    assert(
        /\[data-visual-style="retro"\]\[data-contrast="more"\][\s\S]*?\.tooltip-content\)\s*\{[^}]*background:\s*var\(--surface-solid\);[^}]*color:\s*var\(--foreground\);/
            .test(primitivesCss),
        "primitives.css must reset tooltip color to var(--foreground) in retro high-contrast mode",
    );
    assert(
        /\[data-visual-style="retro"\]\[data-contrast="more"\]\s+\.window-frame:not\(:has\(\[data-window-fullscreen\]\)\)\s*\{[^}]*border:\s*1px solid var\(--border-control\);[^}]*box-shadow:\s*0 0 0 1px var\(--border-control\);/
            .test(windowFrameCss),
        "window-frame.css must keep 1px border + 1px shadow in retro HC so the 960px notes frame stays >= 958px",
    );
    assert(
        /\[data-visual-style="retro"\][\s\S]*?\.documents-summary-row:has\(\[aria-current="page"\]\)[\s\S]*?\.documents-summary-title-text[\s\S]*?color:\s*var\(--retro-invert-ink\);/
            .test(documentsWorkspaceCss),
        "documents-workspace.css must invert active summary row title text in retro mode",
    );
    assert(
        /\[data-visual-style="retro"\]\s+:is\(\.window-frame\[data-window-id="notes"\][^\n]+\)\s+\[data-slot="button"\]\.documents-tag-chip\[aria-pressed="true"\]\s*\{[^}]*color:\s*var\(--retro-invert-ink\);/
            .test(documentsWorkspaceCss),
        "documents-workspace.css must invert pressed tag chip text with sufficient specificity in retro mode",
    );
});

test("retro and high-contrast folder surfaces avoid IACVT box-shadow, keep 0px pixel geometry, and stay distinct from apps window canvas", () => {
    const hcLibraryBlock = launcherCss.match(
        /\[data-contrast="more"\]\s+\.launcher-grid--library\s*\{[\s\S]*?\n\}/,
    );
    assert(
        hcLibraryBlock !== null,
        "launcher.css must define [data-contrast=\"more\"] .launcher-grid--library block",
    );
    assert(
        /&\s*\.launcher-folder-item:not\(\.is-folder-drop-target\)\s*\.launcher-folder-surface\s*\{[^}]*background:\s*var\(--surface-soft\);[^}]*box-shadow:\s*inset 0 0 0 1px var\(--border-control\);/.test(
            hcLibraryBlock[0],
        ),
        "launcher.css must give HC non-drop-target library folder surfaces --surface-soft and a single inset border box-shadow",
    );
    const hcDropRule = hcLibraryBlock[0].match(
        /&\s*\.launcher-tile\.is-folder-drop-target\s+\.launcher-folder-surface\s*\{([^}]*)\}/,
    );
    assert(
        hcDropRule !== null &&
            /box-shadow:\s*inset 0 0 0 1px var\(--border-control\);/.test(
                hcDropRule[1],
            ) &&
            !/\bbackground\b/.test(hcDropRule[1]),
        "launcher.css must keep HC library drop-target inset border without overriding background",
    );
    assert(
        !hcLibraryBlock[0].includes("--icon-plate-shadow"),
        "launcher.css must not combine var(--icon-plate-shadow) inside HC library folder rules",
    );
    assert(
        /\[data-visual-style="vivid"\]\s*\{[\s\S]*?\.launcher-grid--library\s+\.launcher-folder-item:not\(\.is-folder-drop-target\)\s+\.launcher-folder-surface\s*\{[^}]*box-shadow:\s*inset 0 0 0 1\.5px var\(--vivid-ink-border\),\s*var\(--vivid-shadow-sm\);/.test(
            launcherCss,
        ),
        "launcher.css must preserve vivid hard offset shadow on non-drop-target library folders (including HC)",
    );
    for (const scheme of SCHEMES) {
        const vividHcTokens = cascadeVisualTheme("vivid", scheme, "blue", true);
        assert(
            resolveToken(vividHcTokens, "--vivid-ink-border") ===
                resolveToken(vividHcTokens, "--border-control"),
            `vivid/${scheme}/hc --vivid-ink-border must equal --border-control`,
        );
        assert(
            /^2px 2px 0\s/.test(
                resolveToken(vividHcTokens, "--vivid-shadow-sm"),
            ),
            `vivid/${scheme}/hc --vivid-shadow-sm must preserve 2px hard offset shadow`,
        );
    }
    assert(
        /\[data-visual-style="retro"\]\s*\{[\s\S]*?\.launcher-folder-surface,\s*\.launcher-folder-item--large\s+\.launcher-folder-surface,\s*\.launcher-grid--library\s+\.launcher-folder-surface\s*\{[^}]*corner-shape:\s*round;[^}]*border-radius:\s*0;[^}]*background:\s*var\(--surface-soft\);[^}]*border:\s*1px solid var\(--retro-ink-border\);[^}]*box-shadow:\s*none;/.test(
            launcherCss,
        ),
        "launcher.css must style retro folder surfaces with 0px pixel corners, --surface-soft background, 1px ink border, and box-shadow: none",
    );
    assert(
        /\[data-visual-style="retro"\]\s*\{[\s\S]*?\.launcher-grid--library:not\(\[data-pointer-active\]\)\s+\.launcher-folder-item:not\(\.is-folder-drop-target\):hover\s+\.launcher-folder-surface\s*\{[^}]*background:\s*var\(--surface-soft\);/.test(
            launcherCss,
        ),
        "launcher.css must override retro library :not([data-pointer-active]) hover rule for non-drop-target folders",
    );
    assert(
        /@media\s*\(hover:\s*hover\)\s*and\s*\(pointer:\s*fine\)\s*\{\s*\[data-visual-style="retro"\]:not\(\[data-contrast="more"\]\)\s+\.launcher-grid--library\[data-pointer-active\]\s+\.launcher-folder-item:not\(\.is-folder-drop-target\):hover\s+\.launcher-folder-surface\s*\{[^}]*background:\s*var\(--surface-soft\);[^}]*background-image:\s*var\(--retro-dither-hover\);/.test(
            launcherCss,
        ),
        "launcher.css must gate retro dither hover rule with :not([data-contrast=\"more\"]) so retro HC keeps --surface-highlight on hover",
    );
    const hcFolderMatch = launcherCss.match(
        /\[data-visual-style="retro"\]\[data-contrast="more"\]\s+:is\(\s*\.launcher-folder-surface,\s*\.launcher-grid--library\s+\.launcher-folder-item\s+\.launcher-folder-surface\s*\)\s*\{([^}]*)\}/,
    );
    assert(
        hcFolderMatch !== null &&
            /border:\s*2px solid var\(--border-control\);/.test(
                hcFolderMatch[1],
            ) &&
            /box-shadow:\s*none;/.test(hcFolderMatch[1]) &&
            !/\bbackground\b/.test(hcFolderMatch[1]),
        "launcher.css must give retro HC folders (0,5,0) 2px border and box-shadow: none without overriding background",
    );
    const retroDropMatch = launcherCss.match(
        /\[data-visual-style="retro"\]\s+:is\(\s*\.launcher-tile\.is-folder-drop-target,\s*\.launcher-grid--library\s+\.launcher-tile\.is-folder-drop-target\s*\)\s+\.launcher-folder-surface\s*\{([^}]*)\}/,
    );
    assert(
        retroDropMatch !== null &&
            /background:\s*var\(--accent-subtle\);/.test(retroDropMatch[1]) &&
            /border-color:\s*var\(--accent\);/.test(retroDropMatch[1]),
        "launcher.css must preserve retro folder drop-target accent highlight at (0,5,0)",
    );
    assert(
        (hcFolderMatch.index ?? -1) < (retroDropMatch.index ?? -1),
        "launcher.css must place retro drop-target rule after retro HC folder rule so drop highlight wins in HC",
    );
    assert(
        /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{[\s\S]*?\[data-visual-style="retro"\]\s+:is\(\s*\.launcher-folder-surface,\s*\.launcher-folder-item--large\s+\.launcher-folder-surface,\s*\.launcher-grid--library\s+\.launcher-folder-surface\s*\)\s*\{[^}]*transition:\s*none;/.test(
            launcherCss,
        ),
        "launcher.css must match retro large/library folder specificity in prefers-reduced-motion",
    );

    for (const scheme of SCHEMES) {
        for (const highContrast of [false, true]) {
            const tokens = cascadeVisualTheme(
                "retro",
                scheme,
                "rose",
                highContrast,
            );
            const surfaceSoft = resolveColorValue(
                tokens,
                resolveToken(tokens, "--surface-soft"),
            );
            const canvas = resolveColorValue(
                tokens,
                resolveToken(tokens, "--apps-window-canvas"),
            );
            const muted = resolveColorValue(
                tokens,
                resolveToken(tokens, "--muted"),
            );
            const deltaSum = Math.abs(surfaceSoft[0] - canvas[0]) +
                Math.abs(surfaceSoft[1] - canvas[1]) +
                Math.abs(surfaceSoft[2] - canvas[2]);
            if (highContrast) {
                assert(
                    deltaSum > 0,
                    `retro/${scheme}/hc --surface-soft must differ from --apps-window-canvas`,
                );
            } else {
                assert(
                    deltaSum >= 15,
                    `retro/${scheme} --surface-soft must be distinct from --apps-window-canvas (deltaSum=${deltaSum})`,
                );
            }
            const ratio = contrast(muted, surfaceSoft);
            assert(
                ratio >= WCAG_AA_TEXT,
                `retro/${scheme}${highContrast ? "/hc" : ""} --muted on --surface-soft must meet WCAG AA (${ratio.toFixed(2)})`,
            );
        }
    }
});

test("vivid gallery matte framing links dock insets, keeps preview search framed, and styles library folders/actions", async () => {
    const wallpaperCss = await readFile(
        new URL("../components/wallpaper/wallpaper.css", import.meta.url),
        "utf8",
    );
    assert(
        /calc\(var\(--dock-inset-bottom,\s*0px\)\s*\+\s*12px\)/.test(
            wallpaperCss,
        ) &&
            /calc\(var\(--dock-inset-left,\s*0px\)\s*\+\s*12px\)/.test(
                wallpaperCss,
            ) &&
            /calc\(var\(--dock-inset-right,\s*0px\)\s*\+\s*12px\)/.test(
                wallpaperCss,
            ),
        "vivid gallery matte must expand margins using --dock-inset-* so the dock sits on matte paper",
    );
    assert(
        /calc\(var\(--dock-inset-bottom,\s*0px\)\s*\+\s*10px\)/.test(
            wallpaperCss,
        ),
        "vivid mobile gallery matte must reserve space for bottom dock",
    );
    assert(
        /\[data-visual-style="vivid"\]\s+\.wallpaper-stage\s+\.wallpaper-stage-context-preview\s+\.wallpaper-stage-context-preview__search-bar\s*\{[^}]*border:\s*1\.5px\s+solid\s+var\(--vivid-ink-border\)/.test(
            wallpaperCss,
        ),
        "vivid settings wallpaper preview search bar must keep a solid 1.5px ink border",
    );
    assert(
        /\[data-backdrop-polarity="light"\]\s+\.wallpaper-surface__image\s*\{[^}]*brightness\(0\.60\)/.test(
            wallpaperCss,
        ),
        "vivid dark mode high-key light wallpaper must gently dim to brightness(0.60)",
    );
    assert(
        /\.launcher-grid--library\s+\.launcher-folder-item:not\(\.is-folder-drop-target\)\s+\.launcher-folder-surface\s*\{[^}]*inset\s+0\s+0\s+0\s+1\.5px\s+var\(--vivid-ink-border\)/.test(
            launcherCss,
        ),
        "vivid library folder tiles must use a 1.5px solid ink border",
    );
    assert(
        /\.launcher-grid--library\s+\.launcher-action-cell\s+\.launcher-action-glyph[\s\S]*?border:\s*1\.5px\s+dashed\s+var\(--vivid-ink-border\)/.test(
            launcherCss,
        ),
        "vivid library add tile must match library specificity for 1.5px dashed ink border",
    );
    assert(
        /\.launcher-grid--library\s+\.launcher-action-cell\.webapp-icon:hover\s+\.launcher-action-glyph/.test(
            launcherCss,
        ),
        "vivid library add tile hover must use compound selector .launcher-action-cell.webapp-icon:hover",
    );
    assert(
        wallpaperCss.includes(
            '[data-theme="dark"]:not([data-contrast="more"]):not([data-visual-style="vivid"]) .wallpaper-stage[data-wallpaper-polarity="light"] .wallpaper-stage-context-preview__search-bar',
        ) &&
            wallpaperCss.includes(
                ':root:not([data-theme="dark"]):not([data-contrast="more"]):not([data-visual-style="vivid"]) .wallpaper-stage[data-wallpaper-polarity="dark"] .wallpaper-stage-context-preview__search-bar',
            ),
        "polarity preview search-bar overrides must exclude vivid so --vivid-canvas-shadow-md wins",
    );
});

function extractStyleBlocks(css: string, selectorToken: string): string[] {
    const clean = css.replace(/\/\*[\s\S]*?\*\//g, "");
    const blocks: string[] = [];
    let searchFrom = 0;
    while (searchFrom < clean.length) {
        const idx = clean.indexOf(selectorToken, searchFrom);
        if (idx === -1) break;
        const openBrace = clean.indexOf("{", idx);
        if (openBrace === -1) break;
        let headerStart = idx;
        while (
            headerStart > 0 &&
            clean[headerStart - 1] !== "{" &&
            clean[headerStart - 1] !== "}" &&
            clean[headerStart - 1] !== ";"
        ) {
            headerStart--;
        }
        let depth = 0;
        let pos = openBrace;
        for (; pos < clean.length; pos++) {
            if (clean[pos] === "{") depth++;
            else if (clean[pos] === "}") {
                depth--;
                if (depth === 0) break;
            }
        }
        if (depth === 0) {
            blocks.push(clean.slice(headerStart, pos + 1));
            searchFrom = pos + 1;
        } else {
            break;
        }
    }
    return blocks;
}

test("pebble desktop windows keep concentric 26px outer/inner shell radii and 20px floating-island corners", () => {
    assert(
        !documentsWorkspaceCss.includes("border-radius: 20px 0 0 20px"),
        "documents-workspace.css must not force asymmetric 20px 0 0 20px corners on .documents-editor-pane",
    );
    assert(
        !askWorkspaceCss.includes("border-radius: 20px 0 0 20px"),
        "ask-workspace.css must not force asymmetric 20px 0 0 20px corners on .ask-workspace",
    );
    const pebbleNotesBlocks = extractStyleBlocks(
        documentsWorkspaceCss,
        '[data-visual-style="pebble"]',
    );
    for (const block of pebbleNotesBlocks) {
        assert(
            !block.includes('.window-frame[data-window-id="notes"]'),
            "documents-workspace.css must not override desktop notes floating-island geometry for pebble",
        );
    }
    const pebbleAskBlocks = extractStyleBlocks(
        askWorkspaceCss,
        '[data-visual-style="pebble"]',
    );
    assert(
        pebbleAskBlocks.length > 0,
        "ask-workspace.css must contain at least one pebble style block",
    );
    for (const block of pebbleAskBlocks) {
        assert(
            !block.includes('.window-frame[data-window-id="ai"]'),
            "ask-workspace.css must not override desktop ai floating-island geometry for pebble",
        );
    }

    for (const scheme of SCHEMES) {
        const tokens = cascadeVisualTheme("pebble", scheme, "orange");
        assert(
            resolveToken(tokens, "--window-island-radius") === "20px",
            `pebble/${scheme} --window-island-radius must stay 20px`,
        );
        assert(
            resolveToken(tokens, "--window-island-inset") === "6px",
            `pebble/${scheme} --window-island-inset must resolve to 6px`,
        );
    }

    assert(
        !windowFrameCss.includes("calc(var(--radius-lg) - 1px)"),
        "window-frame.css must use --window-frame-inner-radius instead of hardcoded calc(var(--radius-lg) - 1px)",
    );

    assert(
        /\.window-frame\s*\{[\s\S]*?--window-frame-radius:\s*var\(--radius-lg\);[\s\S]*?--window-frame-inner-radius:\s*calc\(var\(--window-frame-radius\)\s*-\s*1px\);[\s\S]*?border-radius:\s*var\(--window-frame-radius\);/.test(
            windowFrameCss,
        ),
        "window-frame.css must define --window-frame-radius and --window-frame-inner-radius on .window-frame",
    );
    assert(
        /&:has\(\[data-window-fullscreen\]\)\s*\{[\s\S]*?--window-frame-radius:\s*0px;[\s\S]*?--window-frame-inner-radius:\s*0px;/.test(
            windowFrameCss,
        ),
        "window-frame.css must reset --window-frame-radius and --window-frame-inner-radius to 0px in fullscreen",
    );
    assert(
        /\.window-frame__titlebar\s*\{[\s\S]*?border-radius:\s*var\(--window-frame-inner-radius\)\s+var\(--window-frame-inner-radius\)\s+0\s+0;/.test(
            windowFrameCss,
        ),
        "window-frame.css must use --window-frame-inner-radius for .window-frame__titlebar",
    );
    assert(
        /\.window-frame__content\s*\{[\s\S]*?border-radius:\s*0\s+0\s+var\(--window-frame-inner-radius\)\s+var\(--window-frame-inner-radius\);/.test(
            windowFrameCss,
        ),
        "window-frame.css must use --window-frame-inner-radius for .window-frame__content",
    );
    assert(
        /\.window-frame__overlays\s*\{[\s\S]*?border-radius:\s*var\(--window-frame-inner-radius\);/.test(
            windowFrameCss,
        ),
        "window-frame.css must use --window-frame-inner-radius for .window-frame__overlays",
    );
    assert(
        /\[data-visual-style="pebble"\]:not\(\[data-contrast="more"\]\)\s+\.window-frame\s*\{[\s\S]*?&:not\(:has\(\[data-window-fullscreen\]\)\)\s*\{[\s\S]*?--window-frame-radius:\s*26px;[\s\S]*?--window-frame-inner-radius:\s*26px;[\s\S]*?border-radius:\s*var\(--window-frame-radius\);/.test(
            windowFrameCss,
        ),
        "window-frame.css must set 26px outer and inner radius for normal pebble windows",
    );
    assert(
        /\[data-visual-style="pebble"\]\[data-contrast="more"\]\s+\.window-frame:not\(:has\(\[data-window-fullscreen\]\)\)\s*\{[\s\S]*?--window-frame-radius:\s*26px;[\s\S]*?--window-frame-inner-radius:\s*calc\(26px\s*-\s*1\.5px\);[\s\S]*?border-radius:\s*var\(--window-frame-radius\);/.test(
            windowFrameCss,
        ),
        "window-frame.css must set 26px outer and calc(26px - 1.5px) inner radius for pebble high-contrast windows",
    );
});
