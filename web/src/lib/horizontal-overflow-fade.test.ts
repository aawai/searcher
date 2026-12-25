import { test } from "vitest";
import { assertEquals } from "@std/assert";
import {
    bindHorizontalOverflowFade,
    computeHorizontalOverflow,
} from "./horizontal-overflow-fade.ts";

test("computeHorizontalOverflow respects 2px rounding tolerance on both edges", () => {
    assertEquals(computeHorizontalOverflow(0, 300, 300), {
        left: false,
        right: false,
    });
    assertEquals(computeHorizontalOverflow(0, 300, 302), {
        left: false,
        right: false,
    });
    assertEquals(computeHorizontalOverflow(0, 300, 420), {
        left: false,
        right: true,
    });
    assertEquals(computeHorizontalOverflow(40, 300, 420), {
        left: true,
        right: true,
    });
    assertEquals(computeHorizontalOverflow(119, 300, 420), {
        left: true,
        right: false,
    });
});

test("bindHorizontalOverflowFade updates dataset on scroll and clears on cleanup", () => {
    const wrap = { dataset: {} as DOMStringMap } as HTMLElement;
    const listeners = new Map<string, EventListener>();
    let scrollLeft = 0;
    const scroller = {
        get scrollLeft() {
            return scrollLeft;
        },
        clientWidth: 200,
        scrollWidth: 400,
        addEventListener(type: string, handler: EventListener) {
            listeners.set(type, handler);
        },
        removeEventListener(type: string) {
            listeners.delete(type);
        },
    } as unknown as HTMLElement;

    const cleanup = bindHorizontalOverflowFade(wrap, scroller);
    assertEquals(wrap.dataset.overflowLeft, undefined);
    assertEquals(wrap.dataset.overflowRight, "true");

    scrollLeft = 100;
    listeners.get("scroll")?.(new Event("scroll"));
    assertEquals(wrap.dataset.overflowLeft, "true");
    assertEquals(wrap.dataset.overflowRight, "true");

    scrollLeft = 200;
    listeners.get("scroll")?.(new Event("scroll"));
    assertEquals(wrap.dataset.overflowLeft, "true");
    assertEquals(wrap.dataset.overflowRight, undefined);

    cleanup();
    assertEquals(listeners.size, 0);
    assertEquals(wrap.dataset.overflowLeft, undefined);
    assertEquals(wrap.dataset.overflowRight, undefined);
});
