import { type RefObject, useLayoutEffect } from "react";

export interface IndicatorRect {
    x: number;
    y: number;
    w: number;
    h: number;
}

/**
 * Measures the active element relative to its indicator container's inner
 * padding box, accounting for ancestor CSS transform scale (e.g. Origin Morph),
 * scroll offset, and border thickness.
 */
export function measureIndicator(
    container: HTMLElement,
    targetSelector: string,
): IndicatorRect | null {
    const target = container.querySelector<HTMLElement>(targetSelector);
    if (!target) return null;
    const containerBox = container.getBoundingClientRect();
    const targetBox = target.getBoundingClientRect();
    if (targetBox.width <= 0 || targetBox.height <= 0) return null;
    const scaleX = container.offsetWidth > 0
        ? containerBox.width / container.offsetWidth
        : 1;
    const scaleY = container.offsetHeight > 0
        ? containerBox.height / container.offsetHeight
        : 1;
    if (scaleX <= 0.01 || scaleY <= 0.01) return null;
    return {
        x: Math.round(
            (targetBox.left - containerBox.left) / scaleX +
                container.scrollLeft - container.clientLeft,
        ),
        y: Math.round(
            (targetBox.top - containerBox.top) / scaleY +
                container.scrollTop - container.clientTop,
        ),
        w: Math.round(targetBox.width / scaleX),
        h: Math.round(targetBox.height / scaleY),
    };
}

function prefersReducedMotion(): boolean {
    if (typeof globalThis.matchMedia !== "function") return false;
    return globalThis.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function clearIndicator(container: HTMLElement): void {
    delete container.dataset.indicatorReady;
    delete container.dataset.indicatorAnimated;
}

/**
 * Syncs `--indicator-x/y/w/h` on `ref.current` to track the element matching
 * `targetSelector`. Initial placement snaps immediately without sliding from
 * (0, 0); later updates can slide unless changing segment rows or reducing motion.
 */
export function useSlidingIndicator<T extends HTMLElement>(
    ref: RefObject<T | null>,
    targetSelector: string,
    enabled = true,
    deps: readonly unknown[] = [],
): void {
    useLayoutEffect(() => {
        const container = ref.current;
        if (!container || !enabled) {
            if (container) clearIndicator(container);
            return;
        }
        let rafSync: number | null = null;
        const segmented = container.dataset.variant === "segmented";

        const apply = () => {
            const rect = measureIndicator(container, targetSelector);
            if (!rect) {
                clearIndicator(container);
                return;
            }
            // A new row snaps both axes. Ignore tiny shifts from theme borders
            // and don't unlock the transition on a duplicate observer callback.
            const ready = container.dataset.indicatorReady === "true";
            const previousY = container.style.getPropertyValue("--indicator-y");
            const changedRow = segmented && Math.abs(parseFloat(previousY) - rect.y) >= rect.h / 2;
            if (!ready || changedRow || prefersReducedMotion()) {
                delete container.dataset.indicatorAnimated;
            } else if (!segmented || container.style.getPropertyValue("--indicator-x") !== `${rect.x}px`) {
                container.dataset.indicatorAnimated = "true";
            }
            container.style.setProperty("--indicator-x", `${rect.x}px`);
            container.style.setProperty("--indicator-y", `${rect.y}px`);
            container.style.setProperty("--indicator-w", `${rect.w}px`);
            container.style.setProperty("--indicator-h", `${rect.h}px`);
            if (!ready) {
                container.dataset.indicatorReady = "true";
            }
        };

        const scheduleApply = () => {
            if (typeof requestAnimationFrame !== "function") {
                apply();
                return;
            }
            if (rafSync !== null) return;
            rafSync = requestAnimationFrame(() => {
                rafSync = null;
                apply();
            });
        };

        apply();
        const resizeObserver = typeof ResizeObserver === "function"
            ? new ResizeObserver(scheduleApply)
            : null;
        resizeObserver?.observe(container);
        if (segmented && resizeObserver) {
            // Font swaps can redistribute columns without resizing the group.
            for (const item of container.querySelectorAll('[data-slot="radio"]')) {
                resizeObserver.observe(item);
            }
        }
        const mutationObserver = typeof MutationObserver === "function"
            ? new MutationObserver(scheduleApply)
            : null;
        mutationObserver?.observe(container, {
            attributes: true,
            attributeFilter: [
                "data-checked",
                "data-selected",
                "aria-current",
                "aria-pressed",
            ],
            childList: true,
            subtree: true,
        });

        const frame = typeof container.closest === "function"
            ? container.closest<HTMLElement>(".window-frame")
            : null;
        const frameObserver = frame && typeof MutationObserver === "function"
            ? new MutationObserver(scheduleApply)
            : null;
        if (frame && frameObserver) {
            frameObserver.observe(frame, {
                attributes: true,
                attributeFilter: ["data-origin-motion"],
            });
        }

        const root = typeof document !== "undefined"
            ? document.documentElement
            : null;
        const rootObserver = root && typeof MutationObserver === "function"
            ? new MutationObserver(scheduleApply)
            : null;
        if (root && rootObserver) {
            rootObserver.observe(root, {
                attributes: true,
                attributeFilter: ["data-visual-style", "data-contrast"],
            });
        }

        let active = true;
        if (typeof document !== "undefined" && document.fonts?.ready) {
            void document.fonts.ready.then(() => {
                if (active) scheduleApply();
            });
        }

        const drawer = typeof container.closest === "function"
            ? container.closest<HTMLElement>(".window-drawer-layer")
            : null;
        const drawerObserver = drawer && typeof MutationObserver === "function"
            ? new MutationObserver(scheduleApply)
            : null;
        if (drawer && drawerObserver) {
            drawerObserver.observe(drawer, {
                attributes: true,
                attributeFilter: ["hidden", "data-open", "data-starting-style"],
            });
        }

        return () => {
            active = false;
            if (rafSync !== null && typeof cancelAnimationFrame === "function") {
                cancelAnimationFrame(rafSync);
            }
            resizeObserver?.disconnect();
            mutationObserver?.disconnect();
            frameObserver?.disconnect();
            rootObserver?.disconnect();
            drawerObserver?.disconnect();
        };
    }, [ref, targetSelector, enabled, ...deps]);
}
