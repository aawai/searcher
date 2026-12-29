import { test } from "vitest";
import sharp from "sharp";
import { ACCENT_IDS, VISUAL_STYLE_IDS } from "../../src/shared/contracts.ts";
import { checkSelectedFocus } from "./helpers/rendered-contrast.ts";
import {
    openAuthenticatedPage,
    openE2eHarness,
} from "./helpers/production-app.ts";

test.concurrent.each(VISUAL_STYLE_IDS)("selected settings navigation has an independent keyboard outline: %s", async (style) => {
    await using harness = await openE2eHarness();
    await using session = await openAuthenticatedPage(harness, {
        username: "settings_focus",
        path: "/settings/appearance",
        contextOptions: {
            viewport: { width: 1280, height: 800 },
            reducedMotion: "reduce",
        },
    });
    const { page } = session;
    const cdp = await page.context().newCDPSession(page);
    await page.locator(`[data-visual-style-option="${style}"]`).click();
    for (const theme of ["light", "dark"]) {
        await page.locator(`[data-theme-option="${theme}"]`).click();
        for (const accent of ACCENT_IDS) {
            const swatch = page.locator(
                `.accent-swatch-color[data-accent="${accent}"]`,
            );
            await swatch.click();
            await page
                .locator(
                    `html[data-theme="${theme}"][data-accent="${accent}"]`,
                )
                .waitFor();
            await checkSelectedFocus(
                page,
                `${style}/${theme}/${accent}/DPR1`,
                cdp,
            );
        }
        if (style === "pebble") {
            await page.locator('.accent-swatch-color[data-accent="rose"]').click();
            const highContrast = page.locator("[data-high-contrast-toggle]");
            await highContrast.click();
            await page.locator('html[data-contrast="more"]').waitFor();
            await checkSelectedFocus(page, `pebble/${theme}/high-contrast`, cdp);
            await highContrast.click();
            await page.emulateMedia({ forcedColors: "active" });
            await checkSelectedFocus(page, `pebble/${theme}/forced`, cdp);
            await page.emulateMedia({ forcedColors: "none" });
        }
    }
    if (style !== VISUAL_STYLE_IDS.at(-1)) return;
    await page.locator('.accent-swatch-color[data-accent="wallpaper"]').click();
    await page.getByTestId("wallpaper-file-input").setInputFiles({
        name: "teal.png",
        mimeType: "image/png",
        buffer: await sharp({
            create: { width: 640, height: 360, channels: 3, background: "#147c78" },
        }).png().toBuffer(),
    });
    await page.waitForFunction(() =>
        Boolean(document.documentElement.style.getPropertyValue("--wallpaper-accent"))
    );
    await checkSelectedFocus(page, "wallpaper", cdp);
    await page.locator("[data-high-contrast-toggle]").click();
    await checkSelectedFocus(page, "high contrast", cdp);
    await page.emulateMedia({ forcedColors: "active" });
    await checkSelectedFocus(page, "forced colors", cdp);
});
