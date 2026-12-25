import { createElement } from "react";

export const PEBBLE_CLAY_FILTER_IDS = {
    light: "pebble-clay-light",
    dark: "pebble-clay-dark",
    darkHighkey: "pebble-clay-dark-highkey",
} as const;

export type PebbleClayChannelTable = readonly [
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
];

export interface PebbleClayCurve {
    readonly r: PebbleClayChannelTable;
    readonly g: PebbleClayChannelTable;
    readonly b: PebbleClayChannelTable;
}

/**
 * Stop-motion pastel color matrices (Rec.709 luma saturation attenuation).
 * Each RGB row sums to 1.0 so neutral greys stay balanced while harsh
 * digital saturation softens gently into warm clay / Morandi pastels.
 */
function buildSaturationMatrix(sat: number): readonly number[] {
    const inv = 1 - sat;
    const lr = inv * 0.2126;
    const lg = inv * 0.7152;
    const lb = inv * 0.0722;
    const round = (n: number) => Math.round(n * 10000) / 10000;
    return [
        round(lr + sat),
        round(lg),
        round(lb),
        0,
        0,
        round(lr),
        round(lg + sat),
        round(lb),
        0,
        0,
        round(lr),
        round(lg),
        round(lb + sat),
        0,
        0,
        0,
        0,
        0,
        1,
        0,
    ];
}

export const PEBBLE_CLAY_MATRICES = {
    light: buildSaturationMatrix(0.90),
    dark: buildSaturationMatrix(0.86),
    darkHighkey: buildSaturationMatrix(0.82),
} as const;

/**
 * 11-step (0..10) sRGB clear gouache tone curves.
 * Light preserves clean blacks (~0.015) and luminous highlights (~0.985) with a
 * subtle warm daylight cast (R > G > B). Dark anchors shadows on velvet slate
 * (~0.018) and softly caps highlights (~0.78). darkHighkey keeps bright source
 * photos comfortable at night (~0.64 peak, 62% dynamic range) without turning muddy.
 */
export const PEBBLE_CLAY_CURVES: Readonly<
    Record<keyof typeof PEBBLE_CLAY_FILTER_IDS, PebbleClayCurve>
> = {
    light: {
        r: [0.018, 0.112, 0.214, 0.320, 0.428, 0.534, 0.638, 0.736, 0.828, 0.912, 0.988],
        g: [0.016, 0.109, 0.210, 0.315, 0.422, 0.528, 0.631, 0.728, 0.820, 0.904, 0.980],
        b: [0.014, 0.104, 0.203, 0.306, 0.412, 0.517, 0.619, 0.715, 0.806, 0.889, 0.964],
    },
    dark: {
        r: [0.018, 0.088, 0.172, 0.264, 0.358, 0.450, 0.536, 0.614, 0.680, 0.736, 0.782],
        g: [0.018, 0.087, 0.170, 0.261, 0.354, 0.445, 0.530, 0.607, 0.673, 0.728, 0.774],
        b: [0.022, 0.094, 0.180, 0.272, 0.366, 0.458, 0.543, 0.620, 0.685, 0.739, 0.784],
    },
    darkHighkey: {
        r: [0.022, 0.076, 0.140, 0.212, 0.286, 0.360, 0.430, 0.494, 0.550, 0.598, 0.640],
        g: [0.022, 0.075, 0.138, 0.209, 0.282, 0.355, 0.424, 0.487, 0.542, 0.590, 0.632],
        b: [0.026, 0.081, 0.146, 0.218, 0.292, 0.365, 0.434, 0.497, 0.551, 0.598, 0.638],
    },
};

function renderClayFilter(key: keyof typeof PEBBLE_CLAY_FILTER_IDS) {
    const id = PEBBLE_CLAY_FILTER_IDS[key];
    const matrix = PEBBLE_CLAY_MATRICES[key];
    const curve = PEBBLE_CLAY_CURVES[key];
    return createElement(
        "filter",
        {
            key: id,
            id,
            colorInterpolationFilters: "sRGB",
        },
        createElement("feColorMatrix", {
            type: "matrix",
            values: matrix.join(" "),
        }),
        createElement(
            "feComponentTransfer",
            null,
            createElement("feFuncR", {
                type: "table",
                tableValues: curve.r.join(" "),
            }),
            createElement("feFuncG", {
                type: "table",
                tableValues: curve.g.join(" "),
            }),
            createElement("feFuncB", {
                type: "table",
                tableValues: curve.b.join(" "),
            }),
        ),
    );
}

/**
 * Single-instance hidden SVG filter definitions for Soft Pebble stop-motion
 * pastel wallpaper grading. Mounted only when `visualStyle === "pebble"` and
 * high-contrast mode is off. Uses sr-only/0x0 (never `display: none`) so
 * Safari/iOS WebKit keeps `url(#...)` filter references active.
 */
export function PebbleClayFilters() {
    return createElement(
        "svg",
        {
            width: 0,
            height: 0,
            "aria-hidden": "true",
            focusable: "false",
            className: "sr-only pointer-events-none fixed",
            "data-testid": "pebble-clay-filters",
        },
        createElement(
            "defs",
            null,
            renderClayFilter("light"),
            renderClayFilter("dark"),
            renderClayFilter("darkHighkey"),
        ),
    );
}
