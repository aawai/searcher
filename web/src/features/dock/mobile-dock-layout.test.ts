import { test } from "vitest";
import { assertEquals } from "@std/assert";
import { computeMobileSystemGroupWidth } from "./mobile-dock-layout.ts";

test("computeMobileSystemGroupWidth: returns null when system and apps fit without overflow", () => {
    assertEquals(
        computeMobileSystemGroupWidth({
            availableWidth: 291,
            systemCount: 3,
            appCount: 3,
            itemSize: 44,
            gap: 4,
        }),
        null,
    );
});

test("computeMobileSystemGroupWidth: snaps system group to whole slots on 393px mobile overflow", () => {
    // 393px viewport -> bar max 377px -> available 291px; 44px touch targets + 4px gap
    // 6 system (284px) + 5 apps (236px): proportional 159px snaps down to 3 full slots (140px)
    assertEquals(
        computeMobileSystemGroupWidth({
            availableWidth: 291,
            systemCount: 6,
            appCount: 5,
            itemSize: 44,
            gap: 4,
        }),
        140,
    );
    // 6 system + 3 apps: proportional 195px snaps down to 4 full slots (188px)
    assertEquals(
        computeMobileSystemGroupWidth({
            availableWidth: 291,
            systemCount: 6,
            appCount: 3,
            itemSize: 44,
            gap: 4,
        }),
        188,
    );
    // 6 system + 4 apps: proportional 175px snaps down to 3 full slots (140px)
    assertEquals(
        computeMobileSystemGroupWidth({
            availableWidth: 291,
            systemCount: 6,
            appCount: 4,
            itemSize: 44,
            gap: 4,
        }),
        140,
    );
    // 6 system + 6 apps: proportional 145.5px snaps down to 3 full slots (140px)
    assertEquals(
        computeMobileSystemGroupWidth({
            availableWidth: 291,
            systemCount: 6,
            appCount: 6,
            itemSize: 44,
            gap: 4,
        }),
        140,
    );
});

test("computeMobileSystemGroupWidth: expands system slots when apps do not need remaining space", () => {
    // 6 system (284px) + 1 app (44px) -> 291 - 44 = 247px -> 5 full slots (236px)
    assertEquals(
        computeMobileSystemGroupWidth({
            availableWidth: 291,
            systemCount: 6,
            appCount: 1,
            itemSize: 44,
            gap: 4,
        }),
        236,
    );
});

test("computeMobileSystemGroupWidth: guarantees at least min(systemCount, 3) slots when space permits", () => {
    // 390px without persistent more button (availableWidth 349px): 5 system + 6 apps -> 3 slots (140px)
    assertEquals(
        computeMobileSystemGroupWidth({
            availableWidth: 349,
            systemCount: 5,
            appCount: 6,
            itemSize: 44,
            gap: 4,
        }),
        140,
    );
    // 390px tight (availableWidth 288px): 5 system + 6 apps still guarantees 3 full slots (140px)
    assertEquals(
        computeMobileSystemGroupWidth({
            availableWidth: 288,
            systemCount: 5,
            appCount: 6,
            itemSize: 44,
            gap: 4,
        }),
        140,
    );
    // 5 system + 12 apps: never collapses below 3 full slots (140px)
    assertEquals(
        computeMobileSystemGroupWidth({
            availableWidth: 288,
            systemCount: 5,
            appCount: 12,
            itemSize: 44,
            gap: 4,
        }),
        140,
    );
    // 3 system + 8 apps: all 3 system items fit without clipping -> returns null
    assertEquals(
        computeMobileSystemGroupWidth({
            availableWidth: 288,
            systemCount: 3,
            appCount: 8,
            itemSize: 44,
            gap: 4,
        }),
        null,
    );
    // 2 system + 12 apps: all 2 system items fit without clipping (min(2, 3)) -> returns null
    assertEquals(
        computeMobileSystemGroupWidth({
            availableWidth: 288,
            systemCount: 2,
            appCount: 12,
            itemSize: 44,
            gap: 4,
        }),
        null,
    );
});

test("computeMobileSystemGroupWidth: handles zero apps, narrow 320px, and extreme tight viewports", () => {
    assertEquals(
        computeMobileSystemGroupWidth({
            availableWidth: 200,
            systemCount: 6,
            appCount: 0,
            itemSize: 44,
            gap: 4,
        }),
        188,
    );
    // 320px narrow viewport (availableWidth 218px): 3 full system slots (140px) still leaves 78px >= 44px for apps
    assertEquals(
        computeMobileSystemGroupWidth({
            availableWidth: 218,
            systemCount: 6,
            appCount: 5,
            itemSize: 44,
            gap: 4,
        }),
        140,
    );
    // Extreme tight viewport (availableWidth 150px): protects 1 full 44px app slot -> max 2 system slots (92px)
    assertEquals(
        computeMobileSystemGroupWidth({
            availableWidth: 150,
            systemCount: 6,
            appCount: 5,
            itemSize: 44,
            gap: 4,
        }),
        92,
    );
});
