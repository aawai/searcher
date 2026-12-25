import { createElement } from "react";

export const NOCTURNE_SILVER_FILTER_IDS = {
    light: "nocturne-silver-light",
    dark: "nocturne-silver-dark",
    darkHighkey: "nocturne-silver-dark-highkey",
} as const;

export type NocturneSilverChannelTable = readonly [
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

export interface NocturneSilverCurve {
    readonly r: NocturneSilverChannelTable;
    readonly g: NocturneSilverChannelTable;
    readonly b: NocturneSilverChannelTable;
}

/**
 * Leica yellow-orange optical monochrome weighting (0.34 R + 0.56 G + 0.10 B):
 * gently deepens skies and lifts architectural/portrait midtones vs flat luma.
 */
export const LEICA_FILTER_MATRIX = [
    0.34,
    0.56,
    0.1,
    0,
    0,
    0.34,
    0.56,
    0.1,
    0,
    0,
    0.34,
    0.56,
    0.1,
    0,
    0,
    0,
    0,
    0,
    1,
    0,
] as const;

export const LEICA_FILTER_MATRIX_ATTR = LEICA_FILTER_MATRIX.join(" ");

/**
 * 11-step Zone System (0..X) sRGB split-tone curves.
 * Light anchors highlights on baryta white (#F2EFE9); dark anchors shadows on
 * carbon darkroom black (#11100F); darkHighkey caps bright source backdrops
 * softly without inversion.
 */
export const NOCTURNE_SILVER_CURVES: Readonly<
    Record<keyof typeof NOCTURNE_SILVER_FILTER_IDS, NocturneSilverCurve>
> = {
    light: {
        r: [0.075, 0.118, 0.188, 0.285, 0.402, 0.53, 0.654, 0.762, 0.848, 0.908, 0.949],
        g: [0.072, 0.115, 0.184, 0.28, 0.396, 0.522, 0.646, 0.752, 0.838, 0.896, 0.937],
        b: [0.068, 0.11, 0.178, 0.273, 0.388, 0.512, 0.634, 0.738, 0.822, 0.876, 0.914],
    },
    dark: {
        r: [0.067, 0.095, 0.14, 0.205, 0.285, 0.375, 0.465, 0.548, 0.618, 0.675, 0.72],
        g: [0.063, 0.091, 0.135, 0.199, 0.278, 0.366, 0.454, 0.535, 0.604, 0.658, 0.7],
        b: [0.059, 0.086, 0.129, 0.191, 0.268, 0.354, 0.439, 0.516, 0.581, 0.632, 0.67],
    },
    darkHighkey: {
        r: [0.067, 0.088, 0.122, 0.168, 0.22, 0.275, 0.328, 0.376, 0.418, 0.452, 0.48],
        g: [0.063, 0.084, 0.118, 0.162, 0.213, 0.266, 0.317, 0.363, 0.402, 0.434, 0.46],
        b: [0.059, 0.079, 0.112, 0.155, 0.204, 0.255, 0.304, 0.347, 0.384, 0.414, 0.44],
    },
};

function renderSilverFilter(
    key: keyof typeof NOCTURNE_SILVER_FILTER_IDS,
) {
    const id = NOCTURNE_SILVER_FILTER_IDS[key];
    const curve = NOCTURNE_SILVER_CURVES[key];
    return createElement(
        "filter",
        {
            key: id,
            id,
            colorInterpolationFilters: "sRGB",
        },
        createElement("feColorMatrix", {
            type: "matrix",
            values: LEICA_FILTER_MATRIX_ATTR,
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
 * Single-instance hidden SVG filter definitions for Nocturne V3.1 silver-gelatin
 * wallpaper development. Mounted only when `visualStyle === "nocturne"` and
 * high-contrast mode is off. Uses sr-only/0x0 (never `display: none`) so
 * Safari/iOS WebKit keeps `url(#...)` filter references active.
 */
export function NocturneSilverFilters() {
    return createElement(
        "svg",
        {
            width: 0,
            height: 0,
            "aria-hidden": "true",
            focusable: "false",
            className: "sr-only pointer-events-none fixed",
            "data-testid": "nocturne-silver-filters",
        },
        createElement(
            "defs",
            null,
            renderSilverFilter("light"),
            renderSilverFilter("dark"),
            renderSilverFilter("darkHighkey"),
        ),
    );
}
