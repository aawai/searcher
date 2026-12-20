import type { WindowId } from "./window-context.tsx";
import type { Rect } from "./window-geometry.ts";

export const PRESET_FLIP_DURATION_MS = 200;
const PRESET_FLIP_EASING = "cubic-bezier(0.16, 1, 0.3, 1)";
export const ORIGIN_ENTER_DURATION_MS = 240;
export const ORIGIN_EXIT_DURATION_MS = 200;
const ORIGIN_ENTER_EASING = "cubic-bezier(0.16, 1, 0.3, 1)";
const ORIGIN_EXIT_EASING = "cubic-bezier(0.4, 0, 1, 1)";
const ORIGIN_MIN_SCALE = 0.22;
const ORIGIN_MAX_SCALE = 0.92;

export interface FlipDelta {
    dx: number;
    dy: number;
    sx: number;
    sy: number;
}

export interface OriginSnapshot {
    rect: Rect;
    opacity: number;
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
 * Computes center-to-center translation and clamped scale for Origin Morph
 * window enter/return transitions anchored to a Dock icon or trigger element.
 */
export function computeOriginMorph(origin: Rect, target: Rect): FlipDelta | null {
    if (
        origin.width <= 0 || origin.height <= 0 ||
        target.width <= 0 || target.height <= 0
    ) {
        return null;
    }
    const dx = (origin.x + origin.width / 2) - (target.x + target.width / 2);
    const dy = (origin.y + origin.height / 2) - (target.y + target.height / 2);
    const sx = Math.min(
        ORIGIN_MAX_SCALE,
        Math.max(ORIGIN_MIN_SCALE, origin.width / target.width),
    );
    const sy = Math.min(
        ORIGIN_MAX_SCALE,
        Math.max(ORIGIN_MIN_SCALE, origin.height / target.height),
    );
    return { dx, dy, sx, sy };
}

/** Reads the live viewport rectangle of an element, or null if missing/collapsed. */
export function rectFromElement(
    el: Element | null | undefined,
): Rect | null {
    if (!el) return null;
    const box = el.getBoundingClientRect();
    if (box.width <= 0 || box.height <= 0) return null;
    return { x: box.left, y: box.top, width: box.width, height: box.height };
}

/** Reads the live viewport rectangle of an active Dock icon for `id`, if visible. */
export function queryDockOriginRect(id: WindowId): Rect | null {
    if (typeof document === "undefined") return null;
    const el = document.querySelector<HTMLElement>(`[data-dock-id="${id}"]`);
    if (!el || el.closest("[inert]")) return null;
    return rectFromElement(el);
}

/**
 * Plays a GPU-only Origin Morph enter animation using Web Animations API.
 * Uses `fill: "none"` so resting geometry stays owned cleanly by inline layout.
 */
export function runOriginEnterAnimation(
    element: HTMLElement,
    target: Rect,
    origin: Rect | null,
    interruptedFrom: OriginSnapshot | null = null,
    reducedMotion: boolean = prefersReducedMotion(),
): Animation | null {
    if (reducedMotion || typeof element.animate !== "function") return null;
    const sourceRect = interruptedFrom?.rect ?? origin;
    const delta = sourceRect ? computeOriginMorph(sourceRect, target) : null;
    const startOpacity = interruptedFrom?.opacity ?? 0;
    const fromTransform = delta
        ? `translate3d(${delta.dx}px, ${delta.dy}px, 0) scale(${delta.sx}, ${delta.sy})`
        : "translate3d(0, 8px, 0) scale(0.97)";
    const duration = delta ? ORIGIN_ENTER_DURATION_MS : 220;
    try {
        return element.animate(
            [
                {
                    opacity: startOpacity,
                    transform: fromTransform,
                    transformOrigin: "50% 50%",
                },
                {
                    opacity: 1,
                    transform: "translate3d(0, 0, 0) scale(1, 1)",
                    transformOrigin: "50% 50%",
                },
            ],
            {
                duration,
                easing: ORIGIN_ENTER_EASING,
                fill: "none",
            },
        );
    } catch {
        return null;
    }
}

/**
 * Resolves the target rectangle for an exiting window's Origin Morph animation.
 * - Minimizing prefers the Dock icon, falling back to the last recorded custom origin.
 * - Closing prefers the recorded custom origin (e.g. masthead note / topbar menu),
 *   falling back to the Dock icon when no custom origin was recorded.
 * - Narrow-screen background switches (`open && !minimized`) return null so the
 *   window fades/switches in place without flying off-screen.
 */
export function resolveExitOriginRect(params: {
    open: boolean;
    minimized: boolean;
    customOrigin: Rect | null;
    dockOrigin: Rect | null;
}): Rect | null {
    if (params.minimized) {
        return params.dockOrigin ?? params.customOrigin;
    }
    if (!params.open) {
        return params.customOrigin ?? params.dockOrigin;
    }
    return null;
}

/**
 * Plays a GPU-only Origin Morph exit animation back to the resolved origin
 * when minimizing or closing, or a subtle in-place fade-shrink when no origin
 * rectangle is available.
 */
export function runOriginExitAnimation(
    element: HTMLElement,
    fromRect: Rect,
    targetOrigin: Rect | null,
    startOpacity = 1,
    reducedMotion: boolean = prefersReducedMotion(),
): Animation | null {
    if (reducedMotion || typeof element.animate !== "function") return null;
    const delta = targetOrigin
        ? computeOriginMorph(targetOrigin, fromRect)
        : null;
    const toTransform = delta
        ? `translate3d(${delta.dx}px, ${delta.dy}px, 0) scale(${delta.sx}, ${delta.sy})`
        : "translate3d(0, 6px, 0) scale(0.965)";
    const duration = delta ? ORIGIN_EXIT_DURATION_MS : 180;
    try {
        return element.animate(
            [
                {
                    opacity: startOpacity,
                    transform: "translate3d(0, 0, 0) scale(1, 1)",
                    transformOrigin: "50% 50%",
                },
                {
                    opacity: 0,
                    transform: toTransform,
                    transformOrigin: "50% 50%",
                },
            ],
            {
                duration,
                easing: ORIGIN_EXIT_EASING,
                fill: "forwards",
            },
        );
    } catch {
        return null;
    }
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
