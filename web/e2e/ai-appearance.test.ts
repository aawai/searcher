import type { BrowserContextOptions, Page } from "playwright";
import { expect, test } from "vitest";
import sharp from "sharp";
import { AiSpaceService } from "../../src/features/ai/space-service.ts";
import { AiBlobStore } from "../../src/internal/storage/binary-asset-store.ts";
import { seedImageGallery } from "../../src/testing/ai-gallery.ts";
import {
    action, closeContext, dialog, enableImageTarget, fixture, input, send, setup, shot, viewport,
} from "./helpers/ai-conversation.ts";
import { scopedEnv, startFakeAiProvider } from "./helpers/fake-ai.ts";
import { openE2eHarness, type E2eHarness } from "./helpers/production-app.ts";
import { runE2eStep } from "./helpers/step.ts";
import { assertTouchSlot } from "./helpers/touch-target.ts";

// Pair each style with opposite devices and tones across the two journeys.
// Gallery covers normal and high contrast on both desktop and touch.
const samples = [
    { visualStyle: "standard", composer: "dark", gallery: "light", touch: "composer" },
    { visualStyle: "pebble", composer: "dark", gallery: "high-contrast-light", touch: "gallery" },
    { visualStyle: "vivid", composer: "light", gallery: "dark", touch: "gallery" },
    { visualStyle: "retro", composer: "light", gallery: "high-contrast-dark", touch: "composer" },
] as const;

async function checkAppearances(
    harness: E2eHarness,
    options: BrowserContextOptions,
    path: string,
    scenario: "composer" | "gallery",
    check: (page: Page, view: { narrow: boolean; highContrast: boolean; label: string }) => Promise<void>,
) {
    const evidence = process.env.E2E_EVIDENCE_DIR;
    const allThemes = scenario === "gallery"
        ? ["light", "dark", "high-contrast-light", "high-contrast-dark"]
        : ["light", "dark"];
    for (const narrow of [false, true]) {
        await harness.withPage({
            ...options,
            hasTouch: narrow,
            viewport: narrow ? { width: 390, height: 844 } : viewport,
            reducedMotion: narrow ? "reduce" : "no-preference",
        }, async (page, context) => {
            for (const sample of samples) {
                if (!evidence && narrow !== (sample.touch === scenario)) continue;
                const { visualStyle } = sample;
                const themes = evidence ? allThemes : [sample[scenario]];
                for (const theme of themes) {
                    const label = [visualStyle, theme, narrow ? "narrow" : "desktop"].join("-");
                    await runE2eStep(label, async () => {
                        const saved = await context.request.patch(harness.origin + "/api/preferences", {
                            headers: { Origin: harness.origin },
                            data: { visualStyle, theme, accent: "rose", botanicalScene: null },
                        });
                        if (!saved.ok()) throw Error(await saved.text());
                        await page.goto(path);
                        const highContrast = theme.startsWith("high-");
                        await page.waitForFunction(({ style, tone, contrast }) => {
                            const data = document.documentElement.dataset;
                            return (data.visualStyle ?? "standard") === style && data.theme === tone &&
                                (data.contrast === "more") === contrast;
                        }, { style: visualStyle, tone: theme.replace("high-contrast-", ""), contrast: highContrast });
                        await check(page, { narrow, highContrast, label });
                    });
                }
            }
        });
    }
}

test("四种风格的浅深色、触控窄窗、减少动效与 Escape 焦点回收", async () => {
    using _key = scopedEnv("ENCRYPTION_KEY", "ai-evolution-local", {
        keepExisting: true,
    });
    await using fake = await startFakeAiProvider(fixture);
    await using harness = await openE2eHarness();
    const { user, options } = await setup(
        harness,
        fake.origin,
        "ai_appearance",
    );
    const path = harness.origin + "/ask/" + user.conversationId;
    await checkAppearances(harness, options, path, "composer", async (page, { narrow, label }) => {
        await page
            .locator(
                '[data-message-id="' +
                    user.assistantMessageId +
                    '"]',
            )
            .waitFor();
        await action(page, "settings").waitFor();
        await page.evaluate(async () => {
            await document.fonts.ready;
        });
        const rail = page.locator(".ask-composer__toolbar");
        expect(
            await rail.evaluate(
                (el) => el.scrollWidth <= el.clientWidth + 1,
            ),
        ).toBe(true);
        expect(await action(page, "context").count()).toBe(0);
        if (narrow) {
            for (const name of ["add", "web-search-toggle", "settings"])
                await assertTouchSlot(action(page, name));
            await action(page, "settings").tap();
            await assertTouchSlot(action(page, "context"));
            await action(page, "context").tap();
        } else {
            await action(page, "settings").press("Enter");
            await action(page, "context").press("Enter");
        }
        await dialog(page)
            .locator('[data-ask-preview="ready"]')
            .waitFor();
        expect(
            await dialog(page).evaluate((el) => {
                const b = el.getBoundingClientRect();
                return (
                    b.left >= -1 &&
                    b.right <= innerWidth + 1 &&
                    b.top >= -1 &&
                    b.bottom <= innerHeight + 1 &&
                    el.scrollWidth <= el.clientWidth + 1
                );
            }),
        ).toBe(true);
        await shot(page, label + "-context");
        await closeContext(page);
        await shot(page, label);
        await action(page, "settings").click();
        if (narrow) await assertTouchSlot(action(page, "image-create"));
        await action(page, "image-create").click();
        await page.locator(".image-studio-card").getByRole("textbox")
            .fill("valley watercolor");
        expect(
            await action(page, "image-submit").isDisabled(),
        ).toBe(true);
        await shot(page, label + "-image");
        await page.keyboard.press("Escape");
        await page.locator(".image-studio-card").waitFor({ state: "hidden" });
        await page.waitForFunction(() => document.activeElement?.matches(".ask-composer__textarea"));
    });
    expect(fake.chatBodies).toEqual([]);
});

test("一键确认横竖双图，多主题下占位、侧栏与按日图库不遮挡内容", async () => {
    using _key = scopedEnv("ENCRYPTION_KEY", "ai-evolution-local", { keepExisting: true });
    const gate = Promise.withResolvers<void>();
    const requests: unknown[] = [];
    const aiBlobs = new AiBlobStore(":memory:");
    const image = await sharp({ create: { width: 384, height: 256, channels: 3, background: "#32745d" } }).png().toBuffer();
    await using fake = await startFakeAiProvider({
        ...fixture,
        toolCalls: [{ id: "two-wallpapers", name: "generate_image", arguments: {
            prompt: "Station at dawn", items: [
                { prompt: "Landscape at dawn", aspectRatio: "16:9" },
                { prompt: "Portrait at dawn", aspectRatio: "9:16" },
            ],
        } }],
        async images(request) {
            requests.push(await request.json());
            await gate.promise;
            return Response.json({ data: [{ b64_json: image.toString("base64") }] });
        },
    });
    await using harness = await openE2eHarness({ app: { aiBlobs } });
    const { user, options } = await setup(harness, fake.origin, "ai_image_matrix");
    const { page } = await harness.newPage(options);
    await enableImageTarget(harness, page, user.providerId);
    const space = await new AiSpaceService(harness.app.store).create(user.id, { name: "Illustrations" });
    await seedImageGallery(harness.app.store, aiBlobs, user.id, { id: user.providerId, name: "Gallery" }, space, 6);
    await harness.app.store.nativeTransaction((db) => {
        const date = new Date();
        const update = db.prepare("UPDATE ai_images SET created_at=?,prompt=? WHERE id=?");
        for (let i = 0; i < 6; i++) {
            if (i === 3) date.setDate(date.getDate() - 1);
            update.run(date.getTime() - i, "Lake " + (i + 1), "image-" + i);
        }
    });
    const path = harness.origin + "/ask/" + user.conversationId;
    try {
        await page.goto(path);
        await action(page, "settings").click();
        await page.locator('[data-ask-tool="images"]').click();
        await page.keyboard.press("Escape");
        await send(page, "PC and phone wallpapers");
        const confirm = page.locator('[data-ask-action="image-confirm"][data-agent-confirm]');
        await confirm.waitFor();
        expect(requests).toEqual([]);
        await confirm.click();
        await page.locator(".image-progress-pending").nth(1).waitFor();
        await expect.poll(() => requests.length).toBe(1);
        expect(await page.locator(".image-studio-card").count()).toBe(0);
        expect(await input(page).isVisible()).toBe(true);
        await checkAppearances(harness, options, path, "gallery", async (browser, { narrow, highContrast, label }) => {
            const pending = browser.locator(".image-progress-pending");
            await pending.nth(1).waitFor();
            await pending.first().scrollIntoViewIfNeeded();
            await browser.evaluate(async () => { await document.fonts.ready; });
            const animation = await pending.first().evaluate((item) => getComputedStyle(item).animationName);
            if (narrow) expect(animation).toBe("none");
            else if (!highContrast) expect(animation).not.toBe("none");
            expect(await browser.locator(".ask-thread__viewport").evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
            await shot(browser, label + "-pending");
            if (narrow) await action(browser, "history").first().tap();
            const sidebar = narrow ? browser.locator("[data-ask-drawer]") : browser;
            const gallery = sidebar.locator(".ask-sidebar__nav-item");
            const dot = sidebar.locator('.ask-sidebar__item.is-active[data-streaming="true"] .ask-sidebar__streaming-dot');
            await dot.waitFor();
            if (narrow || highContrast) {
                const status = await dot.evaluate((element) => ({
                    motion: getComputedStyle(element).animationName,
                    ink: getComputedStyle(element).backgroundColor,
                    row: getComputedStyle(element.parentElement!).backgroundColor,
                }));
                expect(status.motion).toBe("none");
                expect(status.ink).not.toBe(status.row);
            }
            await gallery.waitFor();
            if (narrow) await assertTouchSlot(gallery);
            await shot(browser, label + "-sidebar");
            if (label === "standard-light-desktop") {
                await browser.locator(".ask-history-filter-trigger").click();
                const select = browser.locator(".ask-history-filters select").first();
                await select.selectOption("favorite");
                expect(await select.isVisible()).toBe(true);
                await select.selectOption("recent");
                await browser.keyboard.press("Escape");
            }
            await gallery.click();
            const wall = browser.locator(".image-gallery");
            await wall.locator(".image-gallery__day").nth(1).waitFor();
            expect(await wall.locator(".image-gallery__tile").count()).toBe(6);
            expect(await wall.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
            if (narrow) await assertTouchSlot(wall.locator(".image-gallery__header > .button--icon"));
            await wall.locator("img").evaluateAll(async (images: HTMLImageElement[]) => {
                await Promise.all(images.map((image) => image.decode()));
            });
            await shot(browser, label + "-gallery");
            await browser.keyboard.press("Escape");
            await wall.waitFor({ state: "hidden" });
        });
    } finally {
        gate.resolve();
    }
    await page.locator(".image-studio-message img").nth(1).waitFor();
    expect(requests).toMatchObject([
        { prompt: "Landscape at dawn", size: "1536x1024" },
        { prompt: "Portrait at dawn", size: "1024x1536" },
    ]);
});
