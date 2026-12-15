import type { WindowId } from "./window-context.tsx";
import type { Rect } from "./window-geometry.ts";

export const DOCK_VECTOR_RATIO = 0.28;
export const DOCK_VECTOR_FALLBACK = { tx: 0, ty: 8 } as const;
export const DOCK_MEASURE_DEBOUNCE_MS = 120;
export const PRESET_FLIP_DURATION_MS = 200;
const PRESET_FLIP_EASING = "cubic-bezier(0.16, 1, 0.3, 1)";

export interface DockTargetRect {
    left: number;
    top: number;
    width: number;
    height: number;
}

export interface DockShortVector {
    tx: number;
    ty: number;
}

export interface FlipDelta {
    dx: number;
    dy: number;
    sx: number;
    sy: number;
}

function escapeSelectorValue(value: string): string {
    if (typeof globalThis.CSS?.escape === "function") {
        return globalThis.CSS.escape(value);
    }
    return value.replace(/["\\]/g, "\\$&");
}

export function prefersReducedMotion(): boolean {
    if (typeof globalThis.matchMedia !== "function") return false;
    return globalThis.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function isUsableTarget(element: HTMLElement | null): DockTargetRect | null {
    if (!element || element.closest("[inert]")) return null;
    if (
        typeof globalThis.getComputedStyle === "function" &&
        globalThis.getComputedStyle(element).visibility === "hidden"
    ) {
        return null;
    }
    if (typeof element.getBoundingClientRect !== "function") return null;
    const rect = element.getBoundingClientRect();
    if (rect.width <= 0 && rect.height <= 0) return null;
    return {
        left: rect.left,
        top: rect.top,
        width: rect.width,
        height: rect.height,
    };
}

/**
 * Safely locates the corresponding Dock button for a window (supporting
 * `data-dock-id`, `data-dock-item`, `aria-label` prefix, and collapsed
 * `.dock-ball` fallback).
 */
export function findDockAnchorRect(
    dockKey: WindowId | string,
    title: string,
    doc: Document | undefined = typeof document === "undefined"
        ? undefined
        : document,
): DockTargetRect | null {
    if (!doc) return null;
    const escapedKey = escapeSelectorValue(dockKey);
    const escapedTitle = escapeSelectorValue(title);
    const selectors = [
        `[data-dock-id="${escapedKey}"]`,
        `[data-dock-item="${escapedKey}"]`,
        `.dock-container button[aria-label^="${escapedTitle}"]`,
        ".dock-ball:not([inert])",
    ];
    for (const selector of selectors) {
        try {
            const rect = isUsableTarget(doc.querySelector<HTMLElement>(selector));
            if (rect) return rect;
        } catch {
            // Ignore selector engine differences in minimal test DOMs.
        }
    }
    return null;
}

/**
 * Computes the restrained 28% directional travel vector from the window center
 * toward its Dock button center for mount/minimize convergence.
 */
export function computeDockShortVector(
    windowRect: Rect,
    dockRect: DockTargetRect | null,
): DockShortVector {
    if (!dockRect || (dockRect.width <= 0 && dockRect.height <= 0)) {
        return { ...DOCK_VECTOR_FALLBACK };
    }
    const windowCenterX = windowRect.x + windowRect.width / 2;
    const windowCenterY = windowRect.y + windowRect.height / 2;
    const dockCenterX = dockRect.left + dockRect.width / 2;
    const dockCenterY = dockRect.top + dockRect.height / 2;
    return {
        tx: Math.round((dockCenterX - windowCenterX) * DOCK_VECTOR_RATIO),
        ty: Math.round((dockCenterY - windowCenterY) * DOCK_VECTOR_RATIO),
    };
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
