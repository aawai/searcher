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
    light: buildSaturationMatrix(0.74),
    dark: buildSaturationMatrix(0.70),
    darkHighkey: buildSaturationMatrix(0.66),
} as const;

/**
 * 11-step (0..10) sRGB matte storybook tone curves.
 * Light lifts crushed blacks (~0.11) and softens peak white (~0.95) with a
 * subtle warm cream cast (R > G > B). Dark anchors shadows on velvet slate
 * (~0.08) and caps highlights (~0.64). darkHighkey smoothly tames bright
 * source photos (~0.44) without inversion.
 */
export const PEBBLE_CLAY_CURVES: Readonly<
    Record<keyof typeof PEBBLE_CLAY_FILTER_IDS, PebbleClayCurve>
> = {
    light: {
        r: [0.115, 0.175, 0.255, 0.348, 0.448, 0.550, 0.650, 0.742, 0.822, 0.892, 0.952],
        g: [0.110, 0.169, 0.248, 0.340, 0.439, 0.540, 0.639, 0.730, 0.809, 0.878, 0.937],
        b: [0.102, 0.159, 0.236, 0.326, 0.423, 0.522, 0.619, 0.708, 0.785, 0.852, 0.910],
    },
    dark: {
        r: [0.082, 0.118, 0.168, 0.230, 0.300, 0.372, 0.442, 0.506, 0.562, 0.608, 0.646],
        g: [0.082, 0.117, 0.166, 0.227, 0.296, 0.367, 0.435, 0.498, 0.553, 0.598, 0.635],
        b: [0.092, 0.128, 0.178, 0.240, 0.310, 0.381, 0.449, 0.511, 0.564, 0.607, 0.642],
    },
    darkHighkey: {
        r: [0.080, 0.108, 0.145, 0.188, 0.234, 0.280, 0.324, 0.362, 0.394, 0.420, 0.442],
        g: [0.080, 0.107, 0.143, 0.186, 0.231, 0.276, 0.319, 0.356, 0.388, 0.413, 0.434],
        b: [0.088, 0.116, 0.152, 0.195, 0.240, 0.285, 0.328, 0.365, 0.396, 0.420, 0.440],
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
