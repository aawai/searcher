import type { Locator } from "playwright";

/** Sample the usable slot, not just the pseudo-element's declared insets. */
export async function assertTouchSlot(locator: Locator, width = 44) {
    const miss = await locator.evaluate((target, width) => {
        const box = target.getBoundingClientRect();
        const cx = box.x + box.width / 2;
        const cy = box.y + box.height / 2;
        for (let dy = -21; dy <= 21; dy++) {
            for (let dx = 1 - width / 2; dx <= width / 2 - 1; dx++) {
                const hit = document.elementFromPoint(cx + dx, cy + dy);
                if (target.contains(hit)) continue;
                // Rounded corners may end in blank space, never in another action.
                if (
                    Math.abs(dx) > width / 2 - 7 &&
                    Math.abs(dy) > 15 &&
                    !hit?.closest(
                        'button, a, input, [role="button"], [role="radio"]',
                    )
                )
                    continue;
                return { cx, cy, dx, dy, hit: hit?.outerHTML.slice(0, 160) };
            }
        }
        return null;
    }, width);
    if (miss)
        throw new Error(
            `${locator}: ${width}×44 slot intercepted: ${JSON.stringify(miss)}`,
        );
}

/**
 * The size of an element's hit area: its box grown by the shared touch-target
 * `::after` (primitives.css), which extends past the box on a touch screen
 * while the visible size stays unchanged.
 */
export function hitSize(locator: Locator) {
    return locator.evaluate((element) => {
        const box = element.getBoundingClientRect();
        const after = getComputedStyle(element, "::after");
        const grow = (inset: string) =>
            after.position === "absolute"
                ? Math.max(0, -(parseFloat(inset) || 0))
                : 0;
        return {
            width: box.width + grow(after.left) + grow(after.right),
            height: box.height + grow(after.top) + grow(after.bottom),
        };
    });
}
