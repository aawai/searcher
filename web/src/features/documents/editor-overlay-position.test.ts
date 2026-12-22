import { assertEquals } from "@std/assert";
import {
    resolveBlockHandleHorizontalBounds,
    resolveBlockMenuPosition,
    resolveClippedBlockHandleTop,
    resolveFloatingBarPosition,
    resolveSlashMenuPosition,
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

Deno.test("resolveFloatingBarPosition: respects scroll clipRect above, below, tall table, narrow host, and center alignment", () => {
    const host = fakeHost({ top: 100, left: 200, width: 800, height: 600 });
    const clipRect = { top: 220, bottom: 660, left: 200, right: 1000 };

    // Anchor in middle of scroll area -> placed above anchor
    assertEquals(
        resolveFloatingBarPosition({
            anchorRect: { top: 340, bottom: 480, left: 260, right: 760 },
            host,
            clipRect,
            overlaySize: { width: 460, height: 38 },
            gap: 6,
            padding: 8,
            horizontalAlign: "left",
        }),
        { top: 196, left: 60 },
    );

    // Anchor near top of scroll area (below main toolbar) -> flips below anchor, never overlaps clipRect.top
    assertEquals(
        resolveFloatingBarPosition({
            anchorRect: { top: 236, bottom: 400, left: 260, right: 760 },
            host,
            clipRect,
            overlaySize: { width: 460, height: 38 },
            gap: 6,
            padding: 8,
            horizontalAlign: "left",
        }),
        { top: 306, left: 60 },
    );

    // Tall table overflowing both top and bottom of clipRect -> pinned to safeTop (clipRect.top + padding)
    assertEquals(
        resolveFloatingBarPosition({
            anchorRect: { top: 180, bottom: 720, left: 260, right: 760 },
            host,
            clipRect,
            overlaySize: { width: 460, height: 38 },
            gap: 6,
            padding: 8,
            horizontalAlign: "left",
        }),
        { top: 128, left: 60 },
    );

    // Narrow host smaller than bar width -> effectiveWidth clamped to hostWidth - 16, left pinned at padding (8)
    const narrowHost = fakeHost({ top: 100, left: 50, width: 360, height: 600 });
    assertEquals(
        resolveFloatingBarPosition({
            anchorRect: { top: 340, bottom: 480, left: 70, right: 390 },
            host: narrowHost,
            clipRect: { top: 220, bottom: 660, left: 50, right: 410 },
            overlaySize: { width: 460, height: 38 },
            gap: 6,
            padding: 8,
            horizontalAlign: "left",
        }),
        { top: 196, left: 8 },
    );

    // Horizontal center alignment inside bounds and clamped near right edge
    assertEquals(
        resolveFloatingBarPosition({
            anchorRect: { top: 340, bottom: 360, left: 400, right: 600 },
            host,
            clipRect,
            overlaySize: { width: 200, height: 38 },
            gap: 6,
            padding: 8,
            horizontalAlign: "center",
        }),
        { top: 196, left: 200 },
    );
    assertEquals(
        resolveFloatingBarPosition({
            anchorRect: { top: 340, bottom: 360, left: 950, right: 990 },
            host,
            clipRect,
            overlaySize: { width: 200, height: 38 },
            gap: 6,
            padding: 8,
            horizontalAlign: "center",
        }),
        { top: 196, left: 592 },
    );
});

Deno.test("resolveBlockHandleHorizontalBounds: keeps continuous gutter and constrains page-mode handle inside paper margin", () => {
    // Continuous mode: keeps exact pmRect.left - hostLeft - 28 gutter offset
    assertEquals(
        resolveBlockHandleHorizontalBounds({
            pmRect: { left: 400, right: 1080, width: 680 },
            hostLeft: 260,
            inPageMode: false,
        }),
        {
            handleLeft: 112,
            contentLeft: 400,
            contentRight: 1080,
            hoverMinX: 356,
            hoverMaxX: 1096,
        },
    );

    // Page mode (scale = 1, 20mm ≈ 75.6px margin): handle stays inside paper margin
    assertEquals(
        resolveBlockHandleHorizontalBounds({
            pmRect: { left: 514, right: 1637, width: 1123 },
            hostLeft: 264,
            inPageMode: true,
            cssWidth: 1123,
            cssPaddingLeft: 76,
            cssPaddingRight: 76,
        }),
        {
            handleLeft: 298, // 514 + 76 - 28 - 264 = 298 (562px viewport, strictly inside 514px paper edge)
            contentLeft: 590,
            contentRight: 1561,
            hoverMinX: 506,
            hoverMaxX: 1653,
        },
    );

    // Page mode scaled (0.6x): scales padding accurately
    const scaled = resolveBlockHandleHorizontalBounds({
        pmRect: { left: 498, right: 1172, width: 674 },
        hostLeft: 488,
        inPageMode: true,
        cssWidth: 1122.52,
        cssPaddingLeft: 75.59,
        cssPaddingRight: 75.59,
    });
    assertEquals(Math.round(scaled.contentLeft), 543);
    assertEquals(Math.round(scaled.contentRight), 1127);
    assertEquals(Math.round(scaled.handleLeft), 27); // 543 - 28 = 515px viewport (>= 498 + 4 = 502)

    // Page mode tiny 5mm margin (≈ 19px < 28px handle offset): clamped inside paper edge
    const tiny = resolveBlockHandleHorizontalBounds({
        pmRect: { left: 500, right: 1294, width: 794 },
        hostLeft: 300,
        inPageMode: true,
        cssWidth: 794,
        cssPaddingLeft: 19,
        cssPaddingRight: 19,
    });
    assertEquals(tiny.handleLeft, 204); // 500 + 4 - 300 = 204
    assertEquals(tiny.contentLeft, 519);
    assertEquals(tiny.contentRight, 1275);
});

Deno.test("resolveSlashMenuPosition: opens below when space fits and flips tightly above for both full and filtered menus", () => {
    // Opens below when ample space exists
    assertEquals(
        resolveSlashMenuPosition({
            anchorTop: 120,
            anchorBottom: 146,
            anchorLeft: 200,
            menuWidth: 232,
            menuHeight: 340,
            hostWidth: 900,
            hostHeight: 700,
        }),
        { top: 146, left: 200, maxHeight: 360, flippedAbove: false },
    );

    // Near bottom: full menu flips above tightly
    assertEquals(
        resolveSlashMenuPosition({
            anchorTop: 620,
            anchorBottom: 646,
            anchorLeft: 200,
            menuWidth: 232,
            menuHeight: 340,
            hostWidth: 900,
            hostHeight: 700,
        }),
        { top: 274, left: 200, maxHeight: 360, flippedAbove: true },
    );

    // Near bottom: filtered 1-item menu (64px) anchors tightly above caret instead of floating 300px away
    assertEquals(
        resolveSlashMenuPosition({
            anchorTop: 620,
            anchorBottom: 646,
            anchorLeft: 200,
            menuWidth: 232,
            menuHeight: 64,
            hostWidth: 900,
            hostHeight: 700,
        }),
        { top: 550, left: 200, maxHeight: 360, flippedAbove: true },
    );

    // Right edge horizontal clamping & constrained vertical maxHeight
    assertEquals(
        resolveSlashMenuPosition({
            anchorTop: 160,
            anchorBottom: 186,
            anchorLeft: 800,
            menuWidth: 232,
            menuHeight: 340,
            hostWidth: 900,
            hostHeight: 300,
        }),
        { top: 8, left: 660, maxHeight: 146, flippedAbove: true },
    );

    // Short host where both spaceAbove (81) and spaceBelow (71) are < 120: must not cover caret
    const shortPos = resolveSlashMenuPosition({
        anchorTop: 95,
        anchorBottom: 121,
        anchorLeft: 100,
        menuWidth: 232,
        menuHeight: 340,
        hostWidth: 800,
        hostHeight: 200,
    });
    assertEquals(shortPos.flippedAbove, true);
    assertEquals(shortPos.maxHeight, 81);
    assertEquals(shortPos.top, 8);
    assertEquals(shortPos.top + shortPos.maxHeight <= 95, true);
});
