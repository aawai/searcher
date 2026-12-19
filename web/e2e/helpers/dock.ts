import type { Locator, Page } from "playwright";

export function dockNav(page: Page): Locator {
    return page.locator(
        "nav[aria-label='任务栏']:not([data-ending-style]), nav.dock-bar:not([data-ending-style])",
    );
}

export function dockItem(page: Page, id: string): Locator {
    return page.locator(`[data-dock-id="${id}"]`);
}

export function windowFrame(page: Page, id: string): Locator {
    return page.locator(`[data-window-id="${id}"]`);
}

/** A window entry's accessible name carries its state: "笔记（已打开）". */
export function dockSystemButton(page: Page, name: string): Locator {
    return dockNav(page).getByRole("button", {
        name: new RegExp(`^${name}(（[^）]*）)?$`),
    });
}

export function dockAppButton(page: Page, name: string): Locator {
    return dockNav(page).getByRole("button", { name, exact: true });
}

export function dockOptionsMenu(page: Page): Locator {
    return dockNav(page).locator('button[data-dock-action="menu"]');
}

export function dockManagementModal(page: Page): Locator {
    return page.locator('[data-dock-modal="management"]');
}

export function dockSettingsSection(page: Page): Locator {
    return page.locator("[data-dock-settings]");
}

export async function openDockOptions(page: Page): Promise<Locator> {
    const nav = dockNav(page);
    await nav.waitFor({ state: "visible" });
    await nav.evaluate((el) =>
        Promise.all(el.getAnimations().map((a) => a.finished))
    ).catch(() => {});
    const menuBtn = dockOptionsMenu(page);
    if (await menuBtn.count() > 0) {
        await menuBtn.click();
    } else {
        const target = nav.locator(
            "button[data-dock-id], button[data-dock-app-id]",
        ).first();
        await target.waitFor({ state: "visible" });
        const isTouch = await page.evaluate(() =>
            matchMedia("(pointer: coarse)").matches || innerWidth < 768
        );
        if (isTouch) {
            const box = (await target.boundingBox())!;
            const point = {
                x: box.x + box.width / 2,
                y: box.y + box.height / 2,
            };
            const session = await page.context().newCDPSession(page);
            try {
                await session.send("Input.dispatchTouchEvent", {
                    type: "touchStart",
                    touchPoints: [{ x: point.x, y: point.y, id: 1 }],
                });
                await page.waitForTimeout(320);
                await session.send("Input.dispatchTouchEvent", {
                    type: "touchEnd",
                    touchPoints: [],
                });
                await page.locator("[data-dock-item-menu]").waitFor({
                    state: "visible",
                });
            } finally {
                await session.detach();
            }
            await page.locator('[data-dock-action="open-options"]').tap();
        } else {
            await target.click({ button: "right" });
            await page.locator("[data-dock-item-menu]").waitFor({
                state: "visible",
            });
            await page.locator('[data-dock-action="open-options"]').click();
        }
    }
    const popover = page.locator(".dock-options-menu");
    await popover.waitFor({ state: "visible" });
    return popover;
}

export async function closeDockSettings(page: Page): Promise<void> {
    const settings = windowFrame(page, "settings");
    await settings.locator('button[data-window-action="close"]').click();
    await settings.waitFor({ state: "hidden" });
}

export async function openDockManagement(page: Page): Promise<Locator> {
    await openDockOptions(page);
    await page.locator('[data-dock-action="manage"]').click();
    const section = dockSettingsSection(page);
    await section.waitFor({ state: "visible" });
    await section.locator("[data-dock-system-toggle]").first().waitFor({
        state: "visible",
    });
    return section;
}

const DOCK_EDGE_LABEL_TO_ID: Record<string, string> = {
    "底部": "bottom",
    "顶部": "top",
    "左侧": "left",
    "右侧": "right",
    bottom: "bottom",
    top: "top",
    left: "left",
    right: "right",
};

export async function setDockEdgeViaManagement(
    page: Page,
    edgeOrLabel: string,
): Promise<void> {
    const edge = DOCK_EDGE_LABEL_TO_ID[edgeOrLabel] ?? edgeOrLabel;
    const wasOpen = await windowFrame(page, "settings").isVisible();
    const section = await openDockManagement(page);
    await section.locator(`[data-dock-edge="${edge}"]`).click();
    if (!wasOpen) await closeDockSettings(page);
}

export async function collapseDockViaMenu(page: Page): Promise<void> {
    await openDockOptions(page);
    const collapseItem = page.locator('[data-dock-action="collapse"]');
    await collapseItem.waitFor({ state: "visible" });
    await collapseItem.click();
}

export function expandBall(page: Page): Locator {
    return page.locator(
        'button[data-dock-action="expand"]:not([data-ending-style]), .dock-ball:not([data-ending-style])',
    );
}

export function userMenuTrigger(page: Page): Locator {
    return page.getByRole("button", { name: /^用户菜单/ }).or(
        page.locator(".user-avatar-trigger"),
    );
}
