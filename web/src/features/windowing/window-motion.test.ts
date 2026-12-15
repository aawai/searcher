import { assertEquals } from "@std/assert";
import {
    computeDockShortVector,
    computePresetFlip,
    DOCK_VECTOR_FALLBACK,
    findDockAnchorRect,
    PRESET_FLIP_DURATION_MS,
    runPresetFlipAnimation,
} from "./window-motion.ts";

Deno.test("computeDockShortVector: computes 28% directional convergence vector toward Dock icon and falls back cleanly", () => {
    const windowRect = { x: 200, y: 100, width: 800, height: 600 }; // center (600, 400)
    const dockRect = { left: 1080, top: 820, width: 40, height: 40 }; // center (1100, 840)

    assertEquals(computeDockShortVector(windowRect, dockRect), {
        tx: Math.round((1100 - 600) * 0.28),
        ty: Math.round((840 - 400) * 0.28),
    });

    assertEquals(
        computeDockShortVector(windowRect, null),
        DOCK_VECTOR_FALLBACK,
    );
    assertEquals(
        computeDockShortVector(windowRect, {
            left: 0,
            top: 0,
            width: 0,
            height: 0,
        }),
        DOCK_VECTOR_FALLBACK,
    );
});

Deno.test("findDockAnchorRect: queries data-dock-id, data-dock-item, aria-label, and ignores inert elements", () => {
    const activeButton = {
        closest: () => null,
        getBoundingClientRect: () => ({
            left: 120,
            top: 760,
            width: 36,
            height: 36,
        }),
    } as unknown as HTMLElement;
    const inertButton = {
        closest: () => ({}),
        getBoundingClientRect: () => ({
            left: 10,
            top: 10,
            width: 36,
            height: 36,
        }),
    } as unknown as HTMLElement;

    const doc = {
        querySelector(selector: string) {
            if (selector.includes('data-dock-id="notes"')) return inertButton;
            if (selector.includes('data-dock-item="notes"')) {
                return activeButton;
            }
            return null;
        },
    } as unknown as Document;

    assertEquals(findDockAnchorRect("notes", "笔记", doc), {
        left: 120,
        top: 760,
        width: 36,
        height: 36,
    });
});

Deno.test("computePresetFlip & runPresetFlipAnimation: computes GPU-only FLIP transform and skips under reduced motion", () => {
    const from = { x: 100, y: 80, width: 600, height: 400 };
    const to = { x: 20, y: 60, width: 1200, height: 800 };

    assertEquals(computePresetFlip(from, to), {
        dx: 80,
        dy: 20,
        sx: 0.5,
        sy: 0.5,
    });
    assertEquals(computePresetFlip(to, to), null);

    const calls: Array<{
        keyframes: Keyframe[];
        options: KeyframeAnimationOptions;
    }> = [];
    const el = {
        animate(keyframes: Keyframe[], options: KeyframeAnimationOptions) {
            calls.push({ keyframes, options });
            return {} as Animation;
        },
    } as unknown as HTMLElement;

    assertEquals(runPresetFlipAnimation(el, from, to, true), null);
    assertEquals(calls.length, 0);

    runPresetFlipAnimation(el, from, to, false);
    assertEquals(calls.length, 1);
    assertEquals(calls[0].options.duration, PRESET_FLIP_DURATION_MS);
    assertEquals(
        calls[0].keyframes[0].transform,
        "translate3d(80px, 20px, 0) scale(0.5, 0.5)",
    );
    assertEquals(
        calls[0].keyframes[1].transform,
        "translate3d(0, 0, 0) scale(1, 1)",
    );
});
