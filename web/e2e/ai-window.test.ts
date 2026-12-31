import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { action, enableImageTarget, fixture, setup, shot } from "./helpers/ai-conversation.ts";
import { runE2eStep } from "./helpers/step.ts";
import { accelerateTransitions, settlePresentation } from "./helpers/browser.ts";
import { assertTouchSlot } from "./helpers/touch-target.ts";
import { test } from "vitest";
import { assert, assertEquals, assertNotEquals } from "@std/assert";
import { eq } from "drizzle-orm";
import type { BrowserContext, CDPSession, Page } from "playwright";
import {
    aiConversations,
    aiMessages,
    aiModels,
} from "../../src/db/ai-schema.ts";
import { dockItem, userMenuTrigger, windowFrame } from "./helpers/dock.ts";
import { scopedEnv, startFakeAiProvider } from "./helpers/fake-ai.ts";
import { highlightMenuItemBySelector } from "./helpers/menu.ts";
import {
    openE2eHarness,
    seedAiSessionUser,
    visitWithSession,
} from "./helpers/production-app.ts";

const FIRST_WORDS = "你好，";
const LAST_WORDS = "世界。";
const ENCRYPTION_KEY = "ai-window-e2e-key";

const aiWindow = (page: Page) => windowFrame(page, "ai");
const composer = (page: Page) =>
    aiWindow(page).locator(".ask-composer__textarea");
const dialog = (page: Page) => page.getByRole("alertdialog");
const closeAiBtn = (page: Page) =>
    aiWindow(page).locator('[data-window-action="close"]');
const minimizeAiBtn = (page: Page) =>
    aiWindow(page).locator('[data-window-action="minimize"]');
const conversationId = (page: Page) =>
    new URL(page.url()).pathname.split("/")[2];
const asked = (page: Page) => page.waitForURL(/\/ask\/[^/]+$/);
const prefixes = (text: string) =>
    Array.from({ length: text.length }, (_, i) => text.slice(0, i + 1));

async function ask(page: Page, text: string) {
    await composer(page).fill(text);
    await aiWindow(page).locator('[data-ask-action="send"]:not([disabled], [data-empty], [aria-disabled="true"])').waitFor();
    await composer(page).press("Enter");
}

async function windowText(page: Page, text: string) {
    await page.waitForFunction(
        (needle) =>
            document.querySelector('[data-window-id="ai"]')?.textContent
                ?.includes(needle) === true,
        text,
    );
}

async function askAndWait(page: Page, text: string, expected = LAST_WORDS) {
    await ask(page, text);
    assertEquals(await page.locator('[data-ask-action="approve-cost"]').count(), 0);
    await windowText(page, expected);
    await asked(page);
    return conversationId(page);
}

async function turnTemporary(page: Page) {
    await page.locator('[data-ask-action="menu"]').click();
    await page.locator('[data-ask-action="toggle-history"]').click();
}

async function dismissDialog(
    page: Page,
    buttonName: string,
    expectedText?: string,
) {
    await dialog(page).waitFor({ state: "visible" });
    if (expectedText) {
        assert((await dialog(page).textContent())?.includes(expectedText));
    }
    await dialog(page).getByRole("button", { name: buttonName }).click();
    await dialog(page).waitFor({ state: "hidden" });
}

async function waitComposerValue(page: Page, expected: string) {
    await page.waitForFunction(
        (value) =>
            document.querySelector<HTMLTextAreaElement>(
                ".ask-composer__textarea",
            )?.value === value,
        expected,
    );
}

// Record actual transitions separately from shot(), which disables animations.
// Each Escape must dismiss one layer and return focus to its owner.
async function windowState(page: Page) {
    return page.evaluate(() => {
        const frame = document.querySelector('[data-window-id="ai"]');
        const active = document.activeElement;
        const rail = frame?.querySelector<HTMLElement>("[data-ask-history-panel]");
        const submit = frame?.querySelector('[data-ask-action="image-submit"]');
        const box = submit?.getBoundingClientRect();
        return {
            timeMs: performance.now(),
            frame: frame?.getBoundingClientRect().toJSON(),
            fullscreen: !!frame?.querySelector("[data-window-fullscreen]"),
            historyPanel: rail && {
                inert: rail.inert,
                x: rail.getBoundingClientRect().x,
                visibility: getComputedStyle(rail).visibility,
                timing: getComputedStyle(rail).transitionTimingFunction,
                durations: rail.getAnimations().map(animation => animation.effect?.getComputedTiming().duration),
            },
            sidebar: frame?.querySelector('[data-ask-action="history"]')?.getAttribute("aria-expanded"),
            focus: active?.getAttribute("data-ask-action") ??
                active?.getAttribute("data-window-action") ??
                active?.getAttribute("data-ask-field") ?? active?.tagName,
            editors: Array.from(frame?.querySelectorAll<HTMLTextAreaElement>('textarea:not([aria-hidden="true"])') ?? [], (field) => ({
                focused: active === field,
                visible: field.checkVisibility(),
                selection: [field.selectionStart, field.selectionEnd],
                length: field.value.length,
            })),
            imageSubmit: submit && box && {
                box: box.toJSON(),
                disabled: submit.matches(":disabled"),
                centerHit: submit.contains(document.elementFromPoint(
                    box.x + box.width / 2, box.y + box.height / 2,
                )),
            },
            moving: frame?.getAnimations({ subtree: true }).filter((animation) =>
                Number.isFinite(animation.effect?.getComputedTiming().endTime) &&
                (animation.pending || animation.playState === "running")
            ).length,
        };
    });
}

async function reverseHistory(page: Page, reducedMotion: "reduce" | "no-preference") {
    const history = aiWindow(page).locator('[data-ask-action="history"][aria-expanded]');
    await history.focus();
    await page.keyboard.press("Enter");
    const closing = await windowState(page);
    assertEquals(closing.sidebar, "false");
    assert(closing.historyPanel?.inert);
    if (reducedMotion === "reduce") assertEquals(closing.historyPanel.durations.length, 0);
    else assert(closing.historyPanel.durations.some(ms => Number(ms) > 0));
    await page.keyboard.press("Enter");
    const reopened = await windowState(page);
    assertEquals(reopened.sidebar, "true");
    await settlePresentation(page);
    const settled = await windowState(page);
    assertEquals(settled.sidebar, "true");
    assertEquals(settled.focus, "history");
    assertEquals(settled.historyPanel?.visibility, "visible");
    assertEquals(settled.historyPanel.inert, false);
    return { closing, reopened, settled };
}

test.skipIf(!process.env.E2E_EVIDENCE_DIR).each(["pebble", "vivid", "retro"] as const)(
    "AI 窗口取证：主题侧栏反转与减动效（%s）", async visualStyle => {
        using _key = scopedEnv("ENCRYPTION_KEY", ENCRYPTION_KEY, { keepExisting: true });
        await using fake = await startFakeAiProvider(fixture);
        await using harness = await openE2eHarness();
        const { user, options } = await setup(harness, fake.origin, "ai_motion");
        const { page } = await harness.newPage(options);
        const saved = await page.request.patch(harness.origin + "/api/preferences", {
            headers: { Origin: harness.origin }, data: { visualStyle, theme: "light" },
        });
        if (!saved.ok()) throw Error(await saved.text());
        await page.goto(harness.origin + "/ask/" + user.conversationId);
        await page.locator('html[data-visual-style="' + visualStyle + '"]').waitFor();
        await aiWindow(page).locator('[data-window-action="maximize"]').click();
        await aiWindow(page).locator('[data-window-action="restore"]').waitFor();
        await mkdir(process.env.E2E_EVIDENCE_DIR!, { recursive: true });
        for (const mode of ["no-preference", "reduce"] as const) {
            await page.emulateMedia({ reducedMotion: mode });
            await settlePresentation(page);
            const interrupt = await reverseHistory(page, mode);
            const record = { visualStyle, mode, interrupt };
            const file = join(process.env.E2E_EVIDENCE_DIR!, "window-" + visualStyle + "-" + mode + "-interaction.json");
            await writeFile(file, JSON.stringify(record, null, 2));
        }
    },
);

test.skipIf(!process.env.E2E_EVIDENCE_DIR).each([
    { theme: "light", reducedMotion: "no-preference" },
    { theme: "light", reducedMotion: "reduce" },
    { theme: "dark", reducedMotion: "no-preference" },
] as const)("AI 窗口取证：侧栏、缩放、创作与全屏 Escape（$theme / $reducedMotion）", async ({ theme, reducedMotion }) => {
    using _key = scopedEnv("ENCRYPTION_KEY", ENCRYPTION_KEY, { keepExisting: true });
    await using fake = await startFakeAiProvider(fixture);
    await using harness = await openE2eHarness();
    const { user, options } = await setup(harness, fake.origin, "ai_window_evidence");
    const { page } = await harness.newPage({ ...options, reducedMotion });
    const model = await enableImageTarget(harness, page, user.providerId);
    const saved = await page.request.patch(harness.origin + "/api/preferences", {
        headers: { Origin: harness.origin },
        data: { visualStyle: "standard", theme, glassIntensity: theme === "dark" ? "regular" : "off" },
    });
    if (!saved.ok()) throw Error(await saved.text());
    const prefix = `window-${theme}-${reducedMotion}`;
    const records: Record<string, unknown> = {};
    const capture = async (step: string) => {
        const immediate = await windowState(page);
        await settlePresentation(page);
        const settled = await windowState(page);
        const menu = await frame.locator('[data-ask-action="menu"]:visible').evaluateAll((items) => {
            const box = items[0]?.getBoundingClientRect();
            return box ? { y: box.y, height: box.height } : null;
        });
        const viewport = await frame.locator('[data-ask-region="messages"]').boundingBox();
        records[step] = { immediate, settled, menu, viewport };
        assertEquals(settled.editors.filter(editor => editor.visible).length, 1, step);
        if (step.startsWith("creation") || step === "model-escape") {
            assert(settled.imageSubmit?.centerHit && !settled.imageSubmit.disabled, step + JSON.stringify(settled));
        }
        if (step === "sidebar-closed") {
            assert(settled.historyPanel?.inert);
            assertEquals(settled.historyPanel.visibility, "hidden");
        }
        if (step === "model-escape") assertEquals(settled.focus, "image-model");
        if (step === "escape-1") {
            assert(settled.fullscreen);
            assertEquals(settled.focus, "question");
            assertEquals(settled.editors.find(editor => editor.focused)?.selection, [7, 9]);
        }
        if (step === "escape-2") assert(!settled.fullscreen);
        assert(viewport, step);
        if (menu) assert(menu.y + menu.height <= viewport.y + 1, step + ": menu overlaps the reading viewport");
        await shot(page, `${prefix}-${step}`);
    };
    const frame = aiWindow(page);
    const history = frame.locator('[data-ask-action="history"][aria-expanded]');
    const fullscreen = frame.locator('[data-window-action="fullscreen"]');
    await page.goto(`${harness.origin}/ask/${user.conversationId}`);
    await page.locator(`html[data-theme="${theme}"]`).waitFor();
    await frame.locator(`[data-message-id="${user.assistantMessageId}"]`).waitFor();
    await composer(page).waitFor();
    await settlePresentation(page);
    if (theme === "dark") {
        await dockItem(page, "settings").click();
        await windowFrame(page, "settings").waitFor();
        await capture("settings-front");
        await dockItem(page, "ai").click();
        await page.waitForURL(`**/ask/${user.conversationId}`);
        await windowFrame(page, "settings").waitFor();
    }
    await capture("floating");
    await frame.locator('[data-window-action="maximize"]').click();
    await frame.locator('[data-window-action="restore"]').waitFor();
    await capture("maximized");
    await history.click();
    await capture("sidebar-closed");
    await history.click();
    await capture("sidebar-open");
    records.interrupt = await reverseHistory(page, reducedMotion);
    await frame.locator('[data-window-action="restore"]').click();
    await frame.locator('[data-window-action="maximize"]').waitFor();
    await settlePresentation(page);

    const chat = composer(page);
    await chat.fill("灯塔如何抵御海风？");
    await chat.press("Shift+ArrowLeft");
    await chat.press("Shift+ArrowLeft");
    await capture("chat-selection");
    await page.keyboard.press("Tab");
    await capture("chat-tab");
    await page.keyboard.press("Shift+Tab");
    await action(page, "settings").click();
    await action(page, "image-create").click();
    const prompt = frame.locator('[data-ask-field="image-prompt"]');
    const picker = frame.locator('[data-ask-field="image-model"]');
    await picker.waitFor();
    await capture("creation-entry");
    await prompt.fill("海边灯塔，傍晚，有薄雾");
    await picker.click();
    await page.getByRole("menuitemradio").filter({ hasText: model }).click();
    await prompt.click();
    await capture("creation");
    await picker.click();
    await page.getByRole("menuitemradio").filter({ hasText: model }).waitFor();
    await capture("model-picker");
    await page.keyboard.press("Escape");
    await capture("model-escape");

    // Keep the browser at 1440×900. Drag the actual shell, letting WindowFrame
    // enforce its own minimum bounds rather than forcing CSS dimensions.
    const before = await frame.boundingBox();
    const corner = await frame.locator(".window-frame__resize--se").boundingBox();
    assert(before && corner);
    const x = corner.x + corner.width / 2;
    const y = corner.y + corner.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 480 - before.width, y + 375 - before.height, { steps: 8 });
    await page.mouse.up();
    await capture("creation-small");
    const after = await frame.boundingBox();
    assert(after && after.width < before.width && after.height < before.height);
    await fullscreen.click();
    await frame.locator("[data-window-fullscreen]").waitFor();
    await capture("creation-fullscreen");
    await page.keyboard.press("Escape");
    await capture("escape-1");
    await page.keyboard.press("Escape");
    await capture("escape-2");
    await action(page, "settings").click();
    await action(page, "image-create").click();
    assertEquals(await prompt.inputValue(), "海边灯塔，傍晚，有薄雾");
    await capture("creation-reopen");
    await writeFile(join(process.env.E2E_EVIDENCE_DIR!, `${prefix}-interaction.json`), JSON.stringify(records, null, 2));
});

test("AI 窗口：后台保活、关闭 / 切换保护、临时会话与后台命名 #338 C3", async () => {
    using _key = scopedEnv("ENCRYPTION_KEY", ENCRYPTION_KEY, {
        keepExisting: true,
    });
    await using fake = await startFakeAiProvider({
        firstWords: FIRST_WORDS,
        lastWords: LAST_WORDS,
    });
    await using harness = await openE2eHarness({ domOnly: true });
    const { origin } = harness;

    const user = await seedAiSessionUser(harness.app, "ai_window", { plainAppearance: true });
    await harness.app.store.run((db) =>
        db.update(aiModels).set({ enabled: false }).where(
            eq(aiModels.providerId, user.providerId),
        ).run()
    );
    const setup = await harness.newContext({ storageState: await harness.sessionOf(user) });
    try {
        const created = await setup.request.post(
            origin + "/api/ai/providers",
            {
                headers: { Origin: origin },
                data: {
                    name: "Fake provider",
                    baseUrl: `${fake.origin}/v1`,
                    apiKey: "sk-fake",
                    scope: "user",
                },
            },
        );
        if (!created.ok()) throw new Error(await created.text());
    } finally {
        await setup.close();
    }

    async function withAiPage<T>(
        options: {
            viewport?: { width: number; height: number };
            viaDock?: boolean;
            /** Controls timers, so a long wait can be skipped. */
            clock?: boolean;
        },
        fn: (
            page: Page,
            context: BrowserContext,
            releases: string[],
        ) => Promise<T>,
    ): Promise<T> {
        return await harness.withPage(
            {
                viewport: options.viewport ?? { width: 1440, height: 900 },
                reducedMotion: "reduce",
                storageState: await harness.sessionOf(user),
            },
            async (page, context) => {
                context.setDefaultTimeout(8_000);
                if (options.clock) {
                    await context.clock.install();
                    await context.clock.resume();
                } else {
                    await accelerateTransitions(page);
                }
                const releases: string[] = [];
                page.on("request", (req) => {
                    if (
                        req.method() === "DELETE" &&
                        req.url().endsWith("/temporary")
                    ) releases.push(req.url());
                });
                // Keep the real home history entry for dock and back-navigation cases.
                if (options.viaDock) {
                    await page.goto(origin);
                    await dockItem(page, "ai").click();
                } else {
                    await page.goto(origin + "/ask");
                }
                await page.waitForURL(origin + "/ask");
                await aiWindow(page).waitFor({ state: "visible" });
                await composer(page).waitFor({ state: "visible" });
                return await fn(page, context, releases);
            },
        );
    }

    async function conversationStatus(page: Page, id: string) {
        return (await page.request.get(
            `${origin}/api/ai/conversations/${id}`,
        )).status();
    }

    await runE2eStep(
        "opens at its own size, keeps streaming in the background and restores",
        async () => {
            await withAiPage({ viaDock: true }, async (page, _context, releases) => {
                fake.hold();
                try {
                    const box = await aiWindow(page).boundingBox();
                    assert(box);
                    assertEquals([box.width, box.height], [960, 700]);
                    assertEquals(
                        await aiWindow(page).getAttribute("aria-label"),
                        "AI",
                    );
                    const id = await askAndWait(
                        page,
                        "第一个问题",
                        FIRST_WORDS,
                    );
                    const aborts = fake.abortCount();

                    await dockItem(page, "settings").click();
                    await page.waitForURL(origin + "/settings");
                    await windowFrame(page, "settings").waitFor({
                        state: "visible",
                    });
                    assert(await aiWindow(page).isVisible());
                    assertEquals(
                        await aiWindow(page).getAttribute("aria-hidden"),
                        "true",
                    );
                    assertEquals(await dialog(page).count(), 0);
                    fake.release();
                    await windowText(page, LAST_WORDS);
                    assertEquals(fake.abortCount(), aborts);

                    await dockItem(page, "home").click();
                    await page.waitForURL(origin + "/");
                    await aiWindow(page).waitFor({ state: "hidden" });
                    await settlePresentation(page, dockItem(page, "ai"));
                    await dockItem(page, "ai").click();
                    await page.waitForURL(`${origin}/ask/${id}`);
                    await aiWindow(page).waitFor({ state: "visible" });
                    await windowText(page, LAST_WORDS);
                    assertEquals(await dialog(page).count(), 0);
                    assertEquals(releases.length, 0);

                    // Nothing is at risk: closing needs no confirmation.
                    await closeAiBtn(page).click();
                    await page.waitForURL(origin + "/");
                    await aiWindow(page).waitFor({ state: "hidden" });
                    assertEquals(await dialog(page).count(), 0);
                    assertEquals(await conversationStatus(page, id), 200);
                } finally {
                    fake.release();
                }
            });
        },
    );

    await runE2eStep(
        "closing a history conversation detaches without cancelling the provider",
        async () => {
            await withAiPage({}, async (page) => {
                const release = fake.hold();
                try {
                    const id = await askAndWait(page, "关闭后继续的问题", FIRST_WORDS);
                    const aborts = fake.abortCount();
                    await closeAiBtn(page).click();
                    await page.waitForURL(origin + "/");
                    await aiWindow(page).waitFor({ state: "hidden" });
                    assertEquals(await dialog(page).count(), 0);
                    release();
                    await page.waitForFunction(async ({ url, expected }) => {
                        const response = await fetch(url);
                        if (!response.ok) return false;
                        const { data } = await response.json();
                        const answer = data.messages.findLast((message: { role: string }) => message.role === "assistant");
                        return answer?.status === "complete" && answer.content.includes(expected);
                    }, { url: origin + "/api/ai/conversations/" + id, expected: LAST_WORDS });
                    assertEquals(fake.abortCount(), aborts);
                } finally {
                    release();
                }
            });
        },
    );

    await runE2eStep(
        "a local image survives background Escape and cancelled close or replacement",
        async () => {
            await withAiPage({ viaDock: true }, async (page) => {
                const frame = aiWindow(page);
                await frame.locator('[data-ask-action="settings"]').click();
                await page.locator('[data-ask-action="image-create"]').click();
                const card = frame.locator(".image-studio-card");
                const prompt = card.locator("textarea");
                await prompt.fill("sunrise over the lake");
                await action(page, "image-reference").click();
                const local = card.locator('input[type="file"]');
                await local.setInputFiles({
                    name: "local.png", mimeType: "image/png",
                    buffer: await page.screenshot({ clip: { x: 0, y: 0, width: 16, height: 16 } }),
                });
                await card.locator(".image-studio-proof").waitFor();
                await minimizeAiBtn(page).click();
                await frame.waitFor({ state: "hidden" });
                await page.keyboard.press("Escape");
                await dockItem(page, "ai").click();
                await prompt.waitFor();
                await closeAiBtn(page).click();
                await dismissDialog(page, "取消", "图片草稿");
                await frame.locator('[data-ask-action="new"]:visible').click();
                await dismissDialog(page, "取消", "图片草稿");
                const other = frame.locator('[data-ask-conversation="' + user.conversationId + '"]');
                await other.click();
                await dismissDialog(page, "取消", "图片草稿");
                assertEquals(await prompt.inputValue(), "sunrise over the lake");
                await card.getByText("local.png", { exact: true }).waitFor();
                await card.locator("img").evaluate((img: HTMLImageElement) => img.decode());
                await other.click();
                await dismissDialog(page, "切换", "图片草稿");
                await page.waitForURL(origin + "/ask/" + user.conversationId);
                await composer(page).waitFor();
                assertEquals(await card.count(), 0);
            });
        },
    );

    await runE2eStep(
        "a temporary conversation survives minimizing and is deleted only when closing is confirmed",
        async () => {
            await withAiPage({}, async (page, _context, releases) => {
                fake.release();
                await turnTemporary(page);
                const id = await askAndWait(page, "临时问题");

                await minimizeAiBtn(page).click();
                await aiWindow(page).waitFor({ state: "hidden" });
                await dockItem(page, "ai").click();
                await aiWindow(page).waitFor({ state: "visible" });
                assertEquals(releases.length, 0);
                assertEquals(await conversationStatus(page, id), 200);

                await closeAiBtn(page).click();
                await dismissDialog(
                    page,
                    "取消",
                    "临时对话离开后将清空且无法恢复。",
                );
                assertEquals(releases.length, 0);
                await closeAiBtn(page).click();
                // e2e-copy-ok: legacy UI control pending dedicated hook
                await dialog(page).getByRole("button", { name: "关闭" })
                    .click();
                await aiWindow(page).waitFor({ state: "hidden" });
                await page.waitForFunction(
                    async (url) => (await fetch(url)).status === 404,
                    `${origin}/api/ai/conversations/${id}`,
                );
                assertEquals(releases.length, 1);
            });
        },
    );

    await runE2eStep(
        "a minimized temporary conversation keeps renewing its lease",
        async () => {
            await withAiPage({ clock: true }, async (page, context) => {
                fake.release();
                await turnTemporary(page);
                const id = await askAndWait(page, "长时间最小化的临时问题");
                await minimizeAiBtn(page).click();
                await aiWindow(page).waitFor({ state: "hidden" });
                // A renewal period passes while the window stays minimized.
                const renewal = page.waitForResponse((response) =>
                    response.request().method() === "PUT" &&
                    /\/temporary\/leases\//.test(response.url())
                );
                await context.clock.fastForward("06:00");
                assert((await renewal).ok());
                assertEquals(await conversationStatus(page, id), 200);
                await settlePresentation(page, dockItem(page, "ai"));
                await dockItem(page, "ai").click();
                await aiWindow(page).waitFor({ state: "visible" });
                await windowText(page, LAST_WORDS);
                assertEquals(await dialog(page).count(), 0);
            });
        },
    );

    await runE2eStep(
        "sidebar navigation restores the same live answer; only explicit stop cancels it",
        async () => {
            await withAiPage({ viaDock: true }, async (page) => {
                const first = await askAndWait(page, "第一轮问题");
                const release = fake.hold();
                try {
                    await page.locator('[data-ask-action="new"]:visible').click();
                    await page.waitForURL(origin + "/ask");
                    await aiWindow(page).locator(".ask-empty-composer-wrap .ask-composer__textarea").waitFor();
                    const id = await askAndWait(page, "正在生成的问题", FIRST_WORDS);
                    const answers = aiWindow(page).locator(".ask-assistant-msg-container");
                    const answerId = await answers.filter({ hasText: FIRST_WORDS }).getAttribute("data-message-id");
                    assert(answerId);
                    const aborts = fake.abortCount();
                    const row = (value: string) => aiWindow(page).locator('[data-ask-conversation="' + value + '"]');
                    await row(first).click();
                    await page.waitForURL(origin + "/ask/" + first);
                    await answers.filter({ hasText: LAST_WORDS }).waitFor();
                    assertEquals(await dialog(page).count(), 0);
                    await aiWindow(page).locator('.ask-sidebar__item[data-streaming="true"]').filter({ has: page.locator('[data-ask-conversation="' + id + '"]') }).waitFor();
                    await row(id).click();
                    await page.waitForURL(origin + "/ask/" + id);
                    await aiWindow(page).locator('[data-message-id="' + answerId + '"]').filter({ hasText: FIRST_WORDS }).waitFor();
                    assertEquals(await answers.count(), 1);
                    assertEquals(fake.abortCount(), aborts);
                    const previousRead = (url: URL) => url.pathname === "/api/ai/conversations/" + first && url.searchParams.has("window");
                    const gate = Promise.withResolvers<void>();
                    await page.route(previousRead, async (route) => {
                        await gate.promise;
                        await route.continue();
                    }, { times: 1 });
                    const stop = aiWindow(page).locator('[data-ask-action="stop"]');
                    const previous = page.waitForRequest((request) => previousRead(new URL(request.url())));
                    try {
                        await page.goBack();
                        await page.waitForURL(origin + "/ask/" + first);
                        await previous;
                        await aiWindow(page).locator('[data-ask-state="opening"]').waitFor();
                        assertEquals(await dialog(page).count(), 0);
                        await page.goForward();
                        await page.waitForURL(origin + "/ask/" + id);
                        await stop.waitFor();
                    } finally {
                        gate.resolve();
                    }
                    const response = await (await previous).response();
                    assert(response?.ok());
                    await response.finished();
                    await settlePresentation(page);
                    assertEquals(conversationId(page), id);
                    const beforeStop = fake.abortCount();
                    assertEquals(beforeStop, aborts);
                    await stop.click();
                    await fake.abortedSince(beforeStop);
                } finally {
                    release();
                }
            });
        },
    );

    await runE2eStep(
        "a conversation named while the window is behind keeps the address and aligns on return",
        async () => {
            await withAiPage({ viaDock: true }, async (page) => {
                fake.release();
                const gate = Promise.withResolvers<void>();
                await page.route("**/api/ai/chat/stream", async (route) => {
                    await gate.promise;
                    await route.continue();
                });
                const submission = page.waitForRequest("**/api/ai/chat/stream");
                await ask(page, "后台命名的问题");
                await submission;
                await dockItem(page, "settings").click();
                await page.waitForURL(origin + "/settings");
                gate.resolve();
                await page.waitForFunction(async () => {
                    const response = await fetch("/api/ai/conversations");
                    const { data } = await response.json();
                    return data.some((item: { title: string }) =>
                        item.title.includes("后台命名")
                    );
                });
                await windowText(page, LAST_WORDS);
                await windowFrame(page, "settings").waitFor({ state: "visible" });
                await settlePresentation(page, dockItem(page, "ai"));
                // The address belongs to the active window: it did not move.
                assertEquals(page.url(), origin + "/settings");
                await dockItem(page, "ai").click();
                await asked(page);
                const named = page.url();
                assertNotEquals(named, origin + "/ask");

                await page.goBack();
                await page.waitForURL(origin + "/settings");
                await page.goBack();
                await page.waitForURL(named);
                assert(await aiWindow(page).isVisible());
            });
        },
    );

    await runE2eStep(
        "the keyboard can move, minimize and restore the AI window",
        async () => {
            await withAiPage({}, async (page) => {
                fake.release();
                const before = await aiWindow(page).boundingBox();
                assert(before);
                await page.locator('[data-window-id="ai"] [data-window-menu]')
                    .focus();
                await page.keyboard.press("Enter");
                await highlightMenuItemBySelector(
                    page,
                    '[data-window-submenu="move-resize"]',
                );
                await page.keyboard.press("ArrowRight");
                const subMenu = page.locator(
                    '[data-window-submenu-content="move-resize"]',
                );
                const moveItem = subMenu.locator('[data-window-op="move"]');
                await moveItem.waitFor({ state: "visible" });
                for (let step = 0; step < 12; step++) {
                    const current = await subMenu.evaluate((el) =>
                        el.querySelector('[role="menuitem"][data-highlighted]')
                            ?.getAttribute("data-window-op") ?? null
                    );
                    if (current === "move") break;
                    await page.keyboard.press("ArrowDown");
                }
                await page.keyboard.press("Enter");
                await page.waitForFunction(() =>
                    !document.querySelector(
                        '[data-window-id="ai"] [data-window-menu][aria-expanded="true"]',
                    )
                );
                await page.keyboard.press("ArrowRight");
                await page.waitForFunction(
                    (x) =>
                        document.querySelector('[data-window-id="ai"]')!
                            .getBoundingClientRect().x > x,
                    before.x,
                );
                await page.keyboard.press("Enter");

                await minimizeAiBtn(page).focus();
                await page.keyboard.press("Enter");
                await aiWindow(page).waitFor({ state: "hidden" });
                await dockItem(page, "ai").focus();
                await page.keyboard.press("Enter");
                await aiWindow(page).waitFor({ state: "visible" });
                assertEquals(await dialog(page).count(), 0);
                await closeAiBtn(page).focus();
                await page.keyboard.press("Enter");
                await aiWindow(page).waitFor({ state: "hidden" });
            });
        },
    );

    await runE2eStep(
        "signing out asks while an answer is generating",
        async () => {
            await withAiPage({}, async (page) => {
                fake.hold();
                try {
                    await ask(page, "退出前的问题");
                    await windowText(page, FIRST_WORDS);
                    await userMenuTrigger(page).click();
                    await page.locator('[data-user-menu-item="logout"]')
                        .click();
                    await dismissDialog(page, "取消", "退出登录？");
                    assert(await aiWindow(page).isVisible());
                } finally {
                    fake.release();
                }
            });
        },
    );

    await runE2eStep(
        "narrow AI window keeps history drawer reachable when no model is available",
        async () => {
            await withAiPage(
                { viewport: { width: 390, height: 844 }, viaDock: true },
                async (page) => {
                    await askAndWait(page, "移动端历史");
                    const titlebar = aiWindow(page).locator(
                        ".window-frame__titlebar",
                    );
                    await titlebar.locator('[data-ask-action="history"]')
                        .waitFor({ state: "visible" });
                    await titlebar.locator(
                        '.ask-header__new-btn--narrow[data-ask-action="new"]',
                    ).waitFor({ state: "visible" });
                    await harness.app.store.run((db) =>
                        db.update(aiModels).set({ enabled: false }).run()
                    );
                    try {
                        await page.reload();
                        await aiWindow(page).waitFor({ state: "visible" });
                        // Existing answers stay readable even after losing the last text model.
                        await windowText(page, LAST_WORDS);
                        const draft = "没有可用模型时保留这条问题";
                        const sends: string[] = [];
                        page.on("request", (request) => {
                            if (request.url().endsWith("/api/ai/chat/stream"))
                                sends.push(request.url());
                        });
                        await composer(page).fill(draft);
                        await aiWindow(page).locator(
                            '[data-ask-action="send"]:not([data-empty])[aria-disabled="true"]',
                        ).waitFor({ state: "visible" });
                        await composer(page).press("Enter");
                        await settlePresentation(page);
                        assertEquals(await composer(page).inputValue(), draft);
                        assertEquals(sends, []);
                        const drawerToggle = aiWindow(page).locator(
                            '[data-ask-action="history"]',
                        );
                        await drawerToggle.waitFor({ state: "visible" });
                        await drawerToggle.click();
                        const drawer = aiWindow(page).locator("[data-ask-drawer]");
                        await drawer.waitFor({
                            state: "visible",
                        });
                        const frameBox = await aiWindow(page).boundingBox();
                        const drawerBox = await drawer.boundingBox();
                        assert(
                            frameBox !== null && drawerBox !== null &&
                                drawerBox.x >= frameBox.x - 1 &&
                                drawerBox.y >= frameBox.y - 1 &&
                                drawerBox.x + drawerBox.width <=
                                    frameBox.x + frameBox.width + 1 &&
                                drawerBox.y + drawerBox.height <=
                                    frameBox.y + frameBox.height + 1,
                            `AI history drawer must stay inside AI window: drawer=${JSON.stringify(drawerBox)} frame=${JSON.stringify(frameBox)}`,
                        );
                    } finally {
                        await harness.app.store.run((db) =>
                            db.update(aiModels).set({ enabled: true }).run()
                        );
                    }
                },
            );
        },
    );
});

// The dock's fade sits right above the composer; the composer's focus ring and
// frame reach above its top edge and must stay painted over the fade.
test("AI 输入框聚焦环上缘不被消息区渐隐遮挡", async () => {
    await using harness = await openE2eHarness();
    const user = await seedAiSessionUser(harness.app, "ai_window");
    await harness.withPage(
        { viewport: { width: 390, height: 844 }, reducedMotion: "reduce" },
        async (page) => {
            await visitWithSession(page, harness.app, user, `/ask/${user.conversationId}`);
            const surface = page.locator(".ask-composer-surface");
            const textarea = page.locator(".ask-composer__textarea");
            await surface.waitFor({ state: "visible" });
            await textarea.waitFor({ state: "visible" });
            const waitSurfaceSettled = (borderChangedFrom?: string) =>
                page.waitForFunction((before) => {
                    const el = document.querySelector(".ask-composer-surface");
                    if (!el) return false;
                    const rect = el.getBoundingClientRect();
                    return rect.width > 0 && rect.height > 0 &&
                        (before === null ||
                            getComputedStyle(el).borderTopColor !== before) &&
                        el.getAnimations().every((a) =>
                            a.playState !== "running"
                        );
                }, borderChangedFrom ?? null);
            await waitSurfaceSettled();
            const box = (await surface.boundingBox())!;
            assert(box);
            const readStripPixels = async (clipY: number) => {
                const strip = await page.screenshot({
                    clip: {
                        x: box.x + box.width / 4,
                        y: clipY,
                        width: box.width / 2,
                        height: 1,
                    },
                });
                return await page.evaluate(async (base64) => {
                    const bytes = Uint8Array.from(
                        atob(base64),
                        (c) => c.charCodeAt(0),
                    );
                    const image = await createImageBitmap(
                        new Blob([bytes], { type: "image/png" }),
                    );
                    const canvas = new OffscreenCanvas(
                        image.width,
                        image.height,
                    );
                    const ctx = canvas.getContext("2d")!;
                    ctx.drawImage(image, 0, 0);
                    const data = ctx.getImageData(0, 0, image.width, 1).data;
                    const pixels = new Set<string>();
                    for (let i = 0; i < data.length; i += 4) {
                        pixels.add(
                            `${data[i]},${data[i + 1]},${data[i + 2]}`,
                        );
                    }
                    return [...pixels];
                }, strip.toString("base64"));
            };

            // Default theme: the focus ring paints above the composer top edge
            // over the dock fade rather than being occluded by it.
            await textarea.evaluate((el) => (el as HTMLElement).blur());
            await waitSurfaceSettled();
            const unfocusedBorder = await page.evaluate(() =>
                getComputedStyle(
                    document.querySelector(".ask-composer-surface")!,
                ).borderTopColor
            );
            const unfocusedTopEdge = await readStripPixels(box.y - 2);
            await textarea.focus();
            await waitSurfaceSettled(unfocusedBorder);
            assertNotEquals(await readStripPixels(box.y - 2), unfocusedTopEdge);

            // High-contrast theme: the 2px solid outline's upper row matches --ring
            // cleanly without being washed out by the dock fade.
            await page.evaluate(() => {
                document.documentElement.dataset.contrast = "more";
            });
            await page.waitForFunction(() =>
                getComputedStyle(
                    document.querySelector(".ask-composer-surface")!,
                ).outlineStyle === "solid"
            );
            const hcPixels = await readStripPixels(box.y - 2);
            const ring = await page.evaluate(() => {
                const probe = document.createElement("canvas").getContext(
                    "2d",
                )!;
                probe.fillStyle = getComputedStyle(
                    document.querySelector(".ask-composer-surface")!,
                ).outlineColor;
                probe.fillRect(0, 0, 1, 1);
                const [r, g, b] = probe.getImageData(0, 0, 1, 1).data;
                return `${r},${g},${b}`;
            });
            assertEquals(hcPixels, [ring]);
        },
    );
});

test("AI 标题栏触控槽位独立，边缘进入全屏保留会话", async () => {
    await using harness = await openE2eHarness();
    const user = await seedAiSessionUser(harness.app, "ai_window", { plainAppearance: true });
    // Four turns expose the map beside New and More.
    const name = "多轮对话的完整标题".repeat(8);
    await harness.app.store.run(async (db) => {
        const next = {
            conversationId: user.conversationId,
            providerId: user.providerId,
            modelId: "mock-model-standard",
            status: "complete" as const,
            createdAt: Date.now(),
        };
        await db.insert(aiMessages).values([2, 3, 4].flatMap((turn) => [
            {
                ...next,
                id: "question-" + turn,
                createdAt: next.createdAt + turn * 2,
                parentMessageId: turn === 2 ? user.assistantMessageId : "answer-" + (turn - 1),
                role: "user" as const,
                content: "问题 " + turn,
            },
            {
                ...next,
                id: "answer-" + turn,
                createdAt: next.createdAt + turn * 2 + 1,
                parentMessageId: "question-" + turn,
                role: "assistant" as const,
                content: "回答 " + turn,
            },
        ]));
        await db
            .update(aiConversations)
            .set({
                activeLeafMessageId: "answer-4",
                title: name,
            })
            .where(eq(aiConversations.id, user.conversationId));
    });
    const { page } = await harness.newPage({
        viewport: { width: 320, height: 568 },
        hasTouch: true,
        deviceScaleFactor: 1.5,
        reducedMotion: "reduce",
    });
    const transitions = await accelerateTransitions(page);
    const path = `/ask/${user.conversationId}`;
    await visitWithSession(page, harness.app, user, path);
    const frame = aiWindow(page);
    const fullscreen = frame.locator('[data-window-action="fullscreen"]');
    const history = frame.locator('[data-ask-action="history"]');
    const menu = frame.locator('[data-ask-action="menu"]');
    const title = frame.getByRole("button", { name, exact: true });
    const map = frame.locator(".ask-header__map-trigger");
    await map.waitFor();
    for (const [width, height] of [
        [320, 568],
        [320, 844],
        [360, 844],
        [375, 667],
        [390, 844],
        [767, 844],
        [768, 844],
        [769, 844],
        [768, 844],
        [767, 844],
    ] as const) {
        await page.setViewportSize({ width, height });
        await settlePresentation(page);
        const slots = [history, map, menu, fullscreen, closeAiBtn(page)];
        if (width <= 390) {
            slots.push(title, frame.locator('.ask-header [data-ask-action="new"]:visible'));
        }
        await Promise.all(slots.map((button) => assertTouchSlot(button)));
        if (width > 390) continue;
        for (const offset of [0, 16]) {
            const box = await fullscreen.boundingBox();
            assert(box);
            await page.touchscreen.tap(
                box.x + box.width / 2 + offset,
                box.y + box.height / 2,
            );
            await frame.locator("[data-window-fullscreen]").waitFor();
            await settlePresentation(page);
            await Promise.all([fullscreen, history, menu].map((button) => assertTouchSlot(button)));
            assertEquals(await closeAiBtn(page).isVisible(), false);
            await fullscreen.tap();
            await closeAiBtn(page).waitFor();
            await settlePresentation(page);
            assertEquals(
                await fullscreen.getAttribute("aria-pressed"),
                "false",
            );
            assertEquals(await title.textContent(), name);
            assertEquals(conversationId(page), user.conversationId);
        }
    }
    await menu.tap();
    await page.getByRole("menu").waitFor();
    await menu.tap();
    await page.getByRole("menu").waitFor({ state: "hidden" });
    assertEquals(conversationId(page), user.conversationId);
    // The hit-test matrix observes the settled layout. Restore real motion
    // before closing and reopening to test the in-flight input lock.
    await transitions.detach();
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await closeAiBtn(page).tap();
    await frame.waitFor({ state: "hidden" });
    await dockItem(page, "ai").tap();
    const locked = await page.waitForFunction(() => {
        const shell = document.querySelector(
            '[data-window-id="ai"][data-origin-motion="true"]',
        );
        const close = shell?.querySelector('[data-window-action="close"]');
        if (!shell || !close) return null;
        const box = close.getBoundingClientRect();
        const x = box.x + box.width / 2;
        const y = box.y + box.height / 2;
        const events: string[] = [];
        const record = (event: Event) => {
            const target = event.target as Element;
            if (target === shell && shell.hasAttribute("data-origin-motion")) {
                events.push(event.type + ":locked");
            } else {
                events.push(event.type + ":" + target.outerHTML.slice(0, 120));
            }
        };
        for (const type of ["pointerdown", "pointerup", "click"]) {
            document.addEventListener(type, record, true);
        }
        return {
            x, y, events, url: location.href, length: history.length,
            stop() {
                for (const type of ["pointerdown", "pointerup", "click"]) {
                    document.removeEventListener(type, record, true);
                }
            },
        };
    });
    const press = await locked.evaluate(({ x, y }) => ({ x, y }));
    await page.touchscreen.tap(press.x, press.y);
    await settlePresentation(page, frame);
    const result = await locked.evaluate((trace) => {
        trace.stop();
        return {
            events: trace.events,
            sameRoute: location.href === trace.url && history.length === trace.length,
            active: document.querySelector('[data-window-id="ai"]')?.getAttribute("data-active"),
        };
    });
    await locked.dispose();
    assertEquals(result.events[0], "pointerdown:locked");
    assert(result.events.every((event) => event.endsWith(":locked")), JSON.stringify(result));
    assert(result.sameRoute);
    assertEquals(result.active, "true");
    await composer(page).waitFor();
    await assertTouchSlot(closeAiBtn(page));
    await closeAiBtn(page).tap();
    await frame.waitFor({ state: "hidden" });
});

test("AI 折叠侧栏后可从对话标题与操作之间拖窗，标题仍可重命名", async () => {
    await using harness = await openE2eHarness();
    const user = await seedAiSessionUser(harness.app, "ai_window", { plainAppearance: true });
    const { page } = await harness.newPage({
        viewport: { width: 1280, height: 800 },
        reducedMotion: "reduce",
    });
    await visitWithSession(page, harness.app, user, `/ask/${user.conversationId}`);
    const frame = aiWindow(page);
    await composer(page).waitFor();
    await settlePresentation(page);
    // A narrow floating window folds the sidebar and merges the conversation header.
    const corner = await frame.locator(".window-frame__resize--se").boundingBox();
    assert(corner);
    const right = corner.x + corner.width / 2;
    const bottom = corner.y + corner.height / 2;
    await page.mouse.move(right, bottom);
    await page.mouse.down();
    await page.mouse.move(right - 320, bottom - 100, { steps: 4 });
    await page.mouse.up();
    const bar = frame.locator(".ask-header--in-titlebar");
    const title = bar.locator(".ask-header__title");
    await title.waitFor();
    await settlePresentation(page);
    const before = await frame.boundingBox();
    const label = await title.boundingBox();
    const actions = await bar.locator(".ask-header__right").boundingBox();
    assert(before && label && actions);
    const x = (label.x + label.width + actions.x) / 2;
    const y = label.y + label.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 48, y + 24, { steps: 4 });
    await page.mouse.up();
    await settlePresentation(page);
    const after = await frame.boundingBox();
    assert(after);
    assertEquals(after.x, before.x + 48);
    assertEquals(after.y, before.y + 24);
    await title.click();
    await bar.locator("[data-inline-rename-input]").waitFor();
    await page.keyboard.press("Escape");
    await title.waitFor();
    assertEquals(await frame.boundingBox(), after);
});

test("AI 触屏拖窗：全屏键边缘不启动拖动，标题空白可拖回原位", async () => {
    await using harness = await openE2eHarness();
    const user = await seedAiSessionUser(harness.app, "ai_window", { plainAppearance: true });
    const { page, context } = await harness.newPage({
        viewport: { width: 1280, height: 800 },
        reducedMotion: "reduce",
        hasTouch: true,
    });
    await visitWithSession(page, harness.app, user, "/ask");
    await composer(page).waitFor();
    await settlePresentation(page);
    const frame = aiWindow(page);
    const fullscreen = frame.locator('[data-window-action="fullscreen"]');
    const title = frame.locator(".window-frame__title");
    const initial = await frame.boundingBox();
    const button = await fullscreen.boundingBox();
    const label = await title.boundingBox();
    assert(initial && button && label);
    await assertTouchSlot(fullscreen);
    await assertTouchSlot(closeAiBtn(page));
    await shot(page, "window-touch-floating");
    const cdp = await context.newCDPSession(page);
    const y = button.y + button.height / 2;
    const touch = (
        type: "touchStart" | "touchMove" | "touchCancel" | "touchEnd",
        x?: number,
    ) =>
        cdp.send("Input.dispatchTouchEvent", {
            type,
            touchPoints: x === undefined ? [] : [{ x, y }],
        });
    const edge = button.x + button.width / 2 + 16;
    await touch("touchStart", edge);
    await touch("touchMove", edge - 48);
    await touch("touchCancel");
    assertEquals(await frame.boundingBox(), initial);
    assertEquals(await fullscreen.getAttribute("aria-pressed"), "false");

    const start = label.x + label.width / 2;
    const at = (x: number) =>
        page.waitForFunction(
            (left) =>
                document
                    .querySelector('[data-window-id="ai"]')
                    ?.getBoundingClientRect().left === left,
            x,
        );
    await touch("touchStart", start);
    await touch("touchMove", start + 48);
    await at(initial.x + 48);
    await shot(page, "window-touch-drag");
    await touch("touchMove", start);
    await at(initial.x);
    await touch("touchCancel");
    await cdp.detach();
    assertEquals(await frame.getAttribute("data-interacting"), null);
    await fullscreen.tap();
    await frame.locator("[data-window-fullscreen]").waitFor();
    if (process.env.E2E_EVIDENCE_DIR) {
        await settlePresentation(page);
        await shot(page, "window-touch-fullscreen");
        await fullscreen.tap();
        await closeAiBtn(page).waitFor();
        await settlePresentation(page);
        await page.touchscreen.tap(edge, y);
        await settlePresentation(page);
        await shot(page, "window-touch-edge");
    }
});

test("窄屏生成参数弹层可滚动，操作不会被视口裁切", async () => {
    await using harness = await openE2eHarness();
    const user = await seedAiSessionUser(harness.app, "ai_window", { plainAppearance: true });
    await harness.withPage(
        { viewport: { width: 390, height: 844 }, reducedMotion: "reduce" },
        async (page) => {
            await visitWithSession(page, harness.app, user, "/ask");
            await composer(page).waitFor({ state: "visible" });
            await page.locator('[data-ask-action="settings"]').click();
            // e2e-copy-ok: legacy UI control pending dedicated hook
            await page.getByRole("button", { name: "生成参数" }).click();
            // e2e-copy-ok: legacy UI control pending dedicated hook
            const popup = page.getByRole("dialog", { name: "对话工具" });
            await popup.waitFor({ state: "visible" });
            // e2e-copy-ok: explicit a11y/label contract assertion
            const region = popup.getByRole("region", { name: "生成参数设置" });
            await region.waitFor({ state: "visible" });
            const popupBox = (await popup.boundingBox())!;
            assert(popupBox.y >= 0 && popupBox.y + popupBox.height <= 844);
            // e2e-copy-ok: legacy UI control pending dedicated hook
            const save = region.getByRole("button", { name: "设为默认" });
            await save.scrollIntoViewIfNeeded();
            const saveBox = (await save.boundingBox())!;
            assert(saveBox.y >= 0 && saveBox.y + saveBox.height <= 844);
        },
    );
});

test("AI 输入框快速中文 IME 组合输入不中断且保留草稿保护与切换恢复", async () => {
    interface ImeSegment {
        compositions: string[];
        commit: string;
    }
    interface ImeWindow extends Window {
        __imeSetValueCalls?: { prev: string; next: string }[];
    }

    async function assertRapidChineseIme(
        page: Page,
        cdp: CDPSession,
        segments: ImeSegment[],
        expectedFinalValue: string,
    ) {
        const textarea = composer(page);
        await textarea.waitFor({ state: "visible" });
        await textarea.click();
        await textarea.evaluate((el) => {
            const ta = el as HTMLTextAreaElement;
            ta.setSelectionRange(ta.value.length, ta.value.length);
            const desc = Object.getOwnPropertyDescriptor(
                HTMLTextAreaElement.prototype,
                "value",
            );
            if (!desc?.get || !desc.set) {
                throw new Error("Missing HTMLTextAreaElement value descriptor");
            }
            const win = globalThis as unknown as ImeWindow;
            win.__imeSetValueCalls = [];
            Object.defineProperty(ta, "value", {
                configurable: true,
                get() {
                    return desc.get!.call(this);
                },
                set(next: string) {
                    const prev = desc.get!.call(this);
                    win.__imeSetValueCalls!.push({ prev, next });
                    desc.set!.call(this, next);
                },
            });
        });

        try {
            for (const segment of segments) {
                for (const text of segment.compositions) {
                    await cdp.send("Input.imeSetComposition", {
                        text,
                        selectionStart: text.length,
                        selectionEnd: text.length,
                    });
                    await new Promise((r) => setTimeout(r, 10));
                }
                await cdp.send("Input.insertText", { text: segment.commit });
                await new Promise((r) => setTimeout(r, 20));
            }
            await new Promise((r) => setTimeout(r, 50));

            const result = await textarea.evaluate((el) => {
                const ta = el as HTMLTextAreaElement;
                const desc = Object.getOwnPropertyDescriptor(
                    HTMLTextAreaElement.prototype,
                    "value",
                );
                const win = globalThis as unknown as ImeWindow;
                return {
                    finalValue: desc?.get ? desc.get.call(ta) : ta.value,
                    setValueCalls: win.__imeSetValueCalls ?? [],
                };
            });

            assertEquals(result.finalValue, expectedFinalValue);
            assertEquals(result.setValueCalls, []);
        } finally {
            await textarea.evaluate((el) => {
                Reflect.deleteProperty(el, "value");
            });
        }
    }

    await using harness = await openE2eHarness();
    const user = await seedAiSessionUser(harness.app, "ai_window", { plainAppearance: true });
    await harness.withPage(
        { viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" },
        async (page, context) => {
            context.setDefaultTimeout(8_000);
            const cdp = await context.newCDPSession(page);

            // 1. Populated conversation: rapid Chinese IME produces exact text with zero value overwrites.
            await visitWithSession(page, harness.app, user, `/ask/${user.conversationId}`);
            await assertRapidChineseIme(
                page,
                cdp,
                [
                    { compositions: prefixes("nihao"), commit: "你好" },
                    { compositions: prefixes("shijie"), commit: "世界" },
                ],
                "你好世界",
            );

            // 2. A durable ordinary draft survives a real window close and reopen.
            await closeAiBtn(page).click();
            await aiWindow(page).waitFor({state:'hidden'});
            assertEquals(await dialog(page).count(),0);
            await page.goto(harness.origin+'/ask/'+user.conversationId);
            await waitComposerValue(page,'你好世界');

            // 3. Switch to empty conversation, verify rapid IME there, then switch back and restore draft.
            await page.locator('[data-ask-action="new"]:visible').click();
            await page.waitForURL(harness.origin + "/ask");
            await waitComposerValue(page, "");

            await assertRapidChineseIme(
                page,
                cdp,
                [{ compositions: prefixes("ceshi"), commit: "测试" }],
                "测试",
            );

            // e2e-copy-ok: dynamic fixture entity text
            await aiWindow(page).locator(".ask-sidebar").getByRole("button", {
                name: "排版与代码块几何测试",
                exact: true,
            }).click();
            await page.waitForURL(
                `${harness.origin}/ask/${user.conversationId}`,
            );
            await waitComposerValue(page, "你好世界");

            // 4. Send failure restores the submitted draft; clearing it removes the close guard.
            await page.route(
                "**/api/ai/chat/stream",
                (route) =>
                    route.fulfill({
                        status: 500,
                        contentType: "application/json",
                        body: JSON.stringify({ message: "模拟失败" }),
                    }),
            );
            await ask(page, "失败后应恢复");
            await windowText(page, "模拟失败");
            await waitComposerValue(page, "失败后应恢复");
            await page.unroute("**/api/ai/chat/stream");

            await page.route("**/api/ai/chat/stream", (route) =>
                route.abort("internetdisconnected")
            );
            await ask(page, "断线后应保留");
            await waitComposerValue(page, "断线后应保留");
            const alert = aiWindow(page).locator('[data-ask-notice="send"][role="alert"]');
            await alert.waitFor();
            assert(/网络/.test(await alert.innerText()));
            await page.unroute("**/api/ai/chat/stream");

            await composer(page).fill("");
            await page.locator('[data-ask-action="new"]:visible').click();
            await page.waitForURL(harness.origin + "/ask");
            await waitComposerValue(page, "");
            const drafts=aiWindow(page).locator('.ask-draft-notice');
            await drafts.locator('summary').click();
            // e2e-copy-ok: 用户刚输入的独立新对话草稿
            await drafts.getByRole('button',{name:'测试',exact:true}).click();
            await waitComposerValue(page,'测试');
            await composer(page).fill("");
            await closeAiBtn(page).click();
            await aiWindow(page).waitFor({ state: "hidden" });
            assertEquals(await dialog(page).count(), 0);
        },
    );
});
