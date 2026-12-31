import { VISUAL_STYLE_IDS } from "../../src/shared/contracts.ts";
import { settlePresentation } from "./helpers/browser.ts";
import { runE2eStep } from "./helpers/step.ts";
import { checkSearchFocus, checkSearchTrayFocus } from "./helpers/rendered-contrast.ts";
import sharp from "sharp";
import { test } from "vitest";
import { assert, assertEquals } from "@std/assert";
import type { Locator, Page } from "playwright";
import { mockWebSearch, SUGGESTIONS_ROUTE } from "./helpers/fake-ai.ts";
import { documentSeed } from "./helpers/documents.ts";
import {
    libraryPanel,
    libraryView,
    libraryWindow,
    workspaceDock,
} from "./helpers/library.ts";
import {
    apiRequest,
    createWebApp,
    openE2eHarness,
    seedSessionUser,
    visitWithSession,
} from "./helpers/production-app.ts";

const PERSONAL = /\/api\/search\/personal\?/;

const isFocused = (locator: Locator) =>
    locator.evaluate((el) => document.activeElement === el);

const expectExpanded = async (search: Locator, expected: "true" | "false") =>
    assertEquals(await search.getAttribute("aria-expanded"), expected);

async function openHome(page: Page, origin: string) {
    await page.goto(origin);
    await page.locator("#search-query").waitFor({ state: "visible" });
}

async function openAndQuery(
    page: Page,
    origin: string,
    query: string,
    optionPattern?: RegExp,
) {
    const search = page.locator("#search-query");
    if (page.url() !== origin + "/" ||
        await page.locator("[data-library], [data-inline-ai-card]").count()) {
        await openHome(page, origin);
    } else {
        await search.clear();
        await page.getByRole("listbox").waitFor({ state: "hidden" });
    }
    await search.fill(query);
    const option = optionPattern
        ? page.getByRole("option", { name: optionPattern })
        : page.getByRole("option").first();
    await option.waitFor();
    return search;
}

const commandOption = (page: Page, prefix: string) =>
    page.getByRole("option", {
        name: new RegExp("(?:^|\\s)" + RegExp.escape(prefix) + "$"),
    });

async function runCommand(page: Page, search: Locator, command: string) {
    await search.fill(command);
    await commandOption(page, command).waitFor();
    await search.press("ArrowDown");
    await search.press("Enter");
}

async function assertBingSearch(page: Page, expectedQuery: string) {
    await page.waitForURL(/bing\.com\/search/);
    assertEquals(new URL(page.url()).searchParams.get("q"), expectedQuery);
}

async function assertNotesMinimizedFocus(page: Page) {
    await libraryWindow(page, "notes").waitFor({ state: "hidden" });
    await workspaceDock(page).locator(
        '[data-dock-id="notes"][data-window-status="minimized"]',
    ).waitFor();
    assertEquals(new URL(page.url()).pathname, "/");
    assertEquals(new URL(page.url()).search, "");
    await page.waitForFunction(() =>
        document.activeElement === document.querySelector(".wordmark-small")
    );
}

async function captureNote(page: Page, search: Locator, title: string) {
    await search.fill(title);
    await page.getByRole("option").first().waitFor();
    await search.press("Shift+Enter");
    await page.locator('[data-toast-kind="undo"]').filter({ hasText: title })
        .waitFor();
}

const groupIds = (page: Page) =>
    page.locator("[data-omnibox-group]").evaluateAll((groups) =>
        groups.map((group) => group.getAttribute("data-omnibox-group"))
    );

async function documentTotals(page: Page, origin: string) {
    const [list, trash] = await Promise.all([
        page.request.get(`${origin}/api/documents?limit=50`),
        page.request.get(`${origin}/api/documents/trash`),
    ]);
    return {
        active: (await list.json()).data.items as {
            id: string;
            displayTitle: string;
            isHomeFixed: boolean;
            isFavorite: boolean;
        }[],
        trashed: (await trash.json()).data.items as { id: string }[],
    };
}

test.each([1, 2])("monochrome search keeps focus distinct from a keyboard action at DPR %i", async (deviceScaleFactor) => {
    await using harness = await openE2eHarness();
    const user = await seedSessionUser(harness.app, { username: "print_search" });
    await harness.withPage({
        storageState: await harness.sessionOf(user),
        viewport: { width: 1280, height: 800 },
        deviceScaleFactor,
        reducedMotion: "reduce",
    }, async (page, context) => {
        const { origin } = harness;
        await mockWebSearch(context);
        const title = "Paper folio 29";
        await documentSeed(context, origin).note({ title, body: "Reading proof" });
        const input = page.locator("#search-query");
        for (const theme of ["light", "dark"]) {
            const response = await context.request.patch(origin + "/api/preferences", {
                headers: { Origin: origin },
                data: { visualStyle: "vivid", accent: "mono", theme, botanicalScene: null },
            });
            assert(response.ok());
            await openHome(page, origin);
            await page.locator('html[data-visual-style="vivid"][data-accent="mono"][data-theme="' + theme + '"]').waitFor();
            await input.focus();
            await page.keyboard.press("Shift+Tab");
            await page.keyboard.press("Tab");
            const baseline = await checkSearchFocus(input);
            await input.fill(title);
            const item = page.getByRole("option").filter({ hasText: title });
            await item.waitFor();
            const action = page.getByRole("listbox").locator(".keyboard-action:visible");
            assertEquals(await action.count(), 0);
            await input.press("ArrowDown");
            await item.locator(".keyboard-action").waitFor();
            assertEquals(await action.count(), 1);
            await checkSearchFocus(input, baseline);
            await input.press("Escape");
            await page.getByRole("listbox").waitFor({ state: "hidden" });
            assert(await isFocused(input));
            assertEquals(await input.getAttribute("aria-activedescendant"), null);
            assertEquals(await input.inputValue(), title);
            await checkSearchFocus(input);
            await input.clear();
            await input.fill(title);
            await item.waitFor();
            assertEquals(await action.count(), 0);
            await input.press("ArrowDown");
            await input.press("Enter");
            await libraryPanel(page).waitFor();
            await page.locator(".ProseMirror").filter({ hasText: "Reading proof" }).waitFor();
        }
    });
});

test("a programmatic suggestion starts a new capture without replacing an unsynced note", async () => {
    await using harness = await openE2eHarness({ domOnly: true });
    const user = await seedSessionUser(harness.app, { username: "capture_suggestion", plainAppearance: true });
    await harness.withPage({
        storageState: await harness.sessionOf(user),
        reducedMotion: "reduce",
    }, async (page, context) => {
        const old = "Offline reminder 47";
        const suggestion = "Revised reminder 83";
        await mockWebSearch(context, { suggestions: [{ text: suggestion, source: "engine" }] });
        const writes: { body: string; requestId: string }[] = [];
        await page.route("**/api/documents", (route) => {
            if (route.request().method() !== "POST") return route.continue();
            writes.push(route.request().postDataJSON());
            return writes.length === 1 ? route.abort("internetdisconnected") : route.continue();
        });
        const input = await openAndQuery(page, harness.origin, old, new RegExp(suggestion));
        const dialog = page.locator("[data-document-capture]");
        // Retrying the same text must reopen the original operation, not send another POST.
        for (let attempt = 0; attempt < 2; attempt++) {
            await input.press("Shift+Enter");
            await dialog.locator('[data-capture-action="reconcile"]').waitFor();
            assert((await dialog.innerText()).includes(old));
            await page.keyboard.press("Escape");
            await dialog.waitFor({ state: "hidden" });
        }
        assertEquals(writes.map((item) => item.body), [old]);
        await input.blur();
        await input.click();
        await page.getByRole("option").filter({ hasText: suggestion }).waitFor();
        await input.press("ArrowUp");
        await page.getByRole("option", { selected: true }).filter({ hasText: suggestion }).waitFor();
        const popup = page.waitForEvent("popup");
        await input.press("Control+Enter");
        const opened = await popup;
        await assertBingSearch(opened, suggestion);
        await opened.close();
        assertEquals(await input.inputValue(), suggestion);
        await input.press("Shift+Enter");
        await page.locator('[data-toast-kind="undo"]').filter({ hasText: suggestion }).waitFor();
        assertEquals(writes.map((item) => item.body), [old, suggestion]);
        assert(writes[0].requestId && writes[1].requestId && writes[0].requestId !== writes[1].requestId);
        const { active } = await documentTotals(page, harness.origin);
        assertEquals(active.map((doc) => doc.displayTitle), [suggestion]);
        // e2e-copy-ok: this is the visible recovery action after the dialog was dismissed.
        await page.getByRole("button", { name: /核对未同步记录/ }).click();
        await dialog.locator('[data-capture-action="reconcile"]').waitFor();
        assert((await dialog.innerText()).includes(old));
    });
});

test("vivid copy actions stay accessible and a selected snippet overrides quick capture", async () => {
    await using harness = await openE2eHarness();
    const user = await seedSessionUser(harness.app, { username: "copy_actions" });
    await harness.withPage({
        storageState: await harness.sessionOf(user),
        reducedMotion: "reduce",
    }, async (page, context) => {
        await mockWebSearch(context);
        const { origin } = harness;
        const response = await context.request.patch(origin + "/api/preferences", {
            headers: { Origin: origin },
            data: { visualStyle: "vivid" },
        });
        assert(response.ok());
        await openHome(page, origin);
        const title = "Release command";
        await apiRequest(page, "/api/documents", "POST", {
            title, kind: "snippet", body: "```sh\ngit status\n```",
        });
        const input = page.locator("#search-query");
        const capture = page.locator('[aria-keyshortcuts="Shift+Enter"] kbd');
        const append = page.locator('[aria-keyshortcuts="Alt+Shift+Enter"] kbd');
        // e2e-copy-ok: the action must be announced even when its visible badge is replaced.
        const copyOption = page.getByRole("option", { name: /复制/ });
        for (const query of ["123+456", title]) {
            await input.fill(query);
            const kind = query === title ? "snippet" : "calculator";
            const option = page.locator(`[data-omnibox-kind="${kind}"]`);
            await option.waitFor();
            await capture.waitFor();
            await input.press("ArrowDown");
            await option.locator(".keyboard-action").waitFor();
            assert(await copyOption.and(option).isVisible());
            assertEquals(await capture.isVisible(), kind !== "snippet");
            assert(await append.isVisible());
            await input.press("Escape");
            await input.press("Shift+Tab");
            await page.keyboard.press("Control+k");
            const palette = page.locator(".command-palette-input");
            await palette.fill(query);
            const selected = page.locator(".command-palette-option:has(.keyboard-action)");
            await selected.locator(".keyboard-action").waitFor();
            await copyOption.and(selected).waitFor();
            await palette.press("Escape");
            await palette.waitFor({ state: "hidden" });
        }
    });
});

test("unified input keyboard, groups, capture, commands and availability #237", async () => {
    await using harness = await openE2eHarness({ domOnly: true });
    const { origin } = harness;
    const withModel = await seedSessionUser(harness.app, {
        username: "omnibox_ai",
        plainAppearance: true,
        withAiFixture: true,
    });

    await harness.withPage(
        { viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" },
        async (guest, guestContext) => {
            const guestRequests: string[] = [];
            await mockWebSearch(guestContext);
            guest.on("request", (req) => guestRequests.push(req.url()));

            await runE2eStep("guests see only 网页 and 命令", async () => {
                const search = await openAndQuery(
                    guest,
                    origin,
                    "灵感",
                    /灵感网页/,
                );
                assertEquals(await groupIds(guest), ["web"]);
                assertEquals(
                    await guest.locator('[data-omnibox-group="ai"]').count(),
                    0,
                );
                await search.fill("/");
                await commandOption(guest, "/g").waitFor();
                assertEquals(await groupIds(guest), ["commands"]);
                for (const hidden of ["/ai", "/trash", "/notes", "/apps"]) {
                    assertEquals(
                        await commandOption(guest, hidden).count(),
                        0,
                        `${hidden} is hidden from guests`,
                    );
                }
                assertEquals(await commandOption(guest, "/dark").count(), 1);
                assertEquals(await commandOption(guest, "/hc-light").count(), 1);
                assertEquals(await commandOption(guest, "/hc-dark").count(), 1);
                assertEquals(await commandOption(guest, "/hc").count(), 0);
                assertEquals(
                    guestRequests.filter((url) => PERSONAL.test(url)).length,
                    0,
                );
            });

            await runE2eStep(
                "suggestions follow the interface language, default zh-CN",
                async () => {
                    // An earlier query can leave an identical suggestion visible.
                    // Subscribe before typing and inspect only this query's response.
                    for (const [query, language] of [["lang one", "zh-CN"], ["lang two", "en-US"]]) {
                        if (language === "en-US") {
                            await guest.evaluate(() => {
                                document.documentElement.lang = "en-US";
                            });
                        }
                        const [response] = await Promise.all([
                            guest.waitForResponse((res) =>
                                SUGGESTIONS_ROUTE.test(res.url()) &&
                                new URL(res.url()).searchParams.get("q") === query
                            ),
                            openAndQuery(guest, origin, query, /灵感网页/),
                        ]);
                        assert(response.ok());
                        assertEquals(new URL(response.url()).searchParams.get("language"), language);
                    }
                },
            );

            async function delaySuggestions(
                query: string,
                whilePending: (search: Locator) => Promise<void>,
            ) {
                await openHome(guest, origin);
                const search = guest.locator("#search-query");
                const release = Promise.withResolvers<void>();
                await guest.route(SUGGESTIONS_ROUTE, async (route) => {
                    await release.promise;
                    await route.fulfill({
                        json: {
                            status: true,
                            data: [{ text: "迟到候选", source: "engine" }],
                        },
                    });
                }, { times: 1 });
                const pending = guest.waitForRequest(SUGGESTIONS_ROUTE);
                await search.fill(query);
                const request = await pending;
                try {
                    await whilePending(search);
                } finally {
                    release.resolve();
                }
                // Changing the query may abort the request; Escape leaves it in flight.
                const response = await request.response();
                await response?.finished();
                await guest.evaluate(() => {
                    const frame = Promise.withResolvers<void>();
                    requestAnimationFrame(() =>
                        requestAnimationFrame(() => frame.resolve())
                    );
                    return frame.promise;
                });
                assert(await isFocused(search));
                return { search, response };
            }

            await runE2eStep(
                "late suggestions cannot replace a newer query",
                async () => {
                    const { search } = await delaySuggestions("旧查询", async (input) => {
                        await input.fill("新查询");
                        // e2e-copy-ok: dynamic fixture entity text
                        await guest.getByRole("option", { name: /灵感网页/ }).waitFor();
                        await input.press("ArrowDown");
                    });
                    assertEquals(await search.inputValue(), "新查询");
                    await expectExpanded(search, "true");
                    const options = guest.getByRole("option");
                    assertEquals(await options.count(), 1);
                    assert((await options.innerText()).includes("灵感网页"));
                },
            );

            await runE2eStep(
                "Escape keeps the current query closed when its suggestions arrive",
                async () => {
                    const query = "123+456";
                    const { search, response } = await delaySuggestions(query, async (input) => {
                        // The local result opens the list before the network responds.
                        await guest.locator('[data-omnibox-group="calculator"]').waitFor();
                        await expectExpanded(input, "true");
                        await input.press("ArrowDown");
                        await input.press("Escape");
                        await expectExpanded(input, "false");
                    });
                    assert(response?.ok());
                    assertEquals(await search.inputValue(), query);
                    await expectExpanded(search, "false");
                    assertEquals(await search.getAttribute("aria-activedescendant"), null);
                    await guest.getByRole("listbox").waitFor({ state: "hidden" });
                },
            );

            await runE2eStep(
                "guest Shift+Enter neither captures nor submits",
                async () => {
                    const search = await openAndQuery(
                        guest,
                        origin,
                        "访客记录",
                        /灵感网页/,
                    );
                    const posts: string[] = [];
                    guest.on("request", (req) => {
                        if (req.method() === "POST") posts.push(req.url());
                    });
                    await search.press("Shift+Enter");
                    await search.press("Alt+Enter");
                    assertEquals(await search.inputValue(), "访客记录");
                    assertEquals(new URL(guest.url()).pathname, "/");
                    assertEquals(posts, []);
                    assertEquals(
                        await guest.locator('[data-toast-kind="undo"]').count(),
                        0,
                    );
                },
            );
        },
    );

    await harness.withPage(
        {
            viewport: { width: 1440, height: 900 },
            storageState: await harness.sessionOf(withModel),
            reducedMotion: "reduce",
        },
        async (page, context) => {
            await mockWebSearch(context);
            const inspiration = await documentSeed(context, origin).note({
                title: "灵感来源",
                body: "今天的灵感来源是散步",
            });
            await createWebApp(page, origin, {
                name: "灵感站",
                url: "https://ideas.example.test",
            });
            const search = page.locator("#search-query");

            await runE2eStep(
                "signed-in groups: AI, 我的, 应用, 网页 with a polite count",
                async () => {
                    await openAndQuery(page, origin, "灵感", /灵感网页/);
                    assertEquals(await groupIds(page), [
                        "apps",
                        "mine",
                        "ai",
                        "web",
                    ]);
                    assertEquals(await search.getAttribute("role"), "combobox");
                    assertEquals(
                        await search.getAttribute("aria-activedescendant"),
                        null,
                    );
                    const tabIndexes = await page.getByRole("option")
                        .evaluateAll((nodes) => nodes.map((n) => n.tabIndex));
                    assertEquals(new Set(tabIndexes), new Set([-1]));
                    const status = page.locator(
                        '.search-form-wrap > [role="status"]',
                    );
                    await page.waitForFunction(() =>
                        document.querySelector(
                            '.search-form-wrap > [role="status"]',
                        )?.textContent === "4 条建议"
                    );
                    assertEquals(
                        await status.getAttribute("aria-live"),
                        "polite",
                    );
                },
            );

            await runE2eStep(
                "Enter without a selection is always a default-engine search",
                async () => {
                    // Exercise a command and a query matching personal results;
                    // plain text variants are covered by defaultSubmitAction.
                    for (const text of ["/settings", "灵感"]) {
                        await openAndQuery(page, origin, text);
                        await search.press("Enter");
                        await assertBingSearch(page, text);
                    }
                },
            );

            await runE2eStep(
                "Enter with a selection executes that item",
                async () => {
                    await openAndQuery(page, origin, "灵感", /灵感网页/);
                    await search.press("ArrowDown");
                    await search.press("ArrowDown");
                    const selected = page.getByRole("option", { selected: true });
                    assertEquals(await selected.getAttribute("data-omnibox-kind"), "document");
                    const context = await selected.innerText();
                    assert(context.includes(inspiration.displayTitle));
                    assert(context.includes(inspiration.body));
                    await search.press("Enter");
                    await libraryPanel(page).waitFor();
                    assertEquals(new URL(page.url()).pathname, "/");
                    await page.locator(".ProseMirror").filter({ hasText: inspiration.body }).waitFor();
                },
            );

            await runE2eStep(
                "Only a keyboard highlight draws the focus ring",
                async () => {
                    await openAndQuery(page, origin, "灵感", /灵感网页/);
                    const highlight = (index: number) =>
                        page.getByRole("option").nth(index).evaluate((n) => ({
                            selected: n.getAttribute("aria-selected"),
                            outline: getComputedStyle(n).outlineStyle,
                        }));
                    await search.press("ArrowDown");
                    assertEquals(await highlight(0), {
                        selected: "true",
                        outline: "solid",
                    });
                    await page.getByRole("option").nth(1).hover();
                    assertEquals(await highlight(1), {
                        selected: "true",
                        outline: "none",
                    });
                    await search.press("ArrowDown");
                    assertEquals(await highlight(2), {
                        selected: "true",
                        outline: "solid",
                    });
                    await page.mouse.move(0, 0);
                },
            );

            await runE2eStep(
                "Alt+Enter and the 问 AI row open the inline answer with the input",
                async () => {
                    // Streaming itself is covered by inline-ai-answer; here only the hand-over.
                    await page.route(
                        "**/api/ai/chat/stream",
                        (route) =>
                            route.fulfill({
                                status: 500,
                                contentType: "application/json",
                                body: JSON.stringify({ message: "stub" }),
                            }),
                    );
                    try {
                        for (
                            const [text, select] of [
                                ["问题", false],
                                ["另一个问题", true],
                            ] as const
                        ) {
                            await openAndQuery(
                                page,
                                origin,
                                text,
                                new RegExp(text),
                            );
                            const request = page.waitForRequest(
                                /\/api\/ai\/chat\/stream/,
                            );
                            if (select) {
                                await search.press("ArrowDown");
                                await search.press("Enter");
                            } else await search.press("Alt+Enter");
                            assertEquals(
                                (await request).postDataJSON().message,
                                text,
                            );
                            await page.locator("[data-inline-ai-card]")
                                .waitFor();
                            assertEquals(new URL(page.url()).pathname, "/");
                        }
                    } finally {
                        await page.unroute("**/api/ai/chat/stream");
                    }
                },
            );

            await runE2eStep("Mod+Enter submits in a new tab", async () => {
                await openAndQuery(page, origin, "新标签页");
                const popup = page.waitForEvent("popup");
                await search.press("Control+Enter");
                const opened = await popup;
                await assertBingSearch(opened, "新标签页");
                assertEquals(new URL(page.url()).pathname, "/");
                await opened.close();
            });

            await runE2eStep("Tab keeps native focus movement", async () => {
                await openAndQuery(page, origin, "灵感", /灵感网页/);
                await search.press("Tab");
                assert(
                    await isFocused(page.locator(".search-submit")),
                );
            });

            await runE2eStep(
                "Shift+Enter captures an unpinned note with 撤销 and 固定到首页",
                async () => {
                    await search.clear();
                    const before = await documentTotals(page, origin);
                    await captureNote(page, search, "快速记录一");
                    assertEquals(await search.inputValue(), "");
                    const after = await documentTotals(page, origin);
                    const note = after.active.find((item) =>
                        item.displayTitle === "快速记录一"
                    );
                    assert(note, "note exists");
                    assertEquals(after.active.length, before.active.length + 1);
                    assertEquals(note.isHomeFixed, false);
                    assertEquals(note.isFavorite, false);
                    await page.locator(
                        '[data-toast-kind="undo"] [data-toast-action="undo"]',
                    ).click();
                    await page.locator('[data-toast-kind="undo"]').filter({
                        // e2e-copy-ok: dynamic fixture entity text
                        hasText: "快速记录一",
                    }).waitFor({
                        state: "detached",
                    });
                    const undone = await documentTotals(page, origin);
                    assert(
                        !undone.active.some((item) => item.id === note.id),
                        "undone note left the library",
                    );
                    assert(undone.trashed.some((item) => item.id === note.id));

                    await captureNote(page, search, "快速记录二");
                    // e2e-copy-ok: legacy UI control pending dedicated hook
                    await page.getByRole("button", { name: "固定" })
                        .click();
                    // e2e-copy-ok: dynamic fixture entity text
                    await page.getByText("已固定文档“快速记录二”")
                        .waitFor();
                    const pinned = (await documentTotals(page, origin)).active
                        .find((item) => item.displayTitle === "快速记录二");
                    assertEquals(pinned?.isHomeFixed, true);
                    assertEquals(pinned?.isFavorite, false);
                },
            );

            await runE2eStep("/ lists commands and executes them", async () => {
                await openAndQuery(page, origin, "/");
                assertEquals(await groupIds(page), ["commands"]);
                for (
                    const prefix of ["/g", "/b", "/ba", "/d", "/ai", "/dark"]
                ) {
                    assertEquals(
                        await commandOption(page, prefix).count(),
                        1,
                        `${prefix} listed`,
                    );
                }

                for (
                    const [cmd, theme] of [
                        ["/dark", "dark"],
                        ["/light", "light"],
                    ] as const
                ) {
                    await runCommand(page, search, cmd);
                    await page.waitForFunction(
                        (expected) =>
                            document.documentElement.dataset.theme === expected,
                        theme,
                    );
                    assertEquals(await search.inputValue(), "");
                }

                await runCommand(page, search, "/notes");
                await libraryPanel(page).waitFor();

                for (
                    const [cmd, path] of [
                        ["/wallpaper", "/settings/appearance"],
                        ["/settings", "/settings"],
                        ["/trash", "/trash"],
                    ] as const
                ) {
                    await openHome(page, origin);
                    await runCommand(page, search, cmd);
                    await page.waitForURL((url) => url.pathname === path);
                }
            });

            await runE2eStep(
                "engine prefixes keep their explicit meaning",
                async () => {
                    await openHome(page, origin);
                    await search.fill("/b ");
                    await search.fill("/b engine prefix");
                    // e2e-copy-ok: dynamic fixture entity text
                    await page.getByRole("option", { name: /灵感网页/ })
                        .waitFor();
                    await search.press("Enter");
                    await assertBingSearch(page, "engine prefix");
                    await openHome(page, origin);
                    await runCommand(page, search, "/g");
                    assertEquals(await search.inputValue(), "/g ");
                },
            );

            await runE2eStep("IME composition suppresses every key", async () => {
                await openAndQuery(page, origin, "/");
                const before = await documentTotals(page, origin);
                const results = await search.evaluate((el) => {
                    el.dispatchEvent(
                        new CompositionEvent("compositionstart", {
                            bubbles: true,
                        }),
                    );
                    const keys: [string, KeyboardEventInit][] = [
                        ["Enter", {}],
                        ["Enter", { altKey: true }],
                        ["Enter", { shiftKey: true }],
                        ["Enter", { altKey: true, shiftKey: true }],
                        ["Enter", { ctrlKey: true }],
                        ["ArrowDown", {}],
                        ["ArrowUp", {}],
                        ["Escape", {}],
                    ];
                    return keys.map(([key, init]) =>
                        el.dispatchEvent(
                            new KeyboardEvent("keydown", {
                                key,
                                bubbles: true,
                                cancelable: true,
                                isComposing: true,
                                ...init,
                            }),
                        )
                    );
                });
                // Only Enter is consumed (no implicit submit); candidate-navigation keys stay with the IME.
                assertEquals(results, [
                    false,
                    false,
                    false,
                    false,
                    false,
                    true,
                    true,
                    true,
                ]);
                await expectExpanded(search, "true");
                assertEquals(
                    await search.getAttribute("aria-activedescendant"),
                    null,
                );
                assertEquals(await search.inputValue(), "/");
                assertEquals(new URL(page.url()).pathname, "/");
                const safariEnter = await search.evaluate((el) => {
                    el.dispatchEvent(
                        new CompositionEvent("compositionend", {
                            bubbles: true,
                            data: "/",
                        }),
                    );
                    return el.dispatchEvent(
                        new KeyboardEvent("keydown", {
                            key: "Enter",
                            shiftKey: true,
                            keyCode: 229,
                            bubbles: true,
                            cancelable: true,
                        }),
                    );
                });
                assertEquals(safariEnter, false);
                assert(await isFocused(search));
                await expectExpanded(search, "true");
                assertEquals(
                    await search.getAttribute("aria-activedescendant"),
                    null,
                );
                assertEquals(await search.inputValue(), "/");
                assertEquals(
                    (await documentTotals(page, origin)).active.length,
                    before.active.length,
                );
                // After composition a normal key works again.
                await search.press("ArrowDown");
                assert(
                    (await search.getAttribute("aria-activedescendant")) !==
                        null,
                );
            });

            await runE2eStep(
                "Escape dismisses suggestions; notes leave home interactive and return focus",
                async () => {
                    await openAndQuery(page, origin, "灵感", /灵感网页/);
                    await search.press("ArrowDown");
                    assert(await search.getAttribute("aria-activedescendant"));
                    await search.press("Escape");
                    await expectExpanded(search, "false");
                    assert(await isFocused(search));
                    assertEquals(await search.inputValue(), "灵感");
                    assertEquals(
                        await search.getAttribute("aria-activedescendant"),
                        null,
                    );
                    assertEquals(await libraryPanel(page).count(), 0);
                    const engine = page.locator(".search-engine");
                    await search.press("Shift+Tab");
                    assert(await isFocused(engine));
                    await engine.press("Enter");
                    await page.getByRole("menu").waitFor();
                    await page.keyboard.press("Escape");
                    await page.getByRole("menu").waitFor({ state: "hidden" });
                    assert(await isFocused(engine));
                    await engine.press("Tab");
                    assert(await isFocused(search));
                    await runCommand(page, search, "/notes");
                    await libraryWindow(page, "notes").locator(
                        ".window-frame__title",
                        // e2e-copy-ok: legacy UI control pending dedicated hook
                        { hasText: /^文档$/ },
                    ).waitFor();
                    await libraryView(page, "notes").waitFor();
                    assertEquals(
                        await search.evaluate((el) =>
                            Boolean(el.closest("[inert]"))
                        ),
                        false,
                    );
                    await expectExpanded(search, "false");
                    await page.keyboard.press("Escape");
                    await assertNotesMinimizedFocus(page);
                },
            );

            await runE2eStep(
                "401 from personal search removes personal groups",
                async () => {
                    await openHome(page, origin);
                    await context.route(PERSONAL, (route) =>
                        route.fulfill({
                            status: 401,
                            contentType: "application/json",
                            body: JSON.stringify({
                                status: false,
                                message: "未登录",
                            }),
                        }));
                    const denied = page.waitForResponse((res) =>
                        PERSONAL.test(res.url()) && res.status() === 401
                    );
                    await search.fill("灵感");
                    await denied;
                    await page.locator(".dock-container").waitFor({
                        state: "detached",
                    });
                    // e2e-copy-ok: dynamic fixture entity text
                    await page.getByRole("option", { name: /灵感网页/ })
                        .waitFor();
                    await page.locator('[data-omnibox-group="web"]').waitFor({
                        state: "visible",
                    });
                    await page.waitForFunction(() =>
                        !document.querySelector('[data-omnibox-group="ai"]')
                    );
                    assertEquals(await search.inputValue(), "灵感");
                    assertEquals(await isFocused(search), true);
                    assertEquals(await groupIds(page), ["web"]);
                    await search.fill("继续搜索");
                    // e2e-copy-ok: dynamic fixture entity text
                    await page.getByRole("option", { name: /灵感网页/ })
                        .waitFor();
                    assertEquals(await search.inputValue(), "继续搜索");
                    assertEquals(await groupIds(page), ["web"]);
                    await context.unroute(PERSONAL);
                },
            );
        },
    );

    await runE2eStep(
        "no usable model hides the AI row and Alt+Enter is inert",
        async () => {
            await harness.withPage(
                { viewport: { width: 1440, height: 900 } },
                async (plain, plainContext) => {
                    await mockWebSearch(plainContext);
                    const user = await seedSessionUser(harness.app, {
                        username: "omnibox_plain",
                        plainAppearance: true,
                        displayName: "Plain",
                    });
                    await visitWithSession(plain, harness.app, user);
                    const input = plain.locator("#search-query");
                    await input.waitFor();
                    await input.fill("灵感");
                    // e2e-copy-ok: dynamic fixture entity text
                    await plain.getByRole("option", { name: /灵感网页/ })
                        .waitFor();
                    assertEquals(await groupIds(plain), ["web"]);
                    assertEquals(
                        await plain.locator('[data-omnibox-group="ai"]')
                            .count(),
                        0,
                    );
                    await input.press("Alt+Enter");
                    assertEquals(new URL(plain.url()).pathname, "/");
                    assertEquals(await input.inputValue(), "灵感");
                    await input.fill("/");
                    await plain.getByRole("option").first().waitFor();
                    assertEquals(await commandOption(plain, "/ai").count(), 0);
                    // Enter is still a plain web search.
                    await input.fill("灵感");
                    // e2e-copy-ok: dynamic fixture entity text
                    await plain.getByRole("option", { name: /灵感网页/ })
                        .waitFor();
                    await input.press("Enter");
                    await plain.waitForURL(/bing\.com\/search/);
                },
            );
        },
    );
});

test("focusing an empty search never opens suggestions", async () => {
    await using harness = await openE2eHarness({ domOnly: true });
    const user = await seedSessionUser(harness.app, {
        username: "omnibox_focus",
        plainAppearance: true,
        withAiFixture: true,
    });

    await harness.withPage({}, async (page, context) => {
        await mockWebSearch(context);
        await visitWithSession(page, harness.app, user);
        const search = page.locator("#search-query");
        await search.waitFor();
        const listbox = page.getByRole("listbox");

        await search.click();
        await expectExpanded(search, "false");
        assertEquals(await listbox.isVisible(), false);

        await search.fill("   ");
        await expectExpanded(search, "false");

        await search.fill("灵感");
        // e2e-copy-ok: dynamic fixture entity text
        await page.getByRole("option", { name: /灵感网页/ }).waitFor();
        await search.blur();
        await expectExpanded(search, "false");
        await search.focus();
        await expectExpanded(search, "true");

        await search.fill("");
        await expectExpanded(search, "false");
        await listbox.waitFor({ state: "hidden" });

        await search.fill("/notes");
        await page.getByRole("option", { name: /\/notes/ }).click();
        await libraryView(page, "notes").waitFor();
        await search.focus();
        await expectExpanded(search, "false");
        await search.press("Escape");
        await assertNotesMinimizedFocus(page);
        await search.focus();
        await expectExpanded(search, "false");
        assertEquals(await search.inputValue(), "");
    });
});

test("pebble: focus moves to the option and returns with contrast on both sides of the tray", async () => {
    await using harness = await openE2eHarness();
    const user = await seedSessionUser(harness.app, { username: "tray_focus" });
    await harness.withPage({
        storageState: await harness.sessionOf(user),
        viewport: { width: 1280, height: 800 },
        reducedMotion: "reduce",
    }, async (page, context) => {
        const { origin } = harness;
        await mockWebSearch(context);
        for (const [theme, accent] of [
            ["light", "teal"], ["dark", "teal"],
            ["dark", "rose"], ["light", "orange"],
        ] as const) {
            const prefs = await context.request.patch(origin + "/api/preferences", {
                headers: { Origin: origin },
                data: { visualStyle: "pebble", theme, accent, botanicalScene: null },
            });
            assert(prefs.ok());
            await openHome(page, origin);
            await page.locator(`html[data-visual-style="pebble"][data-theme="${theme}"][data-accent="${accent}"]`).waitFor();
            const input = page.locator("#search-query");
            const tray = page.locator(".search-frame");
            await input.fill("123+456");
            await page.locator('[data-omnibox-kind="calculator"]').waitFor();
            await checkSearchTrayFocus(tray);
            await input.press("ArrowDown");
            const selected = page.getByRole("option", { selected: true });
            await selected.waitFor();
            assertEquals(await tray.evaluate((el) => getComputedStyle(el).outlineWidth), "0px");
            assertEquals(await selected.evaluate((el) => getComputedStyle(el).outlineWidth), "2px");
            // Moving over the same row changes the highlight source, not the active option.
            await selected.hover();
            await checkSearchTrayFocus(tray);
            assert(await isFocused(input));
            assertEquals(await selected.evaluate((el) => getComputedStyle(el).outlineStyle), "none");
            await page.mouse.move(0, 0);
            await input.press("ArrowDown");
            assertEquals(await tray.evaluate((el) => getComputedStyle(el).outlineWidth), "0px");
            assertEquals(await selected.evaluate((el) => getComputedStyle(el).outlineWidth), "2px");
            await input.press("Escape");
            await page.getByRole("listbox").waitFor({ state: "hidden" });
            assert(await isFocused(input));
            await checkSearchTrayFocus(tray);
        }

        // A dark image can match the light theme's focus ink almost exactly.
        await page.goto(origin + "/settings/appearance");
        await page.getByTestId("wallpaper-file-input").setInputFiles({
            name: "graphite.png",
            mimeType: "image/png",
            buffer: await sharp({
                create: { width: 640, height: 360, channels: 3, background: "#432b21" },
            }).png().toBuffer(),
        });
        await page.getByTestId("wallpaper-current-badge").waitFor();
        await openHome(page, origin);
        await page.locator('.app-shell[data-wallpaper-image="true"]').waitFor();
        await page.locator("#search-query").fill("123+456");
        await page.locator('[data-omnibox-kind="calculator"]').waitFor();
        await checkSearchTrayFocus(page.locator(".search-frame"));
    });
});

test("pebble: narrow copy results stay aligned and clear the action and selection mark", async () => {
    await using harness = await openE2eHarness({ domOnly: true });
    const user = await seedSessionUser(harness.app, { username: "narrow_copy" });
    await harness.withPage({
        storageState: await harness.sessionOf(user),
        viewport: { width: 320, height: 568 },
        hasTouch: true,
        reducedMotion: "reduce",
    }, async (page, context) => {
        await mockWebSearch(context);
        const { origin } = harness;
        const prefs = await context.request.patch(origin + "/api/preferences", {
            headers: { Origin: origin },
            data: { visualStyle: "pebble" },
        });
        assert(prefs.ok());
        await openHome(page, origin);
        const title = "Release notes preview";
        await apiRequest(page, "/api/documents", "POST", {
            title, kind: "snippet", body: "```sh\ngit log --oneline --stat\n```",
        });
        await apiRequest(page, "/api/documents", "POST", {
            title: "History view", kind: "snippet", body: "```sh\ngit log --oneline --no-merges --date-order --all -5\n```",
        });
        await apiRequest(page, "/api/documents", "POST", {
            title: "Track changes", kind: "snippet", body: "```sh\ngit diff --stat --cached -- src/\n```",
        });
        const input = page.locator("#search-query");
        for (const [kind, query, width] of [
            ["calculator", "-123456789*123456789", 320],
            ["calculator", "-10000000000*10000000000", 320],
            ["snippet", "Release notes", 320],
            ["snippet", "Track changes", 320],
            ["snippet", "History view", 481],
        ] as const) {
            await page.setViewportSize({ width, height: 568 });
            await input.fill(query);
            const row = page.locator(
                `[data-omnibox-kind="${kind}"]`,
                kind === "snippet" ? { hasText: query } : {},
            );
            await row.waitFor();
            await input.press("ArrowDown");
            await row.and(page.locator('[aria-selected="true"]')).waitFor();
            await settlePresentation(page, row);
            const layout = await row.evaluate((el) => {
                const input = document.querySelector("#search-query")!;
                const style = getComputedStyle(input);
                const mark = getComputedStyle(el, "::before");
                const text = el.querySelector(".suggestion-calc-value, code")!;
                const content = text.getBoundingClientRect();
                return {
                    start: input.getBoundingClientRect().left +
                        parseFloat(style.borderLeftWidth) + parseFloat(style.paddingLeft),
                    left: content.left,
                    right: content.right,
                    lines: content.height / parseFloat(getComputedStyle(text).lineHeight),
                    copy: el.querySelector(".suggestion-calc-badge")!.getBoundingClientRect().left,
                    icon: el.querySelector(".suggestion-item-main svg")!.getBoundingClientRect().left,
                    markEnd: el.getBoundingClientRect().left + parseFloat(mark.left) + parseFloat(mark.width),
                };
            });
            const evidence = JSON.stringify(layout);
            assert(Math.abs(layout.left - layout.start) <= 1, evidence);
            assert(layout.right < layout.copy && layout.markEnd < layout.icon, evidence);
            assert(layout.lines <= 2.01, evidence);
            if (kind === "snippet") {
                const heading = row.locator(".suggestion-snippet-main .truncate").first();
                const preview = row.locator("code");
                const fullyVisible = (el: Element) => {
                    // Integer scrollWidth misses fractional overflow that triggers ellipses.
                    const range = document.createRange();
                    range.selectNodeContents(el);
                    const text = range.getBoundingClientRect();
                    const box = el.getBoundingClientRect();
                    return text.width <= box.width && text.top >= box.top &&
                        text.bottom <= box.bottom && el.scrollHeight <= el.clientHeight;
                };
                assert(await heading.evaluate(fullyVisible), "Snippet title clipped");
                assert(await preview.evaluate(fullyVisible), "Snippet preview clipped");
                const before = await preview.boundingBox();
                assert(before, "Snippet preview must be visible before copying");
                await input.press("Enter");
                await row.locator(".suggestion-calc-badge.is-copied").waitFor();
                assertEquals(await preview.boundingBox(), before);
                assert(await heading.evaluate(fullyVisible), "Copy feedback clipped the title");
                assert(await preview.evaluate(fullyVisible), "Copy feedback clipped the preview");
            } else {
                const before = await row.boundingBox();
                assert(before, "Calculation must be visible before copying");
                await input.press("Enter");
                await row.locator(".suggestion-calc-badge.is-copied").waitFor();
                assertEquals(await row.boundingBox(), before);
            }
            await input.press("Escape");
            await page.locator(".search-suggestions").waitFor({ state: "hidden" });
        }
    });
});

test("short landscape keeps the selected result and input clear of the Dock on both sides", async () => {
    await using harness = await openE2eHarness({ domOnly: true });
    const user = await seedSessionUser(harness.app, { username: "short_search" });
    await harness.withPage({
        storageState: await harness.sessionOf(user),
        viewport: { width: 844, height: 390 },
        reducedMotion: "reduce",
    }, async (page, context) => {
        await mockWebSearch(context);
        const { origin } = harness;
        const input = page.locator("#search-query");
        const frame = page.locator(".search-frame");
        const panel = page.locator(".search-suggestions");
        const selected = page.getByRole("option", { selected: true });
        const dock = page.locator(".dock-bar");
        for (const style of VISUAL_STYLE_IDS) {
            const prefs = await context.request.patch(origin + "/api/preferences", {
                headers: { Origin: origin },
                data: { visualStyle: style, botanicalScene: null },
            });
            assert(prefs.ok());
            await openHome(page, origin);
            await page.waitForFunction((style) =>
                (document.documentElement.dataset.visualStyle || "standard") === style, style);
            await input.fill("123+456");
            await page.locator('[data-omnibox-kind="calculator"]').waitFor();
            await input.press("ArrowDown");
            await selected.waitFor();
            // Keep the selected row across both flips on standard. Each
            // subsequent style starts where the last finished and flips once.
            const start = page.viewportSize()!.height;
            const heights = style === "standard"
                ? [390, 200, 390]
                : [start, start === 390 ? 200 : 390];
            for (const height of heights) {
                if (height !== page.viewportSize()!.height) {
                    await page.setViewportSize({ width: 844, height });
                }
                await settlePresentation(page, panel);
                const [box, list, row, bar] = await Promise.all(
                    [frame, panel, selected, dock].map((el) => el.boundingBox()),
                );
                assert(box && list && row && bar);
                const evidence = JSON.stringify({ style, height, box, list, row, bar });
                assert(list.y >= 0 && list.y + list.height <= bar.y, evidence);
                assert(box.y >= 0 && box.y + box.height <= bar.y, evidence);
                assert(height === 200 ? list.y + list.height <= box.y : box.y + box.height <= list.y, evidence);
                assert(row.y >= list.y && row.y + row.height <= list.y + list.height, evidence);
                assert(await isFocused(input));
            }
            await input.press("Escape");
            await panel.waitFor({ state: "hidden" });
            assertEquals(await input.inputValue(), "123+456");
        }
    });
});

test("suggestions stay within short/landscape viewport and clear the dock", async () => {
    await using harness = await openE2eHarness({ domOnly: true });
    const user = await seedSessionUser(harness.app, {
        username: "omnibox_viewport",
        plainAppearance: true,
        withAiFixture: true,
    });

    await harness.withPage(
        { viewport: { width: 844, height: 390 } },
        async (page, context) => {
            await mockWebSearch(context);
            await visitWithSession(page, harness.app, user);
            const search = page.locator("#search-query");
            await search.waitFor({ state: "visible" });
            await page.locator(".dock-bar").waitFor({ state: "visible" });
            await page.waitForFunction(() =>
                parseFloat(
                    getComputedStyle(document.documentElement)
                        .getPropertyValue("--dock-inset-bottom"),
                ) > 0
            );

            await search.fill("/");
            await page.getByRole("option").first().waitFor({
                state: "visible",
            });

            const landscape = await page.evaluate(() => {
                const suggestions = document.querySelector<HTMLElement>(
                    ".search-suggestions",
                );
                const dock = document.querySelector<HTMLElement>(".dock-bar");
                const input = document.querySelector<HTMLInputElement>(
                    "#search-query",
                );
                const label = suggestions?.querySelector(".suggestion-text");
                if (!suggestions || !dock || !input || !label) {
                    throw new Error("Missing search, first suggestion, or dock");
                }
                const rect = suggestions.getBoundingClientRect();
                const dockRect = dock.getBoundingClientRect();
                const inputStyle = getComputedStyle(input);
                return {
                    bottom: rect.bottom,
                    height: rect.height,
                    scrollHeight: suggestions.scrollHeight,
                    clientHeight: suggestions.clientHeight,
                    innerHeight: globalThis.innerHeight,
                    docScrollHeight: document.documentElement.scrollHeight,
                    dockTop: dockRect.top,
                    maxHeight: getComputedStyle(suggestions).maxHeight,
                    inputStart: input.getBoundingClientRect().left +
                        parseFloat(inputStyle.borderInlineStartWidth) +
                        parseFloat(inputStyle.paddingInlineStart),
                    labelStart: label.getBoundingClientRect().left,
                };
            });

            assert(
                Math.abs(landscape.inputStart - landscape.labelStart) <= 1,
                `suggestion text is not aligned: ${JSON.stringify(landscape)}`,
            );
            assert(
                landscape.bottom <= landscape.innerHeight,
                `suggestions overflow viewport: ${JSON.stringify(landscape)}`,
            );
            assert(
                landscape.bottom <= landscape.dockTop,
                `suggestions overlap .dock-bar: ${JSON.stringify(landscape)}`,
            );
            assert(
                landscape.docScrollHeight <= landscape.innerHeight,
                `document overflows viewport vertically: ${
                    JSON.stringify(landscape)
                }`,
            );
            assert(
                landscape.scrollHeight > landscape.clientHeight,
                `expected scrollable suggestions list on 844x390: ${
                    JSON.stringify(landscape)
                }`,
            );

            // Resize to a short portrait phone and verify resize bounds update cleanly.
            await page.setViewportSize({ width: 320, height: 568 });
            await page.waitForFunction(() => {
                const suggestions = document.querySelector<HTMLElement>(
                    ".search-suggestions",
                );
                const dock = document.querySelector<HTMLElement>(".dock-bar");
                if (!suggestions || !dock) return false;
                const rect = suggestions.getBoundingClientRect();
                return rect.bottom <= globalThis.innerHeight &&
                    rect.bottom <= dock.getBoundingClientRect().top &&
                    parseFloat(getComputedStyle(suggestions).maxHeight) > 140;
            });

            await search.fill("-123456789*123456789");
            await search.press("ArrowDown");
            const calc = page.locator(
                '[data-omnibox-kind="calculator"][data-highlight-source="keyboard"]',
            );
            const clearance = await calc.evaluate((row) => {
                const box = row.getBoundingClientRect();
                const content = row.querySelector(".suggestion-calc-main")!
                    .getBoundingClientRect();
                const inset = -parseFloat(getComputedStyle(row).outlineOffset);
                return Math.min(content.top - box.top, box.bottom - content.bottom) - inset;
            });
            assert(clearance > 0, "Wrapped calculation must clear the focus ring");
            const value = await page.locator(".suggestion-calc-value")
                .boundingBox();
            const copy = await page.locator(".suggestion-calc-badge")
                .boundingBox();
            assert(
                value && copy && value.x + value.width < copy.x,
                "A long calculator result must leave room for the copy action",
            );
            await apiRequest(page, "/api/documents", "POST", {
                title: "Release notes preview",
                kind: "snippet",
                body: "```sh\ngit log --oneline --stat\n```",
            });
            await search.fill("Release notes");
            const snippet = page.locator('[data-omnibox-kind="snippet"]');
            const excerpt = await snippet.locator("code").boundingBox();
            const action = await snippet.locator(".suggestion-calc-badge")
                .boundingBox();
            assert(
                excerpt && action && Math.abs(excerpt.x - value.x) <= 1 &&
                    excerpt.x + excerpt.width < action.x,
                "Narrow snippets must share the calculator text column and clear Copy",
            );
            await search.fill("/");
            await commandOption(page, "/g").waitFor();
            // Resize back to desktop and verify maxHeight expands up to 360px.
            await page.setViewportSize({ width: 1440, height: 900 });
            await page.waitForFunction(() => {
                const suggestions = document.querySelector<HTMLElement>(
                    ".search-suggestions",
                );
                return suggestions !== null &&
                    getComputedStyle(suggestions).maxHeight === "360px";
            });
        },
    );
});
