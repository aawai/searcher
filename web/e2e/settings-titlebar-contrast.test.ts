import { test } from "vitest";
import { VISUAL_STYLE_IDS } from "../../src/shared/contracts.ts";
import { dockItem, windowFrame } from "./helpers/dock.ts";
import {
    openAuthenticatedPage,
    openE2eHarness,
} from "./helpers/production-app.ts";
import { checkWindowControls } from "./helpers/rendered-contrast.ts";
import { choosePreset, isFocused } from "./helpers/window-geometry.ts";

test.concurrent.each(VISUAL_STYLE_IDS)("settings titlebar contrast in both window roles and interaction states: %s", async (style) => {
    await using harness = await openE2eHarness();
    await using session = await openAuthenticatedPage(harness, {
        username: "settings_ink",
        path: "/settings/appearance",
        contextOptions: {
            viewport: { width: 1600, height: 900 },
            reducedMotion: "reduce",
        },
    });
    const { page } = session;
    const cdp = await page.context().newCDPSession(page);
    const settings = windowFrame(page, "settings");
    await choosePreset(page, settings, "left");
    await dockItem(page, "apps").click();
    await choosePreset(page, windowFrame(page, "apps"), "right");
    await dockItem(page, "settings").click();
    const controls = settings.locator(".window-frame__actions button:visible");
    const menu = settings.locator("[data-window-menu]");
    await page.locator(`[data-visual-style-option="${style}"]`).click();
    for (const theme of ["light", "dark"]) {
        await page.locator(`[data-theme-option="${theme}"]`).click();
        await page.mouse.move(1, 1);
        await checkWindowControls(settings, true, cdp);
        await settings.locator(".window-frame__titlebar").focus();
        for (let i = 0; i < 8 && !(await isFocused(menu)); i++) {
            await page.keyboard.press("Tab");
        }
        const buttons = await controls.evaluateAll((elements) =>
            elements.map((button) => ({
                menu: button.hasAttribute("data-window-menu"),
                dismiss: button.hasAttribute("data-window-dismiss"),
            })),
        );
        for (const index of buttons.keys()) {
            await checkWindowControls(settings, true, cdp, { index, state: ":focus-visible" });
            await page.keyboard.press("Tab");
        }
        await menu.click();
        await page.getByRole("menu").waitFor();
        await checkWindowControls(settings, true, cdp);
        await page.keyboard.press("Escape");
        await page.getByRole("menu").waitFor({ state: "hidden" });
        for (const active of [true, false]) {
            if (!active) {
                await dockItem(page, "apps").click();
                await page.mouse.move(1, 1);
                await checkWindowControls(settings, false, cdp);
            }
            for (const [index, button] of buttons.entries()) {
                await controls.nth(index).hover();
                await checkWindowControls(settings, active, cdp, { index, state: ":hover" });
                // The menu opens on down; other non-dismiss actions activate
                // the background window on down rather than staying inactive.
                if (button.menu || (!active && !button.dismiss)) continue;
                await page.mouse.down();
                try {
                    await checkWindowControls(settings, active, cdp, { index, state: ":active" });
                } finally {
                    await page.mouse.move(1, 1);
                    await page.mouse.up();
                }
            }
        }
        await dockItem(page, "settings").click();
        await settings.and(page.locator('[data-active="true"]')).waitFor();
    }
});
