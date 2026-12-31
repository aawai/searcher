import type { BrowserContextOptions, Page } from "playwright";
import { expect, test } from "vitest";
import { workspacePhotos } from "./helpers/ai-photos.ts";
import { workspaceInk } from "./helpers/ai-workspace-ink.ts";
import { identitySample, imageSample, seedReading } from "./helpers/ai-workspace-samples.ts";
import { AiSpaceService } from "../../src/features/ai/space-service.ts";
import { AiBlobStore } from "../../src/internal/storage/binary-asset-store.ts";
import { seedImageGallery } from "../../src/testing/ai-gallery.ts";
import {
    action, closeContext, dialog, enableImageTarget, fixture, input, send, setup, shot, viewport,
} from "./helpers/ai-conversation.ts";
import { scopedEnv, startFakeAiProvider } from "./helpers/fake-ai.ts";
import { openE2eHarness, type E2eHarness } from "./helpers/production-app.ts";
import { runE2eStep } from "./helpers/step.ts";
import { checkResearchFooter, visibleAction } from "./helpers/ai-panels.ts";
import { assertTouchSlot } from "./helpers/touch-target.ts";
import { settlePresentation } from "./helpers/browser.ts";

// Pair each style with opposite devices and tones across the two journeys.
// Gallery covers normal and high contrast on both desktop and touch.
const samples = [
    { visualStyle: "standard", composer: "dark", gallery: "light", touch: "composer" },
    { visualStyle: "pebble", composer: "dark", gallery: "high-contrast-light", touch: "gallery" },
    { visualStyle: "vivid", composer: "light", gallery: "dark", touch: "gallery" },
    { visualStyle: "retro", composer: "light", gallery: "high-contrast-dark", touch: "composer" },
] as const;

// Isolate each evidence group: a long matrix must not age a held image
// request across unrelated styles. Routine runs keep the paired samples.
const cases = [false, true].flatMap(touch => process.env.E2E_EVIDENCE_DIR
    ? samples.map(sample => ({ touch, style: sample.visualStyle as string }))
    : [{ touch, style: "paired" }]);

async function checkAppearances(
    harness: E2eHarness,
    options: BrowserContextOptions,
    path: string,
    scenario: "composer" | "gallery",
    narrow: boolean,
    style: string,
    check: (page: Page, view: { narrow: boolean; highContrast: boolean; reduced: boolean; label: string }) => Promise<void>,
) {
    const evidence = process.env.E2E_EVIDENCE_DIR;
    const allThemes = ["light", "dark", "high-contrast-light", "high-contrast-dark"];
    await harness.withPage({
        ...options,
        hasTouch: narrow,
        viewport: narrow ? { width: 390, height: 844 } : viewport,
        reducedMotion: "no-preference",
    }, async (page, context) => {
        for (const sample of samples) {
            if (evidence ? sample.visualStyle !== style : narrow !== (sample.touch === scenario)) continue;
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
                    const highContrast = theme.startsWith("high-");
                    const reduced = theme.endsWith("dark") !== narrow;
                    await page.emulateMedia({ reducedMotion: reduced ? "reduce" : "no-preference" });
                    await page.goto(path);
                    await page.waitForFunction(({ style, tone, contrast }) => {
                        const data = document.documentElement.dataset;
                        return (data.visualStyle ?? "standard") === style && data.theme === tone &&
                            (data.contrast === "more") === contrast;
                    }, { style: visualStyle, tone: theme.replace("high-contrast-", ""), contrast: highContrast });
                    await check(page, { narrow, highContrast, reduced, label });
                });
            }
        }
    });
}

test.each(cases)("四种风格的浅深色、触控窄窗、减少动效与 Escape 焦点回收（窄窗 $touch · $style）", async ({ touch, style }) => {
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
    await seedReading(harness, user);
    const path = harness.origin + "/ask/" + user.conversationId;
    await checkAppearances(harness, options, path, "composer", touch, style, async (page, { narrow, label }) => {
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
            await settlePresentation(page, action(page, "context"));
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
        if (process.env.E2E_EVIDENCE_DIR && narrow === label.includes("-dark-")) {
            await action(page, "settings").click();
            await action(page, "compare").click();
            await page.locator("[data-comparison-answer]").first().waitFor();
            await shot(page, label + "-compare");
            await page.keyboard.press("Escape");
            await dialog(page).waitFor({ state: "hidden" });
            await action(page, "settings").click();
            await action(page, "research").click();
            await page.locator('[data-ask-field="research-plan"]').waitFor();
            await checkResearchFooter(page, label + "-research");
            await page.keyboard.press("Escape");
            await dialog(page).waitFor({ state: "hidden" });
            await action(page, "model").click();
            await action(page, "manage-models").click();
            await page.locator("[data-ai-model]").first().waitFor();
            await shot(page, label + "-models");
            await page.keyboard.press("Escape");
            await dialog(page).waitFor({ state: "hidden" });
            const save = action(page, "save-answer");
            await save.press("Enter");
            await action(page, "save-document").press("Enter");
            await visibleAction(action(page, "submit-document"));
            await shot(page, label + "-save-document");
            expect((await workspaceInk(page)).selected?.ink, label).toBeGreaterThanOrEqual(4.5);
            await page.keyboard.press("Escape");
            await dialog(page).waitFor({ state: "hidden" });
        }
        await action(page, "settings").click();
        if (narrow) {
            await settlePresentation(page, action(page, "image-create"));
            await assertTouchSlot(action(page, "image-create"));
        }
        await action(page, "image-create").click();
        await page.locator('[data-ask-field="image-prompt"]')
            .fill(imageSample.prompt);
        await action(page, "manage-image-models").waitFor();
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

test.each(cases)("一键确认横竖双图，多主题下占位、侧栏与按日图库不遮挡内容（窄窗 $touch · $style）", async ({ touch, style }) => {
    using _key = scopedEnv("ENCRYPTION_KEY", "ai-evolution-local", { keepExisting: true });
    const gate = Promise.withResolvers<void>();
    const requests: unknown[] = [];
    const aiBlobs = new AiBlobStore(":memory:");
    const photos = await workspacePhotos();
    await using fake = await startFakeAiProvider({
        ...fixture,
        toolCalls: [{ id: "two-wallpapers", name: "generate_image", arguments: imageSample }],
        async images(request) {
            const index = requests.push(await request.json()) - 1;
            await gate.promise;
            return Response.json({ data: [{ b64_json: photos[index].bytes.toString("base64") }] });
        },
    });
    await using harness = await openE2eHarness({ app: { aiBlobs } });
    const { user, options } = await setup(harness, fake.origin, "ai_image_matrix");
    const { page } = await harness.newPage(options);
    await seedReading(harness, user);
    await enableImageTarget(harness, page, user.providerId, identitySample.imageId);
    const space = await new AiSpaceService(harness.app.store).create(user.id, { name: "Illustrations" });
    await seedImageGallery(harness.app.store, aiBlobs, user.id, { id: user.providerId, name: "Gallery" }, space, 6, photos);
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
        await page.locator('[data-ask-image-state="waiting"][data-ask-position="2"]').waitFor();
        await expect.poll(() => requests.length).toBe(1);
        expect(await page.locator(".image-studio-card").count()).toBe(0);
        expect(await input(page).isVisible()).toBe(true);
        await checkAppearances(harness, options, path, "gallery", touch, style, async (browser, { narrow, highContrast, reduced, label }) => {
            const pending = browser.locator("[data-ask-image-state]");
            await browser.locator('[data-ask-image-state="generating"][data-ask-position="1"]').waitFor();
            await browser.locator('[data-ask-image-state="waiting"][data-ask-position="2"]').waitFor();
            expect(await action(browser, "stop-image-batch").count()).toBe(1);
            expect(await action(browser, "stop").count()).toBe(0);
            expect(await browser.locator('[data-ask-image-batch] [role="status"]').count()).toBe(1);
            expect(await browser.locator('[data-ask-image-state] [role="status"]').count()).toBe(0);
            expect(await pending.evaluateAll(items => items.map(item => item.clientHeight))).toSatisfy(
                (heights: number[]) => heights.length === 2 && Math.abs(heights[0] - heights[1]) <= 1,
            );
            await pending.first().scrollIntoViewIfNeeded();
            await browser.evaluate(async () => { await document.fonts.ready; });
            const animation = await pending.first().evaluate((item) => getComputedStyle(item).animationName);
            expect(await pending.nth(1).evaluate(item => getComputedStyle(item).animationName)).toBe("none");
            if (narrow) await assertTouchSlot(action(browser, "stop-image-batch"));
            if (reduced) expect(animation).toBe("none");
            else if (!highContrast) expect(animation).not.toBe("none");
            expect(await browser.locator(".ask-thread__viewport").evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
            await shot(browser, label + "-pending");
            if (narrow) {
                await action(browser, "settings").tap();
                await action(browser, "image-create").tap();
            } else {
                await action(browser, "settings").click();
                await action(browser, "image-create").click();
                await browser.mouse.move(1, 1);
            }
            const prompt = browser.locator('[data-ask-field="image-prompt"]');
            await prompt.fill(imageSample.prompt);
            await action(browser, "image-ratio").waitFor();
            expect(await input(browser).isVisible()).toBe(false);
            expect(await action(browser, "stop-image-batch").count()).toBe(1);
            await settlePresentation(browser);
            if (narrow) {
                for (const control of ["image-ratio", "image-count", "image-more", "image-submit", "image-close"]) {
                    await assertTouchSlot(action(browser, control));
                }
            }
            await shot(browser, label + "-studio");
            await browser.keyboard.press("Escape");
            await input(browser).waitFor();
            if (narrow) await action(browser, "history").first().tap();
            const sidebar = narrow ? browser.locator("[data-ask-drawer]") : browser;
            const gallery = sidebar.locator('[data-ask-action="image-gallery"]');
            const row = sidebar.locator('[data-streaming="true"]:has(> [data-ask-conversation][aria-current="page"])');
            const dot = row.locator('[role="img"][data-streaming="true"]');
            await dot.waitFor();
            await settlePresentation(browser, row);
            expect((await workspaceInk(browser)).activity?.ink, label).toBeGreaterThanOrEqual(3);
            expect(await row.locator('[role="status"],[aria-live]').count()).toBe(0);
            if (reduced || highContrast) {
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
            const inspectPanels = !!process.env.E2E_EVIDENCE_DIR && narrow === label.includes("-dark-");
            if (label === "standard-light-desktop" || inspectPanels) {
                const filters = sidebar.locator('[data-ask-action="history-filter"]');
                if (narrow) await assertTouchSlot(filters);
                await filters.press("Enter");
                const select = browser.locator("[data-ask-history-filters] select").first();
                await visibleAction(select);
                await shot(browser, label + "-filters");
                await select.selectOption("favorite");
                expect(await select.isVisible()).toBe(true);
                await select.selectOption("recent");
                await browser.keyboard.press("Escape");
                await select.waitFor({ state: "hidden" });
            }
            await gallery.click();
            const wall = browser.locator('[data-ask-gallery="grid"]');
            await wall.locator("[data-ask-gallery-day]").nth(1).waitFor();
            expect(await wall.locator("[data-ask-gallery-image]").count()).toBe(6);
            expect(await wall.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
            if (narrow) await assertTouchSlot(action(browser, "close-gallery"));
            await wall.locator("img").evaluateAll(async (images: HTMLImageElement[]) => {
                await Promise.all(images.map((image) => image.decode()));
            });
            await shot(browser, label + "-gallery");
            await browser.keyboard.press("Escape");
            await wall.waitFor({ state: "hidden" });
            if (inspectPanels) {
                // Start with no staged studio draft; navigating must not silently discard it.
                await browser.reload();
                if (narrow) await action(browser, "history").first().tap();
                await sidebar.locator('[data-ask-open-space="' + space.id + '"]').press("Enter");
                await action(browser, "space-chat").waitFor();
                await shot(browser, label + "-space");
                await action(browser, "space-sources").press("Enter");
                await action(browser, "add-source").press("Enter");
                const kind = browser.locator('[data-ask-field="source-kind"]');
                await kind.scrollIntoViewIfNeeded();
                await visibleAction(kind);
                await shot(browser, label + "-source");
                await action(browser, "add-source").press("Enter");
                await kind.waitFor({ state: "hidden" });
            }
        });
    } finally {
        gate.resolve();
    }
    await page.locator(".image-studio-message img").nth(1).waitFor();
    expect(requests).toMatchObject([
        { prompt: imageSample.items[0].prompt, size: "1536x1024" },
        { prompt: imageSample.items[1].prompt, size: "1024x1536" },
    ]);
});
