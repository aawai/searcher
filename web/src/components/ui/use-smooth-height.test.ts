import { test } from "vitest";
import { assertEquals } from "@std/assert";
import {
    computeOuterBoxHeight,
    computeSmoothHeightTween,
} from "./use-smooth-height.ts";

test("computeSmoothHeightTween: skips first mount, reduced motion, and sub-2px deltas", () => {
    assertEquals(
        computeSmoothHeightTween({ previousHeight: null, nextHeight: 120 }),
        null,
    );
    assertEquals(
        computeSmoothHeightTween({ previousHeight: 0, nextHeight: 120 }),
        null,
    );
    assertEquals(
        computeSmoothHeightTween({ previousHeight: 120, nextHeight: 0 }),
        null,
    );
    assertEquals(
        computeSmoothHeightTween({
            previousHeight: 120,
            nextHeight: 240,
            reducedMotion: true,
        }),
        null,
    );
    assertEquals(
        computeSmoothHeightTween({ previousHeight: 120, nextHeight: 121.5 }),
        null,
    );
});

test("computeSmoothHeightTween: clamps to maxHeight and avoids redundant streaming tweens", () => {
    // Normal expand and shrink
    assertEquals(
        computeSmoothHeightTween({ previousHeight: 120, nextHeight: 200 }),
        { from: 120, to: 200 },
    );
    assertEquals(
        computeSmoothHeightTween({ previousHeight: 220, nextHeight: 140 }),
        { from: 220, to: 140 },
    );
    // Growing into maxHeight cap
    assertEquals(
        computeSmoothHeightTween({
            previousHeight: 280,
            nextHeight: 460,
            maxHeight: 360,
        }),
        { from: 280, to: 360 },
    );
    // Already capped while streaming grows past maxHeight -> no tween
    assertEquals(
        computeSmoothHeightTween({
            previousHeight: 420,
            nextHeight: 520,
            maxHeight: 360,
        }),
        null,
    );
    // Shrinking back below cap
    assertEquals(
        computeSmoothHeightTween({
            previousHeight: 480,
            nextHeight: 200,
            maxHeight: 360,
        }),
        { from: 360, to: 200 },
    );
});

test("computeOuterBoxHeight: accounts for vertical padding and borders under border-box", () => {
    assertEquals(
        computeOuterBoxHeight(100, {
            boxSizing: "border-box",
            paddingTop: "12px",
            paddingBottom: "12px",
            borderTopWidth: "1px",
            borderBottomWidth: "1px",
        }),
        126,
    );
    assertEquals(
        computeOuterBoxHeight(100, {
            boxSizing: "content-box",
            paddingTop: "12px",
            paddingBottom: "12px",
        }),
        100,
    );
    assertEquals(
        computeOuterBoxHeight(0, {
            boxSizing: "border-box",
            paddingTop: "12px",
            paddingBottom: "12px",
        }),
        0,
    );
});
