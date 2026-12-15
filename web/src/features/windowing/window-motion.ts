import type { Rect } from "./window-geometry.ts";

export const PRESET_FLIP_DURATION_MS = 200;
const PRESET_FLIP_EASING = "cubic-bezier(0.16, 1, 0.3, 1)";

export interface FlipDelta {
    dx: number;
    dy: number;
    sx: number;
    sy: number;
}

export function prefersReducedMotion(): boolean {
    if (typeof globalThis.matchMedia !== "function") return false;
    return globalThis.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/**
 * Computes the GPU transform deltas for a single-shot layout preset FLIP
 * transition (maximize / split presets). Returns null when geometry barely moved.
 */
export function computePresetFlip(from: Rect, to: Rect): FlipDelta | null {
    if (
        from.width <= 0 || from.height <= 0 ||
        to.width <= 0 || to.height <= 0
    ) {
        return null;
    }
    const dx = from.x - to.x;
    const dy = from.y - to.y;
    const sx = from.width / to.width;
    const sy = from.height / to.height;
    if (
        Math.abs(dx) < 1 &&
        Math.abs(dy) < 1 &&
        Math.abs(sx - 1) < 0.005 &&
        Math.abs(sy - 1) < 0.005
    ) {
        return null;
    }
    return { dx, dy, sx, sy };
}

/**
 * Plays a lightweight GPU-only FLIP transform animation for window layout presets.
 * Never animates width/height/top/left; skipped automatically under reduced motion.
 */
export function runPresetFlipAnimation(
    element: HTMLElement,
    from: Rect,
    to: Rect,
    reducedMotion: boolean = prefersReducedMotion(),
): Animation | null {
    if (reducedMotion || typeof element.animate !== "function") return null;
    const delta = computePresetFlip(from, to);
    if (!delta) return null;
    try {
        return element.animate(
            [
                {
                    transform:
                        `translate3d(${delta.dx}px, ${delta.dy}px, 0) scale(${delta.sx}, ${delta.sy})`,
                    transformOrigin: "0 0",
                },
                {
                    transform: "translate3d(0, 0, 0) scale(1, 1)",
                    transformOrigin: "0 0",
                },
            ],
            {
                duration: PRESET_FLIP_DURATION_MS,
                easing: PRESET_FLIP_EASING,
            },
        );
    } catch {
        return null;
    }
}
