import { assertEquals } from "@std/assert";
import {
    toLocalAnchorBox,
    toLocalOverlayPosition,
} from "./editor-overlay-position.ts";

function fakeHost(rect: {
    top: number;
    left: number;
    width: number;
    height: number;
}): HTMLElement {
    return {
        getBoundingClientRect: () => ({
            ...rect,
            right: rect.left + rect.width,
            bottom: rect.top + rect.height,
            x: rect.left,
            y: rect.top,
            toJSON: () => ({}),
        }),
    } as unknown as HTMLElement;
}

Deno.test("toLocalOverlayPosition: converts viewport coords to host-local and clamps within host bounds", () => {
    const host = fakeHost({ top: 100, left: 300, width: 600, height: 500 });

    // Inside bounds
    assertEquals(
        toLocalOverlayPosition(
            host,
            { top: 220, left: 450 },
            { width: 200, height: 40 },
            8,
        ),
        { top: 120, left: 150 },
    );

    // Clamped near right/bottom edge so overlay never escapes window frame
    assertEquals(
        toLocalOverlayPosition(
            host,
            { top: 590, left: 860 },
            { width: 200, height: 40 },
            8,
        ),
        { top: 452, left: 392 },
    );

    // Clamped near top/left edge
    assertEquals(
        toLocalOverlayPosition(
            host,
            { top: 90, left: 280 },
            { width: 200, height: 40 },
            8,
        ),
        { top: 8, left: 8 },
    );
});

Deno.test("toLocalAnchorBox: translates anchor rect into host coordinate space", () => {
    const host = fakeHost({ top: 80, left: 200, width: 700, height: 600 });
    assertEquals(
        toLocalAnchorBox(host, { top: 140, bottom: 172, left: 320, right: 352 }),
        {
            top: 60,
            bottom: 92,
            left: 120,
            right: 152,
            hostWidth: 700,
            hostHeight: 600,
        },
    );
});
