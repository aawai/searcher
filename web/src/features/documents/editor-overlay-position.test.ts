import { assertEquals } from "@std/assert";
import {
    resolveBlockMenuPosition,
    resolveClippedBlockHandleTop,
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

Deno.test("resolveClippedBlockHandleTop: handles visible, short, clipped, and near-bottom blocks", () => {
    const clip = { top: 100, bottom: 500 };

    // Normal visible block
    assertEquals(
        resolveClippedBlockHandleTop({ top: 180, bottom: 220 }, clip),
        182,
    );

    // Short block like <hr> fully inside clip viewport
    assertEquals(
        resolveClippedBlockHandleTop({ top: 240, bottom: 248 }, clip),
        242,
    );

    // Tall block scrolled past top edge pins to clip top + padding
    assertEquals(
        resolveClippedBlockHandleTop({ top: 40, bottom: 220 }, clip),
        102,
    );

    // Completely clipped below bottom edge (behind status bar)
    assertEquals(
        resolveClippedBlockHandleTop({ top: 510, bottom: 550 }, clip),
        null,
    );

    // Barely peeking at bottom (< 4px visible intersection)
    assertEquals(
        resolveClippedBlockHandleTop({ top: 497, bottom: 540 }, clip),
        null,
    );

    // Block top too close to bottom edge (< 16px clearance)
    assertEquals(
        resolveClippedBlockHandleTop({ top: 486, bottom: 520 }, clip),
        null,
    );

    // Near-bottom block with >= 16px clearance clamps handle bottom inside clip
    assertEquals(
        resolveClippedBlockHandleTop({ top: 480, bottom: 520 }, clip),
        476,
    );

    // Completely clipped above top edge
    assertEquals(
        resolveClippedBlockHandleTop({ top: 50, bottom: 98 }, clip),
        null,
    );
});

Deno.test("resolveBlockMenuPosition: opens below, flips above near bottom, and clamps in tight hosts", () => {
    // Enough space below
    assertEquals(
        resolveBlockMenuPosition({
            anchorTop: 120,
            anchorLeft: 24,
            menuWidth: 164,
            menuHeight: 208,
            hostWidth: 800,
            hostHeight: 600,
            bottomLimit: 540,
        }),
        { top: 148, left: 24, flippedAbove: false },
    );

    // Near bottom (status bar at 540) flips above the handle
    assertEquals(
        resolveBlockMenuPosition({
            anchorTop: 480,
            anchorLeft: 24,
            menuWidth: 164,
            menuHeight: 208,
            hostWidth: 800,
            hostHeight: 600,
            bottomLimit: 540,
        }),
        { top: 268, left: 24, flippedAbove: true },
    );

    // Right edge horizontal clamping and minimum left of 12
    assertEquals(
        resolveBlockMenuPosition({
            anchorTop: 120,
            anchorLeft: 760,
            menuWidth: 164,
            menuHeight: 208,
            hostWidth: 800,
            hostHeight: 600,
        }),
        { top: 148, left: 628, flippedAbove: false },
    );
    assertEquals(
        resolveBlockMenuPosition({
            anchorTop: 120,
            anchorLeft: 4,
            menuWidth: 164,
            menuHeight: 208,
            hostWidth: 800,
            hostHeight: 600,
        }),
        { top: 148, left: 12, flippedAbove: false },
    );

    // Extremely short host clamps vertically inside [padding, hostHeight - menuHeight - padding]
    assertEquals(
        resolveBlockMenuPosition({
            anchorTop: 90,
            anchorLeft: 24,
            menuWidth: 164,
            menuHeight: 208,
            hostWidth: 800,
            hostHeight: 220,
            bottomLimit: 180,
        }),
        { top: 8, left: 24, flippedAbove: true },
    );
});
