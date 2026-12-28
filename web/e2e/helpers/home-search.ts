import { assert, assertEquals } from "@std/assert";
import type { Page } from "playwright";

/** Compare actual paint and interaction with the available space, including fractional heights. */
export async function assertNarrowMasthead(page: Page, open = false) {
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    const after = await page
        .locator(".home-masthead__sheet")
        .evaluate(async (sheet) => {
            const block = sheet.querySelector(
                ".home-masthead__content > :first-child",
            )!;
            const search = document.querySelector(".search-frame")!;
            const sample = () => ({
                search: search.getBoundingClientRect().top,
                top: (sheet as HTMLElement).offsetTop,
                chromeBottom: document
                    .querySelector(".topbar")!
                    .getBoundingClientRect().bottom,
                scrollBottom: sheet
                    .querySelector(".home-masthead__scroll")!
                    .getBoundingClientRect().bottom,
                bottom: sheet.getBoundingClientRect().bottom,
                block: block.getBoundingClientRect().height,
                textBottom: block.getBoundingClientRect().bottom,
                visible: block.checkVisibility({
                    opacityProperty: true,
                    visibilityProperty: true,
                }),
                peek: document
                    .querySelector(".home-masthead__peek")
                    ?.getBoundingClientRect().bottom,
                focused: document.activeElement?.outerHTML.slice(0, 100),
                open: sheet.getAttribute("data-open") === "true",
            });
            const hero = document.querySelector(".hero")!;
            const deadline = performance.now() + 5_000;
            let before;
            while (true) {
                const { promise, resolve } = Promise.withResolvers<number>();
                requestAnimationFrame(resolve);
                await promise;
                const moving = [hero, sheet].some((node) =>
                    node
                        .getAnimations()
                        .some(
                            (motion) =>
                                Number.isFinite(
                                    motion.effect?.getComputedTiming().endTime,
                                ) &&
                                (motion.playState === "running" ||
                                    motion.pending),
                        ),
                );
                const after = sample();
                if (
                    moving &&
                    after.visible &&
                    !after.open &&
                    after.textBottom > after.search
                ) {
                    throw new Error(
                        `masthead crossed moving search: ${JSON.stringify(after)}`,
                    );
                }
                if (!moving && JSON.stringify(before) === JSON.stringify(after))
                    return after;
                if (performance.now() >= deadline) {
                    throw new Error(JSON.stringify({ moving, before, after }));
                }
                before = moving ? undefined : after;
            }
        });
    const evidence = JSON.stringify(after);
    assertEquals(after.open, open, evidence);
    if (open) {
        assert(after.search - after.bottom >= 24, evidence);
        return after;
    }
    const fits = after.search - after.top >= after.block + 8;
    assertEquals(after.visible, fits, evidence);
    if (fits) {
        assert(after.textBottom <= after.scrollBottom, evidence);
        assert(after.search - after.textBottom >= 8, evidence);
        if (after.peek !== undefined)
            assert(after.search - after.peek >= 8, evidence);
    } else {
        assertEquals(after.peek, undefined, evidence);
    }
    return after;
}
