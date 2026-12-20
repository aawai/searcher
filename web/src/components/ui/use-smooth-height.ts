import { type RefObject, useEffect, useRef } from "react";

const SMOOTH_HEIGHT_DURATION_MS = 180;
const SMOOTH_HEIGHT_EASING = "cubic-bezier(0.16, 1, 0.3, 1)";
const SMOOTH_HEIGHT_MIN_DELTA_PX = 2;

export interface SmoothHeightTweenInput {
    previousHeight: number | null;
    nextHeight: number;
    maxHeight?: number | null;
    reducedMotion?: boolean;
}

export interface SmoothHeightTween {
    from: number;
    to: number;
}

/**
 * Computes a clamped pixel-height tween between observed panel sizes.
 * Returns null when motion is reduced, on initial measurement, or when the
 * visible delta is too small to justify an animation (including when a
 * streaming panel is already capped at `maxHeight`).
 */
export function computeSmoothHeightTween({
    previousHeight,
    nextHeight,
    maxHeight = null,
    reducedMotion = false,
}: SmoothHeightTweenInput): SmoothHeightTween | null {
    if (
        reducedMotion ||
        previousHeight === null ||
        previousHeight <= 0 ||
        nextHeight <= 0
    ) {
        return null;
    }
    const cap = maxHeight !== null && Number.isFinite(maxHeight) &&
            maxHeight > 0
        ? maxHeight
        : null;
    const from = cap === null ? previousHeight : Math.min(previousHeight, cap);
    const to = cap === null ? nextHeight : Math.min(nextHeight, cap);
    if (Math.abs(to - from) < SMOOTH_HEIGHT_MIN_DELTA_PX) {
        return null;
    }
    return { from, to };
}

export interface OuterBoxStyle {
    boxSizing?: string;
    paddingTop?: string;
    paddingBottom?: string;
    borderTopWidth?: string;
    borderBottomWidth?: string;
}

/**
 * Converts an observed inner content height into the outer container's height
 * coordinate space so WAAPI keyframes match `getBoundingClientRect().height`
 * under `box-sizing: border-box`.
 */
export function computeOuterBoxHeight(
    innerHeight: number,
    outerStyle: OuterBoxStyle,
): number {
    if (innerHeight <= 0) return 0;
    if (outerStyle.boxSizing !== "border-box") return innerHeight;
    const chrome = (Number.parseFloat(outerStyle.paddingTop ?? "") || 0) +
        (Number.parseFloat(outerStyle.paddingBottom ?? "") || 0) +
        (Number.parseFloat(outerStyle.borderTopWidth ?? "") || 0) +
        (Number.parseFloat(outerStyle.borderBottomWidth ?? "") || 0);
    return innerHeight + chrome;
}

function prefersReducedMotion(): boolean {
    if (typeof globalThis.matchMedia !== "function") return false;
    return globalThis.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/**
 * Smoothly interpolates `outerRef`'s height whenever `innerRef`'s natural
 * height changes, using WAAPI with `fill: "none"` so resting layout always
 * stays `height: auto`.
 */
export function useSmoothPanelHeight(
    outerRef: RefObject<HTMLElement | null>,
    innerRef: RefObject<HTMLElement | null>,
    options: {
        durationMs?: number;
        enabled?: boolean;
        resetKey?: string | number | null;
        maxHeightSourceRef?: RefObject<HTMLElement | null>;
    } = {},
): void {
    const {
        durationMs = SMOOTH_HEIGHT_DURATION_MS,
        enabled = true,
        resetKey = null,
        maxHeightSourceRef,
    } = options;
    const lastHeightRef = useRef<number | null>(null);
    const activeAnimRef = useRef<Animation | null>(null);

    useEffect(() => {
        const outer = outerRef.current;
        const inner = innerRef.current;
        if (!enabled || !outer || !inner) {
            activeAnimRef.current?.cancel();
            activeAnimRef.current = null;
            if (outer) delete outer.dataset.heightAnimating;
            lastHeightRef.current = null;
            return;
        }
        if (typeof ResizeObserver !== "function") return;

        lastHeightRef.current = null;

        const clearFlag = (anim: Animation) => {
            if (activeAnimRef.current === anim) {
                activeAnimRef.current = null;
                delete outer.dataset.heightAnimating;
            }
        };

        const observer = new ResizeObserver((entries) => {
            const entry = entries[0];
            if (!entry) return;
            const innerHeight = entry.borderBoxSize?.[0]?.blockSize ??
                inner.getBoundingClientRect().height;
            const outerStyle = getComputedStyle(outer);
            const nextHeight = computeOuterBoxHeight(innerHeight, outerStyle);
            const previousRecorded = lastHeightRef.current;
            if (previousRecorded === null) {
                lastHeightRef.current = nextHeight;
                return;
            }
            const prevAnim = activeAnimRef.current;
            const isRunning = prevAnim?.playState === "running";
            const fromHeight = isRunning
                ? outer.getBoundingClientRect().height
                : previousRecorded;
            lastHeightRef.current = nextHeight;

            if (typeof outer.animate !== "function") return;
            const capStyle = maxHeightSourceRef?.current
                ? getComputedStyle(maxHeightSourceRef.current)
                : outerStyle;
            const rawMax = Number.parseFloat(capStyle.maxHeight);
            const maxHeight = Number.isFinite(rawMax) && rawMax > 0
                ? rawMax
                : null;
            const tween = computeSmoothHeightTween({
                previousHeight: fromHeight,
                nextHeight,
                maxHeight,
                reducedMotion: prefersReducedMotion(),
            });
            if (prevAnim) {
                prevAnim.cancel();
                activeAnimRef.current = null;
                delete outer.dataset.heightAnimating;
            }
            if (!tween) return;

            try {
                const anim = outer.animate(
                    [
                        { height: `${tween.from}px` },
                        { height: `${tween.to}px` },
                    ],
                    {
                        duration: durationMs,
                        easing: SMOOTH_HEIGHT_EASING,
                        fill: "none",
                    },
                );
                outer.dataset.heightAnimating = "true";
                activeAnimRef.current = anim;
                anim.addEventListener("finish", () => clearFlag(anim), {
                    once: true,
                });
                anim.addEventListener("cancel", () => clearFlag(anim), {
                    once: true,
                });
            } catch {
                delete outer.dataset.heightAnimating;
            }
        });
        observer.observe(inner);

        return () => {
            observer.disconnect();
            if (activeAnimRef.current) {
                activeAnimRef.current.cancel();
                activeAnimRef.current = null;
            }
            delete outer.dataset.heightAnimating;
        };
    }, [outerRef, innerRef, durationMs, enabled, resetKey, maxHeightSourceRef]);
}
