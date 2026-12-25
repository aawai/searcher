import { renderToStaticMarkup } from "react-dom/server";
import { assert, assertEquals } from "@std/assert";
import { test } from "vitest";
import {
    PEBBLE_CLAY_CURVES,
    PEBBLE_CLAY_FILTER_IDS,
    PEBBLE_CLAY_MATRICES,
    PebbleClayFilters,
} from "./pebble-clay-filter.ts";

test("PebbleClayFilters renders 3 sRGB SVG filters without display:none", () => {
    const html = renderToStaticMarkup(PebbleClayFilters());
    assert(html.includes('data-testid="pebble-clay-filters"'));
    assert(!html.includes("display:none"));
    assert(html.includes("sr-only"));
    for (const id of Object.values(PEBBLE_CLAY_FILTER_IDS)) {
        assert(html.includes(`id="${id}"`), `missing filter id ${id}`);
    }
    const srgbMatches = html.match(/color-interpolation-filters="sRGB"/g) ?? [];
    assertEquals(srgbMatches.length, 3);
});

test("PEBBLE_CLAY_MATRICES preserve neutral grey balance (RGB row sums = 1.0)", () => {
    for (const [name, matrix] of Object.entries(PEBBLE_CLAY_MATRICES)) {
        assertEquals(matrix.length, 20, `${name} matrix length`);
        for (const row of [0, 1, 2]) {
            const offset = row * 5;
            const sum = matrix[offset] + matrix[offset + 1] + matrix[offset + 2];
            assert(
                Math.abs(sum - 1) < 0.002,
                `${name} row ${row} sum ${sum} != 1`,
            );
            assertEquals(matrix[offset + 3], 0);
            assertEquals(matrix[offset + 4], 0);
        }
    }
});

test("PEBBLE_CLAY_CURVES are strictly monotonic 11-step tables with darkHighkey < dark < light peak", () => {
    for (const [name, curve] of Object.entries(PEBBLE_CLAY_CURVES)) {
        for (const ch of ["r", "g", "b"] as const) {
            const table = curve[ch];
            assertEquals(table.length, 11, `${name}.${ch} length`);
            for (let i = 1; i < table.length; i++) {
                assert(
                    table[i] > table[i - 1],
                    `${name}.${ch} must increase strictly at index ${i}`,
                );
            }
            assert(
                table[0] <= 0.03 && table[10] <= 0.995,
                `${name}.${ch} clear gouache bounds out of range (${table[0]}..${table[10]})`,
            );
        }
    }
    assert(
        PEBBLE_CLAY_CURVES.darkHighkey.r[10] >= 0.60,
        "darkHighkey peak should preserve comfortable dynamic range (>= 0.60)",
    );
    assert(PEBBLE_CLAY_CURVES.darkHighkey.r[10] < PEBBLE_CLAY_CURVES.dark.r[10]);
    assert(PEBBLE_CLAY_CURVES.dark.r[10] < PEBBLE_CLAY_CURVES.light.r[10]);
});
