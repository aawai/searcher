import { test } from "vitest";
import { assertEquals } from "@std/assert";
import { homeViewport, type HomeViewport } from "./home-viewport.ts";

const cases: [string, Parameters<typeof homeViewport>, HomeViewport][] = [
    ["keeps margins from chrome and viewport edges", [1440, 900, 56, 32], {
        viewportWidth: 1440,
        chromeBottom: 56,
        availableRect: { x: 32, y: 88, width: 1376, height: 780 },
    }],
    ["clamps oversized chrome and margins", [40, 60, 900, 32], {
        viewportWidth: 40,
        chromeBottom: 60,
        availableRect: { x: 32, y: 92, width: 0, height: 0 },
    }],
    ["floors negative inputs at zero", [-1440, -900, -64, -16], {
        viewportWidth: 0,
        chromeBottom: 0,
        availableRect: { x: 0, y: 0, width: 0, height: 0 },
    }],
    ["defaults non-finite inputs to zero", [1440, 900, NaN, NaN], {
        viewportWidth: 1440,
        chromeBottom: 0,
        availableRect: { x: 0, y: 0, width: 1440, height: 900 },
    }],
];

for (const [name, inputs, expected] of cases) {
    test(`home viewport: ${name}`, () => {
        assertEquals(homeViewport(...inputs), expected);
    });
}
