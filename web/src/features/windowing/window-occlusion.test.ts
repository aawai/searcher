import { test } from "vitest";
import { assertEquals } from "@std/assert";
import {
    applyDesktopOcclusion,
    computeDesktopOcclusion,
    rectsOverlap,
} from "./window-occlusion.ts";
import type { Rect } from "./window-geometry.ts";

const MASTHEAD: Rect = { x: 32, y: 76, width: 320, height: 640 };
const HERO: Rect = { x: 430, y: 270, width: 580, height: 50 };

test("rectsOverlap requires positive-area intersection", () => {
    assertEquals(rectsOverlap(MASTHEAD, HERO), false);
    assertEquals(
        rectsOverlap(
            { x: 0, y: 0, width: 100, height: 100 },
            { x: 100, y: 0, width: 100, height: 100 },
        ),
        false,
    );
    assertEquals(
        rectsOverlap(
            { x: 0, y: 0, width: 100, height: 100 },
            { x: 99, y: 50, width: 50, height: 50 },
        ),
        true,
    );
    assertEquals(
        rectsOverlap(
            { x: 0, y: 0, width: 0, height: 100 },
            { x: 0, y: 0, width: 100, height: 100 },
        ),
        false,
    );
});

test("computeDesktopOcclusion detects centered overlap, right-docked clearance, and empty windows", () => {
    // No visible windows
    assertEquals(computeDesktopOcclusion([], MASTHEAD, HERO), {
        mastheadOccluded: false,
        heroOccluded: false,
    });

    // Centered 960x700 Notes window on 1440x900 overlaps both masthead and hero
    const centeredNotes: Rect = { x: 240, y: 100, width: 960, height: 700 };
    assertEquals(computeDesktopOcclusion([centeredNotes], MASTHEAD, HERO), {
        mastheadOccluded: true,
        heroOccluded: true,
    });

    // Right-docked half window clears the left masthead while overlapping hero
    const rightDocked: Rect = { x: 728, y: 16, width: 696, height: 868 };
    assertEquals(computeDesktopOcclusion([rightDocked], MASTHEAD, HERO), {
        mastheadOccluded: false,
        heroOccluded: true,
    });

    // Small window tucked bottom-right clears both masthead and search frame
    const clearCorner: Rect = { x: 900, y: 420, width: 480, height: 420 };
    assertEquals(computeDesktopOcclusion([clearCorner], MASTHEAD, HERO), {
        mastheadOccluded: false,
        heroOccluded: false,
    });

    // Missing measurements degrade gracefully to false
    assertEquals(computeDesktopOcclusion([centeredNotes], null, null), {
        mastheadOccluded: false,
        heroOccluded: false,
    });
});

test("applyDesktopOcclusion mutates dataset keys only when state changes", () => {
    let writes = 0;
    let deletes = 0;
    const raw: { mastheadOccluded?: string; heroOccluded?: string } = {};
    const dataset = new Proxy(raw, {
        set(target, prop, value) {
            writes += 1;
            target[prop as keyof typeof raw] = value;
            return true;
        },
        deleteProperty(target, prop) {
            deletes += 1;
            delete target[prop as keyof typeof raw];
            return true;
        },
    });

    applyDesktopOcclusion(dataset, {
        mastheadOccluded: false,
        heroOccluded: false,
    });
    assertEquals([writes, deletes], [0, 0]);

    applyDesktopOcclusion(dataset, {
        mastheadOccluded: true,
        heroOccluded: false,
    });
    assertEquals(raw, { mastheadOccluded: "true" });
    assertEquals([writes, deletes], [1, 0]);

    // Repeating same occlusion state performs zero redundant DOM writes
    applyDesktopOcclusion(dataset, {
        mastheadOccluded: true,
        heroOccluded: false,
    });
    assertEquals([writes, deletes], [1, 0]);

    applyDesktopOcclusion(dataset, {
        mastheadOccluded: false,
        heroOccluded: true,
    });
    assertEquals(raw, { heroOccluded: "true" });
    assertEquals([writes, deletes], [2, 1]);

    applyDesktopOcclusion(dataset, {
        mastheadOccluded: false,
        heroOccluded: false,
    });
    assertEquals(raw, {});
    assertEquals([writes, deletes], [2, 2]);
});
