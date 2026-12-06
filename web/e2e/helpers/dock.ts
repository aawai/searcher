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
    return dockNav(page).locator(
        'button[data-dock-action="menu"], button[aria-label="任务栏选项"]',
    );
}

export function dockManagementModal(page: Page): Locator {
    return page.locator('[data-dock-modal="management"]');
}

export async function openDockManagement(page: Page): Promise<Locator> {
    await dockOptionsMenu(page).click();
    await page.getByRole("menuitem", { name: "管理任务栏" }).click();
    const modal = dockManagementModal(page);
    await modal.waitFor({ state: "visible" });
    return modal;
}

export async function setDockEdgeViaManagement(
    page: Page,
    label: string,
): Promise<void> {
    const modal = await openDockManagement(page);
    await modal.getByRole("radio", { name: label, exact: true }).click();
    await modal.getByRole("button", { name: "关闭" }).click();
    await modal.waitFor({ state: "hidden" });
}

export async function collapseDockViaMenu(page: Page): Promise<void> {
    const menuBtn = dockOptionsMenu(page);
    await menuBtn.waitFor({ state: "visible" });
    await menuBtn.click();
    const collapseItem = page.getByRole("menuitem", { name: "收起为悬浮球" });
    await collapseItem.waitFor({ state: "visible" });
    await collapseItem.click();
}

export function expandBall(page: Page): Locator {
    return page.locator(
        'button[data-dock-action="expand"]:not([data-ending-style]), button[aria-label="展开任务栏"]:not([data-ending-style]), .dock-ball:not([data-ending-style])',
    );
}

export function userMenuTrigger(page: Page): Locator {
    return page.getByRole("button", { name: /^用户菜单/ }).or(
        page.locator(".user-avatar-trigger"),
    );
}
