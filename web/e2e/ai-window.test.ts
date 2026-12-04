import { assert, assertEquals, assertNotEquals } from "@std/assert";
import { eq } from "drizzle-orm";
import type {
    Browser,
    BrowserContext,
    BrowserContextOptions,
    CDPSession,
    Page,
} from "playwright";
import { aiModels } from "../../src/db/ai-schema.ts";
import { chromium } from "./helpers/browser.ts";
import { highlightMenuItem } from "./helpers/menu.ts";
import { loginAndVisit, startProductionApp } from "./helpers/production-app.ts";

type StorageState = Exclude<
    NonNullable<BrowserContextOptions["storageState"]>,
    string
>;

const FIRST_WORDS = "你好，";
const LAST_WORDS = "世界。";
const ENCRYPTION_KEY = "ai-window-e2e-key";

/**
 * An OpenAI-compatible provider that streams its first words at once and the
 * rest only after `release()`. Every request dropped before the reply was
 * complete is counted as the client leaving.
 */
function startFakeProvider() {
    const encoder = new TextEncoder();
    let gate = Promise.withResolvers<void>();
    gate.resolve();
    let aborts = 0;
    let abortWaiters: (() => void)[] = [];
    const frame = (value: unknown) =>
        encoder.encode(
            `data: ${
                typeof value === "string" ? value : JSON.stringify(value)
            }\n\n`,
        );
    const chunk = (
        delta: Record<string, unknown>,
        finish: string | null = null,
    ) => ({
        id: "chatcmpl-fake",
        object: "chat.completion.chunk",
        created: 0,
        model: "fake-model",
        choices: [{ index: 0, delta, finish_reason: finish }],
    });
    const server = Deno.serve(
        { hostname: "127.0.0.1", port: 0, onListen() {} },
        async (request) => {
            const url = new URL(request.url);
            if (url.pathname === "/v1/models") {
                return Response.json({
                    object: "list",
                    data: [{ id: "fake-model", object: "model" }],
                });
            }
            if (
                url.pathname !== "/v1/chat/completions" ||
                request.method !== "POST"
            ) return new Response("not found", { status: 404 });
            const body = await request.json() as { stream?: boolean };
            if (body.stream !== true) {
                return Response.json({
                    choices: [{
                        index: 0,
                        message: { role: "assistant", content: "标题" },
                        finish_reason: "stop",
                    }],
                });
            }
            let complete = false;
            request.signal.addEventListener("abort", () => {
                if (complete) return;
                aborts++;
                const waiters = abortWaiters;
                abortWaiters = [];
                for (const waiter of waiters) waiter();
            }, { once: true });
            const signal = request.signal;
            return new Response(
                new ReadableStream({
                    start(controller) {
                        controller.enqueue(
                            frame(
                                chunk({
                                    role: "assistant",
                                    content: FIRST_WORDS,
                                }),
                            ),
                        );
                        void (async () => {
                            const aborted = new Promise<void>((resolve) =>
                                signal.addEventListener(
                                    "abort",
                                    () => resolve(),
                                    { once: true },
                                )
                            );
                            await Promise.race([gate.promise, aborted]);
                            try {
                                if (signal.aborted) {
                                    controller.close();
                                    return;
                                }
                                controller.enqueue(
                                    frame(chunk({ content: LAST_WORDS })),
                                );
                                controller.enqueue(frame(chunk({}, "stop")));
                                controller.enqueue(frame("[DONE]"));
                                complete = true;
                                controller.close();
                            } catch {
                                // The client already left.
                            }
                        })();
                    },
                }),
                { headers: { "content-type": "text/event-stream" } },
            );
        },
    );

    return {
        origin: `http://127.0.0.1:${(server.addr as Deno.NetAddr).port}`,
        abortCount: () => aborts,
        /** The next answers stream their first words, then wait for the release. */
        hold(): () => void {
            gate.resolve();
            gate = Promise.withResolvers<void>();
            return gate.resolve;
        },
        release: () => gate.resolve(),
        /** Resolves once the provider has seen more than `since` dropped requests. */
        async abortedSince(since: number): Promise<void> {
            if (aborts > since) return;
            const { promise, resolve } = Promise.withResolvers<void>();
            abortWaiters.push(resolve);
            const expired = Promise.withResolvers<never>();
            AbortSignal.timeout(10_000).addEventListener(
                "abort",
                () =>
                    expired.reject(
                        new Error("the provider saw no dropped request"),
                    ),
                { once: true },
            );
            await Promise.race([promise, expired.promise]);
        },
        close: () => server.shutdown(),
    };
}

const aiWindow = (page: Page) => page.locator('[data-window-id="ai"]');
const composer = (page: Page) =>
    aiWindow(page).getByRole("textbox", { name: "向 AI 提问" });
const dialog = (page: Page) => page.getByRole("alertdialog");
const conversationId = (page: Page) =>
    new URL(page.url()).pathname.split("/")[2];
const asked = (page: Page) => page.waitForURL(/\/ask\/[^/]+$/);

async function ask(page: Page, text: string) {
    await composer(page).fill(text);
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

async function openAi(page: Page, origin: string) {
    await page.locator('[data-dock-id="ai"]').click();
    await page.waitForURL(origin + "/ask");
    await aiWindow(page).waitFor({ state: "visible" });
    await composer(page).waitFor({ state: "visible" });
}

Deno.test("AI 窗口：后台保活、关闭 / 切换保护、临时会话与后台命名 #338 C3", async (t) => {
    const previousKey = Deno.env.get("ENCRYPTION_KEY");
    Deno.env.set("ENCRYPTION_KEY", previousKey ?? ENCRYPTION_KEY);
    const fake = startFakeProvider();
    const app = await startProductionApp();
    const browser: Browser = await chromium.launch({
        handleSIGTERM: false,
        headless: true,
        args: ["--no-sandbox"],
    });

    const sessions = new Map<string, StorageState>();
    async function sessionOf(
        user: { username: string; password: string },
    ): Promise<StorageState> {
        const known = sessions.get(user.username);
        if (known) return known;
        const context = await browser.newContext();
        try {
            await loginAndVisit(await context.newPage(), app.origin, "/", user);
            const state = await context.storageState();
            sessions.set(user.username, state);
            return state;
        } finally {
            await context.close();
        }
    }

    const user = await app.seedAskFixtureUser({
        username: "ai_window",
        password: "ai-window-Password-237!",
    });
    await app.store.run((db) =>
        db.update(aiModels).set({ enabled: false }).where(
            eq(aiModels.providerId, user.providerId),
        ).run()
    );
    {
        const context = await browser.newContext({
            storageState: await sessionOf(user),
        });
        try {
            const created = await context.request.post(
                app.origin + "/api/ai/providers",
                {
                    headers: { Origin: app.origin },
                    data: {
                        name: "Fake provider",
                        baseUrl: `${fake.origin}/v1`,
                        apiKey: "sk-fake",
                        scope: "user",
                    },
                },
            );
            assert(created.ok(), await created.text());
        } finally {
            await context.close();
        }
    }

    async function newPage(
        options: {
            viewport?: { width: number; height: number };
            /** Controls timers, so a long wait can be skipped. */
            clock?: boolean;
        } = {},
    ): Promise<{ page: Page; context: BrowserContext; releases: string[] }> {
        const context = await browser.newContext({
            viewport: options.viewport ?? { width: 1440, height: 900 },
            storageState: await sessionOf(user),
        });
        context.setDefaultTimeout(8_000);
        if (options.clock) {
            await context.clock.install();
            await context.clock.resume();
        }
        const page = await context.newPage();
        const releases: string[] = [];
        page.on("request", (request) => {
            if (
                request.method() === "DELETE" &&
                request.url().endsWith("/temporary")
            ) releases.push(request.url());
        });
        await page.goto(app.origin);
        await page.locator("#search-query").waitFor({ state: "visible" });
        return { page, context, releases };
    }

    async function conversation(page: Page, id: string) {
        const response = await page.request.get(
            `${app.origin}/api/ai/conversations/${id}`,
        );
        return {
            status: response.status(),
            body: response.ok() ? (await response.json()).data : null,
        };
    }

    try {
        await t.step(
            "opens at its own size, keeps streaming in the background and restores",
            async () => {
                const { page, context, releases } = await newPage();
                try {
                    fake.hold();
                    await openAi(page, app.origin);
                    const box = await aiWindow(page).boundingBox();
                    assert(box);
                    assertEquals([box.width, box.height], [960, 700]);
                    assertEquals(
                        await aiWindow(page).getAttribute("aria-label"),
                        "AI 问答",
                    );
                    await ask(page, "第一个问题");
                    await windowText(page, FIRST_WORDS);
                    await asked(page);
                    const id = conversationId(page);
                    const aborts = fake.abortCount();

                    await page.locator('[data-dock-id="settings"]').click();
                    await page.waitForURL(app.origin + "/settings");
                    await page.locator('[data-window-id="settings"]').waitFor({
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

                    await page.locator('[data-dock-id="home"]').click();
                    await page.waitForURL(app.origin + "/");
                    await aiWindow(page).waitFor({ state: "hidden" });
                    await page.locator('[data-dock-id="ai"]').click();
                    await page.waitForURL(`${app.origin}/ask/${id}`);
                    await aiWindow(page).waitFor({ state: "visible" });
                    await windowText(page, LAST_WORDS);
                    assertEquals(await dialog(page).count(), 0);
                    assertEquals(releases.length, 0);

                    // Nothing is at risk: closing needs no confirmation.
                    await page.getByRole("button", { name: "关闭AI 问答" })
                        .click();
                    await page.waitForURL(app.origin + "/");
                    await aiWindow(page).waitFor({ state: "hidden" });
                    assertEquals(await dialog(page).count(), 0);
                    const saved = await conversation(page, id);
                    assertEquals(saved.status, 200);
                } finally {
                    await context.close();
                }
            },
        );

        await t.step(
            "closing a generating conversation asks first and keeps what was written",
            async () => {
                const { page, context } = await newPage();
                try {
                    fake.hold();
                    await openAi(page, app.origin);
                    await ask(page, "会被中断的问题");
                    await windowText(page, FIRST_WORDS);
                    await asked(page);
                    const id = conversationId(page);
                    const aborts = fake.abortCount();

                    await page.getByRole("button", { name: "关闭AI 问答" })
                        .click();
                    await dialog(page).waitFor();
                    assert(
                        (await dialog(page).textContent())?.includes(
                            "已生成的内容会保留在历史对话中",
                        ),
                    );
                    await dialog(page).getByRole("button", { name: "取消" })
                        .click();
                    await dialog(page).waitFor({ state: "hidden" });
                    assertEquals(page.url(), `${app.origin}/ask/${id}`);
                    assert(await aiWindow(page).isVisible());
                    assertEquals(fake.abortCount(), aborts);

                    await page.getByRole("button", { name: "关闭AI 问答" })
                        .click();
                    await dialog(page).getByRole("button", { name: "仍要关闭" })
                        .click();
                    await page.waitForURL(app.origin + "/");
                    await aiWindow(page).waitFor({ state: "hidden" });
                    await fake.abortedSince(aborts);
                    await page.waitForFunction(async (url) => {
                        const response = await fetch(url);
                        if (!response.ok) return false;
                        const { data } = await response.json();
                        const reply = data.messages.findLast((
                            message: { role: string },
                        ) => message.role === "assistant");
                        return reply?.status === "interrupted" &&
                            reply.content.includes("你好，");
                    }, `${app.origin}/api/ai/conversations/${id}`);
                } finally {
                    fake.release();
                    await context.close();
                }
            },
        );

        await t.step(
            "a temporary conversation survives minimizing and is deleted only when closing is confirmed",
            async () => {
                const { page, context, releases } = await newPage();
                try {
                    fake.release();
                    await openAi(page, app.origin);
                    await page.getByRole("button", { name: "更多操作" })
                        .click();
                    await page.getByRole("menuitem", { name: "转为临时对话" })
                        .click();
                    await ask(page, "临时问题");
                    await windowText(page, LAST_WORDS);
                    await asked(page);
                    const id = conversationId(page);

                    await page.getByRole("button", { name: "最小化AI 问答" })
                        .click();
                    await aiWindow(page).waitFor({ state: "hidden" });
                    await page.locator('[data-dock-id="ai"]').click();
                    await aiWindow(page).waitFor({ state: "visible" });
                    assertEquals(releases.length, 0);
                    assertEquals((await conversation(page, id)).status, 200);

                    await page.getByRole("button", { name: "关闭AI 问答" })
                        .click();
                    await dialog(page).waitFor();
                    assert(
                        (await dialog(page).textContent())?.includes(
                            "临时对话不会被保存，离开后内容将无法恢复",
                        ),
                    );
                    await dialog(page).getByRole("button", { name: "取消" })
                        .click();
                    assertEquals(releases.length, 0);
                    await page.getByRole("button", { name: "关闭AI 问答" })
                        .click();
                    await dialog(page).getByRole("button", { name: "仍要关闭" })
                        .click();
                    await aiWindow(page).waitFor({ state: "hidden" });
                    await page.waitForFunction(
                        async (url) => (await fetch(url)).status === 404,
                        `${app.origin}/api/ai/conversations/${id}`,
                    );
                    assertEquals(releases.length, 1);
                } finally {
                    await context.close();
                }
            },
        );

        await t.step(
            "a minimized temporary conversation keeps renewing its lease",
            async () => {
                const { page, context } = await newPage({ clock: true });
                try {
                    fake.release();
                    await openAi(page, app.origin);
                    await page.getByRole("button", { name: "更多操作" })
                        .click();
                    await page.getByRole("menuitem", { name: "转为临时对话" })
                        .click();
                    await ask(page, "长时间最小化的临时问题");
                    await windowText(page, LAST_WORDS);
                    await asked(page);
                    const id = conversationId(page);
                    await page.getByRole("button", { name: "最小化AI 问答" })
                        .click();
                    await aiWindow(page).waitFor({ state: "hidden" });
                    // A renewal period passes while the window stays minimized.
                    const renewal = page.waitForResponse((response) =>
                        response.request().method() === "PUT" &&
                        /\/temporary\/leases\//.test(response.url())
                    );
                    await context.clock.fastForward("06:00");
                    assert((await renewal).ok());
                    assertEquals((await conversation(page, id)).status, 200);
                    await page.locator('[data-dock-id="ai"]').click();
                    await aiWindow(page).waitFor({ state: "visible" });
                    await windowText(page, LAST_WORDS);
                    assertEquals(await dialog(page).count(), 0);
                } finally {
                    await context.close();
                }
            },
        );

        await t.step(
            "replacing a generating conversation asks, for the sidebar and for history moves",
            async () => {
                const { page, context } = await newPage();
                try {
                    fake.release();
                    await openAi(page, app.origin);
                    await ask(page, "第一轮问题");
                    await windowText(page, LAST_WORDS);
                    await asked(page);
                    fake.hold();
                    await page.getByRole("button", { name: /新建对话/ })
                        .click();
                    await page.waitForURL(app.origin + "/ask");
                    await page.waitForFunction(() =>
                        !document.querySelector(
                            '[data-window-id="ai"] .ask-assistant-body',
                        )
                    );
                    await ask(page, "正在生成的问题");
                    await windowText(page, FIRST_WORDS);
                    await asked(page);
                    const streaming = page.url();
                    const aborts = fake.abortCount();

                    await aiWindow(page).locator(".ask-sidebar").getByRole(
                        "button",
                        { name: "第一轮问题", exact: true },
                    ).click();
                    await dialog(page).waitFor();
                    assert(
                        (await dialog(page).textContent())?.includes(
                            "切换对话？",
                        ),
                    );
                    await dialog(page).getByRole("button", { name: "取消" })
                        .click();
                    await dialog(page).waitFor({ state: "hidden" });
                    assertEquals(page.url(), streaming);
                    assertEquals(fake.abortCount(), aborts);

                    // Back to the earlier conversation is also a replacement.
                    await page.goBack();
                    await dialog(page).waitFor();
                    await dialog(page).getByRole("button", { name: "取消" })
                        .click();
                    await dialog(page).waitFor({ state: "hidden" });
                    assertEquals(page.url(), streaming);
                    assertEquals(fake.abortCount(), aborts);

                    await page.goBack();
                    await dialog(page).waitFor();
                    await dialog(page).getByRole("button", { name: "仍要切换" })
                        .click();
                    await page.waitForURL((url) =>
                        url.toString() !== streaming
                    );
                    await fake.abortedSince(aborts);
                } finally {
                    fake.release();
                    await context.close();
                }
            },
        );

        await t.step(
            "a conversation named while the window is behind keeps the address and aligns on return",
            async () => {
                const { page, context } = await newPage();
                try {
                    fake.release();
                    const gate = Promise.withResolvers<void>();
                    await page.route("**/api/ai/chat/stream", async (route) => {
                        await gate.promise;
                        await route.continue();
                    });
                    await openAi(page, app.origin);
                    await ask(page, "后台命名的问题");
                    await page.locator('[data-dock-id="settings"]').click();
                    await page.waitForURL(app.origin + "/settings");
                    gate.resolve();
                    await page.waitForFunction(async () => {
                        const response = await fetch("/api/ai/conversations");
                        const { data } = await response.json();
                        return data.some((item: { title: string }) =>
                            item.title.includes("后台命名")
                        );
                    });
                    await windowText(page, LAST_WORDS);
                    // The address belongs to the active window: it did not move.
                    assertEquals(page.url(), app.origin + "/settings");
                    await page.locator('[data-dock-id="ai"]').click();
                    await page.waitForURL(/\/ask\/[^/]+$/);
                    const named = page.url();
                    assertNotEquals(named, app.origin + "/ask");

                    await page.goBack();
                    await page.waitForURL(app.origin + "/settings");
                    await page.goBack();
                    await page.waitForURL(named);
                    assert(await aiWindow(page).isVisible());
                } finally {
                    await context.close();
                }
            },
        );

        await t.step(
            "the keyboard can move, minimize and restore the AI window",
            async () => {
                const { page, context } = await newPage();
                try {
                    fake.release();
                    await openAi(page, app.origin);
                    const before = await aiWindow(page).boundingBox();
                    assert(before);
                    const menu = page.getByRole("button", {
                        name: "AI 问答窗口菜单",
                    });
                    await menu.focus();
                    await page.keyboard.press("Enter");
                    await highlightMenuItem(page, "移动窗口");
                    await page.keyboard.press("Enter");
                    await page.waitForFunction(() =>
                        !document.querySelector(
                            '[aria-label="AI 问答窗口菜单"][aria-expanded="true"]',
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

                    await page.getByRole("button", { name: "最小化AI 问答" })
                        .focus();
                    await page.keyboard.press("Enter");
                    await aiWindow(page).waitFor({ state: "hidden" });
                    await page.locator('[data-dock-id="ai"]').focus();
                    await page.keyboard.press("Enter");
                    await aiWindow(page).waitFor({ state: "visible" });
                    assertEquals(await dialog(page).count(), 0);
                    await page.getByRole("button", { name: "关闭AI 问答" })
                        .focus();
                    await page.keyboard.press("Enter");
                    await aiWindow(page).waitFor({ state: "hidden" });
                } finally {
                    await context.close();
                }
            },
        );

        await t.step(
            "signing out asks while an answer is generating",
            async () => {
                const { page, context } = await newPage();
                try {
                    fake.hold();
                    await openAi(page, app.origin);
                    await ask(page, "退出前的问题");
                    await windowText(page, FIRST_WORDS);
                    await page.getByRole("button", { name: /用户菜单/ })
                        .click();
                    await page.getByRole("menuitem", { name: "退出登录" })
                        .click();
                    await dialog(page).waitFor();
                    assert(
                        (await dialog(page).textContent())?.includes(
                            "退出登录？",
                        ),
                    );
                    await dialog(page).getByRole("button", { name: "取消" })
                        .click();
                    await dialog(page).waitFor({ state: "hidden" });
                    assert(await aiWindow(page).isVisible());
                } finally {
                    fake.release();
                    await context.close();
                }
            },
        );

        await t.step(
            "narrow AI window keeps history drawer reachable when no model is available",
            async () => {
                const { page, context } = await newPage({
                    viewport: { width: 390, height: 844 },
                });
                try {
                    await openAi(page, app.origin);
                    await ask(page, "移动端历史");
                    await asked(page);
                    await windowText(page, LAST_WORDS);
                    await app.store.run((db) =>
                        db.update(aiModels).set({ enabled: false }).run()
                    );
                    try {
                        await page.reload();
                        await aiWindow(page).waitFor({ state: "visible" });
                        await windowText(page, "暂无可用 AI 模型");
                        const drawerToggle = aiWindow(page).getByRole(
                            "button",
                            {
                                name: "打开历史对话",
                                exact: true,
                            },
                        );
                        await drawerToggle.waitFor({ state: "visible" });
                        await drawerToggle.click();
                        await page.locator(".ask-history-sheet").waitFor({
                            state: "visible",
                        });
                    } finally {
                        await app.store.run((db) =>
                            db.update(aiModels).set({ enabled: true }).run()
                        );
                    }
                } finally {
                    await context.close();
                }
            },
        );
    } finally {
        await browser.close();
        await fake.close();
        await app.close();
        if (previousKey === undefined) Deno.env.delete("ENCRYPTION_KEY");
        else Deno.env.set("ENCRYPTION_KEY", previousKey);
    }
});

// The dock's fade sits right above the composer; the composer's focus ring and
// frame reach above its top edge and must stay painted over the fade.
Deno.test("AI 输入框聚焦环上缘不被消息区渐隐遮挡", async () => {
    const app = await startProductionApp();
    const user = await app.seedAskFixtureUser();
    const browser = await chromium.launch({ args: ["--no-sandbox"] });
    try {
        const context = await browser.newContext({
            viewport: { width: 390, height: 844 },
            reducedMotion: "reduce",
        });
        const page = await context.newPage();
        await loginAndVisit(
            page,
            app.origin,
            `/ask/${user.conversationId}`,
            user,
        );
        const surface = page.locator(".ask-composer-surface");
        const textarea = page.locator(".ask-composer__textarea");
        await surface.waitFor({ state: "visible" });
        await textarea.waitFor({ state: "visible" });
        await page.waitForFunction(() => {
            const el = document.querySelector(".ask-composer-surface");
            if (!el) return false;
            const rect = el.getBoundingClientRect();
            return rect.width > 0 && rect.height > 0 &&
                el.getAnimations().every((a) => a.playState !== "running");
        });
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
                const canvas = new OffscreenCanvas(image.width, image.height);
                const ctx = canvas.getContext("2d")!;
                ctx.drawImage(image, 0, 0);
                const data = ctx.getImageData(0, 0, image.width, 1).data;
                const pixels = new Set<string>();
                for (let index = 0; index < data.length; index += 4) {
                    pixels.add(
                        `${data[index]},${data[index + 1]},${data[index + 2]}`,
                    );
                }
                return [...pixels];
            }, strip.toString("base64"));
        };

        // Default theme: the focus ring paints above the composer top edge
        // over the dock fade rather than being occluded by it.
        await textarea.evaluate((el) => (el as HTMLElement).blur());
        await page.waitForFunction(() =>
            document.querySelector(".ask-composer-surface")!
                .getAnimations().every((a) => a.playState !== "running")
        );
        const unfocusedBorder = await page.evaluate(() =>
            getComputedStyle(document.querySelector(".ask-composer-surface")!)
                .borderTopColor
        );
        const unfocusedTopEdge = await readStripPixels(box.y - 2);
        await textarea.focus();
        await page.waitForFunction(
            (before) => {
                const surface = document.querySelector(
                    ".ask-composer-surface",
                )!;
                return getComputedStyle(surface).borderTopColor !== before &&
                    surface.getAnimations().every((a) =>
                        a.playState !== "running"
                    );
            },
            unfocusedBorder,
        );
        const focusedTopEdge = await readStripPixels(box.y - 2);
        assertNotEquals(focusedTopEdge, unfocusedTopEdge);

        // High-contrast theme: the 2px solid outline's upper row matches --ring
        // cleanly without being washed out by the dock fade.
        await page.evaluate(() => {
            document.documentElement.dataset.contrast = "more";
        });
        await page.waitForFunction(() =>
            getComputedStyle(document.querySelector(".ask-composer-surface")!)
                .outlineStyle === "solid"
        );
        const hcPixels = await readStripPixels(box.y - 2);
        const ring = await page.evaluate(() => {
            const probe = document.createElement("canvas").getContext("2d")!;
            probe.fillStyle = getComputedStyle(
                document.querySelector(".ask-composer-surface")!,
            ).outlineColor;
            probe.fillRect(0, 0, 1, 1);
            const [r, g, b] = probe.getImageData(0, 0, 1, 1).data;
            return `${r},${g},${b}`;
        });
        assertEquals(hcPixels, [ring]);
        await context.close();
    } finally {
        await browser.close();
        await app.close();
    }
});

Deno.test("窄屏生成参数弹层可滚动，操作不会被视口裁切", async () => {
    const app = await startProductionApp();
    const user = await app.seedAskFixtureUser();
    const browser = await chromium.launch({ args: ["--no-sandbox"] });
    try {
        const context = await browser.newContext({
            viewport: { width: 390, height: 844 },
            reducedMotion: "reduce",
        });
        try {
            const page = await context.newPage();
            await loginAndVisit(page, app.origin, "/ask", user);
            await composer(page).waitFor({ state: "visible" });
            await page.getByRole("button", { name: "更多设置" }).click();
            await page.getByRole("button", { name: "高级生成设置" }).click();
            const popup = page.getByRole("dialog", { name: "问答设置" });
            await popup.waitFor({ state: "visible" });
            const region = popup.getByRole("region", { name: "生成参数设置" });
            await region.waitFor({ state: "visible" });
            const popupBox = (await popup.boundingBox())!;
            assert(popupBox.y >= 0 && popupBox.y + popupBox.height <= 844);
            const save = region.getByRole("button", { name: "设为该模型默认" });
            await save.scrollIntoViewIfNeeded();
            const saveBox = (await save.boundingBox())!;
            assert(saveBox.y >= 0 && saveBox.y + saveBox.height <= 844);
        } finally {
            await context.close();
        }
    } finally {
        await browser.close();
        await app.close();
    }
});

Deno.test("AI 输入框快速中文 IME 组合输入不中断且保留草稿保护与切换恢复", async () => {
    interface ImeSegment {
        compositions: string[];
        commit: string;
    }
    interface SetValueCall {
        prev: string;
        next: string;
    }
    interface ImeWindow extends Window {
        __imeSetValueCalls?: SetValueCall[];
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
                    return desc.set!.call(this, next);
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

    const app = await startProductionApp();
    const user = await app.seedAskFixtureUser();
    const browser = await chromium.launch({ args: ["--no-sandbox"] });
    try {
        const context = await browser.newContext({
            viewport: { width: 1440, height: 900 },
            reducedMotion: "reduce",
        });
        context.setDefaultTimeout(8_000);
        try {
            const page = await context.newPage();
            const cdp = await context.newCDPSession(page);

            // 1. Populated conversation: rapid Chinese IME produces exact text with zero value overwrites.
            await loginAndVisit(
                page,
                app.origin,
                `/ask/${user.conversationId}`,
                user,
            );
            await assertRapidChineseIme(
                page,
                cdp,
                [
                    {
                        compositions: ["n", "ni", "nih", "niha", "nihao"],
                        commit: "你好",
                    },
                    {
                        compositions: [
                            "s",
                            "sh",
                            "shi",
                            "shij",
                            "shiji",
                            "shijie",
                        ],
                        commit: "世界",
                    },
                ],
                "你好世界",
            );

            // 2. Unsaved-draft close guard still triggers for the composed draft.
            await page.getByRole("button", { name: "关闭AI 问答" }).click();
            await dialog(page).waitFor({ state: "visible" });
            assert(
                (await dialog(page).textContent())?.includes("未发送的内容"),
            );
            await dialog(page).getByRole("button", { name: "取消" }).click();
            await dialog(page).waitFor({ state: "hidden" });

            // 3. Switch to empty conversation, verify rapid IME there, then switch back and restore draft.
            await page.getByRole("button", { name: /新建对话/ }).click();
            await page.waitForURL(app.origin + "/ask");
            await page.waitForFunction(() => {
                const ta = document.querySelector<HTMLTextAreaElement>(
                    ".ask-composer__textarea",
                );
                return ta !== null && ta.value === "";
            });

            await assertRapidChineseIme(
                page,
                cdp,
                [{
                    compositions: ["c", "ce", "ces", "cesh", "ceshi"],
                    commit: "测试",
                }],
                "测试",
            );

            await aiWindow(page).locator(".ask-sidebar").getByRole("button", {
                name: "排版与代码块几何测试",
                exact: true,
            }).click();
            await page.waitForURL(`${app.origin}/ask/${user.conversationId}`);
            await page.waitForFunction(() => {
                const ta = document.querySelector<HTMLTextAreaElement>(
                    ".ask-composer__textarea",
                );
                return ta?.value === "你好世界";
            });

            // 4. Send failure restores the submitted draft; clearing it removes the close guard.
            await page.route("**/api/ai/chat/stream", async (route) => {
                await route.fulfill({
                    status: 500,
                    contentType: "application/json",
                    body: JSON.stringify({ message: "模拟失败" }),
                });
            });
            await composer(page).fill("失败后应恢复");
            await composer(page).press("Enter");
            await windowText(page, "模拟失败");
            await page.waitForFunction(() => {
                const ta = document.querySelector<HTMLTextAreaElement>(
                    ".ask-composer__textarea",
                );
                return ta?.value === "失败后应恢复";
            });
            await page.unroute("**/api/ai/chat/stream");

            await composer(page).fill("");
            await page.getByRole("button", { name: /新建对话/ }).click();
            await page.waitForURL(app.origin + "/ask");
            await page.waitForFunction(() => {
                const ta = document.querySelector<HTMLTextAreaElement>(
                    ".ask-composer__textarea",
                );
                return ta?.value === "测试";
            });
            await composer(page).fill("");
            await page.getByRole("button", { name: "关闭AI 问答" }).click();
            await aiWindow(page).waitFor({ state: "hidden" });
            assertEquals(await dialog(page).count(), 0);
        } finally {
            await context.close();
        }
    } finally {
        await browser.close();
        await app.close();
    }
});
