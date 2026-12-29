import {
    assertNoHorizontalOverflow,
    settlePresentation,
} from "./helpers/browser.ts";
import { checkDockFocus } from "./helpers/rendered-contrast.ts";
import { assertTouchSlot } from "./helpers/touch-target.ts";
import { runE2eStep } from "./helpers/step.ts";
import { test } from "vitest";
import { assert, assertEquals } from "@std/assert";
import type {
    BrowserContext,
    BrowserContextOptions,
    CDPSession,
    Locator,
    Page,
} from "playwright";
import {
    closeDockSettings,
    collapseDockViaMenu,
    dockAppButton,
    dockItem,
    dockNav,
    dockOptionsMenu,
    expandBall,
    openDockManagement,
    setDockEdgeViaManagement,
} from "./helpers/dock.ts";
import {
    createWebApp,
    openAuthenticatedPage,
    openE2eHarness,
} from "./helpers/production-app.ts";

const DEFAULT_SYSTEM_ORDER = [
    "home",
    "apps",
    "notes",
    "ai",
    "settings",
    "trash",
] as const;

const DESKTOP_1280: BrowserContextOptions = {
    viewport: { width: 1280, height: 800 },
};

const MOBILE_TOUCH: BrowserContextOptions = {
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
};

function waitForDockEdge(page: Page, edge: string) {
    return page.locator(
        `.app-shell[data-dock-edge="${edge}"], .dock-container[data-edge="${edge}"]`,
    ).first().waitFor();
}

function waitForDockOrder(
    page: Page,
    attr: "data-dock-id" | "data-dock-app-id",
    expected: readonly string[],
) {
    return page.waitForFunction(
        ([selector, target, sliceLen]) =>
            Array.from(
                document.querySelectorAll<HTMLElement>(selector),
                (item) => item.getAttribute(selector.slice(1, -1)),
            ).slice(0, sliceLen ?? undefined).join(",") === target,
        [
            `[${attr}]`,
            expected.join(","),
            attr === "data-dock-app-id" ? expected.length : null,
        ] as const,
    );
}

function waitForAppUnpinned(page: Page, id: string) {
    return page.waitForFunction(async (appId) => {
        const res = await fetch("/api/preferences");
        return !(await res.json()).data.dock.appIds.includes(appId);
    }, id);
}

function waitForClientState(page: Page, needles: readonly string[]) {
    return page.waitForFunction(async (expected) => {
        const opened = Promise.withResolvers<IDBDatabase>();
        const openReq = indexedDB.open("searcher-client", 1);
        openReq.onsuccess = () => opened.resolve(openReq.result);
        openReq.onerror = () => opened.reject(openReq.error);
        const db = await opened.promise;
        const loaded = Promise.withResolvers<unknown[]>();
        const req = db.transaction("state").objectStore("state").getAll();
        req.onsuccess = () => loaded.resolve(req.result);
        req.onerror = () => loaded.reject(req.error);
        const values = await loaded.promise;
        db.close();
        return values.some((value) => {
            const json = JSON.stringify(value) ?? "";
            return expected.every((needle) => json.includes(needle));
        });
    }, [...needles]);
}

function dispatchTouch(
    session: CDPSession,
    type: "touchStart" | "touchMove" | "touchEnd",
    point?: { x: number; y: number },
) {
    return session.send("Input.dispatchTouchEvent", {
        type,
        touchPoints: point ? [{ x: point.x, y: point.y, id: 1 }] : [],
    });
}

async function centerOf(locator: Locator) {
    const box = (await locator.boundingBox())!;
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

async function patchDockPrefs(
    context: BrowserContext,
    origin: string,
    dock: {
        systemOrder?: readonly string[];
        hiddenSystemIds?: readonly string[];
        appIds?: readonly string[];
    },
) {
    const res = await context.request.patch(`${origin}/api/preferences`, {
        headers: { Origin: origin },
        data: { dock },
    });
    assert(res.ok(), await res.text());
}

const styleGroup = '[role="radiogroup"]:has([data-visual-style-option])';

async function checkSegments(group: Locator, fullNames = false) {
    // Playwright centers clipped controls, including their extended hit areas.
    await group.scrollIntoViewIfNeeded();
    await settlePresentation(group.page(), group);
    const layout = await group.evaluate(async (node) => {
        const radios = Array.from(
            node.querySelectorAll<HTMLElement>('[role="radio"]'),
        );
        const row = node.closest(".settings-style-row");
        const range = document.createRange();
        const coarse = matchMedia("(pointer: coarse)").matches;
        const sample = () => {
            // The query uses the row's content box, not the intrinsic grid width.
            const style = row && getComputedStyle(row);
            const containerWidth = row && style
                ? row.getBoundingClientRect().width -
                    parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) -
                    parseFloat(style.borderLeftWidth) - parseFloat(style.borderRightWidth)
                : null;
            const box = node.getBoundingClientRect();
            const thumb = getComputedStyle(node, "::before");
            const position = new DOMMatrix(thumb.transform);
            return {
                width: box.width,
                coarse,
                containerWidth,
                breakpoint: 17 * parseFloat(getComputedStyle(document.documentElement).fontSize),
                thumbOpacity: parseFloat(thumb.opacity),
                thumb: [
                    parseFloat(thumb.left) + position.m41,
                    parseFloat(thumb.top) + position.m42,
                    parseFloat(thumb.width),
                    parseFloat(thumb.height),
                ],
                options: radios.map((radio) => {
                    const rect = radio.getBoundingClientRect();
                    range.selectNodeContents(radio);
                    const text = range.getBoundingClientRect();
                    return {
                        id: radio.dataset.visualStyleOption ?? radio.dataset.pickerStyle,
                        checked: radio.getAttribute("aria-checked") === "true",
                        focused: radio === document.activeElement,
                        gap: Math.min(
                            text.left - rect.left,
                            rect.right - text.right,
                        ),
                        rect: [
                            rect.left - box.left - node.clientLeft,
                            rect.top - box.top - node.clientTop,
                            rect.width,
                            rect.height,
                        ],
                    };
                }),
            };
        };
        const deadline = performance.now() + 5000;
        let previous = sample();
        while (true) {
            await new Promise(requestAnimationFrame);
            const current = sample();
            if (JSON.stringify(previous) === JSON.stringify(current))
                return current;
            if (performance.now() > deadline)
                throw new Error(JSON.stringify({ previous, current }));
            previous = current;
        }
    });
    const { options, thumb } = layout;
    const evidence = JSON.stringify(layout);
    assert(
        options.length > 1 &&
            options.every((item) => item.gap >= (fullNames || item.id ? 4 : 0)),
        evidence,
    );
    const checked = options.filter((item) => item.checked);
    assertEquals(checked.length, 1, evidence);
    assert(layout.thumbOpacity > 0, evidence);
    assert(
        thumb.every((value, i) => Math.abs(value - checked[0].rect[i]) <= 1),
        evidence,
    );
    if (fullNames) assert(layout.containerWidth !== null, evidence);
    const columns = layout.containerWidth !== null && layout.containerWidth < layout.breakpoint
        ? 2
        : options.length;
    for (const [
        i,
        {
            rect: [x, y, w, h],
        },
    ] of options.entries()) {
        const first = options[0].rect;
        assertEquals(h, first[3], evidence);
        assert(x >= 0 && x + w <= layout.width, evidence);
        if (i % columns) {
            const [left, top, width] = options[i - 1].rect;
            assert(y === top && x >= left + width, evidence);
        } else if (i) {
            assert(x === first[0] && y >= first[1] + h, evidence);
        }
    }
    if (layout.coarse) {
        const radios = group.getByRole("radio");
        await Promise.all(options.map((option, index) =>
            assertTouchSlot(radios.nth(index), option.rect[2])
        ));
    }
    if (fullNames) {
        assertEquals(
            options.map((item) => item.id),
            ["standard", "vivid", "pebble", "retro"],
        );
    }
    return { containerWidth: layout.containerWidth, breakpoint: layout.breakpoint, selected: checked[0] };
}

test("settings: full style names reflow without losing selection, focus or touch slots", async () => {
    await using harness = await openE2eHarness();
    await using session = await openAuthenticatedPage(harness, {
        username: "style_layout_user",
        path: "/settings/appearance",
        plainAppearance: true,
        contextOptions: {
            ...MOBILE_TOUCH,
            // The segmented control's in-flight slide is part of the contract.
            reducedMotion: "no-preference",
            viewport: { width: 320, height: 844 },
        },
        beforeGoto: async ({ context }) => {
            const response = await context.request.patch(
                `${harness.origin}/api/preferences`,
                {
                    headers: { Origin: harness.origin },
                    data: { darkWallpaperMode: "custom" },
                },
            );
            assert(response.ok(), await response.text());
        },
    });
    const { page } = session;
    const styles = page.locator(styleGroup);
    await checkSegments(styles, true);
    const names = await styles.getByRole("radio").allTextContents();
    await styles.getByRole("radio").first().tap();
    for (const id of ["standard", "vivid", "pebble", "retro"]) {
        if (id !== "standard") await page.keyboard.press("ArrowRight");
        for (const width of [320, 360, 390, 320]) {
            if (page.viewportSize()?.width !== width)
                await page.setViewportSize({ width, height: 844 });
            const { selected } = await checkSegments(styles, true);
            assertEquals(selected.id, id);
            assert(selected.focused);
            await assertNoHorizontalOverflow(page);
        }
    }
    await page.keyboard.press("ArrowRight");
    await checkSegments(styles, true);
    await page.keyboard.press("ArrowRight");
    await styles.evaluate((node) => {
        const slide = node
            .getAnimations({ subtree: true })
            .find(
                (motion) =>
                    motion instanceof CSSTransition &&
                    motion.transitionProperty === "transform",
            );
        if (!slide) throw new Error("Expected an in-progress horizontal slide");
    });
    await page.keyboard.press("ArrowRight");
    await styles
        .locator('[data-visual-style-option="pebble"][aria-checked="true"]')
        .waitFor();
    const crossing = await styles.evaluate((node) => {
        const target = node
            .querySelector('[aria-checked="true"]')!
            .getBoundingClientRect();
        const position = new DOMMatrix(
            getComputedStyle(node, "::before").transform,
        );
        const box = node.getBoundingClientRect();
        return {
            dx: position.m41 - (target.left - box.left - node.clientLeft),
            dy: position.m42 - (target.top - box.top - node.clientTop),
        };
    });
    assert(
        Math.abs(crossing.dx) <= 1 && Math.abs(crossing.dy) <= 1,
        JSON.stringify(crossing),
    );
    const initial = await checkSegments(styles, true);
    const threshold = Math.ceil(initial.breakpoint);
    assert(initial.containerWidth !== null);
    const boundary = 320 + threshold - initial.containerWidth;
    for (const delta of [-1, 0, 1, 0, -1]) {
        await page.setViewportSize({ width: boundary + delta, height: 844 });
        const { selected, containerWidth } = await checkSegments(styles, true);
        assertEquals(containerWidth, threshold + delta);
        assertEquals(selected.id, "pebble");
        assert(selected.focused);
    }
    await page.setViewportSize({ width: 320, height: 844 });
    for (const group of [
        page.locator('[role="radiogroup"]:has([data-theme-option])'),
        page.getByTestId("wallpaper-dark-mode-group"),
        page.getByTestId("wallpaper-slot-group"),
    ])
        await checkSegments(group);
    await page.goto(`${harness.origin}/settings/general`);
    const general = page.locator('.settings-panel [data-variant="segmented"]');
    await checkSegments(general.first());
    await checkSegments(page.getByTestId("home-masthead-preset-group"));
    await page.goto(`${harness.origin}/?view=apps`);
    const apps = page.locator("[data-library-apps]");
    // e2e-copy-ok: the empty library action has no data hook.
    await apps.getByRole("button", { name: "添加应用", exact: true }).tap();
    await checkSegments(
        page.locator('form.app-dialog-form [data-variant="segmented"]').first(),
    );
    await page.keyboard.press("Escape");
    await page.locator("form.app-dialog-form").waitFor({ state: "hidden" });
    assert(
        await page.locator("[data-library-apps] :focus-visible").isVisible(),
    );
    await page.setViewportSize({ width: 390, height: 844 });
    await page.locator(".appearance-picker-trigger").tap();
    await checkSegments(
        page.locator(".appearance-picker-mode:not(.appearance-picker-style)"),
    );
    const quickStyles = page.locator(".appearance-picker-style");
    await checkSegments(quickStyles);
    await quickStyles.locator('[data-picker-style="retro"]').tap();
    assertEquals((await checkSegments(quickStyles)).selected.id, "retro");
    assertEquals(
        await quickStyles
            .getByRole("radio")
            .evaluateAll((items) =>
                items.map((item) => item.getAttribute("aria-label")),
            ),
        names,
    );
    await page.keyboard.press("Escape");
    await page.locator(".appearance-picker-trigger:focus-visible").waitFor();
});

test("settings: late or failed retro fonts keep the selected full name aligned", async () => {
    await using harness = await openE2eHarness();
    for (const fail of [false, true]) {
        await using session = await openAuthenticatedPage(harness, {
            username: fail ? "style_font_error" : "style_font_late",
            plainAppearance: true,
            path: "/settings/appearance",
            contextOptions: { ...MOBILE_TOUCH, reducedMotion: "reduce" },
        });
        const { page } = session;
        const styles = page.locator(styleGroup);
        const gate = Promise.withResolvers<void>();
        await page.route("**/searcher-pixel-*.woff2", async (route) => {
            await gate.promise;
            if (fail) await route.abort();
            else await route.continue();
        });
        try {
            await styles.locator('[data-visual-style-option="retro"]').tap();
            await page.waitForFunction(() =>
                Array.from(document.fonts).some(
                    (font) =>
                        font.family.includes("Searcher Pixel") &&
                        font.status === "loading",
                ),
            );
            await page.keyboard.press("ArrowLeft");
            await page.keyboard.press("ArrowRight");
            await styles
                .locator(
                    '[data-visual-style-option="retro"][aria-checked="true"]',
                )
                .waitFor();
        } finally {
            gate.resolve();
        }
        const { selected } = await checkSegments(styles, true);
        assert(selected.focused && selected.id === "retro");
        assert(
            await page.evaluate(
                (status) =>
                    Array.from(document.fonts).some(
                        (font) =>
                            font.family.includes("Searcher Pixel") &&
                            font.status === status,
                    ),
                fail ? "error" : "loaded",
            ),
        );
    }
});

test("settings: drag across the navigation boundary and restore the selected style", async () => {
    await using harness = await openE2eHarness({ domOnly: true });
    await using session = await openAuthenticatedPage(harness, {
        username: "style_resize_user",
        plainAppearance: true,
        path: "/settings/appearance",
        contextOptions: { ...DESKTOP_1280, reducedMotion: "reduce" },
    });
    const { page } = session;
    const frame = page.locator('[data-window-id="settings"]');
    const styles = page.locator(styleGroup);
    await checkSegments(styles, true);
    await styles.locator('[data-visual-style-option="pebble"]').click();
    await page.keyboard.press("ArrowRight");
    const start = await checkSegments(styles, true);
    assertEquals(start.selected.id, "retro");
    assert(start.selected.focused);
    const edge = await centerOf(frame.locator(".window-frame__resize--e"));
    const original = await frame.evaluate((node) => node.clientWidth);
    await page.mouse.move(edge.x, edge.y);
    await page.mouse.down();
    try {
        for (const width of [769, 768, 767, 768, 769, original]) {
            await page.mouse.move(edge.x + width - original, edge.y);
            const narrow = width < 768;
            await frame
                .locator(narrow ? ".settings-back" : ".settings-nav")
                .waitFor();
            const { selected } = await checkSegments(styles, true);
            assertEquals(
                await frame.evaluate((node) => node.clientWidth),
                width,
            );
            assertEquals(
                await frame.locator(".settings-back").isVisible(),
                narrow,
            );
            assertEquals(
                await frame.locator(".settings-nav").isVisible(),
                !narrow,
            );
            assertEquals(selected.id, "retro");
            assert(selected.focused);
        }
    } finally {
        await page.mouse.up();
    }
    await frame.locator('[data-window-action="close"]').click();
    await frame.waitFor({ state: "hidden" });
    await dockItem(page, "settings").click();
    await frame
        .locator('.settings-nav-item[href="/settings/appearance"]')
        .click();
    assertEquals((await checkSegments(styles, true)).selected.id, "retro");
    const current = frame.locator('.settings-nav-item[aria-current="page"]');
    await current.click();
    await page.keyboard.press("Tab");
    await frame
        .locator(".settings-nav-item:not([aria-current]):focus-visible")
        .waitFor();
    const mode = frame.locator('[data-theme-option][aria-checked="true"]');
    await mode.click();
    await page.keyboard.press("Tab");
    await styles.locator('[aria-checked="true"]:focus-visible').waitFor();
    await page.keyboard.press("Shift+Tab");
    assert(await mode.evaluate((node) => node.matches(":focus-visible")));
    const swatches = frame.locator('[data-variant="swatch"]');
    await swatches.getByRole("radio").first().click();
    await page.keyboard.press("ArrowRight");
    assert(
        await swatches
            .getByRole("radio")
            .nth(1)
            .evaluate((node) =>
                node.matches(':focus-visible[aria-checked="true"]'),
            ),
    );
    await dockItem(page, "trash").click();
    const tabs = page.locator('[data-window-id="trash"]').getByRole("tab");
    await tabs.first().click();
    await page.keyboard.press("ArrowRight");
    assert(
        await tabs
            .nth(1)
            .evaluate((node) =>
                node.matches(':focus-visible[aria-selected="true"]'),
            ),
    );
});

test("pebble: keyboard focus stays distinct from the current Dock app in both directions", async () => {
    await using harness = await openE2eHarness();
    await using s = await openAuthenticatedPage(harness, {
        username: "dock_ring",
        contextOptions: { ...DESKTOP_1280, reducedMotion: "reduce" },
    });
    const { page, context } = s;
    const { origin } = harness;
    const home = dockItem(page, "home");
    for (const [theme, accent] of [["light", "orange"], ["dark", "rose"]]) {
        const prefs = await context.request.patch(`${origin}/api/preferences`, {
            headers: { Origin: origin },
            data: { visualStyle: "pebble", theme, accent },
        });
        assert(prefs.ok());
        await page.goto(origin);
        await page.locator(`html[data-visual-style="pebble"][data-theme="${theme}"][data-accent="${accent}"]`).waitFor();
        await home.focus();
        await checkDockFocus(dockItem(page, "apps"), "Tab");
        await checkDockFocus(home, "Shift+Tab");
        assertEquals(await home.getAttribute("data-active"), "true");
    }
});

test("pebble: reduced motion keeps the launcher key still on hover and press", async () => {
    await using harness = await openE2eHarness();
    const { origin } = harness;
    let appId = "";
    await using s = await openAuthenticatedPage(harness, {
        username: "launcher_motion",
        contextOptions: { ...DESKTOP_1280, reducedMotion: "reduce" },
        beforeGoto: async ({ context }) => {
            const prefs = await context.request.patch(origin + "/api/preferences", {
                headers: { Origin: origin },
                data: { visualStyle: "pebble" },
            });
            assert(prefs.ok());
            const app = await createWebApp(context, origin, {
                name: "静止图标",
                url: "https://launcher.test/",
            });
            appId = app.id;
        },
    });
    const { page } = s;
    await dockItem(page, "apps").click();
    const tile = page.locator(`[data-library-apps] [data-app-id="${appId}"]`);
    const glyph = tile.locator(".webapp-glyph");
    await settlePresentation(page, tile);
    const rest = await glyph.boundingBox();
    assert(rest);
    await tile.hover();
    await settlePresentation(page, tile);
    assert(await tile.evaluate((el) => el.matches(":hover")));
    assertEquals(await glyph.boundingBox(), rest);
    await page.mouse.down();
    await settlePresentation(page, tile);
    assert(await tile.evaluate((el) => el.matches(":active")));
    assertEquals(await glyph.boundingBox(), rest);
    await page.mouse.move(0, 0);
    await page.mouse.up();
});

test("workspace dock layout and touch contracts", async () => {
    await using harness = await openE2eHarness({ domOnly: true });
    const { origin } = harness;

    await runE2eStep(
        "workspace dock: desktop four edges, collapsible floating ball with refresh recovery, Mod+. shortcut, and mobile bottom isolation",
        async () => {
            await using s = await openAuthenticatedPage(harness, {
                username: "dock_layout_user",
                contextOptions: { ...DESKTOP_1280, reducedMotion: "reduce" },
            });
            const { page } = s;

            await runE2eStep("desktop four edges placement switching", async () => {
                const section = await openDockManagement(page);
                for (const edge of ["top", "left", "right", "bottom"]) {
                    await section.locator(`[data-dock-edge="${edge}"]`).click();
                    await waitForDockEdge(page, edge);
                }
                await closeDockSettings(page);
            });

            await runE2eStep(
                "floating ball persists across page reload",
                async () => {
                    await collapseDockViaMenu(page);
                    const ball = expandBall(page);
                    await ball.waitFor({ state: "visible" });
                    assertEquals(
                        await dockNav(page).count(),
                        0,
                        "dock nav unmounted or hidden while collapsed",
                    );
                    const ballStyles = await page.evaluate(() => {
                        const root = document.documentElement;
                        const prevGlass = root.dataset.glass;
                        root.dataset.glass = "clear";
                        const cs = getComputedStyle(
                            document.querySelector<HTMLElement>(".dock-ball")!,
                        );
                        const out = {
                            bgImage: cs.backgroundImage,
                            backdropFilter: cs.backdropFilter,
                            borderRadius: cs.borderRadius,
                        };
                        if (prevGlass === undefined) delete root.dataset.glass;
                        else root.dataset.glass = prevGlass;
                        return out;
                    });
                    assert(
                        ballStyles.bgImage.includes("linear-gradient"),
                        `floating ball must include --material-regular-sheen gradient, got: ${ballStyles.bgImage}`,
                    );
                    assert(
                        ballStyles.backdropFilter.includes("blur(8px)") &&
                            ballStyles.backdropFilter.includes(
                                "saturate(1.75)",
                            ),
                        `floating ball in clear tier must keep Material regular filter, got: ${ballStyles.backdropFilter}`,
                    );
                    assertEquals(ballStyles.borderRadius, "999px");

                    const waitBottomInset = (positive: boolean) =>
                        page.waitForFunction((wantPositive) => {
                            const inset = Number.parseFloat(
                                getComputedStyle(document.documentElement)
                                    .getPropertyValue("--dock-inset-bottom"),
                            );
                            return wantPositive ? inset > 0 : inset === 0;
                        }, positive);
                    await waitBottomInset(false);

                    await page.reload();
                    await ball.waitFor({ state: "visible" });
                    assertEquals(
                        await dockNav(page).count(),
                        0,
                        "dock stays collapsed after reload",
                    );

                    await ball.click();
                    await dockNav(page).waitFor({ state: "visible" });
                    await waitBottomInset(true);
                    assertEquals(
                        await dockItem(page, "home").isVisible(),
                        true,
                    );

                    for (const key of ["Enter", " "] as const) {
                        await collapseDockViaMenu(page);
                        await ball.waitFor({ state: "visible" });
                        await ball.focus();
                        await page.keyboard.press(key);
                        await dockNav(page).waitFor({ state: "visible" });
                        await ball.waitFor({ state: "detached" });
                    }
                },
            );

            await runE2eStep(
                "Mod+. expands and focuses dock without opening any panels",
                async () => {
                    await collapseDockViaMenu(page);
                    await expandBall(page).waitFor({ state: "visible" });
                    await page.locator("#search-query").focus();
                    await page.keyboard.press("Control+.");
                    await dockNav(page).waitFor({ state: "visible" });
                    await page.waitForFunction(() => {
                        const nav = document.querySelector("nav.dock-bar");
                        return Boolean(nav && nav.contains(document.activeElement));
                    });
                    assertEquals(
                        await page.locator("[data-library]").count(),
                        0,
                        "Mod+. must not open workspace panels",
                    );
                    assertEquals(new URL(page.url()).pathname, "/");
                    assertEquals(
                        new URL(page.url()).searchParams.has("view"),
                        false,
                    );
                },
            );

            await runE2eStep(
                "mobile viewport locks dock to bottom without overwriting desktop layout",
                async () => {
                    await setDockEdgeViaManagement(page, "left");
                    await waitForDockEdge(page, "left");
                    await page.setViewportSize({ width: 390, height: 844 });
                    await waitForDockEdge(page, "bottom");
                    await page.setViewportSize({ width: 1280, height: 800 });
                    await waitForDockEdge(page, "left");
                },
            );
        },
    );

    await runE2eStep(
        "workspace dock: four saved edges survive the 767/768 boundary with reachable overflow and matching insets",
        async () => {
            await using s = await openAuthenticatedPage(harness, {
                username: "dock_boundary_user",
                plainAppearance: true,
                contextOptions: {
                    viewport: { width: 1440, height: 900 },
                    reducedMotion: "reduce",
                },
                beforeGoto: async ({ context }) => {
                    const appIds: string[] = [];
                    for (let i = 1; i <= 16; i++) {
                        const pinned = await createWebApp(context, origin, {
                            name: `Boundary App ${i}`,
                            url: `https://boundary-${i}.example.test/`,
                        });
                        appIds.push(pinned.id);
                    }
                    await patchDockPrefs(context, origin, {
                        systemOrder: [
                            "notes",
                            "home",
                            "apps",
                            "ai",
                            "settings",
                            "trash",
                        ],
                        hiddenSystemIds: ["ai"],
                        appIds,
                    });
                },
            });
            const { page } = s;
            await dockNav(page).waitFor({ state: "visible" });

            for (
                const savedEdge of [
                    "top",
                    "bottom",
                    "left",
                    "right",
                ] as const
            ) {
                await page.setViewportSize({ width: 1440, height: 900 });
                await setDockEdgeViaManagement(page, savedEdge);

                for (const width of [1440, 767, 768]) {
                    if (width !== 1440)
                        await page.setViewportSize({ width, height: 900 });
                    // Verify reload persistence at the narrow boundary once (on "left") instead of all 4 edges.
                    if (width === 767 && savedEdge === "left") {
                        await page.reload();
                    }
                    const edge = width < 768 ? "bottom" : savedEdge;
                    await page.waitForFunction((expectedEdge) => {
                        const dock = document.querySelector<HTMLElement>(
                            ".dock-container",
                        );
                        const shell = document.querySelector<HTMLElement>(
                            ".app-shell",
                        );
                        if (
                            !dock || dock.dataset.edge !== expectedEdge ||
                            shell?.dataset.dockEdge !== expectedEdge
                        ) return false;
                        const r = dock.getBoundingClientRect();
                        const expectedInset = {
                            top: r.bottom,
                            right: innerWidth - r.left,
                            bottom: innerHeight - r.top,
                            left: r.right,
                        }[expectedEdge];
                        const actualInset = Number.parseFloat(
                            getComputedStyle(document.documentElement)
                                .getPropertyValue(
                                    `--dock-inset-${expectedEdge}`,
                                ),
                        );
                        return Math.abs(actualInset - expectedInset) < 1;
                    }, edge);

                    const geometry = await page.evaluate(() => {
                        const dock = document.querySelector<HTMLElement>(
                            ".dock-container",
                        )!;
                        const r = dock.getBoundingClientRect();
                        const root = getComputedStyle(document.documentElement);
                        return {
                            gaps: {
                                top: r.top,
                                right: innerWidth - r.right,
                                bottom: innerHeight - r.bottom,
                                left: r.left,
                            },
                            insets: Object.fromEntries(
                                ["top", "right", "bottom", "left"].map((e) => [
                                    e,
                                    Number.parseFloat(
                                        root.getPropertyValue(
                                            `--dock-inset-${e}`,
                                        ),
                                    ),
                                ]),
                            ),
                            systemIds: Array.from(
                                dock.querySelectorAll<HTMLElement>(
                                    "[data-dock-id]",
                                ),
                                (item) => item.dataset.dockId,
                            ),
                        };
                    });
                    assert(
                        geometry.gaps[edge] >= 0 && geometry.gaps[edge] <= 16,
                        `${width}px ${edge} dock must remain against its edge`,
                    );
                    for (
                        const other of [
                            "top",
                            "right",
                            "bottom",
                            "left",
                        ] as const
                    ) {
                        if (other !== edge) {
                            assertEquals(geometry.insets[other], 0);
                        }
                    }
                    assertEquals(geometry.systemIds, [
                        "notes",
                        "home",
                        "apps",
                        "settings",
                        "trash",
                    ]);

                    const apps = dockNav(page).locator(".dock-group--apps");
                    const vertical = edge === "left" || edge === "right";
                    const overflow = await apps.evaluate((group) => {
                        const { scrollWidth, scrollHeight } = group;
                        const width = scrollWidth - group.clientWidth;
                        const height = scrollHeight - group.clientHeight;
                        group.scrollLeft = scrollWidth;
                        group.scrollTop = scrollHeight;
                        return { width, height };
                    });
                    assert(
                        (vertical ? overflow.height : overflow.width) > 0,
                        `${width}px ${edge} pinned apps must overflow on the dock axis`,
                    );
                    await page.waitForFunction(() => {
                        const group = document.querySelector(
                            ".dock-group--apps",
                        );
                        return group?.hasAttribute("data-overflow-start") &&
                            !group.hasAttribute("data-overflow-end");
                    });
                    const overhang = await apps.evaluate((group, vertical) => {
                        const items = group.querySelectorAll("[data-dock-app-id]");
                        const last = items[items.length - 1].getBoundingClientRect();
                        const bounds = group.getBoundingClientRect();
                        return vertical
                            ? last.bottom - bounds.bottom
                            : last.right - bounds.right;
                    }, vertical);
                    assert(
                        overhang <= 1,
                        `${width}px ${edge} last pinned app must be reachable`,
                    );
                }
            }
        },
    );

    // 2.1.1 (#370 B5): the collapsed ball's drag has a keyboard path and position menu.
    await runE2eStep(
        "workspace dock: desktop floating ball keyboard movement and position menu persistence",
        async () => {
            await using s = await openAuthenticatedPage(harness, {
                username: "dock_ball_desktop_user",
                plainAppearance: true,
                contextOptions: {
                    viewport: { width: 1440, height: 900 },
                    reducedMotion: "reduce",
                },
            });
            const { page } = s;
            await collapseDockViaMenu(page);
            const ball = expandBall(page);
            await ball.waitFor({ state: "visible" });
            const place = () =>
                ball.evaluate(async (element) => {
                    await Promise.all(
                        element.getAnimations().map((a) => a.finished),
                    );
                    return {
                        side: element.getAttribute("data-ball-side"),
                        top: Math.round(element.getBoundingClientRect().top),
                    };
                });
            await ball.focus();
            const start = await place();

            await page.keyboard.press("ArrowUp");
            await page.keyboard.press("ArrowUp");
            await page.waitForFunction(
                (top) =>
                    document.querySelector(".dock-ball")!
                        .getBoundingClientRect().top < top,
                start.top,
            );
            const flipped = start.side === "left" ? "right" : "left";
            await page.keyboard.press(
                flipped === "left" ? "ArrowLeft" : "ArrowRight",
            );
            await page.waitForFunction(
                (side) =>
                    document.querySelector(".dock-ball")?.getAttribute(
                        "data-ball-side",
                    ) === side,
                flipped,
            );
            const moved = await place();
            assert(moved.top < start.top, JSON.stringify({ start, moved }));
            assert(await ball.isVisible());

            await waitForClientState(page, [`"ballSide":"${flipped}"`]);
            await page.reload();
            await ball.waitFor({ state: "visible" });
            assertEquals(await place(), moved);

            // Position menu changes side and height and persists.
            const menu = page.locator('[role="menu"]:has([data-ball-side])');
            const openMenu = async () => {
                await ball.click({ button: "right" });
                await menu.waitFor({ state: "visible" });
            };
            const sideRadio = (side: "left" | "right") =>
                menu.locator(`[data-ball-side="${side}"]`);
            const yRadio = (value: "0" | "0.5" | "1") =>
                menu.locator(`[data-ball-y="${value}"]`);
            const ballTop = () =>
                ball.evaluate((el) => el.getBoundingClientRect().top);

            await openMenu();
            assertEquals(
                await sideRadio(flipped as "left" | "right").getAttribute(
                    "aria-checked",
                ),
                "true",
            );
            const targetSide = flipped === "right" ? "left" : "right";
            await sideRadio(targetSide).click();
            assertEquals(await ball.getAttribute("data-ball-side"), targetSide);

            await openMenu();
            assertEquals(
                await sideRadio(targetSide).getAttribute("aria-checked"),
                "true",
            );
            await yRadio("0").click();
            const upper = await ballTop();

            await openMenu();
            assertEquals(
                await yRadio("0").getAttribute("aria-checked"),
                "true",
            );
            await yRadio("1").click();
            const lower = await ballTop();
            assert(lower > upper, JSON.stringify({ upper, lower }));

            await waitForClientState(page, [
                `"ballSide":"${targetSide}"`,
                '"ballY":1',
            ]);
            await page.reload();
            await ball.waitFor({ state: "visible" });
            assertEquals(await ball.getAttribute("data-ball-side"), targetSide);
            assertEquals(await ballTop(), lower);

            await openMenu();
            assertEquals(
                await yRadio("1").getAttribute("aria-checked"),
                "true",
            );
            await yRadio("0.5").click();
            const middle = await ballTop();
            assert(
                middle > upper && middle < lower,
                JSON.stringify({ upper, middle, lower }),
            );
        },
    );

    await runE2eStep(
        "workspace dock: mobile floating ball tap isolation and touch long-press position menu",
        async () => {
            await using s = await openAuthenticatedPage(harness, {
                username: "dock_ball_mobile_user",
                plainAppearance: true,
                contextOptions: MOBILE_TOUCH,
            });
            const { page, context } = s;
            await collapseDockViaMenu(page);
            const ball = expandBall(page);
            await ball.waitFor({ state: "visible" });
            await page.evaluate(() => {
                const targets: boolean[] = [];
                Object.assign(globalThis, { __ballClickTargets: targets });
                document.addEventListener("click", (event) => {
                    targets.push(
                        event.target instanceof Element &&
                            event.target.closest(".dock-ball") !== null,
                    );
                }, { capture: true });
            });
            await ball.tap();
            await dockNav(page).waitFor({ state: "visible" });
            assertEquals(
                await page.evaluate(() =>
                    (globalThis as unknown as { __ballClickTargets: boolean[] })
                        .__ballClickTargets
                ),
                [true],
            );

            // Re-collapse and test touch long press opening position menu.
            await collapseDockViaMenu(page);
            await ball.waitFor({ state: "visible" });
            const session = await context.newCDPSession(page);
            await dispatchTouch(session, "touchStart", await centerOf(ball));
            await page.waitForTimeout(320);
            await dispatchTouch(session, "touchEnd");
            const menu = page.locator('[role="menu"]:has([data-ball-side])');
            await menu.waitFor({ state: "visible" });
            await menu.locator('[data-ball-side="right"]').tap();
            assertEquals(await ball.getAttribute("data-ball-side"), "right");
            assert(await ball.isVisible());
        },
    );

    await runE2eStep(
        "workspace dock: touch drag, long-press actions, and overflow management",
        async () => {
            let app1!: { id: string; name: string };
            let app2!: { id: string; name: string };
            await using s = await openAuthenticatedPage(harness, {
                username: "dock_touch_drag_user",
                plainAppearance: true,
                contextOptions: {
                    viewport: { width: 600, height: 844 },
                    hasTouch: true,
                    isMobile: true,
                },
                beforeGoto: async ({ context }) => {
                    app1 = await createWebApp(context, origin, {
                        name: "Touch Alpha",
                        url: "https://touch-alpha.test/",
                    });
                    app2 = await createWebApp(context, origin, {
                        name: "Touch Beta",
                        url: "https://touch-beta.test/",
                    });
                    await patchDockPrefs(context, origin, {
                        systemOrder: DEFAULT_SYSTEM_ORDER,
                        appIds: [app1.id, app2.id],
                    });
                },
            });
            const { page, context: touchContext } = s;
            let unexpectedPopups = 0;
            page.on("popup", () => unexpectedPopups++);

            await dockNav(page).waitFor({ state: "visible" });
            const btn1 = dockAppButton(page, "Touch Alpha");
            const btn2 = dockAppButton(page, "Touch Beta");
            await btn1.waitFor({ state: "visible" });
            await btn2.waitFor({ state: "visible" });
            // Wait for lazy WorkspaceDockDnd portal upgrade so the buttons do
            // not remount between boundingBox() and touchStart and drag
            // listeners are attached.
            await page.locator(
                `nav.dock-bar button[data-dock-app-id="${app1.id}"][aria-roledescription="sortable"]`,
            ).waitFor({ state: "visible" });
            await page.locator(
                `nav.dock-bar button[data-dock-app-id="${app2.id}"][aria-roledescription="sortable"]`,
            ).waitFor({ state: "visible" });

            const session = await touchContext.newCDPSession(page);
            const start = await centerOf(btn1);
            const end = await centerOf(btn2);
            await dispatchTouch(session, "touchStart", start);
            await page.waitForTimeout(320);
            for (let i = 1; i <= 6; i++) {
                await dispatchTouch(session, "touchMove", {
                    x: start.x + ((end.x - start.x) * i) / 6,
                    y: start.y + ((end.y - start.y) * i) / 6,
                });
                await page.waitForTimeout(25);
            }
            await dispatchTouch(session, "touchEnd");

            await waitForDockOrder(page, "data-dock-app-id", [
                app2.id,
                app1.id,
            ]);
            await page.waitForTimeout(300);
            assertEquals(
                await page.locator("[data-dock-item-menu]").count(),
                0,
            );
            assertEquals(unexpectedPopups, 0);

            const returned = await centerOf(btn2);
            await dispatchTouch(session, "touchStart", returned);
            await page.waitForTimeout(320);
            await dispatchTouch(session, "touchMove", {
                x: returned.x + 20,
                y: returned.y,
            });
            await page.waitForTimeout(25);
            await dispatchTouch(session, "touchMove", returned);
            await dispatchTouch(session, "touchEnd");
            await page.waitForTimeout(300);
            assertEquals(
                await page.locator("[data-dock-item-menu]").count(),
                0,
            );
            assertEquals(unexpectedPopups, 0);

            const longPress = async (target: Locator) => {
                await dispatchTouch(
                    session,
                    "touchStart",
                    await centerOf(target),
                );
                await page.waitForTimeout(320);
                await dispatchTouch(session, "touchEnd");
                await page.locator("[data-dock-item-menu]").waitFor({
                    state: "visible",
                });
            };

            await longPress(btn2);
            await page.locator('[data-dock-action="move-next"]').tap();
            await waitForDockOrder(page, "data-dock-app-id", [
                app1.id,
                app2.id,
            ]);

            await longPress(btn2);
            await page.locator('[data-dock-action="unpin"]').tap();
            await btn2.waitFor({ state: "detached" });
            await waitForAppUnpinned(page, app2.id);

            const appsRes = await touchContext.request.get(
                `${origin}/api/webapps`,
            );
            assert(appsRes.ok());
            const allApps = (await appsRes.json()).data as Array<
                { id: string }
            >;
            assert(
                allApps.some((item) => item.id === app2.id),
                "unpinning must not delete the app",
            );
            assertEquals(unexpectedPopups, 0);

            await longPress(dockItem(page, "notes"));
            assertEquals(
                await page.locator('[data-dock-action="unpin"]').count(),
                0,
            );
            await page.locator('[data-dock-action="move-prev"]').tap();
            await waitForDockOrder(page, "data-dock-id", [
                "home",
                "notes",
                "apps",
                "ai",
                "settings",
                "trash",
            ]);

            const extraApps = [];
            for (let i = 0; i < 3; i++) {
                extraApps.push(
                    await createWebApp(touchContext, origin, {
                        name: `Overflow ${i}`,
                        url: `https://overflow-${i}.example.test/`,
                    }),
                );
            }
            await patchDockPrefs(touchContext, origin, {
                appIds: [app1.id, ...extraApps.map((item) => item.id)],
            });
            await page.setViewportSize({ width: 390, height: 844 });
            await page.reload();
            await dockNav(page).waitFor({ state: "visible" });
            assertEquals(
                await dockOptionsMenu(page).count(),
                0,
                "mobile dock must not render persistent more button",
            );
            await page.waitForFunction(() =>
                document.querySelector(".dock-group--apps")?.hasAttribute(
                    "data-overflow-end",
                )
            );
            await page.locator(
                'nav.dock-bar button[data-dock-id="home"][aria-roledescription="sortable"]',
            ).waitFor({ state: "visible" });
            await longPress(dockItem(page, "home"));
            await page.locator('[data-dock-action="open-options"]').tap();
            await page.locator(`[data-dock-overflow-app="${extraApps[2].id}"]`)
                .tap();
            await page.locator('[data-dock-action="unpin"]').tap();
            await waitForAppUnpinned(page, extraApps[2].id);

            // 390x844 mobile overflow: 5 visible system items + 6 pinned apps must guarantee
            // at least 3 full system slots (3 * 44 + 2 * 4 = 140px) and reclaim space for 4 apps.
            const moreApps = [];
            for (let i = 0; i < 3; i++) {
                moreApps.push(
                    await createWebApp(touchContext, origin, {
                        name: `Overflow Extra ${i}`,
                        url: `https://overflow-extra-${i}.example.test/`,
                    }),
                );
            }
            await patchDockPrefs(touchContext, origin, {
                hiddenSystemIds: ["trash"],
                appIds: [
                    app1.id,
                    extraApps[0].id,
                    extraApps[1].id,
                    ...moreApps.map((item) => item.id),
                ],
            });
            await page.setViewportSize({ width: 390, height: 844 });
            await page.reload();
            await dockNav(page).waitFor({ state: "visible" });
            await page.waitForFunction(() =>
                document.querySelector(".dock-group--system")?.hasAttribute(
                    "data-overflow-end",
                )
            );
            const snapped = await page.evaluate(() => {
                const sys = document.querySelector<HTMLElement>(
                    ".dock-group--system",
                )!;
                const apps = document.querySelector<HTMLElement>(
                    ".dock-group--apps",
                )!;
                const firstSys = sys.querySelector<HTMLElement>(
                    ".dock-item--system",
                )!;
                const itemSize = firstSys.offsetWidth;
                const gap = parseFloat(getComputedStyle(sys).columnGap) ||
                    parseFloat(getComputedStyle(sys).gap) || 4;
                return {
                    sysWidth: Math.round(sys.getBoundingClientRect().width),
                    appsWidth: Math.round(apps.getBoundingClientRect().width),
                    itemSize,
                    gap,
                    sysOverflowEnd: sys.hasAttribute("data-overflow-end"),
                    appsOverflowEnd: apps.hasAttribute("data-overflow-end"),
                };
            });
            assertEquals(
                snapped.sysWidth,
                3 * snapped.itemSize + 2 * snapped.gap,
                `expected 3 whole-slot system width, got ${
                    JSON.stringify(snapped)
                }`,
            );
            assert(
                snapped.appsWidth >= 4 * snapped.itemSize + 3 * snapped.gap,
                `reclaimed space without more button should fit 4 pinned apps, got ${
                    JSON.stringify(snapped)
                }`,
            );
            assert(snapped.sysOverflowEnd);
            assert(snapped.appsOverflowEnd);

            // Activating an overflowed 5th system entry scrolls it into the visible system group.
            await page.goto(`${origin}/settings/general`);
            await dockNav(page).waitFor({ state: "visible" });
            await page.waitForFunction(() => {
                const sys = document.querySelector<HTMLElement>(
                    ".dock-group--system",
                );
                const settingsBtn = sys?.querySelector<HTMLElement>(
                    '[data-dock-id="settings"]',
                );
                if (!sys || !settingsBtn) return false;
                const sr = sys.getBoundingClientRect();
                const br = settingsBtn.getBoundingClientRect();
                return br.left >= sr.left - 1 && br.right <= sr.right + 1;
            });
        },
    );
});
