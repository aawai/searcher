import {
    defaultDropAnimationSideEffects,
    type DropAnimation,
} from "@dnd-kit/core";
import type { useSortable } from "@dnd-kit/sortable";

export const DND_DAMPED_EASING = "cubic-bezier(0.22, 1, 0.36, 1)";
export const DND_SORTABLE_DURATION_MS = 220;
export const DND_DROP_DURATION_MS = 210;

export type SortableTransitionConfig = NonNullable<
    Parameters<typeof useSortable>[0]["transition"]
>;
export type DndDropAnimationConfig = Exclude<
    DropAnimation,
    (...args: never[]) => unknown
>;

const SORTABLE_TRANSITION: SortableTransitionConfig = Object.freeze({
    duration: DND_SORTABLE_DURATION_MS,
    easing: DND_DAMPED_EASING,
});

const DROP_ANIMATION: DndDropAnimationConfig = Object.freeze({
    duration: DND_DROP_DURATION_MS,
    easing: DND_DAMPED_EASING,
    sideEffects: defaultDropAnimationSideEffects({
        styles: {
            active: {
                opacity: "0.35",
            },
        },
    }),
});

export function prefersReducedMotion(): boolean {
    if (typeof globalThis.matchMedia !== "function") return false;
    return globalThis.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/**
 * Shared damped magnetic transition for `@dnd-kit/sortable` items.
 * Returns null under `prefers-reduced-motion: reduce`.
 */
export function getSortableTransition(
    reducedMotion: boolean = prefersReducedMotion(),
): SortableTransitionConfig | null {
    return reducedMotion ? null : SORTABLE_TRANSITION;
}

/**
 * Shared damped drop animation for `@dnd-kit/core` DragOverlay instances.
 * Returns null under `prefers-reduced-motion: reduce`.
 */
export function getDndDropAnimation(
    reducedMotion: boolean = prefersReducedMotion(),
): DndDropAnimationConfig | null {
    return reducedMotion ? null : DROP_ANIMATION;
}
