import { test } from "vitest";
import { assertEquals } from "@std/assert";
import {
    computeOriginMorph,
    computePresetFlip,
    ORIGIN_ENTER_DURATION_MS,
    ORIGIN_EXIT_DURATION_MS,
    PRESET_FLIP_DURATION_MS,
    rectFromElement,
    resolveExitOriginRect,
    runOriginEnterAnimation,
    runOriginExitAnimation,
    runPresetFlipAnimation,
} from "./window-motion.ts";

test("computePresetFlip & runPresetFlipAnimation: computes GPU-only FLIP transform and skips under reduced motion", () => {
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

test("computeOriginMorph, runOriginEnterAnimation, and runOriginExitAnimation handle clamping, interruption, and reduced motion", () => {
    const dockIcon = { x: 680, y: 840, width: 40, height: 40 };
    const target = { x: 240, y: 100, width: 960, height: 700 };

    // Invalid dimensions return null
    assertEquals(
        computeOriginMorph({ x: 0, y: 0, width: 0, height: 40 }, target),
        null,
    );
    // Tiny dock icon clamps scale up to 0.22; center delta points from target center to dock center
    assertEquals(computeOriginMorph(dockIcon, target), {
        dx: 700 - 720,
        dy: 860 - 450,
        sx: 0.22,
        sy: 0.22,
    });
    // Huge trigger clamps scale down to 0.92
    assertEquals(
        computeOriginMorph({ x: 0, y: 0, width: 2000, height: 2000 }, target),
        { dx: 1000 - 720, dy: 1000 - 450, sx: 0.92, sy: 0.92 },
    );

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

    // Reduced motion skips WAAPI completely
    assertEquals(
        runOriginEnterAnimation(el, target, dockIcon, null, true),
        null,
    );
    assertEquals(runOriginExitAnimation(el, target, dockIcon, 1, true), null);
    assertEquals(calls.length, 0);

    // Normal enter from Dock origin uses fill: "none" and ORIGIN_ENTER_DURATION_MS
    runOriginEnterAnimation(el, target, dockIcon, null, false);
    assertEquals(calls.length, 1);
    assertEquals(calls[0].options.duration, ORIGIN_ENTER_DURATION_MS);
    assertEquals(calls[0].options.fill, "none");
    assertEquals(calls[0].keyframes[0].opacity, 0);
    assertEquals(calls[0].keyframes[1].opacity, 1);

    // Interrupted enter starts from mid-flight snapshot rect & opacity
    const midFlight = {
        rect: { x: 400, y: 300, width: 480, height: 350 },
        opacity: 0.45,
    };
    runOriginEnterAnimation(el, target, dockIcon, midFlight, false);
    assertEquals(calls.length, 2);
    assertEquals(calls[1].keyframes[0].opacity, 0.45);
    assertEquals(
        calls[1].keyframes[0].transform,
        "translate3d(-80px, 25px, 0) scale(0.5, 0.5)",
    );

    // Minimize exit returns toward Dock icon with fill: "forwards"
    runOriginExitAnimation(el, target, dockIcon, 0.9, false);
    assertEquals(calls.length, 3);
    assertEquals(calls[2].options.duration, ORIGIN_EXIT_DURATION_MS);
    assertEquals(calls[2].options.fill, "forwards");
    assertEquals(calls[2].keyframes[0].opacity, 0.9);
    assertEquals(calls[2].keyframes[1].opacity, 0);
});

test("rectFromElement handles null, zero-sized, and valid viewport rects", () => {
    assertEquals(rectFromElement(null), null);
    assertEquals(rectFromElement(undefined), null);
    const collapsed = {
        getBoundingClientRect: () => ({ left: 10, top: 20, width: 0, height: 32 }),
    } as unknown as Element;
    assertEquals(rectFromElement(collapsed), null);
    const zeroHeight = {
        getBoundingClientRect: () => ({ left: 10, top: 20, width: 48, height: 0 }),
    } as unknown as Element;
    assertEquals(rectFromElement(zeroHeight), null);
    const valid = {
        getBoundingClientRect: () => ({ left: 12, top: 24, width: 120, height: 36 }),
    } as unknown as Element;
    assertEquals(rectFromElement(valid), { x: 12, y: 24, width: 120, height: 36 });
});

test("resolveExitOriginRect: resolves minimize, close, and background-switch exit targets", () => {
    const dockOrigin = { x: 680, y: 840, width: 40, height: 40 };
    const customOrigin = { x: 80, y: 320, width: 240, height: 64 };

    // Minimize prefers dockOrigin over customOrigin
    assertEquals(
        resolveExitOriginRect({
            open: true,
            minimized: true,
            customOrigin,
            dockOrigin,
        }),
        dockOrigin,
    );
    // Minimize falls back to customOrigin when dockOrigin is null
    assertEquals(
        resolveExitOriginRect({
            open: true,
            minimized: true,
            customOrigin,
            dockOrigin: null,
        }),
        customOrigin,
    );
    // Close prefers customOrigin over dockOrigin
    assertEquals(
        resolveExitOriginRect({
            open: false,
            minimized: false,
            customOrigin,
            dockOrigin,
        }),
        customOrigin,
    );
    // Close falls back to dockOrigin when no customOrigin was recorded
    assertEquals(
        resolveExitOriginRect({
            open: false,
            minimized: false,
            customOrigin: null,
            dockOrigin,
        }),
        dockOrigin,
    );
    // Close with neither returns null (in-place fade-shrink)
    assertEquals(
        resolveExitOriginRect({
            open: false,
            minimized: false,
            customOrigin: null,
            dockOrigin: null,
        }),
        null,
    );
    // Narrow-screen background switch returns null
    assertEquals(
        resolveExitOriginRect({
            open: true,
            minimized: false,
            customOrigin,
            dockOrigin,
        }),
        null,
    );
});
