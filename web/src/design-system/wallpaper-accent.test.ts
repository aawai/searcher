import { test } from "vitest";
import { assert, assertEquals } from "@std/assert";
import {
    cascadeTheme,
    cascadeVisualTheme,
    compositeRgb,
    contrast,
    declarations,
    hex,
    linearizeChannel,
    parsePercentage,
    resolveToken,
    type Rgb,
    type Scheme,
} from "./test-helpers.ts";
import {
    type AccentPalette,
    type AccentVisualStyle,
    classifyMastheadBackdrop,
    deriveWallpaperAccent,
    type HighContrastAccent,
    oklchToSrgb,
    protectMuddyYellowHue,
    resolveBackdropPolarity,
    resolveMastheadBackdrop,
    resolveStyledWallpaperAccent,
    srgbToOklch,
    wallpaperDarkTone,
    type WallpaperPixels,
} from "./wallpaper-accent.ts";
import { compactWallpaperAccent } from "../app/appearance-first-frame.ts";

type Rgba = readonly [number, number, number, number];

const mix = (accent: Rgb, pct: number, base: Rgb): Rgb =>
    compositeRgb(accent, pct / 100, base);

/** The same pairs `web/e2e/accent-contrast.test.ts` checks for the nine presets. */
function contrastFailures(theme: Scheme, palette: AccentPalette): string[] {
    const tokens = cascadeTheme({
        label: theme,
        scheme: theme,
        highContrast: false,
    });
    const surface = hex(tokens.get("--surface")!);
    const accent = hex(palette.accent);
    const soft = mix(
        accent,
        parsePercentage(tokens.get("--accent-soft-mix")!),
        surface,
    );
    // Balanced readability mask followed by the unchanged masthead veil.
    // Black is the light theme's least favourable wallpaper; dimmed white
    // is the dark theme's least favourable wallpaper.
    const background = hex(tokens.get("--background")!);
    const wallpaper = theme === "light" ? 0 : 255 * 0.55;
    const veil = theme === "light" ? 0.66 : 0.5;
    const backdrop = background.map((channel) =>
        channel * veil + (1 - veil) * (channel * 0.24 + wallpaper * 0.76)
    ) as unknown as Rgb;
    const fg = hex(palette.foreground);
    const checks: [string, Rgb, Rgb, number][] = [
        ["masthead accent text on veil", hex(palette.masthead), backdrop, 4.5],
        ["accent text on surface", accent, surface, 4.5],
        ["foreground on accent", fg, accent, 4.5],
        ["foreground on hover", fg, hex(palette.hover), 4.5],
        ["foreground on active", fg, hex(palette.active), 4.5],
        ["accent text on accent-soft", accent, soft, 4.5],
        ["focus ring on background", accent, background, 3],
        ["focus ring on surface", accent, surface, 3],
        [
            "focus ring on soft surface",
            accent,
            hex(tokens.get("--surface-soft")!),
            3,
        ],
    ];
    return checks.flatMap(([label, a, b, minimum]) => {
        const ratio = contrast(a, b);
        return ratio >= minimum
            ? []
            : [`${theme} ${label}: ${ratio.toFixed(2)}:1 < ${minimum}:1`];
    });
}

/**
 * High contrast themes, against the live `[data-contrast="more"]` tokens:
 * accent text 7:1 on every neutral surface, 4.5:1 on its tints, and the
 * fixed foreground 4.5:1 on the three fills.
 */
function highContrastFailures(
    theme: Scheme,
    palette: HighContrastAccent,
): string[] {
    const tokens = cascadeTheme({
        label: `${theme}-hc`,
        scheme: theme,
        highContrast: true,
    });
    const foreground = declarations(
        '[data-contrast="more"],\n[data-contrast="more"] [data-accent]',
    ).get("--accent-foreground")!.match(/^light-dark\(([^,]+), ([^)]+)\)$/)!;
    const color = (name: string) => hex(resolveToken(tokens, name));
    const accent = hex(palette.accent);
    const checks: [string, Rgb, number][] = [
        ...[
            "--background",
            "--surface",
            "--surface-soft",
            "--surface-highlight",
            "--surface-grouped-canvas",
            "--surface-l3",
        ].map((name): [string, Rgb, number] => [name, color(name), 7]),
        [
            "--accent-soft",
            mix(
                accent,
                parsePercentage(tokens.get("--accent-soft-mix")!),
                color("--surface"),
            ),
            4.5,
        ],
        [
            "--accent-subtle",
            mix(
                accent,
                parsePercentage(tokens.get("--accent-subtle-mix")!),
                color("--surface-soft"),
            ),
            4.5,
        ],
    ];
    const fill = hex(foreground[theme === "light" ? 1 : 2]);
    return [
        ...checks.flatMap(([surface, rgb, minimum]) => {
            const ratio = contrast(accent, rgb);
            return ratio >= minimum ? [] : [
                `${theme} high contrast accent on ${surface}: ${
                    ratio.toFixed(2)
                }:1 < ${minimum}:1`,
            ];
        }),
        ...(["accent", "hover", "active"] as const).flatMap((slot) => {
            const ratio = contrast(fill, hex(palette[slot]));
            return ratio >= 4.5 ? [] : [
                `${theme} high contrast text on ${slot}: ${
                    ratio.toFixed(2)
                }:1 < 4.5:1`,
            ];
        }),
    ];
}

function makePixels(
    width: number,
    height: number,
    pixelAt: (x: number, y: number, i: number) => Rgba,
): WallpaperPixels {
    const data = new Uint8ClampedArray(width * height * 4);
    for (let y = 0, i = 0; y < height; y++) {
        for (let x = 0; x < width; x++, i++) {
            data.set(pixelAt(x, y, i), i * 4);
        }
    }
    return { width, height, data };
}

const solid = (rgb: Rgb, width = 8, height = 8): WallpaperPixels =>
    makePixels(width, height, () => [...rgb, 255]);

const split = (
    left: Rgb,
    right: Rgb,
    width = 16,
    height = 8,
): WallpaperPixels =>
    makePixels(width, height, (x) => [...(x < width / 2 ? left : right), 255]);

/** Deterministic xorshift noise so "photo" fixtures are stable across runs. */
function noise(seed: number): () => number {
    let state = seed;
    return () => {
        state ^= state << 13;
        state ^= state >>> 17;
        state ^= state << 5;
        return ((state >>> 0) % 1000) / 1000;
    };
}

/** Sky over grass: hue bands with per-pixel jitter, like a downsampled photo. */
function landscape(width = 48, height = 32): WallpaperPixels {
    const random = noise(7);
    return makePixels(width, height, (_x, y) => {
        const base: Rgb = y < height * 0.6 ? [110, 165, 225] : [70, 130, 55];
        const jitter = (random() - 0.5) * 40;
        return [base[0] + jitter, base[1] + jitter, base[2] + jitter, 255];
    });
}

/** OKLCH hue of an sRGB colour, in degrees. */
function hueOf(value: string): number {
    const [r, g, b] = hex(value).map(linearizeChannel);
    const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
    const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
    const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
    const a = 1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s;
    const bb = 0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s;
    return (Math.atan2(bb, a) * 180 / Math.PI + 360) % 360;
}

function hueDistance(a: number, b: number): number {
    const d = Math.abs(a - b) % 360;
    return d > 180 ? 360 - d : d;
}

function isNeutral(value: string): boolean {
    const [r, g, b] = hex(value);
    return Math.max(r, g, b) - Math.min(r, g, b) <= 6;
}

const FIXTURES: readonly [string, WallpaperPixels][] = [
    ["pure black", solid([0, 0, 0])],
    ["pure white", solid([255, 255, 255])],
    ["mid grey", solid([128, 128, 128])],
    ["saturated red", solid([255, 0, 0])],
    ["saturated yellow", solid([255, 255, 0])],
    ["saturated green", solid([0, 255, 0])],
    ["saturated cyan", solid([0, 255, 255])],
    ["saturated blue", solid([0, 0, 255])],
    ["saturated magenta", solid([255, 0, 255])],
    ["neon orange", solid([255, 120, 0])],
    ["pastel lilac", solid([230, 220, 245])],
    ["deep navy", solid([8, 16, 60])],
    ["landscape photo", landscape()],
    ["red and blue halves", split([220, 30, 30], [30, 60, 220])],
];

for (const [name, pixels] of FIXTURES) {
    test(`wallpaper accent ${name}: light and dark palettes hold primary text 4.5:1 and focus ring 3:1`, () => {
        const derived = deriveWallpaperAccent(pixels);
        assertEquals([
            ...contrastFailures("light", derived.light),
            ...contrastFailures("dark", derived.dark),
        ], []);
    });
    test(`wallpaper accent ${name}: high contrast pair holds accent text 7:1 on high contrast surfaces`, () => {
        const { highContrast } = deriveWallpaperAccent(pixels);
        assertEquals([
            ...highContrastFailures("light", highContrast.light),
            ...highContrastFailures("dark", highContrast.dark),
        ], []);
    });
}

test("wallpaper accent: the same wallpaper always yields the same palette", () => {
    assertEquals(
        deriveWallpaperAccent(landscape()),
        deriveWallpaperAccent(landscape()),
    );
});

test("wallpaper accent: the palette keeps the wallpaper's dominant hue", () => {
    for (
        const rgb of [
            [200, 40, 40],
            [40, 150, 60],
            [40, 80, 200],
            [230, 140, 30],
            [140, 60, 200],
        ] as const
    ) {
        const source = `#${
            rgb.map((v) => v.toString(16).padStart(2, "0")).join("")
        }`;
        const derived = deriveWallpaperAccent(solid(rgb));
        for (
            const [theme, accent] of [
                ["light", derived.light.accent],
                ["dark", derived.dark.accent],
                ["high contrast light", derived.highContrast.light.accent],
                ["high contrast dark", derived.highContrast.dark.accent],
            ]
        ) {
            const distance = hueDistance(hueOf(accent), hueOf(source));
            assert(
                distance <= 20,
                `${source} ${theme} accent ${accent} drifts ${
                    distance.toFixed(1)
                }°`,
            );
        }
    }
});

const HUE_CASES: ReadonlyArray<
    readonly [string, () => WallpaperPixels, string]
> = [
    [
        "a mostly blue sky photo yields a blue accent",
        () => landscape(),
        "#6ea5e1",
    ],
    [
        "centre-grey frame with coloured border still picks the border hue",
        () =>
            makePixels(
                40,
                40,
                (x, y) =>
                    x >= 10 && x < 30 && y >= 10 && y < 30
                        ? [140, 140, 140, 255]
                        : [40, 110, 210, 255],
            ),
        "#286ed2",
    ],
    [
        "mostly white wallpaper with small edge red accents picks red",
        // ~4% red accent along the top-right corner; rest is pure white.
        () =>
            makePixels(
                50,
                50,
                (x, y) =>
                    x >= 40 && y < 10
                        ? [220, 40, 40, 255]
                        : [255, 255, 255, 255],
            ),
        "#dc2828",
    ],
    [
        "centre soft-weighting favours centre subject over equal-area border",
        // Centre ~50% area (28x28 = 784px) is blue; outer ~50% (816px) is red.
        () =>
            makePixels(
                40,
                40,
                (x, y) =>
                    x >= 6 && x < 34 && y >= 6 && y < 34
                        ? [35, 90, 215, 255]
                        : [215, 45, 45, 255],
            ),
        "#235ad7",
    ],
    [
        "large muted slate-blue backdrop resists small saturated red accent",
        // 85% muted slate-blue (low chroma ~0.06), 15% saturated red noise.
        () =>
            makePixels(
                40,
                40,
                (_x, _y, i) =>
                    i % 20 < 3 ? [230, 30, 30, 255] : [115, 130, 155, 255],
            ),
        "#73829b",
    ],
    [
        "a small saturated subject on grey still sets the hue",
        // 10% of the frame is orange; the rest is neutral grey.
        () =>
            makePixels(
                20,
                20,
                (_x, _y, i) =>
                    i % 10 === 0 ? [240, 130, 20, 255] : [120, 120, 120, 255],
            ),
        "#f08214",
    ],
    [
        "transparent pixels do not vote",
        // A fully transparent red pixel block must not pull the hue toward red.
        () =>
            makePixels(
                8,
                8,
                (_x, _y, i) => i < 40 ? [255, 0, 0, 0] : [30, 160, 60, 255],
            ),
        "#1ea03c",
    ],
];

for (const [name, buildPixels, expectedHex] of HUE_CASES) {
    test(`wallpaper accent: ${name}`, () => {
        const derived = deriveWallpaperAccent(buildPixels());
        assert(
            hueDistance(hueOf(derived.light.accent), hueOf(expectedHex)) <= 20,
        );
    });
}

test("wallpaper accent: black, white and grey wallpapers yield a neutral accent", () => {
    for (const rgb of [[0, 0, 0], [255, 255, 255], [128, 128, 128]] as const) {
        const derived = deriveWallpaperAccent(solid(rgb));
        for (const theme of ["light", "dark"] as const) {
            assert(isNeutral(derived[theme].accent), `${rgb} ${theme}`);
        }
    }
});

test("wallpaper darkTone: records perceptual lightness and ambient glow pair", () => {
    assert(wallpaperDarkTone(solid([250, 250, 250])).lightness > 0.9);
    assert(wallpaperDarkTone(solid([18, 20, 24])).lightness < 0.25);
});

test("wallpaper darkTone: fully transparent images fall back to balanced defaults and remain deterministic", () => {
    const empty = { width: 4, height: 4, data: new Uint8ClampedArray(64) };
    assertEquals(wallpaperDarkTone(empty), {
        lightness: 0.5,
        ambientPrimary: "#262d42",
        ambientSecondary: "#1b1d2e",
    });
    assertEquals(
        deriveWallpaperAccent(landscape()).darkTone,
        deriveWallpaperAccent(landscape()).darkTone,
    );
});

test("wallpaper darkTone: dual-color wallpaper extracts distinct ambientPrimary and ambientSecondary hues", () => {
    const tone = wallpaperDarkTone(split([225, 58, 82], [42, 112, 228], 12, 8));
    assert(/^#[0-9a-f]{6}$/.test(tone.ambientPrimary));
    assert(/^#[0-9a-f]{6}$/.test(tone.ambientSecondary));
    assert(tone.ambientPrimary !== tone.ambientSecondary);
});

test("wallpaper accent: pale white-backdrop illustration with ~2.5% pastel rose blush extracts rose hue instead of neutral grey", () => {
    // ~2.5% centered subtle rose blush ([245, 212, 216], OKLCH C ≈ 0.032)
    const pixels = makePixels(
        40,
        40,
        (x, y) =>
            x >= 18 && x < 26 && y >= 18 && y < 23
                ? [245, 212, 216, 255]
                : [252, 252, 252, 255],
    );
    const derived = deriveWallpaperAccent(pixels);
    assert(
        derived.seed.chroma > 0,
        `expected pastel blush to avoid neutral collapse, got seed=${
            JSON.stringify(derived.seed)
        }`,
    );
    assert(
        hueDistance(hueOf(derived.dark.accent), hueOf("#f5d4d8")) <= 25,
        `expected rose hue near #f5d4d8, got ${derived.dark.accent}`,
    );
});

test("topBand: samples top 16% lightness independently from the bottom of the frame", () => {
    const pixels = makePixels(10, 20, (_x, y) => {
        const v = y < 4 ? 248 : 16;
        return [v, v, v, 255];
    });
    const derived = deriveWallpaperAccent(pixels);
    assert(derived.topBand.lightness > 0.95);
    assertEquals(derived.topBand.spread, 0);
});

test("topEdgeColor: samples top 8% OKLab mean, falls back to opaque frame, and returns null when fully transparent", () => {
    // Solid colour matches closely.
    const solid = makePixels(10, 20, () => [58, 95, 140, 255]);
    assertEquals(deriveWallpaperAccent(solid).topEdgeColor, "#3a5f8c");

    // Split image samples top 8% (rows 0..1 of height 25 => ceil(2) = 2 rows).
    const split = makePixels(10, 25, (_x, y) => {
        return y < 2 ? [40, 120, 200, 255] : [220, 60, 40, 255];
    });
    assertEquals(deriveWallpaperAccent(split).topEdgeColor, "#2878c8");

    // Transparent top band falls back to opaque pixels elsewhere in the frame.
    const transparentTop = makePixels(10, 25, (_x, y) => {
        return y < 4 ? [0, 0, 0, 0] : [200, 80, 50, 255];
    });
    assertEquals(
        deriveWallpaperAccent(transparentTop).topEdgeColor,
        "#c85032",
    );

    // Fully transparent frame returns null.
    const empty = makePixels(10, 10, () => [0, 0, 0, 0]);
    assertEquals(deriveWallpaperAccent(empty).topEdgeColor, null);
});

test("resolveBackdropPolarity: switches ink polarity across light/dark schemes with hysteresis deadband", () => {
    const cases: ReadonlyArray<readonly [Scheme, number | null, Scheme]> = [
        ["dark", null, "dark"],
        ["light", null, "light"],
        ["dark", 0.58, "light"],
        ["dark", 0.57, "dark"],
        ["light", 0.50, "dark"],
        ["light", 0.51, "light"],
    ];
    for (const [scheme, lightness, expected] of cases) {
        assertEquals(resolveBackdropPolarity({ scheme, lightness }), expected);
    }
});

test("resolveMastheadBackdrop & classifyMastheadBackdrop: classifies polarity and clean/textured/contrast tiers", () => {
    const resolveCases: ReadonlyArray<
        readonly [Scheme, [number, number] | null, Scheme, string]
    > = [
        // Missing/unreadable band defaults safely to scheme polarity + textured.
        ["light", null, "light", "textured"],
        ["dark", null, "dark", "textured"],
        // Bright clean background in dark scheme flips polarity to light + clean (zero dark cushion).
        ["dark", [0.90, 0.03], "light", "clean"],
        // Dark night sky in light scheme flips polarity to dark + clean (zero white cushion).
        ["light", [0.20, 0.05], "dark", "clean"],
    ];
    for (const [scheme, band, polarity, tone] of resolveCases) {
        assertEquals(
            resolveMastheadBackdrop({
                scheme,
                band: band ? { lightness: band[0], spread: band[1] } : null,
            }),
            { polarity, tone },
        );
    }

    const classifyCases: ReadonlyArray<
        readonly [Scheme, number, number, string]
    > = [
        // Mid-tone grey -> textured.
        ["light", 0.65, 0.04, "textured"],
        // Bright textured/striped wallpaper -> never drops into cushion-free clean.
        ["light", 0.78, 0.10, "textured"],
        ["light", 0.76, 0.24, "contrast"],
        // Busy high-clutter texture -> contrast.
        ["dark", 0.52, 0.26, "contrast"],
        ["light", 0.60, 0.25, "contrast"],
    ];
    for (const [scheme, lightness, spread, expected] of classifyCases) {
        assertEquals(
            classifyMastheadBackdrop({ scheme, band: { lightness, spread } }),
            expected,
        );
    }
});

test("srgbToOklch & oklchToSrgb: round-trips in-gamut colors and clamps out-of-gamut chroma", () => {
    const samples: Rgb[] = [
        [29, 29, 31],
        [190, 18, 60],
        [10, 102, 194],
        [244, 244, 245],
    ];
    for (const [r, g, b] of samples) {
        const [L, C, H] = srgbToOklch(r, g, b);
        const [rr, rg, rb] = oklchToSrgb(L, C, H);
        assert(Math.abs(rr - r) <= 1, `r mismatch: ${rr} vs ${r}`);
        assert(Math.abs(rg - g) <= 1, `g mismatch: ${rg} vs ${g}`);
        assert(Math.abs(rb - b) <= 1, `b mismatch: ${rb} vs ${b}`);
    }
    for (const ch of oklchToSrgb(0.65, 0.5, 145)) {
        assert(Number.isInteger(ch) && ch >= 0 && ch <= 255);
    }
});

test("protectMuddyYellowHue: strictly monotonic, identity outside [74, 136], and shifts yellow wallpapers toward warm amber", () => {
    for (let h = 0; h < 359; h++) {
        assert(
            protectMuddyYellowHue(h + 1) > protectMuddyYellowHue(h),
            `expected strict monotonicity at ${h}°`,
        );
    }
    for (const h of [0, 30, 60, 74, 136, 180, 240, 359]) {
        assertEquals(protectMuddyYellowHue(h), h);
    }
    for (
        const [name, rgb] of [
            ["pure yellow", [255, 255, 0]],
            ["gold", [255, 210, 40]],
        ] as const
    ) {
        const derived = deriveWallpaperAccent(solid(rgb));
        const [r, g] = hex(derived.light.accent);
        const sourceHex = `#${
            rgb.map((v) => v.toString(16).padStart(2, "0")).join("")
        }`;
        const distance = hueDistance(
            hueOf(derived.light.accent),
            hueOf(sourceHex),
        );
        assert(
            r > g + 10,
            `${name} light accent ${derived.light.accent} should shift warm amber (R > G + 10)`,
        );
        assert(
            distance <= 20,
            `${name} light accent ${derived.light.accent} drifted ${
                distance.toFixed(1)
            }°`,
        );
        assertEquals(contrastFailures("light", derived.light), []);
    }
});

const QUADRANT_SAMPLES: readonly Rgb[] = [
    [220, 40, 40],
    [230, 130, 30],
    [210, 190, 30],
    [60, 180, 60],
    [30, 170, 150],
    [40, 110, 220],
    [90, 70, 210],
    [190, 60, 170],
    [120, 120, 120],
    [20, 30, 50],
    [240, 230, 200],
];

function assertPaletteMeetsLiveStyleSurfaces(
    style: AccentVisualStyle,
    scheme: Scheme,
    palette: AccentPalette,
    label: string,
): void {
    const tokens = cascadeVisualTheme(style, scheme, "wallpaper");
    const accent = hex(palette.accent);
    const fg = hex(palette.foreground);
    const surface = hex(resolveToken(tokens, "--surface"));
    const bg = hex(resolveToken(tokens, "--background"));
    const soft = hex(resolveToken(tokens, "--surface-soft"));
    const softMix = parsePercentage(resolveToken(tokens, "--accent-soft-mix"));
    const accentSoft = mix(accent, softMix, surface);
    assert(
        contrast(accent, surface) >= 4.5,
        `${label} accent on --surface`,
    );
    assert(
        contrast(accent, accentSoft) >= 4.5,
        `${label} accent on --accent-soft`,
    );
    for (const slot of ["accent", "hover", "active"] as const) {
        assert(
            contrast(fg, hex(palette[slot])) >= 4.5,
            `${label} fg on ${slot}`,
        );
    }
    assert(
        contrast(accent, bg) >= 3,
        `${label} ring on --background`,
    );
    assert(
        contrast(accent, soft) >= 3,
        `${label} ring on --surface-soft`,
    );
    if (style === "retro") {
        for (
            const extraToken of [
                "--surface-titlebar",
                "--surface-l3",
            ] as const
        ) {
            const extra = hex(resolveToken(tokens, extraToken));
            assert(
                contrast(accent, extra) >= 4.5,
                `${label} accent on ${extraToken}`,
            );
        }
    }
}

test("wallpaper accent satisfies WCAG AA across vivid, nocturne, and retro live surfaces", () => {
    const quadrantStyles = ["vivid", "nocturne", "retro"] as const;
    for (const [r, g, b] of QUADRANT_SAMPLES) {
        const derived = deriveWallpaperAccent(solid([r, g, b], 16, 16));
        for (const style of quadrantStyles) {
            for (const scheme of ["light", "dark"] as const) {
                assertPaletteMeetsLiveStyleSurfaces(
                    style,
                    scheme,
                    derived[scheme],
                    `${style}/${scheme} RGB(${r},${g},${b})`,
                );
            }
        }
    }
});

test("resolveStyledWallpaperAccent: adapts chroma/foreground for nocturne and retro while keeping standard/vivid vibrant and WCAG AA across live surfaces", () => {
    const styles: readonly AccentVisualStyle[] = [
        "standard",
        "vivid",
        "nocturne",
        "retro",
    ];
    for (const [r, g, b] of QUADRANT_SAMPLES) {
        const base = deriveWallpaperAccent(solid([r, g, b], 16, 16));
        for (const style of styles) {
            const styled = resolveStyledWallpaperAccent(base, style);
            for (const scheme of ["light", "dark"] as const) {
                const palette = styled[scheme];
                assertPaletteMeetsLiveStyleSurfaces(
                    style,
                    scheme,
                    palette,
                    `${style}/${scheme} RGB(${r},${g},${b})`,
                );
                if (style === "nocturne") {
                    const [, chroma] = srgbToOklch(...hex(palette.accent));
                    assert(
                        chroma <= 0.13,
                        `nocturne/${scheme} RGB(${r},${g},${b}) chroma ${
                            chroma.toFixed(3)
                        } > 0.13`,
                    );
                    assertEquals(
                        palette.foreground.toLowerCase(),
                        scheme === "light" ? "#faf7f1" : "#110f0e",
                    );
                }
                if (style === "retro") {
                    assertEquals(
                        palette.foreground.toLowerCase(),
                        scheme === "light" ? "#ffffff" : "#07080a",
                    );
                }
            }
        }
    }

    const saturatedRed = deriveWallpaperAccent(solid([220, 40, 40], 16, 16));
    const stdLightChroma = srgbToOklch(...hex(saturatedRed.light.accent))[1];
    assert(
        stdLightChroma >= 0.17,
        `expected standard light chroma >= 0.17 for vibrant red wallpaper, got ${
            stdLightChroma.toFixed(3)
        }`,
    );

    const compactNocturne = compactWallpaperAccent(
        resolveStyledWallpaperAccent(saturatedRed, "nocturne"),
    );
    assert(compactNocturne !== null);
    const bytes = new TextEncoder().encode(
        JSON.stringify(compactNocturne),
    ).length;
    assert(
        bytes <= 350,
        `expected compact nocturne wallpaper accent <= 350B, got ${bytes}B`,
    );
});
