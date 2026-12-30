import { runE2eStep } from "./helpers/step.ts";
import { test } from "vitest";
import { assert, assertEquals } from "@std/assert";
import { eq } from "drizzle-orm";
import type { Page } from "playwright";
import { aiModels } from "../../src/db/ai-schema.ts";
import { assertNarrowMasthead } from "./helpers/home-search.ts";
import { visitAsk } from "./helpers/ask.ts";
import { dockItem, userMenuTrigger, windowFrame } from "./helpers/dock.ts";
import { createEvidenceDirectory, layoutThemes } from "./helpers/evidence.ts";
import {
    mockWebSearch,
    scopedEnv,
    startFakeAiProvider,
} from "./helpers/fake-ai.ts";
import {
    openE2eHarness,
    seedAiSessionUser,
    type SeededSessionUser,
} from "./helpers/production-app.ts";

const QUESTION = "我的路线图是什么";
const NOTE_TITLE = "产品路线图";
const FIRST_TOKENS = "根据你的笔记";
const LAST_TOKENS = "下一步是发布。";
const FAKE_ENCRYPTION_KEY = "inline-ai-e2e-key";

/** Reads the shared-element transitions the page ran, plus what animated. */
const TRANSITION_RECORDER = `(() => {
    window.__transitions = [];
    const original = document.startViewTransition?.bind(document);
    if (!original) return;
    const named = () => [...document.querySelectorAll("*")]
        .filter((el) => el.style.viewTransitionName &&
            el.style.viewTransitionName !== "none")
        .map((el) => el.style.viewTransitionName);
    document.startViewTransition = (callback) => {
        const record = { before: named(), after: null, animations: null };
        window.__transitions.push(record);
        const transition = original(async () => {
            await callback();
            record.after = named();
        });
        transition.ready.then(() => {
            record.animations = document.documentElement
                .getAnimations({ subtree: true })
                .map((animation) => ({
                    pseudo: animation.effect?.pseudoElement ?? null,
                    duration: animation.effect?.getComputedTiming().duration,
                    properties: [...new Set(
                        animation.effect.getKeyframes()
                            .flatMap((frame) => Object.keys(frame)),
                    )].filter((key) => ![
                        "offset", "easing", "composite", "computedOffset",
                    ].includes(key)),
                }));
        }).catch((error) => {
            record.animations = [];
            record.error = String(error);
        });
        // Cleanup runs after \`finished\` settles; mark it a task later.
        transition.finished.finally(() => setTimeout(() => {
            record.finished = true;
        }));
        return transition;
    };
})()`;

const NO_VIEW_TRANSITIONS = `(() => {
    window.__transitions = [];
    Object.defineProperty(Document.prototype, "startViewTransition", {
        value: undefined,
        configurable: true,
    });
})()`;

type TransitionRecord = {
    error?: string;
    before: string[];
    after: string[] | null;
    animations: {
        pseudo: string | null;
        duration: number;
        properties: string[];
    }[] | null;
    finished?: boolean;
};

const transitionsOf = (page: Page) =>
    page.evaluate<TransitionRecord[]>("window.__transitions");

const searchBox = (page: Page) => page.locator("#search-query");
const card = (page: Page) => page.locator("[data-inline-ai-card]");
const suggestions = (page: Page) => page.getByRole("listbox");

async function openHome(page: Page, origin: string) {
    await page.goto(origin);
    await searchBox(page).waitFor({ state: "visible" });
}

async function askWithAltEnter(page: Page, text = QUESTION) {
    const search = searchBox(page);
    await search.fill(text);
    await page.locator('[data-omnibox-group="ai"] [role="option"]')
        .waitFor();
    await search.press("Alt+Enter");
    await card(page).waitFor({ state: "visible" });
    // This fixture sends each question to the configured external search service.
    await page.locator('[data-ask-action="approve-cost"]').click();
    await waitSearchFocus(page, true);
    await suggestions(page).waitFor({ state: "hidden" });
}

const waitCardDone = (page: Page) =>
    page.waitForFunction(() =>
        document.querySelector(".inline-ai-card")?.getAttribute(
            "data-status",
        ) === "done"
    );

async function expandCard(page: Page) {
    await waitCardDone(page);
    await card(page).locator('[data-inline-ai-action="expand"]').click();
    await page.waitForURL(/\/ask\/[^/?]+$/);
}

const waitSearchFocus = (page: Page, focused: boolean) =>
    page.waitForFunction(
        (expected) =>
            (document.activeElement?.id === "search-query") === expected,
        focused,
    );

async function assertNoTopBarOrEngineAi(page: Page) {
    assertEquals(
        await page.getByRole("link", { name: "AI", exact: true }).count(),
        0,
        "no top-bar AI link on home",
    );
    await page.locator(".search-engine").click();
    await page.getByRole("menuitemradio").first().waitFor();
    assertEquals(
        await page.getByRole("menuitemradio", { name: "AI" }).count(),
        0,
        "the engine menu offers no AI target",
    );
    await page.keyboard.press("Escape");
}

async function assertNoAiEntry(page: Page) {
    await assertNoTopBarOrEngineAi(page);
    const search = searchBox(page);
    await search.fill("灵感");
    await search.press("Alt+Enter");
    assertEquals(
        await page.locator('[data-omnibox-group="ai"]').count(),
        0,
    );
    assertEquals(await card(page).count(), 0);
    await search.fill("/");
    await page.getByRole("option").first().waitFor();
    assertEquals(
        await page.getByRole("option", { name: /(?:^|\s)\/ai$/ }).count(),
        0,
        "/ai is not offered",
    );
    assertEquals(new URL(page.url()).pathname, "/");
    // /ai without a model is only text: a literal search, never a card.
    await search.fill("/ai 问题");
    await search.press("Alt+Enter");
    assertEquals(await card(page).count(), 0);
    await search.press("Enter");
    await page.waitForURL(/bing\.com\/search/);
    assertEquals(new URL(page.url()).searchParams.get("q"), "/ai 问题");
}

async function assertNoOverflow(page: Page) {
    const overflow = await page.evaluate(() => ({
        page: document.documentElement.scrollWidth -
            document.documentElement.clientWidth,
        card: (() => {
            const element = document.querySelector(".inline-ai-card");
            if (!element) return 0;
            const rect = element.getBoundingClientRect();
            return Math.max(0, rect.right - innerWidth, -rect.left);
        })(),
    }));
    assertEquals(overflow.page <= 0, true, "no horizontal page overflow");
    assertEquals(overflow.card, 0, "card stays inside the viewport");
}

test("inline AI answer card: streaming, sources, Escape layers, expansion #237", async () => {
    using _key = scopedEnv("ENCRYPTION_KEY", FAKE_ENCRYPTION_KEY, {
        keepExisting: true,
    });
    await using fake = await startFakeAiProvider({
        firstWords: FIRST_TOKENS,
        lastWords: `，${LAST_TOKENS}`,
        toolCalls: [
            {
                id: "call_web",
                name: "web_search",
                arguments: { query: "路线图" },
            },
            {
                id: "call_docs",
                name: "lookup_documents",
                arguments: { query: "路线图" },
            },
        ],
        searchResults: [{
            title: "公开网页结果",
            url: "https://example.com/roadmap",
            content: "来自网络的片段",
        }],
    });
    using _searxng = scopedEnv("SEARXNG_URL", fake.origin);
    await using harness = await openE2eHarness();
    const { origin } = harness;
    const evidence = await createEvidenceDirectory("inline-ai-answer");

    async function seedUser(name: string, withFakeModel: boolean) {
        const user = await seedAiSessionUser(harness.app, name);
        await harness.app.store.run((db) =>
            db.update(aiModels).set({ enabled: false }).where(
                eq(aiModels.providerId, user.providerId),
            ).run()
        );
        if (!withFakeModel) return user;
        const setup = await harness.newContext({ storageState: await harness.sessionOf(user) });
        try {
            const post = async (path: string, data: unknown) => {
                const res = await setup.request.post(origin + path, {
                    headers: { Origin: origin },
                    data,
                });
                if (!res.ok()) throw new Error(await res.text());
                return (await res.json()).data;
            };
            const provider = await post("/api/ai/providers", {
                name: "Fake provider",
                baseUrl: `${fake.origin}/v1`,
                apiKey: "sk-fake",
                scope: "user",
            });
            await harness.app.store.run((db) =>
                db.update(aiModels).set({ supportsTools: true }).where(
                    eq(aiModels.providerId, provider.id),
                ).run()
            );
            const preferences = await setup.request.patch(origin + "/api/preferences", {
                headers: { Origin: origin },
                data: { aiGenerationDefaults: { tools: { documents: true, webSearch: true } } },
            });
            if (!preferences.ok()) throw new Error(await preferences.text());
            await post("/api/documents", {
                title: NOTE_TITLE,
                body: "路线图：先做搜索框，再做 AI 回答",
            });
        } finally {
            await setup.close();
        }
        return user;
    }

    async function withHomePage<T>(
        user: SeededSessionUser | null,
        options: {
            viewport?: { width: number; height: number };
            reducedMotion?: "reduce" | "no-preference";
            colorScheme?: "light" | "dark";
            script?: string;
        },
        fn: (page: Page) => Promise<T>,
    ): Promise<T> {
        return await harness.withPage(
            {
                viewport: options.viewport ?? { width: 1440, height: 900 },
                reducedMotion: options.reducedMotion,
                colorScheme: options.colorScheme ?? "light",
                storageState: user ? await harness.sessionOf(user) : undefined,
            },
            async (page, context) => {
                context.setDefaultTimeout(8_000);
                if (options.script) await context.addInitScript(options.script);
                await mockWebSearch(context, { suggestions: [] });
                await openHome(page, origin);
                return await fn(page);
            },
        );
    }

    const withModel = await seedUser("inline_ai_model", true);
    const noModel = await seedUser("inline_ai_plain", false);

    for (
        const [label, user] of [
            ["guests have no AI entry point on home", null],
            ["accounts without a usable model have none either", noModel],
        ] as const
    ) {
        await runE2eStep(label, async () => {
            await withHomePage(
                user,
                {},
                assertNoAiEntry,
            );
        });
    }

    let conversationId = "";
    let answerText = "";
    const sharedNames: string[] = [];

    await withHomePage(
        withModel,
        { script: TRANSITION_RECORDER },
        async (page) => {
            await runE2eStep(
                "home reaches AI from the user menu and commands, not the top bar or engine menu",
                async () => {
                    await assertNoTopBarOrEngineAi(page);
                    // Keyboard only: the dock leads to the AI workspace.
                    const aiButton = dockItem(page, "ai");
                    await aiButton.focus();
                    await page.keyboard.press("Enter");
                    await page.waitForURL(origin + "/ask");
                },
            );

            await runE2eStep(
                "a streamed answer cites personal notes before the web",
                async () => {
                    await openHome(page, origin);
                    const release = fake.hold();
                    try {
                        await askWithAltEnter(page);
                        assertEquals(new URL(page.url()).pathname, "/");
                        const answer = card(page);
                        await answer.getByText(FIRST_TOKENS).waitFor();
                        assertEquals(
                            await answer.getAttribute("aria-busy"),
                            "true",
                        );
                        assertEquals(
                            await answer.locator(
                                '[data-inline-ai-action="expand"]',
                            ).isEnabled(),
                            true,
                            "expanding is enabled as soon as meta provides a conversationId",
                        );
                        const sources = answer.locator(".inline-ai-source");
                        await sources.nth(1).waitFor();
                        const texts = await sources.allTextContents();
                        assertEquals(texts.length, 2);
                        assert(
                            texts[0].includes("文档") &&
                                texts[0].includes(NOTE_TITLE),
                            `the note comes first: ${texts[0]}`,
                        );
                        assert(
                            texts[1].includes("网页") &&
                                texts[1].includes("公开网页结果"),
                            `the web result follows: ${texts[1]}`,
                        );
                        // The note search reached the model as a tool, on the Ask stream.
                        assert(
                            fake.chatBodies.at(-2)!.tools?.some((tool) =>
                                tool.function.name === "lookup_documents"
                            ),
                            "documents tool offered",
                        );
                        const beforeSwitch = fake.abortCount();
                        await dockItem(page, "settings").click();
                        await page.waitForURL(origin + "/settings");
                        await windowFrame(page, "settings").waitFor({
                            state: "visible",
                        });
                        assertEquals(fake.abortCount(), beforeSwitch);
                        release();
                        await waitCardDone(page);
                        await dockItem(page, "home").click();
                        await page.waitForURL(origin + "/");
                        await answer.waitFor({ state: "visible" });
                        assertEquals(fake.abortCount(), beforeSwitch);
                        await answer.getByText(LAST_TOKENS).waitFor();
                        assertEquals(
                            await answer.locator(
                                '[data-inline-ai-action="expand"]',
                            ).isEnabled(),
                            true,
                        );
                        await searchBox(page).press("Escape");
                        await suggestions(page).waitFor({ state: "hidden" });
                        await page.locator('[data-inline-ai-action="close"]')
                            .click();
                        await card(page).waitFor({ state: "detached" });
                        await waitSearchFocus(page, true);
                    } finally {
                        release();
                    }
                },
            );

            await runE2eStep(
                "Escape while streaming closes the card and aborts the request",
                async () => {
                    await searchBox(page).clear();
                    const release = fake.hold();
                    try {
                        await askWithAltEnter(page);
                        await card(page).getByText(FIRST_TOKENS).waitFor();
                        const before = fake.abortCount();
                        const clientAborted = page.waitForEvent(
                            "requestfailed",
                            {
                                predicate: (req) =>
                                    req.url().includes("/api/ai/chat/stream"),
                            },
                        );
                        await searchBox(page).press("Escape");
                        await card(page).waitFor({ state: "detached" });
                        assertEquals(
                            (await clientAborted).failure()?.errorText,
                            "net::ERR_ABORTED",
                        );
                        await fake.abortedSince(before);
                        assertEquals(fake.abortCount(), before + 1);
                        await waitSearchFocus(page, true);
                        // What was written stays in Ask history, marked interrupted.
                        await page.waitForFunction(
                            async ([first]) => {
                                const list = await (await fetch(
                                    "/api/ai/conversations",
                                )).json();
                                for (const item of list.data) {
                                    const detail = await (await fetch(
                                        `/api/ai/conversations/${item.id}`,
                                    )).json();
                                    if (
                                        detail.data.messages.some((
                                            message: {
                                                status: string;
                                                content: string;
                                            },
                                        ) => message.status === "interrupted" &&
                                            message.content.includes(first)
                                        )
                                    ) return true;
                                }
                                return false;
                            },
                            [FIRST_TOKENS],
                        );
                    } finally {
                        release();
                    }
                },
            );

            await runE2eStep(
                "Escape closes the suggestion list, then a menu, before the card",
                async () => {
                    await searchBox(page).clear();
                    const release = fake.hold();
                    try {
                        await askWithAltEnter(page);
                        await card(page).getByText(FIRST_TOKENS).waitFor();
                        const before = fake.abortCount();
                        const dismissLayer = async (
                            open: () => Promise<void>,
                            layer: ReturnType<Page["locator"]>,
                            escape: () => Promise<void>,
                        ) => {
                            await open();
                            await layer.waitFor({ state: "visible" });
                            await escape();
                            await layer.waitFor({ state: "hidden" });
                            assertEquals(await card(page).isVisible(), true);
                            assertEquals(
                                fake.abortCount(),
                                before,
                                "request kept running",
                            );
                        };
                        // Typing reopens the suggestion list over the card.
                        await dismissLayer(
                            () => searchBox(page).press("x"),
                            suggestions(page),
                            () => searchBox(page).press("Escape"),
                        );
                        // An open menu outranks the card as well.
                        await dismissLayer(
                            () => page.locator(".search-engine").click(),
                            page.getByRole("menu"),
                            () => page.keyboard.press("Escape"),
                        );
                        // Refocusing the box reopens the list: it still goes first.
                        await dismissLayer(
                            () => searchBox(page).focus(),
                            suggestions(page),
                            () => searchBox(page).press("Escape"),
                        );
                        // Only then the card, with the abort.
                        await searchBox(page).press("Escape");
                        await card(page).waitFor({ state: "detached" });
                        await fake.abortedSince(before);
                        await waitSearchFocus(page, true);
                    } finally {
                        release();
                    }
                },
            );

            await runE2eStep(
                "expanding lands on /ask/:id with the same history, via one shared-element transition",
                async () => {
                    await openHome(page, origin);
                    await askWithAltEnter(page);
                    await waitCardDone(page);
                    answerText = (await card(page).locator(".inline-ai-body")
                        .innerText()).trim();
                    assert(answerText.includes(LAST_TOKENS));
                    await expandCard(page);
                    conversationId = decodeURIComponent(
                        new URL(page.url()).pathname.split("/").at(-1)!,
                    );
                    const workspace = page.locator(
                        '[data-shared-target="ask-conversation"]',
                    );
                    await workspace.waitFor({ state: "visible" });

                    // History is the server's: question, then the very same answer.
                    const firstBody = workspace.locator(".ask-assistant-body")
                        .first();
                    await firstBody.waitFor();
                    assertEquals(
                        (await page.locator(".ask-user-msg-container")
                            .allInnerTexts())
                            .map((text) => text.trim()).filter(Boolean).length,
                        1,
                    );
                    assert(
                        (await page.locator(".ask-user-msg-container")
                            .innerText()).includes(QUESTION),
                    );
                    assertEquals(
                        (await firstBody.innerText()).trim(),
                        answerText,
                    );
                    const cards = await workspace.locator(".ask-source-card")
                        .allInnerTexts();
                    assertEquals(cards.length, 2);
                    assert(cards[0].includes("文档"), "note first in Ask too");
                    const { data } = await (await page.request.get(
                        `${origin}/api/ai/conversations/${conversationId}`,
                    )).json();
                    assertEquals(
                        data.messages.map((m: { role: string }) => m.role),
                        ["user", "assistant"],
                    );
                    assertEquals(data.messages[0].content, QUESTION);
                    assertEquals(data.messages[1].content.trim(), answerText);

                    // Focus moved into the target, and exactly one element carried
                    // the unique name in each snapshot.
                    await page.waitForFunction(() =>
                        document.activeElement?.classList.contains(
                            "ask-composer__textarea",
                        )
                    );
                    const [record] = await transitionsOf(page);
                    assertEquals(record.before.length, 1);
                    assertEquals(record.after, record.before);
                    assertEquals(record.before[0], "ask-handoff-body");
                    sharedNames.push(record.before[0]);
                    await page.waitForFunction(() =>
                        (window as unknown as {
                            __transitions?: TransitionRecord[];
                        }).__transitions?.[0]?.finished === true
                    );
                    assertEquals(
                        await page.evaluate(() =>
                            [...document.querySelectorAll("*")].filter((el) =>
                                (el as HTMLElement).style.viewTransitionName
                            ).length
                        ),
                        0,
                        "names are removed once the transition ended",
                    );
                },
            );

            await runE2eStep(
                "going back to home preserves the card without auto-focusing search",
                async () => {
                    await page.goBack();
                    await searchBox(page).waitFor({ state: "visible" });
                    await waitSearchFocus(page, false);
                    await card(page).waitFor({ state: "visible" });
                    assertEquals(
                        (await card(page).locator(".inline-ai-body")
                            .innerText()).trim(),
                        answerText,
                    );
                },
            );

            await runE2eStep(
                "a second expansion reuses ask-handoff-body cleanly; the logo link also returns to home",
                async () => {
                    await askWithAltEnter(page, "再问一次路线图");
                    await expandCard(page);
                    const latest = (await transitionsOf(page)).at(-1)!;
                    assertEquals(latest.before, ["ask-handoff-body"]);
                    assertEquals(latest.after, ["ask-handoff-body"]);
                    await page.locator('[data-topbar-action="home"]')
                        .click();
                    await searchBox(page).waitFor({ state: "visible" });
                    await waitSearchFocus(page, false);
                },
            );

            await runE2eStep(
                "/ask/:id is a deep link and /ask stays the conversation workspace",
                async () => {
                    await page.goto(`${origin}/ask/${conversationId}`);
                    const firstBody = page.locator(
                        ".ask-workspace-layout .ask-assistant-body",
                    ).first();
                    await firstBody.waitFor();
                    assertEquals(
                        (await firstBody.innerText()).trim(),
                        answerText,
                    );
                    assertEquals(
                        new URL(page.url()).pathname,
                        `/ask/${conversationId}`,
                    );
                    await page.locator('[data-ask-action="new"]:visible')
                        .click();
                    await page.waitForURL(`${origin}/ask`);
                    await page.locator(".ask-user-msg-container").waitFor({
                        state: "detached",
                    });
                    await visitAsk(page, origin);
                    await page.locator(".ask-sidebar__item-title").first()
                        .click();
                    await page.waitForURL(/\/ask\/[^/?]+$/);
                },
            );
        },
    );

    await runE2eStep(
        "expansion follows the live answer, but account B never paints A's history entry before its 404",
        async () => {
            // Logout revokes the real session. Do not reuse the suite's cached cookie.
            const owner = await seedUser("handoff_writer", true);
            const next = await harness.app.seedAskFixtureUser({ username: "handoff_reader" });
            await withHomePage(owner, { script: NO_VIEW_TRANSITIONS }, async (page) => {
                const question = "私有问题 8765 路线图";
                const followUp = "接下来怎么发布 8765";
                const privateText = [question, followUp, FIRST_TOKENS, LAST_TOKENS, NOTE_TITLE];
                const release = fake.hold();
                const body = page.locator(".ask-assistant-body").first();
                try {
                    await askWithAltEnter(page, question);
                    await card(page).getByText(FIRST_TOKENS).waitFor();
                    await card(page).locator('[data-inline-ai-action="expand"]').click();
                    await page.waitForURL(/\/ask\/[^/?]+$/);
                    await body.filter({ hasText: FIRST_TOKENS }).waitFor();
                    assert(!(await body.innerText()).includes(LAST_TOKENS));
                } finally {
                    release();
                }
                await body.filter({ hasText: LAST_TOKENS }).waitFor();
                const oldUrl = page.url();
                await page.locator(".ask-composer__textarea").fill(followUp);
                const followUpResponse = () => page.waitForResponse((response) => {
                    const request = response.request();
                    return request.method() === "POST" && new URL(response.url()).pathname === "/api/ai/chat/stream" &&
                        request.postDataJSON()?.message === followUp;
                });
                const before = fake.chatBodies.length;
                const submitted = followUpResponse();
                await page.locator('[data-ask-action="send"]').click();
                const challenge = await submitted;
                assertEquals(challenge.status(), 428);
                assertEquals(fake.chatBodies.length, before);
                const requestBody = challenge.request().postDataJSON();
                assertEquals(requestBody.conversationId, new URL(oldUrl).pathname.split("/").pop());
                assert(Number.isInteger(requestBody.expectedRevision));
                assert(Number.isInteger(requestBody.expectedBranchRevision));
                assertEquals(requestBody.tools.webSearch, true);
                assertEquals(requestBody.tools.documents, true);
                const approved = followUpResponse();
                await page.locator('[data-ask-action="approve-cost"]').click();
                const stream = await approved;
                assertEquals(stream.status(), 200);
                assertEquals(stream.request().postDataJSON(), requestBody);
                await page.locator("[data-answer-id]").filter({ hasText: LAST_TOKENS }).nth(1).waitFor();
                await page.locator('[data-ask-action="stop"]').waitFor({ state: "hidden" });
                assertEquals(page.url(), oldUrl);
                const path = "/api/ai/conversations/" + new URL(oldUrl).pathname.split("/").pop();
                const entry = await page.evaluate(() => ({
                    index: history.state.idx as number,
                    state: JSON.stringify(history.state),
                }));
                for (const text of privateText) assert(!entry.state.includes(text));

                await page.locator('[data-topbar-action="home"]').click();
                await searchBox(page).waitFor();
                await userMenuTrigger(page).click();
                await page.locator('[data-user-menu-item="logout"]').click();
                await page.locator('a[href^="/login"]:visible').first().click();
                await page.locator("#auth-username").fill(next.username);
                await page.locator("#auth-password").fill(next.password);
                await page.locator('form button[type="submit"]').click();
                await page.waitForURL(origin + "/");
                await userMenuTrigger(page).waitFor();
                const current = await page.request.get(origin + "/api/auth/session");
                assertEquals((await current.json()).data.user.id, next.userId);

                // Hold B's real read, scan every DOM insertion from before popstate through the first paint.
                const observer = await page.evaluateHandle((secrets) => {
                    const contains = (node: Node) => secrets.some((text) => node.textContent?.includes(text));
                    const result = { leaked: contains(document.body) };
                    const spy = new MutationObserver((records) => {
                        for (const record of records) {
                            if (record.type === "characterData" ? contains(record.target) :
                                Array.from(record.addedNodes).some(contains)) result.leaked = true;
                        }
                    });
                    spy.observe(document.body, { childList: true, subtree: true, characterData: true });
                    return { result, spy };
                }, privateText);
                const resume = Promise.withResolvers<void>();
                const match = (url: URL) => url.pathname === path;
                await page.route(match, async (route) => {
                    await resume.promise;
                    await route.continue();
                });
                const offset = await page.evaluate((index) => index - history.state.idx, entry.index);
                assert(offset < 0, "the answer is a previous browser history entry");
                const requested = page.waitForRequest((req) => match(new URL(req.url())));
                await page.evaluate((delta) => history.go(delta), offset);
                const request = await requested;
                try {
                    await page.waitForURL(oldUrl);
                    await page.locator(".ask-page-shell:visible").first().waitFor();
                    await page.evaluate(() => new Promise<void>((done) =>
                        requestAnimationFrame(() => requestAnimationFrame(() => done()))));
                    assertEquals(await observer.evaluate(({ result }) => result.leaked), false);
                } finally {
                    resume.resolve();
                }
                assertEquals((await request.response())?.status(), 404);
                assertEquals(await observer.evaluate(({ result, spy }) => {
                    spy.disconnect();
                    return result.leaked;
                }), false);
                await observer.dispose();
            });
        },
    );

    await runE2eStep(
        "without View Transitions the expansion is instant",
        async () => {
            await withHomePage(
                withModel,
                { script: NO_VIEW_TRANSITIONS },
                async (page) => {
                    assertEquals(
                        await page.evaluate(() =>
                            typeof document.startViewTransition
                        ),
                        "undefined",
                    );
                    await askWithAltEnter(page);
                    await expandCard(page);
                    await page.locator(
                        '[data-shared-target="ask-conversation"]',
                    ).waitFor({ state: "visible" });
                    await page.waitForFunction(() =>
                        document.activeElement?.classList.contains(
                            "ask-composer__textarea",
                        )
                    );
                    assertEquals((await transitionsOf(page)).length, 0);
                    await page.goBack();
                    await waitSearchFocus(page, false);
                },
            );
        },
    );

    for (const reduced of [false, true]) {
        await runE2eStep(
            reduced
                ? "reduced motion: same-duration opacity cross-fade only"
                : "full motion: the shared object morphs its geometry",
            async () => {
                await withHomePage(
                    withModel,
                    {
                        script: TRANSITION_RECORDER,
                        reducedMotion: reduced ? "reduce" : "no-preference",
                    },
                    async (page) => {
                        await askWithAltEnter(page);
                        await expandCard(page);
                        await page.waitForFunction(() =>
                            (window as unknown as {
                                __transitions?: TransitionRecord[];
                            }).__transitions?.[0]?.animations != null
                        );
                        const [record] = await transitionsOf(page);
                        const name = record.before[0];
                        const own = record.animations!.filter((a) =>
                            a.pseudo?.includes(name)
                        );
                        assert(own.length > 0, "the shared object animates");
                        const geometry = own.filter((a) =>
                            a.pseudo?.startsWith("::view-transition-group") ||
                            a.pseudo?.startsWith("::view-transition-image-pair")
                        );
                        const fades = own.filter((a) =>
                            a.pseudo?.startsWith("::view-transition-old") ||
                            a.pseudo?.startsWith("::view-transition-new")
                        );
                        assert(fades.length === 2, "old and new cross-fade");
                        for (const fade of fades) {
                            assertEquals(fade.properties, ["opacity"]);
                            assertEquals(fade.duration, reduced ? 110 : 220);
                        }
                        if (reduced) {
                            assertEquals(
                                geometry.length,
                                0,
                                "no group or image-pair animation",
                            );
                        } else {
                            const properties = geometry.flatMap((a) =>
                                a.properties
                            );
                            assert(
                                properties.some((p) =>
                                    ["transform", "width", "height"].includes(p)
                                ),
                                `geometry morph expected, got ${properties}`,
                            );
                        }
                    },
                );
            },
        );
    }

    await runE2eStep(
        "screenshots: card streaming, done and expanded at 390/768/1440",
        async () => {
            const viewports = [
                { width: 390, height: 844 },
                { width: 768, height: 1024 },
                { width: 1440, height: 900 },
            ];
            for (const colorScheme of layoutThemes()) {
                for (const viewport of viewports) {
                    const tag = `${viewport.width}-${colorScheme}`;
                    await withHomePage(
                        withModel,
                        { viewport, colorScheme },
                        async (page) => {
                            const release = fake.hold();
                            try {
                                await askWithAltEnter(page);
                                await card(page).getByText(FIRST_TOKENS)
                                    .waitFor();
                                await card(page).locator(".inline-ai-source")
                                    .nth(1).waitFor();
                                await assertNoOverflow(page);
                                await page.screenshot({
                                    path:
                                        `${evidence}/card-streaming-${tag}.png`,
                                });
                                release();
                                await waitCardDone(page);
                                await assertNoOverflow(page);
                                if (viewport.width < 768) {
                                    // On phones the box stays raised while the
                                    // answer shows, even without focus, so the
                                    // card clears the soft keyboard.
                                    await page.evaluate(() =>
                                        (document.activeElement as
                                            | HTMLElement
                                            | null)?.blur()
                                    );
                                    const raisedTop = 52 +
                                        Math.min(
                                            132,
                                            Math.max(
                                                56,
                                                viewport.height * 0.15,
                                            ),
                                        );
                                    await page.waitForFunction((top) => {
                                        const box = document.querySelector(
                                            ".search-form-wrap",
                                        )?.getBoundingClientRect();
                                        return box !== undefined &&
                                            Math.abs(box.top - top) < 1;
                                    }, raisedTop);
                                    await assertNarrowMasthead(page);
                                    await page.setViewportSize({
                                        width: 640,
                                        height: 400,
                                    });
                                    await assertNarrowMasthead(page);
                                    await page.setViewportSize(viewport);
                                    await assertNarrowMasthead(page);
                                }
                                await page.screenshot({
                                    path: `${evidence}/card-done-${tag}.png`,
                                });
                                await expandCard(page);
                                await page.locator(
                                    ".ask-workspace-layout .ask-assistant-body",
                                ).first().waitFor();
                                await page.waitForFunction(() =>
                                    document.getAnimations().length === 0
                                );
                                await assertNoOverflow(page);
                                await page.screenshot({
                                    path: `${evidence}/expanded-${tag}.png`,
                                });
                            } finally {
                                release();
                            }
                        },
                    );
                }
            }
        },
    );
});
