import { assertEquals } from "@std/assert";
import {
    computePresetFlip,
    PRESET_FLIP_DURATION_MS,
    runPresetFlipAnimation,
} from "./window-motion.ts";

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
