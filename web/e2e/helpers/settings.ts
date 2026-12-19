import type { Locator, Page } from "playwright";

/** Enters preferences from the signed-in user menu, preserving normal history. */
export async function openSettings(page: Page): Promise<Locator> {
    const origin = new URL(page.url()).origin;
    await page.locator(".user-avatar-trigger").click();
    await page.locator('[data-user-menu-item="settings"]').click();
    await page.waitForURL(`${origin}/settings`);
    const navigation = page.locator('[data-nav="settings"]');
    await navigation.waitFor({ state: "visible" });
    return navigation;
}
