import { assertEquals } from "@std/assert";
import { computeMobileSystemGroupWidth } from "./mobile-dock-layout.ts";

Deno.test("computeMobileSystemGroupWidth: returns null when system and apps fit without overflow", () => {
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

Deno.test("computeMobileSystemGroupWidth: snaps system group to whole slots on 393px mobile overflow", () => {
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

Deno.test("computeMobileSystemGroupWidth: expands system slots when apps do not need remaining space", () => {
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

Deno.test("computeMobileSystemGroupWidth: handles zero apps and narrow 320px viewports", () => {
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
    assertEquals(
        computeMobileSystemGroupWidth({
            availableWidth: 218,
            systemCount: 6,
            appCount: 5,
            itemSize: 44,
            gap: 4,
        }),
        92,
    );
});
