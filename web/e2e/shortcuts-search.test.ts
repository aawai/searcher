import { runE2eStep } from "./helpers/step.ts";
import { test } from "vitest";
import { assert, assertEquals } from "@std/assert";
import type { Locator, Page, Route } from "playwright";
import {
    accelerateTransitions,
    assertNoHorizontalOverflow,
    settleAnimations,
    settlePresentation,
} from "./helpers/browser.ts";
import { mockWebSearch, SUGGESTIONS_ROUTE } from "./helpers/fake-ai.ts";
import {
    apiRequest,
    authenticateContext,
    openAuthenticatedPage,
    openE2eHarness,
    seedSessionUser,
    visitWithSession,
} from "./helpers/production-app.ts";
import { dockItem, windowFrame } from "./helpers/dock.ts";
import { assertNarrowMasthead } from "./helpers/home-search.ts";
import { assertTouchSlot, hitSize } from "./helpers/touch-target.ts";

const isFocused = (locator: Locator) =>
    locator.evaluate((el) => document.activeElement === el);
const blur = (locator: Locator) =>
    locator.evaluate((el) => (el as HTMLElement).blur());
const expectExpanded = async (search: Locator, expected: "true" | "false") =>
    assertEquals(await search.getAttribute("aria-expanded"), expected);

async function assertSearchQuery(
    page: Page,
    urlPattern: RegExp,
    expectedQuery: string,
) {
    await page.waitForURL(urlPattern);
    assertEquals(new URL(page.url()).searchParams.get("q"), expectedQuery);
}

async function withSuggestionsRoute(
    page: Page,
    search: Locator,
    handler: (route: Route) => Promise<void> | void,
    run: () => Promise<void>,
) {
    await page.route(SUGGESTIONS_ROUTE, handler);
    try {
        await run();
    } finally {
        await page.unroute(SUGGESTIONS_ROUTE);
        await search.fill("");
    }
}

async function tapAtCenter(target: Locator, dx = 0) {
    const box = await target.boundingBox();
    assert(box);
    await target
        .page()
        .touchscreen.tap(box.x + box.width / 2 + dx, box.y + box.height / 2);
}

test("phone search leaves each topbar touch slot usable on the first tap", async () => {
    await using harness = await openE2eHarness();
    const contextOptions = {
        hasTouch: true,
        isMobile: true,
        viewport: { width: 390, height: 844 },
        reducedMotion: "reduce" as const,
    };
    const guest = await harness.newPage(contextOptions);
    await guest.page.goto(harness.origin);
    await using account = await openAuthenticatedPage(harness, {
        username: "search_topbar",
        plainAppearance: true,
        contextOptions,
    });
    for (const { page } of [guest, account]) {
        const search = page.locator("#search-query");
        const appearance = page.locator(".appearance-picker-trigger");
        const panel = page.locator(".appearance-picker-body");
        const theme = page.locator(".appearance-toggle");
        const identity = page.locator(".user-link, .user-avatar-trigger");
        const settings = page.locator('[data-topbar-action="settings"]');
        const slots =
            page === guest.page
                ? [theme, appearance, settings, identity]
                : [theme, appearance, identity];
        await search.waitFor();
        for (const width of [320, 360, 390]) {
            await page.setViewportSize({ width, height: 844 });
            for (const focused of [false, true]) {
                if (focused) {
                    await search.fill("123+456");
                    await page.getByRole("option").filter({ hasText: "579" }).first().waitFor();
                    await search.press("Escape");
                    const state = await search.evaluate((el: HTMLInputElement) => ({
                        expanded: el.getAttribute("aria-expanded"),
                        focused: document.activeElement === el,
                        value: el.value,
                    }));
                    assertEquals(state.expanded, "false");
                    assert(state.focused);
                    assertEquals(state.value, "123+456");
                }
                await assertNarrowMasthead(page);
                await Promise.all(slots.map((target) => assertTouchSlot(target)));
                await tapAtCenter(appearance, focused ? 0 : 21);
                await panel.waitFor();
                assert(!(await isFocused(search)));
                await tapAtCenter(appearance, -21);
                await panel.waitFor({ state: "hidden" });
            }
            await assertNoHorizontalOverflow(page, "phone topbar");
        }
        await search.fill("123+4567");
        await page.getByRole("option").first().waitFor();
        const scheme = await page.locator("html").getAttribute("data-theme");
        await tapAtCenter(theme, 21);
        await page.waitForFunction(
            (previous) =>
                document.documentElement.getAttribute("data-theme") !==
                previous,
            scheme,
        );
        assert(!(await isFocused(search)));
        await search.tap();
        await tapAtCenter(identity, -21);
        if (page === guest.page) {
            await page.waitForURL(/\/login/);
            await page.goto(harness.origin);
            await search.tap();
            await tapAtCenter(settings, -21);
            await page.waitForURL(/\/settings/);
        } else {
            await page.getByRole("menu").waitFor();
            await page.keyboard.press("Escape");
        }
    }
});

test("narrow search, masthead and first suggestion survive viewport and input changes", async () => {
    await using harness = await openE2eHarness();
    const { page, context } = await harness.newPage({
        hasTouch: true,
        viewport: { width: 390, height: 844 },
    });
    const user = await seedSessionUser(harness.app, {
        username: "search_geometry",
        plainAppearance: true,
    });
    await authenticateContext(context, harness.app, user);
    const search = page.locator("#search-query");
    const peek = page.locator(".home-masthead__peek");
    const appearance = page.locator(".appearance-picker-trigger");
    for (const visualStyle of ["standard", "vivid", "pebble", "retro"]) {
        // Retro continues into the live IME and sheet journey below. Other
        // styles cross each boundary once with their own rendered metrics.
        const roundTrip = visualStyle === "retro";
        const saved = await context.request.patch(harness.origin + "/api/preferences", {
            headers: { Origin: harness.origin },
            data: { visualStyle, accent: "rose", botanicalScene: null },
        });
        if (!saved.ok()) throw new Error(await saved.text());
        await page.goto(harness.origin);
        await search.waitFor();
        await page.waitForFunction(
            (style) =>
                (document.documentElement.dataset.visualStyle ?? "standard") ===
                style,
            visualStyle,
        );
        await assertNarrowMasthead(page);
        const widths = roundTrip ? [769, 768, 767, 768, 769, 767] : [769, 768, 767];
        for (const width of widths) {
            await page.setViewportSize({ width, height: 400 });
            assert(!(await isFocused(search)));
            await assertNarrowMasthead(page);
        }
        await page.setViewportSize({ width: 390, height: 844 });
        await assertNarrowMasthead(page);
        const first = page.getByRole("option").first();
        if (roundTrip) {
            await search.fill("123+456");
            await first.waitFor();
            await search.press("Escape");
            await assertNarrowMasthead(page);
            await tapAtCenter(appearance);
            await page.locator(".appearance-picker-body").waitFor();
            await page.keyboard.press("Escape");
            await page.waitForFunction(() => {
                const picker = document.querySelector(".appearance-picker-body");
                return !picker?.checkVisibility({ visibilityProperty: true });
            });
        } else {
            await tapAtCenter(search);
            assert(await isFocused(search));
        }
        await search.fill("123+4567");
        await first.waitFor();
        // In the linear part of the phone inset (15dvh), derive the viewport
        // threshold from the rendered first block rather than a device model.
        const { top, chromeBottom, block } = await assertNarrowMasthead(page);
        const threshold = Math.ceil((top - chromeBottom + block + 8) / 0.15);
        const deltas = roundTrip ? [-1, 0, 1, 0, -1] : [-1, 0, 1];
        for (const delta of deltas) {
            await page.setViewportSize({
                width: 390,
                height: threshold + delta,
            });
            const { visible } = await assertNarrowMasthead(page);
            assertEquals(
                visible,
                delta >= 0,
                `${visualStyle} height=${threshold + delta}`,
            );
        }
        for (const [width, height] of [
            [320, 568],
            [640, 400],
            [390, 844],
        ]) {
            await page.setViewportSize({ width, height });
            await assertNarrowMasthead(page);
            assert(await isFocused(search));
            const box = await first.boundingBox();
            assert(
                box && box.y >= 0 && box.y + box.height <= height,
                JSON.stringify(box),
            );
        }
    }
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Input.imeSetComposition", {
        text: "中文",
        selectionStart: 2,
        selectionEnd: 2,
    });
    for (const [width, height] of [
        [390, 400],
        [767, 400],
        [768, 400],
        [769, 400],
        [375, 667],
        [390, 844],
    ]) {
        await page.setViewportSize({ width, height });
        await assertNarrowMasthead(page);
        assert(await isFocused(search));
    }
    await cdp.send("Input.insertText", { text: "中文" });
    assertEquals(await search.inputValue(), "123+4567中文");
    await cdp.detach();
    await search.press("Escape");
    await appearance.tap();
    await page.locator(".appearance-picker-body").waitFor();
    await page.keyboard.press("Escape");
    await assertNarrowMasthead(page);
    await page.setViewportSize({ width: 640, height: 400 });
    await peek.tap();
    await assertNarrowMasthead(page, true);
    await page.keyboard.press("Escape");
    await assertNarrowMasthead(page);
    assert(await isFocused(peek));
    await page.setViewportSize({ width: 390, height: 844 });
    await assertNarrowMasthead(page);
    await peek.tap();
    await assertNarrowMasthead(page, true);
    await search.tap();
    await assertNarrowMasthead(page);
    assert(await isFocused(search));
    assertEquals(await search.inputValue(), "123+4567中文");

    for (const showHomeTime of [true, false]) {
        await apiRequest(page, "/api/preferences", "PATCH", {
            showHomeDate: false,
            showHomeTime,
        });
        await page.reload();
        const block = showHomeTime
            ? ".home-masthead__header"
            : ".home-masthead__dek";
        await page.locator(block).waitFor();
        await page.setViewportSize({ width: 640, height: 400 });
        await search.tap();
        await assertNarrowMasthead(page);
        await page.setViewportSize({ width: 390, height: 844 });
        await assertNarrowMasthead(page);
    }
});

test("moving phone search and sheet accept the first tap without bypassing modal layers", async () => {
    await using harness = await openE2eHarness();
    await using account = await openAuthenticatedPage(harness, {
        username: "search_motion",
        plainAppearance: true,
        contextOptions: {
            reducedMotion: "no-preference",
            hasTouch: true,
            viewport: { width: 390, height: 844 },
        },
    });
    const { page } = account;
    const search = page.locator("#search-query");
    const appearance = page.locator(".appearance-picker-trigger");
    const panel = page.locator(".appearance-picker-body");
    const peek = page.locator(".home-masthead__peek");
    const palette = page.locator(".command-palette-panel");
    await assertNarrowMasthead(page);
    await search.tap();
    await page.waitForFunction(() =>
        document
            .querySelector(".hero")
            ?.getAnimations()
            .some(
                (motion) =>
                    motion instanceof CSSTransition &&
                    motion.transitionProperty === "transform" &&
                    motion.playState === "running" &&
                    Number(motion.currentTime) > 60,
            ),
    );
    await tapAtCenter(page.locator(".search-engine"));
    const menu = page.getByRole("menu");
    await menu.waitFor();
    await page.keyboard.press("Escape");
    await menu.waitFor({ state: "hidden" });
    assertEquals(await search.inputValue(), "");
    await peek.tap();
    await assertNarrowMasthead(page, true);
    await page.keyboard.press("Escape");
    await page.waitForFunction(() =>
        document
            .querySelector(".home-masthead__sheet")
            ?.getAnimations()
            .some((motion) => motion.playState === "running"),
    );
    await tapAtCenter(appearance);
    await panel.waitFor();
    await tapAtCenter(appearance);
    await panel.waitFor({ state: "hidden" });
    await page.keyboard.press("Control+k");
    await palette.waitFor();
    await tapAtCenter(appearance);
    await palette.waitFor({ state: "hidden" });
    assertEquals(await panel.count(), 0);
    await assertTouchSlot(appearance);
    await tapAtCenter(appearance);
    await panel.waitFor();
    await page.keyboard.press("Escape");
    await panel.waitFor({ state: "hidden" });

    await search.tap();
    await search.fill("123+456");
    await page.getByRole("option").first().waitFor();
    await search.press("Shift+Enter");
    const undo = page.locator('[data-toast-kind="undo"] [data-toast-action="undo"]');
    await undo.waitFor();
    await peek.tap();
    await assertNarrowMasthead(page, true);
    await undo.tap();
    await undo.waitFor({ state: "hidden" });
    await assertNarrowMasthead(page, true);
    await dockItem(page, "apps").tap();
    await windowFrame(page, "apps").waitFor();
});

test("production search shortcuts respect editable focus and submit command targets", async () => {
    await using harness = await openE2eHarness();
    const { origin } = harness;
    const { page } = await harness.newPage({ reducedMotion: "reduce" });
    await accelerateTransitions(page);
    await page.goto(origin);
    const search = page.locator(".search-form input");
    await search.waitFor();

    await runE2eStep(
        "web suggestions are limited to six and search has one trailing control",
        async () => {
            await withSuggestionsRoute(
                page,
                search,
                (route) =>
                    route.fulfill({
                        contentType: "application/json",
                        body: JSON.stringify({
                            status: true,
                            data: Array.from({ length: 10 }, (_, index) => ({
                                text: `bounded query ${index}`,
                                source: "engine",
                            })),
                        }),
                    }),
                async () => {
                    await search.fill("bounded query");
                    await page.getByRole("option").first().waitFor();
                    assertEquals(await page.getByRole("option").count(), 6);
                    assertEquals(
                        await search.getAttribute("placeholder"),
                        "搜索",
                    );
                    assertEquals(await page.locator(".search-hint").count(), 0);
                },
            );
        },
    );

    await runE2eStep(
        "global focus yields to input textarea select contenteditable and textbox descendants",
        async () => {
            for (
                const kind of [
                    "input",
                    "textarea",
                    "select",
                    "editable",
                    "textbox",
                ]
            ) {
                await page.evaluate((kind) => {
                    const composite = kind === "editable" || kind === "textbox";
                    const node = document.createElement(
                        composite ? "div" : kind,
                    );
                    node.id = "shortcut-fixture";
                    node.tabIndex = 0;
                    if (kind === "editable") node.contentEditable = "true";
                    if (kind === "textbox") {
                        node.setAttribute("role", "textbox");
                    }
                    if (composite) {
                        const child = document.createElement("span");
                        child.tabIndex = 0;
                        node.append(child);
                    }
                    document.body.append(node);
                    ((node.firstElementChild ?? node) as HTMLElement).focus();
                }, kind);
                for (const key of ["/", "Control+k", "Meta+k"]) {
                    await page.keyboard.press(key);
                    assert(
                        await page.evaluate(() =>
                            document.activeElement?.closest(
                                "#shortcut-fixture",
                            ) !== null
                        ),
                        `${kind}: ${key} retains editable focus`,
                    );
                }
                await page.evaluate(() =>
                    document.getElementById("shortcut-fixture")?.remove()
                );
            }
        },
    );

    await runE2eStep(
        "plain global bindings focus search but extra modifiers do not",
        async () => {
            // Let focus-recovery's two-frame MutationObserver callback settle
            // after a focused element (fixture or palette input) detaches.
            const settleFocusRecovery = () =>
                page.evaluate(() =>
                    new Promise<void>((resolve) =>
                        requestAnimationFrame(() =>
                            requestAnimationFrame(() =>
                                requestAnimationFrame(() => resolve())
                            )
                        )
                    )
                );
            await settleFocusRecovery();
            await blur(search);
            await page.keyboard.press("/");
            assert(await isFocused(search));
            const palette = page.locator(".command-palette-panel");
            for (const key of ["Control+k", "Meta+k"]) {
                await blur(search);
                await page.keyboard.press(key);
                await palette.waitFor({ state: "visible" });
                if (key === "Control+k") {
                    await palette.locator(".command-palette-input").fill(
                        "deno",
                    );
                }
                await page.keyboard.press("Escape");
                await palette.waitFor({ state: "detached" });
                await settleFocusRecovery();
            }
            await blur(search);
            await page.keyboard.press("Control+Shift+k");
            assert(!(await isFocused(search)));
            assertEquals(await palette.count(), 0);
        },
    );

    await runE2eStep(
        "combobox keeps focus, skips options on Tab and exposes online failure",
        async () => {
            await search.fill("/g");
            const options = page.getByRole("option");
            await options.first().waitFor();
            assertEquals(await search.getAttribute("role"), "combobox");
            await expectExpanded(search, "true");
            await search.press("ArrowDown");
            assertEquals(
                await search.getAttribute("aria-activedescendant"),
                await options.first().getAttribute("id"),
            );
            assert(await isFocused(search));
            await search.press("Escape");
            await expectExpanded(search, "false");
            assert(await isFocused(search));
            await search.fill("/b");
            await options.first().waitFor();
            await search.press("Tab");
            assert(
                await isFocused(page.locator(".search-submit")),
            );
            await withSuggestionsRoute(
                page,
                search,
                (route) =>
                    route.fulfill({
                        status: 503,
                        contentType: "application/json",
                        body: JSON.stringify({
                            status: false,
                            message: "private upstream detail",
                        }),
                    }),
                async () => {
                    await search.fill("unavailable unique query");
                    await page.locator(
                        '[data-omnibox-status="online-unavailable"]',
                    ).waitFor();
                    assertEquals(await options.count(), 0);
                    assertEquals(
                        await page.getByText("private upstream detail").count(),
                        0,
                    );
                    await search.press("Escape");
                    await expectExpanded(search, "false");
                },
            );
        },
    );

    await runE2eStep(
        "IME candidate keys and submit do not select commands, then normal Enter works",
        async () => {
            await search.fill("/g");
            await page.getByRole("option").filter({ hasText: "/g" }).first()
                .waitFor();

            const engine = page.locator(".search-engine");
            const initialEngine = await engine.getAttribute("aria-label");
            const dispatchImeKey = (
                key: string,
                extra: {
                    isComposing?: boolean;
                    keyCode?: number;
                    which?: number;
                } = { isComposing: true },
            ) => search.evaluate(
                (el, { key, extra }) =>
                    el.dispatchEvent(
                        new KeyboardEvent("keydown", {
                            key,
                            bubbles: true,
                            cancelable: true,
                            ...extra,
                        }),
                    ),
                { key, extra },
            );

            await search.evaluate((el) =>
                el.dispatchEvent(
                    new CompositionEvent("compositionstart", { bubbles: true }),
                )
            );
            for (const key of ["ArrowUp", "ArrowDown"]) {
                assert(
                    await dispatchImeKey(key),
                    `${key} remains available to the IME candidate UI`,
                );
                assertEquals(
                    await page.getByRole("option").first().getAttribute(
                        "aria-selected",
                    ),
                    "false",
                );
            }

            await dispatchImeKey("Enter");
            await page.locator(".search-submit").click();
            assertEquals(await search.inputValue(), "/g");
            assertEquals(
                await engine.getAttribute("aria-label"),
                initialEngine,
            );

            await search.evaluate((el) =>
                el.dispatchEvent(
                    new CompositionEvent("compositionend", {
                        bubbles: true,
                        data: "g",
                    }),
                )
            );
            await dispatchImeKey("Enter", { keyCode: 229, which: 229 });
            assertEquals(await search.inputValue(), "/g");
            assertEquals(
                await engine.getAttribute("aria-label"),
                initialEngine,
            );

            await search.focus();
            await search.press("ArrowDown");
            await search.press("Enter");
            assertEquals(await search.inputValue(), "/g ");
        },
    );

    await runE2eStep(
        "late suggestions do not reopen the listbox after search loses focus",
        async () => {
            const gate = Promise.withResolvers<void>();
            try {
                await withSuggestionsRoute(
                    page,
                    search,
                    async (route) => {
                        await gate.promise;
                        await route.fulfill({
                            status: 200,
                            contentType: "application/json",
                            body: JSON.stringify({
                                status: true,
                                data: [{
                                    text: "late popup regression check",
                                    source: "engine",
                                    engine: "google",
                                }],
                            }),
                        });
                    },
                    async () => {
                        const requested = page.waitForRequest(
                            SUGGESTIONS_ROUTE,
                        );
                        await search.fill("late popup regression");
                        await requested;
                        await blur(search);
                        const completed = page.waitForResponse(
                            SUGGESTIONS_ROUTE,
                        );
                        gate.resolve();
                        await (await completed).finished();
                        // The request already passed the debounce. Check the
                        // rendered blur state, then prove the result arrived.
                        await settlePresentation(page, search);
                        assert(!(await isFocused(search)));
                        await expectExpanded(search, "false");
                        assertEquals(
                            await page.getByRole("listbox").isVisible(),
                            false,
                        );
                        await search.focus();
                        await page.getByRole("option").filter({
                            hasText: "late popup regression check",
                        }).waitFor();
                    },
                );
            } finally {
                gate.resolve();
            }
        },
    );

    await runE2eStep(
        "engine prefixes fill their command and run with a query; /ai is plain text without a usable model",
        async () => {
            for (const prefix of ["/g", "/b", "/ba", "/d"]) {
                await search.fill(prefix);
                await page.getByRole("option").filter({ hasText: prefix })
                    .first().waitFor();
                await search.press("ArrowDown");
                await search.press("Enter");
                assertEquals(await search.inputValue(), `${prefix} `);
            }
            await page.context().route(
                /https:\/\/www\.bing\.com\//,
                (route) => route.fulfill({ status: 200, body: "search" }),
            );
            // Without a usable model /ai is not an AI route: a literal web search.
            await search.fill("/ai guest question");
            await search.press("Enter");
            await assertSearchQuery(
                page,
                /bing\.com\/search/,
                "/ai guest question",
            );
            const user = await seedSessionUser(harness.app, {
                username: "shortcut_search",
                plainAppearance: true,
                displayName: "Shortcut Search",
            });
            await visitWithSession(page, harness.app, user);
            await search.fill("/ai signed in question");
            await search.press("Enter");
            await assertSearchQuery(
                page,
                /bing\.com\/search/,
                "/ai signed in question",
            );
        },
    );

    await runE2eStep(
        "mod Enter opens the stripped engine query in a new tab",
        async () => {
            await page.goto(origin);
            await search.waitFor();
            await page.context().route(
                "https://www.google.com/**",
                (route) => route.fulfill({ status: 200, body: "search test" }),
            );
            await search.fill("/g shortcut smoke");
            const popupPromise = page.waitForEvent("popup");
            await search.press("Control+Enter");
            const popup = await popupPromise;
            await assertSearchQuery(
                popup,
                /google\.com\/search/,
                "shortcut smoke",
            );
            assertEquals(new URL(page.url()).origin, origin);
            await popup.close();
        },
    );

    await runE2eStep(
        "app matches use their own icon and remain separated from web suggestions",
        async () => {
            const uploaded = await page.request.post(
                origin + "/api/webapp-icons/upload",
                {
                    headers: { Origin: origin },
                    multipart: {
                        icon: {
                            name: "figma.png",
                            mimeType: "image/png",
                            buffer: await page.locator(".search-engine")
                                .screenshot(),
                        },
                    },
                },
            );
            assert(uploaded.ok(), await uploaded.text());
            const { data: icon } = await uploaded.json();
            await apiRequest(page, "/api/webapps", "POST", {
                name: "Figma",
                url: "https://figma.example.test",
                iconAssetId: icon.id,
                iconSource: "upload",
            });
            await mockWebSearch(page, {
                suggestions: [{ text: "Figma tutorial", source: "engine" }],
                mockBing: false,
            });
            try {
                await page.reload();
                await search.waitFor({ state: "visible" });
                await search.fill("Figma");
                const options = page.getByRole("option");
                await options.nth(1).waitFor();
                assertEquals(
                    await options.first().locator("img").getAttribute("src"),
                    icon.url,
                );
                assertEquals(
                    await page.locator('[data-omnibox-group="web"]').evaluate(
                        (
                            el,
                        ) => getComputedStyle(el).borderTopStyle,
                    ),
                    "solid",
                );
                await search.press("ArrowDown");
                await search.press("ArrowDown");
                assertEquals(
                    await search.getAttribute("aria-activedescendant"),
                    await options.nth(1).getAttribute("id"),
                );
            } finally {
                await page.unroute(SUGGESTIONS_ROUTE);
                await search.fill("");
            }
        },
    );

    await runE2eStep(
        "touch search targets stay usable inside the search frame",
        async () => {
            await harness.withPage(
                { hasTouch: true, viewport: { width: 390, height: 844 } },
                async (mobile) => {
                    await mockWebSearch(mobile.context());
                    await mobile.goto(origin);
                    const search = mobile.getByRole("combobox");
                    const options = mobile.getByRole("option");
                    await search.fill("/g");
                    await options.first().waitFor();
                    // Focus raises the phone search box; measure once it settled.
                    await settleAnimations(mobile, ".hero");
                    const frame = await mobile.locator(".search-frame")
                        .boundingBox();
                    assert(frame);
                    const submitBtn = mobile.locator(".search-submit");
                    for (
                        const target of [
                            mobile.locator(".search-engine"),
                            submitBtn,
                        ]
                    ) {
                        const [hit, box] = await Promise.all([
                            hitSize(target),
                            target.boundingBox(),
                        ]);
                        assert(
                            hit.width >= 44 && hit.height >= 44,
                            `hit=${JSON.stringify(hit)}`,
                        );
                        assert(
                            box && box.y >= frame.y + 3 &&
                                box.y + box.height <=
                                    frame.y + frame.height - 3,
                            `expected >=3px vertical breathing room inside frame: box=${
                                JSON.stringify(box)
                            } frame=${JSON.stringify(frame)}`,
                        );
                    }
                    const assertOptionHeights = async (query: string) => {
                        const heights = await options.evaluateAll((nodes) =>
                            nodes.map((node) => node.getBoundingClientRect().height)
                        );
                        assert(heights.length > 0, `no options for ${query}`);
                        for (const height of heights) {
                            assert(height >= 38 && height <= 42, `${query} option height=${height}`);
                        }
                    };
                    await assertOptionHeights("/g");
                    await assertNoHorizontalOverflow(mobile, "touch search");
                    await search.fill("/");
                    await mobile.locator('[data-omnibox-kind="command"]').first().waitFor();
                    await assertOptionHeights("/");
                },
            );
        },
    );

    await runE2eStep(
        "mobile new-tab search return does not re-trigger search on tapping the search box",
        async () => {
            await harness.withPage(
                {
                    hasTouch: true,
                    isMobile: true,
                    viewport: { width: 393, height: 852 },
                },
                async (mobile, touchContext) => {
                    const user = await seedSessionUser(harness.app, {
                        username: "mobile_search_return",
                        plainAppearance: true,
                    });
                    await authenticateContext(touchContext, harness.app, user);
                    const saved = await touchContext.request.patch(origin + "/api/preferences", {
                        headers: { Origin: origin },
                        data: { searchTarget: "new" },
                    });
                    if (!saved.ok()) throw new Error(await saved.text());
                    await mobile.route(SUGGESTIONS_ROUTE, (route) =>
                        route.fulfill({
                            contentType: "application/json",
                            body: JSON.stringify({
                                status: true,
                                data: Array.from({ length: 6 }, (_, i) => ({
                                    text: `hello suggestion ${i}`,
                                    source: "engine",
                                })),
                            }),
                        }));
                    await touchContext.route(
                        "https://www.bing.com/**",
                        (route) =>
                            route.fulfill({
                                status: 200,
                                contentType: "text/html",
                                body: "<html><body>Bing</body></html>",
                            }),
                    );
                    await mobile.goto(origin);
                    const input = mobile.locator("#search-query");
                    await input.waitFor();

                    let popupCount = 0;
                    touchContext.on("page", () => {
                        popupCount++;
                    });

                    await input.tap();
                    await input.fill("hello");
                    await mobile.getByRole("option").first().waitFor();

                    const [popup] = await Promise.all([
                        touchContext.waitForEvent("page"),
                        mobile.locator(".search-submit").tap(),
                    ]);
                    await popup.waitForLoadState();
                    await popup.close();
                    await mobile.bringToFront();

                    // Blur so the search bar rests at Zen center as on iOS Safari return.
                    await blur(mobile.locator(":focus").first());
                    await settleAnimations(mobile, ".hero");

                    const frameBox = await mobile.locator(".search-frame")
                        .boundingBox();
                    assert(frameBox);
                    const beforeTap = popupCount;
                    await mobile.touchscreen.tap(
                        frameBox.x + frameBox.width / 2,
                        frameBox.y + frameBox.height / 2,
                    );
                    await assertNarrowMasthead(mobile);

                    assertEquals(
                        popupCount,
                        beforeTap,
                        "tapping the search box after returning must not open a new search tab",
                    );
                    assert(await isFocused(input));
                    await expectExpanded(input, "false");

                    // Editing re-opens suggestions cleanly.
                    await input.fill("hello2");
                    await mobile.getByRole("option").first().waitFor();
                    await expectExpanded(input, "true");

                    // Non-submitted query: blurring and tapping again must not let mouseup hit an option.
                    await blur(input);
                    await settleAnimations(mobile, ".hero");
                    await mobile.evaluate(() => {
                        (globalThis as unknown as {
                            __mouseupCls?: string;
                        }).__mouseupCls = "";
                        document.addEventListener("mouseup", (event) => {
                            const target = event.target as HTMLElement | null;
                            (globalThis as unknown as {
                                __mouseupCls?: string;
                            }).__mouseupCls = target?.closest?.(
                                ".suggestion-item",
                            )
                                ? "suggestion-item"
                                : target?.tagName ?? "";
                        }, { capture: true, once: true });
                    });
                    const zenBox = await mobile.locator(".search-frame")
                        .boundingBox();
                    assert(zenBox);
                    await mobile.touchscreen.tap(
                        zenBox.x + zenBox.width / 2,
                        zenBox.y + zenBox.height / 2,
                    );
                    await mobile.getByRole("option").first().waitFor();
                    const mouseupTarget = await mobile.evaluate(
                        () =>
                            (globalThis as unknown as {
                                __mouseupCls?: string;
                            }).__mouseupCls,
                    );
                    assert(
                        mouseupTarget !== "suggestion-item",
                        `activating tap mouseup must not hit a suggestion item, got ${mouseupTarget}`,
                    );
                    assertEquals(popupCount, beforeTap);
                },
            );
        },
    );
});
