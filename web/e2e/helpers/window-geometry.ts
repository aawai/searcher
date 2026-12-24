import type { BrowserContextOptions, Locator, Page } from "playwright";
import type { RectBox } from "./browser.ts";
import { windowFrame } from "./dock.ts";

export const DESKTOP: BrowserContextOptions = {
    viewport: { width: 1440, height: 900 },
};

/** The free-window work area: viewport minus `--window-margin`, topbar and the Dock. */
export function workArea(page: Page): Promise<RectBox & { margin: number }> {
    return page.evaluate(() => {
        const styles = getComputedStyle(document.documentElement);
        const margin = parseFloat(styles.getPropertyValue("--window-margin"));
        const topbarGap = parseFloat(styles.getPropertyValue("--space-2"));
        let left = margin, right = innerWidth - margin;
        let top = margin, bottom = innerHeight - margin;
        const topbar = document.querySelector<HTMLElement>(".topbar");
        if (topbar) {
            const topbarRect = topbar.getBoundingClientRect();
            if (
                topbarRect.width && topbarRect.height &&
                getComputedStyle(topbar).visibility !== "hidden"
            ) top = Math.max(top, topbarRect.bottom + topbarGap);
        }
        const dock = document.querySelector<HTMLElement>(
            ".dock-container:not([inert])",
        )!;
        const rect = dock.getBoundingClientRect();
        const edge = dock.dataset.edge;
        if (edge === "left") left = Math.max(left, rect.right + margin);
        if (edge === "right") right = Math.min(right, rect.left - margin);
        if (edge === "top") top = Math.max(top, rect.bottom + margin);
        if (edge === "bottom") bottom = Math.min(bottom, rect.top - margin);
        return {
            margin,
            x: left,
            y: top,
            width: right - left,
            height: bottom - top,
        };
    });
}

export async function waitForFrame(
    page: Page,
    id: string,
    expected: RectBox,
): Promise<void> {
    try {
        await page.waitForFunction(([id, expected]) => {
            const rect = document.querySelector(`[data-window-id="${id}"]`)
                ?.getBoundingClientRect();
            return rect && rect.width > 0 &&
                (["x", "y", "width", "height"] as const).every((key) =>
                    Math.abs(rect[key] - expected[key]) < 0.5
                );
        }, [id, expected] as const);
    } catch (error) {
        const actual = await windowFrame(page, id).boundingBox();
        throw new Error(
            `${id} frame ${JSON.stringify(actual)} ≠ ${
                JSON.stringify(expected)
            }`,
            { cause: error },
        );
    }
}

export type WindowPresetAction = "left" | "right" | "center" | "default";
export type WindowOpAction =
    | "move"
    | "resize-n"
    | "resize-s"
    | "resize-w"
    | "resize-e";

export async function choosePreset(
    page: Page,
    frame: Locator,
    action: WindowPresetAction | WindowOpAction,
    waitClosed = false,
): Promise<void> {
    const trigger = frame.locator("[data-window-menu]");
    await trigger.click();
    if (action === "move" || action.startsWith("resize-")) {
        await page.locator('[data-window-submenu="move-resize"]').click();
        await page.locator(`[data-window-op="${action}"]`).click();
    } else {
        await page.locator(`[data-window-preset="${action}"]`).click();
    }
    if (waitClosed) {
        await page.waitForFunction(() =>
            !document.querySelector(
                '[data-window-id="settings"] [data-window-menu]',
            )
                ?.getAttribute("aria-expanded")?.includes("true")
        );
    }
}

export const isFocused = (locator: Locator): Promise<boolean> =>
    locator.evaluate((node) => document.activeElement === node);
