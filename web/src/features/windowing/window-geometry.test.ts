import { readFile } from "node:fs/promises";
import { test } from "vitest";
import { assertEquals } from "@std/assert";
import {
    DEFAULT_WINDOW_WIDTHS,
    type Geometry,
    presetRect,
} from "./window-geometry.ts";

const g: Geometry = {
    area: { x: 16, y: 16, width: 1408, height: 780 },
    wide: true,
    margin: 16,
    step: 16,
    fine: 4,
    minWidth: 320,
    minHeight: 240,
    defaultWidth: 840,
    defaultHeight: 680,
    anchor: null,
};
const moved = { x: 500, y: 100, width: 600, height: 400 };

test("presetRect: halves, center, default size, and narrow/oversized clamping", () => {
    const left = presetRect("left", moved, g);
    const right = presetRect("right", moved, g);
    assertEquals(left, { x: 16, y: 16, width: 696, height: 780 });
    assertEquals(right, { x: 728, y: 16, width: 696, height: 780 });
    assertEquals(right.x - (left.x + left.width), g.margin);

    const narrow = { ...g, area: { x: 16, y: 16, width: 600, height: 500 } };
    assertEquals(presetRect("left", moved, narrow).width, 320);
    assertEquals(presetRect("right", moved, narrow).x, 16 + 600 - 320);

    assertEquals(presetRect("center", moved, g), {
        x: 16 + (1408 - 600) / 2,
        y: 16 + (780 - 400) / 2,
        width: 600,
        height: 400,
    });
    assertEquals(
        presetRect("center", { x: 0, y: 0, width: 2000, height: 1000 }, g),
        g.area,
    );

    assertEquals(presetRect("default", moved, g), {
        x: 380,
        y: 16,
        width: 840,
        height: 680,
    });
    assertEquals(
        presetRect("default", { x: 16, y: 16, width: 400, height: 300 }, g),
        { x: 16, y: 16, width: 840, height: 680 },
    );
});

test("DEFAULT_WINDOW_WIDTHS matches --window-*-width tokens", async () => {
    const css = await readFile(
        new URL("../../design-system/tokens.css", import.meta.url), "utf8");
    for (const [id, width] of Object.entries(DEFAULT_WINDOW_WIDTHS)) {
        assertEquals(css.includes(`--window-${id}-width: ${width}px;`), true);
        assertEquals(
            new RegExp(`--window-${id}-height:\\s*\\d+px;`).test(css),
            true,
        );
    }
});
