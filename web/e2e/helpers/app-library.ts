import type { Locator, Page, Response } from "playwright";
import { settlePresentation } from "./browser.ts";

/**
 * 更多（N） opens the library app view (it is no longer a popup). Returns the
 * apps view surface so callers can assert the full library.
 */
export async function openMoreApps(
    page: Page,
    trigger: Locator,
): Promise<Locator> {
    await trigger.click();
    const view = page.locator('[data-library-view="apps"][data-library-apps]');
    await view.waitFor();
    await view.locator(".launcher-grid--library").waitFor();
    return view;
}

export const homeGrid = (page: Page): Locator =>
    page.locator(".launcher-grid--home");

export const homeTiles = (page: Page): Locator =>
    page.locator(".launcher-grid--home > .launcher-tile[data-tile-id]");

export const homeTile = (page: Page, id: string): Locator =>
    homeGrid(page).locator(`.launcher-tile[data-tile-id="${id}"]`);

export function readTileIds(scope: Locator): Promise<(string | null)[]> {
    return scope.evaluateAll((elements) =>
        elements.map((element) => element.getAttribute("data-tile-id"))
    );
}

/** Finds the blank point farthest from tiles on a launcher surface. */
export async function blankPoint(
    page: Page,
    selector = ".launcher-library .launcher-surface-wrap",
    settle = true,
): Promise<{ x: number; y: number }> {
    if (settle) await settlePresentation(page);
    return await page.evaluate((sel) => {
        const wrap = document.querySelector<HTMLElement>(sel);
        if (!wrap) throw new Error(`No library surface matching ${sel}`);
        const rect = wrap.getBoundingClientRect();
        const tiles = [...wrap.querySelectorAll(".launcher-tile")].map((el) =>
            el.getBoundingClientRect()
        );
        let best: { x: number; y: number; distance: number } | null = null;
        for (let y = rect.bottom - 3; y > rect.top; y -= 4) {
            for (let x = rect.left + 3; x < rect.right; x += 4) {
                const hit = document.elementFromPoint(x, y);
                if (
                    !hit || !wrap.contains(hit) ||
                    hit.closest(
                        ".launcher-tile, .launcher-app, .launcher-folder-item, .home-managing-bar, button",
                    )
                ) continue;
                const distance = tiles.length === 0 ? Infinity : Math.min(
                    ...tiles.map((tile) =>
                        Math.hypot(
                            Math.max(tile.left - x, 0, x - tile.right),
                            Math.max(tile.top - y, 0, y - tile.bottom),
                        )
                    ),
                );
                if (!best || distance > best.distance) {
                    best = { x, y, distance };
                }
            }
        }
        if (!best) throw new Error(`No blank point on surface ${sel}`);
        return { x: best.x, y: best.y };
    }, selector);
}

export async function openBlankMenu(
    page: Page,
    selector = ".launcher-library .launcher-surface-wrap",
): Promise<Locator> {
    const { x, y } = await blankPoint(page, selector);
    await page.mouse.click(x, y, { button: "right" });
    const content = page.locator('[data-slot="context-menu-content"]');
    await content.waitFor();
    await page.waitForFunction(() =>
        document.querySelector('[data-slot="context-menu-content"]')
            ?.contains(document.activeElement)
    );
    return content;
}

export async function blankMenuItem(
    page: Page,
    name: string,
    selector = ".launcher-library .launcher-surface-wrap",
): Promise<void> {
    const content = await openBlankMenu(page, selector);
    await content.getByRole("menuitem", { name, exact: true }).click();
    await content.waitFor({ state: "detached" });
}

export async function chooseContextMenu(
    page: Page,
    target: Locator,
    name: string,
): Promise<void> {
    await target.click({ button: "right" });
    await page.getByRole("menuitem", { name, exact: true }).click();
}

export async function dragPointerTo(
    page: Page,
    source: Locator,
    target: Locator,
    waitFor?: () => Promise<unknown>,
): Promise<void> {
    const a = (await source.boundingBox())!;
    const b = (await target.boundingBox())!;
    await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
    await page.mouse.down();
    await page.mouse.move(a.x + a.width / 2 + 15, a.y + a.height / 2 + 15);
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
    if (waitFor) await waitFor();
}

export function waitForApiResponse(
    page: Page,
    method: string,
    pathname: string,
    onlyOk = false,
): Promise<Response> {
    return page.waitForResponse((response) =>
        response.request().method() === method &&
        new URL(response.url()).pathname === pathname &&
        (!onlyOk || response.ok())
    );
}
