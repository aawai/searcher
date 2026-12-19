import type { Page } from "playwright";

const highlighted = (page: Page) =>
    page.evaluate(() =>
        document.querySelector('[role="menuitem"][data-highlighted]')
            ?.textContent ?? null
    );

/**
 * Moves the highlight of an open menu to `name` with ArrowDown only, so a
 * following Enter chooses it the way a keyboard user would.
 */
export async function highlightMenuItem(
    page: Page,
    name: string,
    maxSteps = 16,
): Promise<void> {
    await page.getByRole("menuitem", { name, exact: true }).waitFor();
    for (let step = 0; step < maxSteps; step++) {
        const before = await highlighted(page);
        if (before === name) return;
        await page.keyboard.press("ArrowDown");
        await page.waitForFunction(
            (before) =>
                (document.querySelector('[role="menuitem"][data-highlighted]')
                    ?.textContent ?? null) !== before,
            before,
        );
    }
    throw new Error(`menu item "${name}" not reached by ArrowDown`);
}

/**
 * Moves the highlight of an open menu to the item matching `selector` with
 * ArrowDown only, avoiding reliance on mutable visible menu text.
 */
export async function highlightMenuItemBySelector(
    page: Page,
    selector: string,
    maxSteps = 16,
): Promise<void> {
    await page.locator(selector).waitFor();
    for (let step = 0; step < maxSteps; step++) {
        const matched = await page.evaluate(
            (sel) =>
                Boolean(
                    document.querySelector('[role="menuitem"][data-highlighted]')
                        ?.matches(sel),
                ),
            selector,
        );
        if (matched) return;
        const before = await highlighted(page);
        await page.keyboard.press("ArrowDown");
        await page.waitForFunction(
            (prev) =>
                (document.querySelector('[role="menuitem"][data-highlighted]')
                    ?.textContent ?? null) !== prev,
            before,
        );
    }
    throw new Error(`menu item matching "${selector}" not reached by ArrowDown`);
}
