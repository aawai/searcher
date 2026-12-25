import { test } from "vitest";
import { assert, assertEquals, assertMatch, assertNotMatch } from "@std/assert";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
    LEICA_FILTER_MATRIX,
    NOCTURNE_SILVER_CURVES,
    NOCTURNE_SILVER_FILTER_IDS,
    NocturneSilverFilters,
} from "./nocturne-silver-filter.ts";

test("LEICA_FILTER_MATRIX preserves neutral monochrome weighting and alpha = 1", () => {
    assertEquals(LEICA_FILTER_MATRIX.length, 20);
    for (let row = 0; row < 3; row++) {
        const offset = row * 5;
        const rgbSum = LEICA_FILTER_MATRIX[offset] +
            LEICA_FILTER_MATRIX[offset + 1] +
            LEICA_FILTER_MATRIX[offset + 2];
        assert(
            Math.abs(rgbSum - 1) < 1e-6,
            `row ${row} RGB sum ${rgbSum} must equal 1`,
        );
        assertEquals(LEICA_FILTER_MATRIX[offset + 3], 0);
        assertEquals(LEICA_FILTER_MATRIX[offset + 4], 0);
    }
    assertEquals(LEICA_FILTER_MATRIX.slice(15), [0, 0, 0, 1, 0]);
});

test("NOCTURNE_SILVER_CURVES are strictly monotonic 11-step Zone System tables with bounded endpoints", () => {
    for (const [key, curve] of Object.entries(NOCTURNE_SILVER_CURVES)) {
        for (const channel of ["r", "g", "b"] as const) {
            const values = curve[channel];
            assertEquals(values.length, 11, `${key}.${channel} must have 11 steps`);
            for (let i = 0; i < values.length; i++) {
                assert(
                    values[i] >= 0 && values[i] <= 1,
                    `${key}.${channel}[${i}] out of [0,1]`,
                );
                if (i > 0) {
                    assert(
                        values[i] > values[i - 1],
                        `${key}.${channel}[${i}] must strictly increase`,
                    );
                }
            }
        }
    }
    // Light highlights anchor near baryta white (#F2EFE9).
    assert(NOCTURNE_SILVER_CURVES.light.r[10] >= 0.94);
    assert(NOCTURNE_SILVER_CURVES.light.b[10] >= 0.90);
    // Dark shadows anchor near carbon black (#11100F).
    assert(NOCTURNE_SILVER_CURVES.dark.r[0] <= 0.08);
    assert(NOCTURNE_SILVER_CURVES.dark.r[10] <= 0.74);
    // Dark highkey softly attenuates bright backdrops (<= 0.50).
    assert(NOCTURNE_SILVER_CURVES.darkHighkey.r[10] <= 0.50);
    assert(NOCTURNE_SILVER_CURVES.darkHighkey.g[10] <= 0.50);
    assert(NOCTURNE_SILVER_CURVES.darkHighkey.b[10] <= 0.50);
});

test("NocturneSilverFilters renders sRGB filters without display:none for WebKit compatibility", () => {
    const html = renderToStaticMarkup(createElement(NocturneSilverFilters));
    assertMatch(html, /data-testid="nocturne-silver-filters"/);
    assertMatch(html, /aria-hidden="true"/);
    assertNotMatch(html, /display:\s*none/i);
    for (const id of Object.values(NOCTURNE_SILVER_FILTER_IDS)) {
        assertMatch(html, new RegExp(`id="${id}"`));
    }
    const srgbMatches = html.match(/color-interpolation-filters="sRGB"/g) ?? [];
    assertEquals(srgbMatches.length, 3);
});
