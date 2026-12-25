import { test } from "vitest";
import { assertEquals } from "@std/assert";
import {
    DND_DAMPED_EASING,
    DND_DROP_DURATION_MS,
    DND_SORTABLE_DURATION_MS,
    getDndDropAnimation,
    getSortableTransition,
} from "./drag-motion.ts";

test("getSortableTransition: returns stable damped singleton or null under reduced motion", () => {
    assertEquals(getSortableTransition(true), null);
    const first = getSortableTransition(false);
    const second = getSortableTransition(false);
    assertEquals(first, {
        duration: DND_SORTABLE_DURATION_MS,
        easing: DND_DAMPED_EASING,
    });
    assertEquals(first === second, true);
});

test("getDndDropAnimation: returns stable damped singleton or null under reduced motion", () => {
    assertEquals(getDndDropAnimation(true), null);
    const first = getDndDropAnimation(false);
    const second = getDndDropAnimation(false);
    assertEquals(first?.duration, DND_DROP_DURATION_MS);
    assertEquals(first?.easing, DND_DAMPED_EASING);
    assertEquals(typeof first?.sideEffects, "function");
    assertEquals(first === second, true);
});
