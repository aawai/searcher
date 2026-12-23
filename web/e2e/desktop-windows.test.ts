import { assert, assertEquals } from "@std/assert";
import type {
    BrowserContext,
    BrowserContextOptions,
    Locator,
    Page,
} from "playwright";
import { type RectBox, settleAnimations } from "./helpers/browser.ts";
import {
    dockItem,
    setDockEdgeViaManagement,
    windowFrame,
} from "./helpers/dock.ts";
import { highlightMenuItemBySelector } from "./helpers/menu.ts";
import {
    apiRequest,
    loginAndVisit,
    openE2eHarness,
} from "./helpers/production-app.ts";
import { hitSize } from "./helpers/touch-target.ts";

const DESKTOP: BrowserContextOptions = {
    viewport: { width: 1440, height: 900 },
};

/** The free-window work area: viewport minus `--window-margin`, topbar and the Dock. */
function workArea(page: Page): Promise<RectBox & { margin: number }> {
    return page.evaluate(() => {
        const styles = getComputedStyle(document.documentElement);
        const margin = parseFloat(styles.getPropertyValue("--window-margin"));
        const topbarGap = parseFloat(styles.getPropertyValue("--space-2"));
        let left = margin, right = innerWidth - margin;
        let top = margin, bottom = innerHeight - margin;
        const topbar = document.querySelector<HTMLElement>(".topbar");
        if (topbar) {
            const topbarRect = topbar.getBoundingClientRect();
            if (
                topbarRect.width && topbarRect.height &&
                getComputedStyle(topbar).visibility !== "hidden"
            ) top = Math.max(top, topbarRect.bottom + topbarGap);
        }
        const dock = document.querySelector<HTMLElement>(
            ".dock-container:not([inert])",
        )!;
        const rect = dock.getBoundingClientRect();
        const edge = dock.dataset.edge;
        if (edge === "left") left = Math.max(left, rect.right + margin);
        if (edge === "right") right = Math.min(right, rect.left - margin);
        if (edge === "top") top = Math.max(top, rect.bottom + margin);
        if (edge === "bottom") bottom = Math.min(bottom, rect.top - margin);
        return {
            margin,
            x: left,
            y: top,
            width: right - left,
            height: bottom - top,
        };
    });
}

async function waitForFrame(page: Page, id: string, expected: RectBox) {
    try {
        await page.waitForFunction(([id, expected]) => {
            const rect = document.querySelector(`[data-window-id="${id}"]`)
                ?.getBoundingClientRect();
            return rect && rect.width > 0 &&
                (["x", "y", "width", "height"] as const).every((key) =>
                    Math.abs(rect[key] - expected[key]) < 0.5
                );
        }, [id, expected] as const);
    } catch (error) {
        const actual = await windowFrame(page, id).boundingBox();
        throw new Error(
            `${id} frame ${JSON.stringify(actual)} ≠ ${
                JSON.stringify(expected)
            }`,
            { cause: error },
        );
    }
}

type WindowPresetAction = "left" | "right" | "center" | "default";
type WindowOpAction =
    | "move"
    | "resize-n"
    | "resize-s"
    | "resize-w"
    | "resize-e";

async function choosePreset(
    page: Page,
    frame: Locator,
    action: WindowPresetAction | WindowOpAction,
    waitClosed = false,
) {
    const trigger = frame.locator("[data-window-menu]");
    await trigger.click();
    if (action === "move" || action.startsWith("resize-")) {
        await page.locator('[data-window-submenu="move-resize"]').click();
        await page.locator(`[data-window-op="${action}"]`).click();
    } else {
        await page.locator(`[data-window-preset="${action}"]`).click();
    }
    if (waitClosed) {
        await page.waitForFunction(() =>
            !document.querySelector(
                '[data-window-id="settings"] [data-window-menu]',
            )
                ?.getAttribute("aria-expanded")?.includes("true")
        );
    }
}

const isFocused = (locator: Locator) =>
    locator.evaluate((node) => document.activeElement === node);

Deno.test("desktop windows contracts", async (t) => {
    await using harness = await openE2eHarness();
    const { app, origin } = harness;

    const withUser = <T>(
        username: string,
        path: string,
        fn: (page: Page, context: BrowserContext) => Promise<T>,
        options: BrowserContextOptions = DESKTOP,
    ) => harness.withPage(options, async (page, context) => {
        const user = await app.seedAskFixtureUser({ username });
        await loginAndVisit(page, origin, path, user);
        return await fn(page, context);
    });

    await t.step(
        "C1 窗口保留局部路由与内容，返回桌面后可恢复，关闭后重建",
        () =>
            withUser("dw_step_1", "/", async (page) => {
                const settings = windowFrame(page, "settings");
                const trash = windowFrame(page, "trash");
                const homeDock = dockItem(page, "home");

                await dockItem(page, "settings").click();
                await settings.locator('a[href="/settings/appearance"]')
                    .click();
                await page.waitForURL(`${origin}/settings/appearance`);
                await dockItem(page, "trash").click();
                await page.waitForURL(`${origin}/trash`);
                // e2e-copy-ok: legacy UI control pending dedicated hook
                await trash.getByRole("tab", { name: /文档/ }).click();
                assert(await settings.isVisible());

                await trash.locator('[data-window-action="minimize"]')
                    .click();
                await page.waitForURL(`${origin}/settings/appearance`);
                await trash.waitFor({ state: "hidden" });

                await dockItem(page, "trash").click();
                await page.waitForURL(`${origin}/trash`);
                assertEquals(
                    // e2e-copy-ok: legacy UI control pending dedicated hook
                    await trash.getByRole("tab", { name: /文档/ }).getAttribute(
                        "aria-selected",
                    ),
                    "true",
                );

                const assertReturnedHome = async () => {
                    await page.waitForURL(`${origin}/`);
                    await page.waitForFunction(() =>
                        document.activeElement?.id !== "search-query"
                    );
                    assertEquals(await isFocused(homeDock), true);
                    await trash.waitFor({ state: "hidden" });
                    await settings.waitFor({ state: "hidden" });
                };

                await homeDock.click();
                await page.waitForURL(`${origin}/`);
                await page.waitForFunction(() =>
                    document.activeElement?.id !== "search-query"
                );
                assertEquals(await isFocused(homeDock), true);
                // Keyboard navigation from the dock does not jump to search query.
                await page.keyboard.press("Tab");
                assertEquals(
                    await page.evaluate(() =>
                        document.activeElement?.id === "search-query"
                    ),
                    false,
                );
                await page.keyboard.press("Shift+Tab");
                assertEquals(await isFocused(homeDock), true);
                await trash.waitFor({ state: "hidden" });
                await settings.waitFor({ state: "hidden" });

                // Re-open trash and verify returning to desktop via keyboard activation
                await dockItem(page, "trash").click();
                await page.waitForURL(`${origin}/trash`);
                await page.waitForFunction(() =>
                    document.querySelector('[data-window-id="trash"]')
                        ?.contains(document.activeElement)
                );
                await homeDock.focus();
                await page.keyboard.press("Enter");
                await assertReturnedHome();

                await dockItem(page, "trash").click();
                await page.waitForURL(`${origin}/trash`);
                assertEquals(
                    // e2e-copy-ok: legacy UI control pending dedicated hook
                    await trash.getByRole("tab", { name: /文档/ }).getAttribute(
                        "aria-selected",
                    ),
                    "true",
                );
                await trash.locator('[data-window-action="close"]').click();
                await page.waitForURL(`${origin}/`);
                await dockItem(page, "trash").click();
                await page.waitForURL(`${origin}/trash`);
                assertEquals(
                    // e2e-copy-ok: legacy UI control pending dedicated hook
                    await trash.getByRole("tab", { name: /应用/ }).getAttribute(
                        "aria-selected",
                    ),
                    "true",
                );
            }),
    );

    await t.step(
        "应用窗口的打开控件隐藏后，关闭窗口聚焦首页标志而非搜索框",
        () =>
            withUser("dw_step_2", "/", async (page) => {
                const opener = dockItem(page, "apps");
                const frame = windowFrame(page, "apps");
                await opener.click();
                await frame.waitFor({ state: "visible" });
                await opener.evaluate((el) => {
                    (el as HTMLElement).style.display = "none";
                });
                await frame.locator('[data-window-action="close"]').click();
                await page.waitForURL(`${origin}/`);
                await page.waitForFunction(() =>
                    document.activeElement ===
                        document.querySelector(".wordmark-small")
                );
            }),
    );

    await t.step(
        "设置窗口首次切到账户与安全不经过加载占位，顶栏不随窗口变化",
        () =>
            withUser("dw_step_3", "/", async (page) => {
                const topActions = () =>
                    page.locator(".top-actions > a, .top-actions > button")
                        .evaluateAll((els) =>
                            els.map((el) => el.getAttribute("aria-label"))
                        );
                const home = await topActions();
                for (const id of ["apps", "notes", "ai", "trash", "settings"]) {
                    await dockItem(page, id).click();
                    await windowFrame(page, id).waitFor();
                    assertEquals(await topActions(), home, `${id} window`);
                }

                const settings = windowFrame(page, "settings");
                await settings.locator('a[href="/settings/appearance"]')
                    .click();
                await page.waitForURL(`${origin}/settings/appearance`);
                await page.evaluate(() => {
                    const seen: string[] = [];
                    Object.assign(globalThis, { __settingsSeen: seen });
                    const win = document.querySelector(
                        '[data-window-id="settings"]',
                    )!;
                    new MutationObserver(() => {
                        if (
                            win.querySelector(
                                '[data-testid="route-loading-fallback"]',
                            )
                        ) seen.push("fallback");
                        if (win.textContent?.includes("暂无活跃设备记录")) {
                            seen.push("empty devices");
                        }
                        if (win.textContent?.includes("页面不存在")) {
                            seen.push("not-found");
                        }
                    }).observe(win, {
                        childList: true,
                        subtree: true,
                        characterData: true,
                    });
                });
                await settings.locator(
                    '[data-nav="settings"] a[href="/account"]',
                )
                    .click();
                await settings.locator(".account-device-list").waitFor();
                // Closing the settings window must keep its section during exit
                // instead of flashing the 404 screen after the URL leaves settings.
                await settings.locator('[data-window-action="close"]')
                    .click();
                await settings.waitFor({ state: "hidden" });
                assertEquals(
                    await page.evaluate(() =>
                        (globalThis as unknown as { __settingsSeen: string[] })
                            .__settingsSeen
                    ),
                    [],
                );
            }),
    );

    await t.step(
        "窗口键盘操作可移动、取消，并调整所选边",
        () =>
            withUser("dw_step_4", "/settings/appearance", async (page) => {
                const frame = windowFrame(page, "settings");
                await frame.waitFor({ state: "visible" });
                await settleAnimations(page, '[data-window-id="settings"]');
                const before = await frame.boundingBox();
                assert(before);

                await choosePreset(page, frame, "move", true);
                await page.keyboard.press("ArrowRight");
                await page.waitForFunction(
                    (x) =>
                        document.querySelector('[data-window-id="settings"]')!
                            .getBoundingClientRect().x > x,
                    before.x,
                );
                await page.keyboard.press("Escape");
                await page.waitForFunction(
                    (x) =>
                        document.querySelector('[data-window-id="settings"]')!
                            .getBoundingClientRect().x === x,
                    before.x,
                );

                await choosePreset(page, frame, "resize-w", true);
                await page.keyboard.press("ArrowRight");
                await page.waitForFunction(
                    (width) =>
                        document.querySelector('[data-window-id="settings"]')!
                            .getBoundingClientRect().width < width,
                    before.width,
                );
                await page.keyboard.press("Enter");
                const resized = await frame.boundingBox();
                assert(
                    resized && resized.x > before.x &&
                        resized.width < before.width,
                );

                await choosePreset(page, frame, "resize-w");
                // e2e-copy-ok: explicit a11y/label contract assertion
                const wallpaper = frame.getByRole("textbox", {
                    name: "壁纸来源",
                });
                await wallpaper.fill("https://example.com/image");
                await wallpaper.press("End");
                await wallpaper.press("ArrowLeft");
                assertEquals(
                    await wallpaper.evaluate((el: HTMLInputElement) =>
                        el.selectionStart
                    ),
                    "https://example.com/image".length - 1,
                );
                assertEquals((await frame.boundingBox())?.width, resized.width);
                await frame.locator(
                    '[data-window-operation-bar] [data-window-op-action="cancel"]',
                ).click();
            }),
    );

    await t.step("粗指针可通过窗口菜单拖动调整尺寸并取消或完成", () =>
        withUser(
            "dw_step_5",
            "/settings/appearance",
            async (page, context) => {
                const frame = windowFrame(page, "settings");
                await frame.waitFor({ state: "visible" });
                await settleAnimations(page, '[data-window-id="settings"]');
                const before = await frame.boundingBox();
                assert(before);

                const cdp = await context.newCDPSession(page);
                const drag = async (
                    x: number,
                    y: number,
                    dx: number,
                    cancel = false,
                ) => {
                    await cdp.send("Input.dispatchTouchEvent", {
                        type: "touchStart",
                        touchPoints: [{ x, y, id: 1 }],
                    });
                    await cdp.send("Input.dispatchTouchEvent", {
                        type: "touchMove",
                        touchPoints: [{ x: x + dx, y, id: 1 }],
                    });
                    await page.waitForFunction(
                        (width) =>
                            document.querySelector(
                                '[data-window-id="settings"]',
                            )!.getBoundingClientRect().width < width,
                        before.width,
                    );
                    await cdp.send("Input.dispatchTouchEvent", {
                        type: cancel ? "touchCancel" : "touchEnd",
                        touchPoints: [],
                    });
                };
                const beginResize = async () => {
                    await frame.locator("[data-window-menu]").tap();
                    await page.locator('[data-window-submenu="move-resize"]')
                        .tap();
                    await page.locator('[data-window-op="resize-w"]').tap();
                    await frame.locator("[data-window-operation-bar]")
                        .waitFor();
                };

                await beginResize();
                for (const action of ["cancel", "confirm"] as const) {
                    const size = await hitSize(
                        frame.locator(
                            `[data-window-operation-bar] [data-window-op-action="${action}"]`,
                        ),
                    );
                    assert(
                        size.width >= 44 && size.height >= 44,
                        JSON.stringify(size),
                    );
                }
                await frame.locator(
                    '[data-window-operation-bar] [data-window-op-action="cancel"]',
                ).tap();
                await frame.locator("[data-window-operation-bar]").waitFor({
                    state: "detached",
                });

                await beginResize();
                await drag(before.x + 60, before.y + 22, 48, true);
                await page.waitForFunction(
                    ({ x, width }) => {
                        const bounds = document.querySelector(
                            '[data-window-id="settings"]',
                        )!.getBoundingClientRect();
                        return bounds.x === x && bounds.width === width;
                    },
                    { x: before.x, width: before.width },
                );
                const canceled = await frame.boundingBox();
                assert(
                    canceled && canceled.x === before.x &&
                        canceled.width === before.width,
                );

                await page.reload();
                await frame.waitFor({ state: "visible" });
                await beginResize();
                await drag(before.x + 60, before.y + 22, 300);
                await frame.locator("[data-window-operation-bar]").waitFor({
                    state: "detached",
                });
                const completed = await frame.boundingBox();
                assert(
                    completed && completed.x > before.x &&
                        completed.width < before.width,
                );

                // e2e-copy-ok: explicit a11y/label contract assertion
                const swatches = frame.getByRole("radiogroup", {
                    name: "强调色",
                }).getByRole("radio");
                const rows = await swatches.evaluateAll((items) => {
                    const counts = new Map<number, number>();
                    for (const item of items) {
                        const top = Math.round(
                            item.getBoundingClientRect().top,
                        );
                        counts.set(top, (counts.get(top) ?? 0) + 1);
                    }
                    return [...counts.values()];
                });
                assertEquals(rows, [7]);
                await swatches.nth(3).focus();
                await page.keyboard.press("ArrowRight");
                assertEquals(await isFocused(swatches.nth(4)), true);

                // e2e-copy-ok: explicit a11y/label contract assertion
                await frame.getByRole("radiogroup", {
                    name: "视觉风格",
                }).waitFor({ state: "visible" });
                // e2e-copy-ok: explicit a11y/label contract assertion
                await frame.getByRole("switch", {
                    name: "高对比度",
                }).waitFor({ state: "visible" });

                await frame.locator("[data-appearance-advanced-toggle]")
                    .click();
                const advancedSection = frame.locator(
                    "#settings-appearance-advanced-options",
                );
                await advancedSection.waitFor({ state: "visible" });
                // e2e-copy-ok: explicit a11y/label contract assertion
                await advancedSection.getByRole("switch", {
                    name: "通透玻璃",
                }).waitFor({ state: "visible" });
                // e2e-copy-ok: explicit a11y/label contract assertion
                await advancedSection.getByRole("radiogroup", {
                    name: "标签图标",
                }).waitFor({ state: "visible" });
            },
            { ...DESKTOP, hasTouch: true, isMobile: true },
        ));

    await t.step(
        "窗口位置预设：居中、左右半屏与默认大小避开四边任务栏并成为记忆位置",
        () =>
            withUser("dw_step_6", "/settings/appearance", async (page) => {
                const frame = windowFrame(page, "settings");
                await frame.waitFor({ state: "visible" });
                const halves = async (label: string) => {
                    const area = await workArea(page);
                    const width = Math.floor((area.width - area.margin) / 2);
                    await choosePreset(page, frame, "left");
                    await waitForFrame(page, "settings", { ...area, width });
                    await choosePreset(page, frame, "right");
                    const right = {
                        ...area,
                        x: area.x + area.width - width,
                        width,
                    };
                    await waitForFrame(page, "settings", right);
                    assertEquals(
                        right.x - (area.x + width),
                        area.margin,
                        label,
                    );
                    return right;
                };

                for (
                    const [width, height] of [
                        [1440, 900],
                        [1024, 768],
                    ] as const
                ) {
                    await page.setViewportSize({ width, height });
                    const right = await halves(`${width}x${height}`);
                    const area = await workArea(page);
                    await choosePreset(page, frame, "center");
                    await waitForFrame(page, "settings", {
                        x: area.x + (area.width - right.width) / 2,
                        y: area.y + (area.height - right.height) / 2,
                        width: right.width,
                        height: right.height,
                    });
                    await choosePreset(page, frame, "default");
                    const size = {
                        width: Math.min(900, area.width),
                        height: Math.min(680, area.height),
                    };
                    await waitForFrame(page, "settings", {
                        x: area.x + (area.width - size.width) / 2,
                        y: area.y + (area.height - size.height) / 2,
                        ...size,
                    });
                }

                // A preset leaves maximized state and becomes the remembered place.
                await page.setViewportSize({ width: 1440, height: 900 });
                await frame.locator('[data-window-action="maximize"]').click();
                await waitForFrame(page, "settings", await workArea(page));
                const right = await halves("from maximized");
                await frame.locator('[data-window-action="restore"]').waitFor({
                    state: "detached",
                });
                for (const action of ["minimize", "close"] as const) {
                    await frame.locator(`[data-window-action="${action}"]`)
                        .click();
                    await frame.waitFor({ state: "hidden" });
                    await dockItem(page, "settings").click();
                    await waitForFrame(page, "settings", right);
                }

                // Keyboard: open the menu, move to an item and choose it.
                await frame.locator("[data-window-menu]").focus();
                await page.keyboard.press("Enter");
                await highlightMenuItemBySelector(
                    page,
                    '[data-window-preset="left"]',
                );
                await page.keyboard.press("Enter");
                const area = await workArea(page);
                await waitForFrame(page, "settings", {
                    ...area,
                    width: Math.floor((area.width - area.margin) / 2),
                });
                await page.waitForFunction(() =>
                    document.activeElement?.hasAttribute("data-window-menu") &&
                    document.activeElement?.closest(
                            '[data-window-id="settings"]',
                        ) !== null
                );
                await page.locator(
                    '[data-window-id="settings"] + .window-frame__status',
                ).filter({ hasText: /\S/ }).waitFor({ state: "attached" });

                // Every Dock edge is kept clear.
                for (
                    const edge of [
                        "left",
                        "top",
                        "right",
                        "bottom",
                    ] as const
                ) {
                    await setDockEdgeViaManagement(page, edge);
                    await page.locator(`.dock-container[data-edge="${edge}"]`)
                        .waitFor();
                    await halves(edge);
                }
            }),
    );

    await t.step(
        "恢复窗口时上次焦点不可见则回到标题栏",
        () =>
            withUser("dw_step_7", "/settings/appearance", async (page) => {
                await windowFrame(page, "settings").locator(
                    'a[href="/settings/appearance"]',
                ).focus();
                await page.setViewportSize({ width: 390, height: 844 });
                await page.waitForFunction(() =>
                    document.querySelector(".settings-layout")?.getAttribute(
                        "data-host-narrow",
                    ) === "true"
                );
                await dockItem(page, "home").click();
                await page.waitForURL(`${origin}/`);
                await dockItem(page, "settings").click();
                await page.waitForURL(`${origin}/settings/appearance`);
                await page.waitForFunction(() =>
                    document.activeElement ===
                        document.querySelector(
                            '[data-window-id="settings"] .window-frame__titlebar',
                        )
                );
            }),
    );

    await t.step(
        "访客移动端设置以统一窗口打开并可从首页进入及返回",
        () =>
            harness.withPage(
                { viewport: { width: 390, height: 844 } },
                async (page) => {
                    const settings = windowFrame(page, "settings");
                    await page.goto(`${origin}/`);
                    await page.locator('[data-topbar-action="settings"]')
                        .click();
                    await page.waitForURL(`${origin}/settings`);
                    await settings.waitFor({ state: "visible" });
                    await page.locator(".settings-layout").waitFor({
                        state: "visible",
                    });
                    assertEquals(
                        await page.locator("nav.dock-bar").count(),
                        0,
                    );
                    assertEquals(
                        await page.locator("[data-window-id]").count(),
                        1,
                    );
                    assertEquals(
                        await settings.locator(
                            '[data-window-action="minimize"]',
                        )
                            .count(),
                        0,
                    );
                    await page.locator('[data-topbar-action="home"]')
                        .click();
                    await page.waitForURL(`${origin}/`);
                    await settings.waitFor({ state: "hidden" });
                    await page.locator("main.home").waitFor({
                        state: "visible",
                    });
                },
            ),
    );

    await t.step(
        "回收站恢复后应用库与原撤销提示同步",
        () =>
            withUser("dw_step_9", "/", async (page) => {
                await apiRequest(page, "/api/webapps", "POST", {
                    name: "窗口同步应用",
                    url: "https://example.invalid",
                    iconSource: "default",
                    openMode: "global",
                });
                await page.reload();
                await dockItem(page, "apps").click();
                const tile = windowFrame(page, "apps").locator(
                    ".launcher-tile",
                ).filter({
                    // e2e-copy-ok: dynamic fixture entity text
                    hasText: "窗口同步应用",
                });
                await tile.waitFor({ state: "visible" });
                await tile.click({ button: "right" });
                await page.locator('[data-apps-action="trash"]').click();
                const undo = page.locator(".undo-toast").filter({
                    // e2e-copy-ok: dynamic fixture entity text
                    hasText: "窗口同步应用",
                });
                await undo.waitFor({ state: "visible" });
                await dockItem(page, "trash").click();
                const row = windowFrame(page, "trash").locator("tr").filter({
                    // e2e-copy-ok: dynamic fixture entity text
                    hasText: "窗口同步应用",
                });
                // e2e-copy-ok: legacy UI control pending dedicated hook
                await row.getByRole("button", { name: "恢复", exact: true })
                    .click();
                await row.waitFor({ state: "hidden" });
                await dockItem(page, "apps").click();
                await tile.waitFor({ state: "visible" });
                await undo.waitFor({ state: "hidden" });
            }),
    );

    await t.step(
        "首击关闭或最小化后台窗口不改变活动窗口与历史",
        () =>
            withUser("dw_step_10", "/settings", async (page) => {
                const settings = windowFrame(page, "settings");
                const trash = windowFrame(page, "trash");
                await choosePreset(page, settings, "move", true);
                for (let i = 0; i < 12; i++) {
                    await page.keyboard.press("ArrowRight");
                }
                await page.keyboard.press("Enter");
                await page.waitForFunction(() =>
                    document.querySelector('[data-window-id="settings"]')!
                        .getBoundingClientRect().x >= 440
                );

                await dockItem(page, "trash").click();
                await page.waitForURL(`${origin}/trash`);
                await trash.waitFor({ state: "visible" });
                // e2e-copy-ok: legacy UI control pending dedicated hook
                const focused = trash.getByRole("tab", { name: /文档/ });
                await focused.focus();
                let historyLength = await page.evaluate(() => history.length);
                await page.evaluate(() => {
                    let sawNotFound = false;
                    Object.assign(globalThis, {
                        __bgSettingsNotFound: () => sawNotFound,
                    });
                    const win = document.querySelector(
                        '[data-window-id="settings"]',
                    )!;
                    new MutationObserver(() => {
                        if (win.textContent?.includes("页面不存在")) {
                            sawNotFound = true;
                        }
                    }).observe(win, {
                        childList: true,
                        subtree: true,
                        characterData: true,
                    });
                });
                await settings.locator('[data-window-action="close"]').click();
                await settings.waitFor({ state: "hidden" });
                assertEquals(
                    await page.evaluate(() =>
                        (globalThis as unknown as {
                            __bgSettingsNotFound: () => boolean;
                        }).__bgSettingsNotFound()
                    ),
                    false,
                );
                assertEquals(new URL(page.url()).pathname, "/trash");
                assertEquals(
                    await page.evaluate(() => history.length),
                    historyLength,
                );
                assertEquals(await isFocused(focused), true);
                assertEquals(
                    await settings.locator(".settings-layout").count(),
                    0,
                );

                await dockItem(page, "settings").click();
                await page.waitForURL(`${origin}/settings`);
                await dockItem(page, "trash").click();
                await page.waitForURL(`${origin}/trash`);
                historyLength = await page.evaluate(() => history.length);
                await settings.locator('[data-window-action="minimize"]')
                    .click();
                await settings.waitFor({ state: "hidden" });
                assertEquals(new URL(page.url()).pathname, "/trash");
                assertEquals(
                    await page.evaluate(() => history.length),
                    historyLength,
                );
                assertEquals(
                    await settings.locator(".settings-layout").count(),
                    1,
                );
            }),
    );

    // WCAG 2.4.11: behind an active window the desktop is a background layer,
    // so Tab never lands on desktop controls the window may cover entirely.
    await t.step(
        "活动窗口下方的桌面不进入 Tab 顺序，焦点不被窗口完全遮挡 #370",
        () =>
            withUser("dw_step_11", "/", async (page) => {
                const traverse = async (key: string, limit: number) => {
                    const stops: {
                        label: string;
                        desktop: boolean;
                        seen: boolean;
                    }[] = [];
                    for (let i = 0; i < limit; i++) {
                        await page.keyboard.press(key);
                        stops.push(
                            await page.evaluate(() => {
                                const active = document
                                    .activeElement as HTMLElement;
                                const box = active.getBoundingClientRect();
                                let seen = false;
                                for (let x = 1; x <= 5 && !seen; x++) {
                                    for (let y = 1; y <= 5 && !seen; y++) {
                                        const hit = document.elementFromPoint(
                                            box.left + box.width * x / 6,
                                            box.top + box.height * y / 6,
                                        );
                                        seen = Boolean(
                                            hit && active.contains(hit),
                                        );
                                    }
                                }
                                return {
                                    label: active.getAttribute("aria-label") ??
                                        active.id ?? active.tagName,
                                    desktop: Boolean(
                                        active.closest("main.home"),
                                    ),
                                    seen: seen || active === document.body,
                                };
                            }),
                        );
                    }
                    return stops;
                };

                const home = await traverse("Tab", 24);
                assert(home.some((stop) => stop.desktop), JSON.stringify(home));

                await dockItem(page, "settings").click();
                await windowFrame(page, "settings").locator(".settings-row")
                    .first().waitFor();
                for (const key of ["Tab", "Shift+Tab"]) {
                    const stops = await traverse(key, 60);
                    const detail = `${key}: ${JSON.stringify(stops)}`;
                    assertEquals(
                        stops.filter((stop) => stop.desktop),
                        [],
                        detail,
                    );
                    assertEquals(
                        stops.filter((stop) => !stop.seen),
                        [],
                        detail,
                    );
                    assert(
                        stops.some((stop) => stop.label === "关闭设置"),
                        detail,
                    );
                }
            }),
    );

    await t.step(
        "标题栏焦点环：直达 URL 与鼠标打开不显示，键盘打开显示",
        () =>
            withUser("dw_step_12", "/", async (page) => {
                const icon = dockItem(page, "apps");
                const titlebar = windowFrame(page, "apps").locator(
                    ".window-frame__titlebar",
                );
                const ring = (bar: Locator) =>
                    bar.evaluate((node) => ({
                        focused: document.activeElement === node,
                        focusVisible: node.matches(":focus-visible"),
                        outline: getComputedStyle(node).outlineStyle,
                    }));
                const settled = () =>
                    page.waitForFunction(() =>
                        document.activeElement?.classList.contains(
                            "window-frame__titlebar",
                        )
                    );

                await icon.hover();
                const iconBox = await icon.boundingBox();
                assert(iconBox);
                const clickIcon = () =>
                    page.mouse.click(
                        iconBox.x + iconBox.width / 2,
                        iconBox.y + iconBox.height / 2,
                    );

                await clickIcon();
                await settled();
                const byMouse = await ring(titlebar);
                assertEquals(byMouse.focused, true);
                assertEquals(
                    byMouse.focusVisible,
                    false,
                    JSON.stringify(byMouse),
                );
                assertEquals(byMouse.outline, "none", JSON.stringify(byMouse));

                await clickIcon();
                await titlebar.waitFor({ state: "hidden" });
                await icon.focus();
                await page.keyboard.press("Tab");
                await page.keyboard.press("Shift+Tab");
                await page.keyboard.press("Enter");
                await titlebar.waitFor({ state: "visible" });
                await settled();
                const byKeyboard = await ring(titlebar);
                assertEquals(byKeyboard.focused, true);
                assertEquals(
                    byKeyboard.focusVisible,
                    true,
                    JSON.stringify(byKeyboard),
                );
                assert(
                    byKeyboard.outline !== "none",
                    JSON.stringify(byKeyboard),
                );

                await page.goto(`${origin}/settings/appearance`);
                const settingsBar = windowFrame(page, "settings").locator(
                    ".window-frame__titlebar",
                );
                await page.waitForFunction(() =>
                    document.activeElement ===
                        document.querySelector(
                            '[data-window-id="settings"] .window-frame__titlebar',
                        )
                );
                const byUrl = await ring(settingsBar);
                assertEquals(byUrl.focused, true);
                assertEquals(byUrl.outline, "none", JSON.stringify(byUrl));
                await page.keyboard.press("Shift");
                const afterKey = await ring(settingsBar);
                assertEquals(afterKey.focused, true);
                assert(afterKey.outline !== "none", JSON.stringify(afterKey));
            }),
    );

    await t.step("触屏点击任务栏活动图标：最小化，再点击恢复", () =>
        withUser(
            "dw_step_13",
            "/",
            async (page) => {
                const icon = dockItem(page, "apps");
                const frame = windowFrame(page, "apps");
                await icon.tap();
                await page.waitForURL(`${origin}/?view=apps`);
                await frame.waitFor({ state: "visible" });
                assertEquals(
                    await icon.getAttribute("data-window-status"),
                    "visible",
                );
                await icon.tap();
                await frame.waitFor({ state: "hidden" });
                await page.waitForURL(`${origin}/`);
                assertEquals(
                    await icon.getAttribute("data-window-status"),
                    "minimized",
                );
                await icon.tap();
                await page.waitForURL(`${origin}/?view=apps`);
                await frame.waitFor({ state: "visible" });
                assertEquals(
                    await icon.getAttribute("data-window-status"),
                    "visible",
                );
            },
            {
                viewport: { width: 390, height: 844 },
                hasTouch: true,
                isMobile: true,
            },
        ));

    await t.step(
        "访客设置复用统一窗口：保留壁纸与顶栏开关，无最小化且关闭不闪 404",
        () =>
            harness.withPage(DESKTOP, async (page) => {
                const settings = windowFrame(page, "settings");
                const settingsTrigger = page.locator(
                    '.topbar [data-topbar-action="settings"]',
                );
                const wallpaper = page.getByTestId("home-wallpaper-surface");

                await page.goto(`${origin}/`);
                await page.locator("main.home").waitFor();
                assertEquals(await page.locator(".dock-container").count(), 0);
                await settingsTrigger.waitFor({ state: "visible" });
                assertEquals(await settings.isVisible(), false);

                await settingsTrigger.click();
                await page.waitForURL(`${origin}/settings`);
                await settings.waitFor({ state: "visible" });
                await wallpaper.waitFor({ state: "visible" });
                assertEquals(
                    await settings.locator(
                        '[data-nav="settings"] a[href="/account"]',
                    ).count(),
                    0,
                );
                assertEquals(
                    await settings.locator('[data-window-action="minimize"]')
                        .count(),
                    0,
                );
                await settings.locator('[data-window-action="maximize"]')
                    .waitFor({ state: "visible" });
                await settings.locator('[data-window-action="close"]')
                    .waitFor({ state: "visible" });

                await settings.locator('a[href="/settings/appearance"]')
                    .click();
                await page.waitForURL(`${origin}/settings/appearance`);
                // e2e-copy-ok: legacy UI control pending dedicated hook
                await settings.getByRole("heading", {
                    level: 1,
                    name: "外观",
                    exact: true,
                }).waitFor({ state: "visible" });

                await settingsTrigger.click();
                await page.waitForURL(`${origin}/`);
                await settings.waitFor({ state: "hidden" });

                await page.goto(`${origin}/settings/appearance`);
                await settings.waitFor({ state: "visible" });
                await wallpaper.waitFor({ state: "visible" });
                await page.evaluate(() => {
                    const seen: string[] = [];
                    Object.assign(globalThis, { __guestSettingsSeen: seen });
                    const target = document.querySelector(
                        '[data-window-id="settings"]',
                    );
                    if (!target) return;
                    const observer = new MutationObserver(() => {
                        seen.push(target.textContent ?? "");
                    });
                    observer.observe(target, {
                        subtree: true,
                        childList: true,
                        characterData: true,
                    });
                });
                await settings.locator('[data-window-action="close"]')
                    .click();
                await page.waitForURL(`${origin}/`);
                await settings.waitFor({ state: "hidden" });
                const seenTexts = await page.evaluate(() =>
                    (globalThis as unknown as {
                        __guestSettingsSeen?: string[];
                    }).__guestSettingsSeen ?? []
                );
                assertEquals(
                    seenTexts.some((text) => text.includes("页面不存在")),
                    false,
                    "closing guest settings window must not flash 404",
                );

                await page.keyboard.press("Control+k");
                const palette = page.locator(".command-palette-panel");
                await palette.waitFor({ state: "visible" });
                const settingsOption = palette.locator(
                    '[data-command-id="win:settings"]',
                );
                await settingsOption.waitFor({ state: "visible" });
                assertEquals(
                    (await settingsOption.textContent())?.includes("已最小化"),
                    false,
                );
                await page.keyboard.press("Escape");

                await page.goto(`${origin}/settings/unknown`);
                await page.locator('[data-page="not-found"]').waitFor({
                    state: "visible",
                });
                assertEquals(await settings.count(), 0);
            }),
    );

    await t.step(
        "点击下层应用或笔记窗口主体区域可激活至顶层，关闭/最小化按钮仍不抢焦点",
        () =>
            withUser("dw_step_14", "/", async (page) => {
                const notes = windowFrame(page, "notes");
                const apps = windowFrame(page, "apps");
                const settings = windowFrame(page, "settings");
                const zIndexOf = (frame: Locator) =>
                    frame.evaluate((el) => Number(getComputedStyle(el).zIndex));
                const chooseWindowPreset = async (
                    frame: Locator,
                    id: string,
                    preset: "left" | "right",
                ) => {
                    const area = await workArea(page);
                    const width = Math.floor((area.width - area.margin) / 2);
                    const expected = preset === "left"
                        ? { ...area, width }
                        : { ...area, x: area.x + area.width - width, width };
                    await frame.locator("[data-window-menu]").click();
                    await page.locator(`[data-window-preset="${preset}"]`)
                        .click();
                    await page.waitForFunction(
                        (windowId) =>
                            !document.querySelector(
                                `[data-window-id="${windowId}"] [data-window-menu]`,
                            )?.getAttribute("aria-expanded")?.includes("true"),
                        id,
                    );
                    await waitForFrame(page, id, expected);
                    await settleAnimations(page, `[data-window-id="${id}"]`);
                };
                const clickSettingsBody = async () => {
                    const content = settings.locator(".window-frame__content");
                    const box = await content.boundingBox();
                    assert(box);
                    await content.click({
                        position: {
                            x: Math.floor(box.width) - 32,
                            y: Math.floor(box.height) - 32,
                        },
                    });
                };

                // Open notes (centered) and settings (right half) so they overlap while notes body is exposed on the left.
                await dockItem(page, "notes").click();
                await page.waitForURL(`${origin}/?view=notes`);
                await notes.locator(".library-window").waitFor({
                    state: "visible",
                });
                await settleAnimations(page, '[data-window-id="notes"]');

                await dockItem(page, "settings").click();
                await page.waitForURL(`${origin}/settings`);
                await settings.locator(".settings-layout").waitFor({
                    state: "visible",
                });
                await chooseWindowPreset(settings, "settings", "right");

                assertEquals(
                    await settings.getAttribute("data-active"),
                    "true",
                );
                assertEquals(await notes.getAttribute("data-active"), "false");
                assert(
                    (await zIndexOf(settings)) > (await zIndexOf(notes)),
                    "settings should initially stack above notes",
                );

                // Click inside background notes body (not its titlebar) -> notes rises to top.
                await notes.locator(".library-window").click({
                    position: { x: 32, y: 32 },
                });
                await page.waitForURL(`${origin}/?view=notes`);
                await page.locator(
                    '[data-window-id="notes"][data-active="true"]',
                )
                    .waitFor();
                assertEquals(
                    await settings.getAttribute("data-active"),
                    "false",
                );
                assert(
                    (await zIndexOf(notes)) > (await zIndexOf(settings)),
                    "clicking notes body should raise notes above settings",
                );

                // Click inside background settings body (not its titlebar) -> settings rises back to top.
                await clickSettingsBody();
                await page.waitForURL(`${origin}/settings`);
                await page.locator(
                    '[data-window-id="settings"][data-active="true"]',
                ).waitFor();
                assertEquals(await notes.getAttribute("data-active"), "false");
                assert(
                    (await zIndexOf(settings)) > (await zIndexOf(notes)),
                    "clicking settings body should raise settings above notes",
                );

                // Open apps on left half, raise settings on right half, then click inside background apps body.
                await dockItem(page, "apps").click();
                await page.waitForURL(`${origin}/?view=apps`);
                await apps.locator(".library-window").waitFor({
                    state: "visible",
                });
                await chooseWindowPreset(apps, "apps", "left");

                await clickSettingsBody();
                await page.waitForURL(`${origin}/settings`);
                await page.locator(
                    '[data-window-id="settings"][data-active="true"]',
                ).waitFor();
                assertEquals(await apps.getAttribute("data-active"), "false");
                assert(
                    (await zIndexOf(settings)) > (await zIndexOf(apps)),
                    "settings should stack above apps",
                );

                await apps.locator(".library-window").click({
                    position: { x: 32, y: 32 },
                });
                await page.waitForURL(`${origin}/?view=apps`);
                await page.locator(
                    '[data-window-id="apps"][data-active="true"]',
                )
                    .waitFor();
                assertEquals(
                    await settings.getAttribute("data-active"),
                    "false",
                );
                assert(
                    (await zIndexOf(apps)) > (await zIndexOf(settings)),
                    "clicking apps body should raise apps above settings",
                );

                // Clicking minimize on a background library window still hides it without activating it.
                await clickSettingsBody();
                await page.waitForURL(`${origin}/settings`);
                await page.locator(
                    '[data-window-id="settings"][data-active="true"]',
                ).waitFor();
                await apps.locator('[data-window-action="minimize"]').click();
                await apps.waitFor({ state: "hidden" });
                assertEquals(new URL(page.url()).pathname, "/settings");
                assertEquals(
                    await settings.getAttribute("data-active"),
                    "true",
                );
            }),
    );

    await t.step(
        "双栏 Vibrancy 窗口标题栏与内容区接缝无 1px 透底缝隙",
        () =>
            withUser(
                "dw_step_15",
                "/",
                async (page) => {
                    await page.evaluate(() => {
                        document.documentElement.dataset.theme = "dark";
                        document.documentElement.dataset.glass = "clear";
                        document.documentElement.dataset.contrast = "normal";
                    });

                    const probeId = "vibrancy-titlebar-seam-probe";
                    const windows = [
                        ["settings", ".settings-layout"],
                        ["ai", ".ask-page-shell"],
                        ["notes", ".documents-layout"],
                    ] as const;

                    try {
                        for (const [winId, readySel] of windows) {
                            const win = windowFrame(page, winId);
                            await dockItem(page, winId).click();
                            await win.locator(readySel).waitFor({
                                state: "visible",
                            });
                            await settleAnimations(
                                page,
                                `[data-window-id="${winId}"]`,
                            );
                            // Place window at odd Y so titlebar bottom (143px) lands on a half device pixel at 1.5x (214.5px).
                            await page.evaluate((id) => {
                                const frame = document.querySelector<
                                    HTMLElement
                                >(
                                    `[data-window-id="${id}"]`,
                                )!;
                                frame.style.top = "104px";
                            }, winId);

                            const titlebar = win.locator(
                                ".window-frame__titlebar",
                            );
                            const titleBox = await titlebar.boundingBox();
                            assert(titleBox);
                            const seamY = Math.floor(
                                titleBox.y + titleBox.height,
                            );

                            await page.evaluate(
                                ({ id, winId, top }) => {
                                    document.getElementById(id)?.remove();
                                    const frame = document.querySelector(
                                        `[data-window-id="${winId}"]`,
                                    )!;
                                    const probe = document.createElement("div");
                                    probe.id = id;
                                    Object.assign(probe.style, {
                                        position: "fixed",
                                        left: "0",
                                        right: "0",
                                        top: `${top}px`,
                                        height: "2px",
                                        background: "#ff0000",
                                        zIndex: "1",
                                        pointerEvents: "none",
                                    });
                                    frame.parentElement!.insertBefore(
                                        probe,
                                        frame.parentElement!.firstChild,
                                    );
                                },
                                { id: probeId, winId, top: seamY - 1 },
                            );

                            // Capture the full viewport once (no clip) because
                            // Chromium's clipped screenshot bypasses the
                            // backdrop-filter blur pass on the layer below.
                            const viewportShot = await page.screenshot();
                            const readMaxRedBleeds = (
                                clips: Array<{
                                    x: number;
                                    y: number;
                                    width: number;
                                    height: number;
                                }>,
                            ) => page.evaluate(
                                async ({ base64, clips }) => {
                                    const bytes = Uint8Array.from(
                                        atob(base64),
                                        (c) => c.charCodeAt(0),
                                    );
                                    const image = await createImageBitmap(
                                        new Blob([bytes], {
                                            type: "image/png",
                                        }),
                                    );
                                    const canvas = new OffscreenCanvas(
                                        image.width,
                                        image.height,
                                    );
                                    const ctx = canvas.getContext("2d")!;
                                    ctx.drawImage(image, 0, 0);
                                    const scale = image.width /
                                        globalThis.innerWidth;
                                    return clips.map((clip) => {
                                        const data = ctx.getImageData(
                                            Math.round(clip.x * scale),
                                            Math.round(clip.y * scale),
                                            Math.round(clip.width * scale),
                                            Math.round(clip.height * scale),
                                        ).data;
                                        let maxDiff = -Infinity;
                                        for (
                                            let i = 0;
                                            i < data.length;
                                            i += 4
                                        ) {
                                            const diff = data[i] -
                                                data[i + 2];
                                            if (diff > maxDiff) {
                                                maxDiff = diff;
                                            }
                                        }
                                        return maxDiff;
                                    });
                                },
                                {
                                    base64: viewportShot.toString("base64"),
                                    clips,
                                },
                            );

                            const [rightRedBleed, leftRedBleed] =
                                await readMaxRedBleeds([
                                    {
                                        x: Math.floor(titleBox.x + 280),
                                        y: seamY - 3,
                                        width: 120,
                                        height: 6,
                                    },
                                    {
                                        x: Math.floor(titleBox.x + 40),
                                        y: seamY - 3,
                                        width: 120,
                                        height: 6,
                                    },
                                ]);
                            assert(
                                rightRedBleed < 35,
                                `expected blurred continuous vibrancy across ${winId} right titlebar seam at 1.5x, got max(r - b) = ${rightRedBleed}`,
                            );
                            assert(
                                leftRedBleed < 35,
                                `expected blurred continuous vibrancy across ${winId} left titlebar seam at 1.5x, got max(r - b) = ${leftRedBleed}`,
                            );

                            const vibrancyStyles = await win.evaluate(
                                (el) => {
                                    const tb = el.querySelector(
                                        ".window-frame__titlebar",
                                    )!;
                                    const frameBefore = getComputedStyle(
                                        el,
                                        "::before",
                                    );
                                    return {
                                        borderBottomWidth: getComputedStyle(tb)
                                            .borderBottomWidth,
                                        frameBeforeBackdrop: frameBefore
                                            .backdropFilter,
                                        frameBeforeContent: frameBefore.content,
                                    };
                                },
                            );
                            assertEquals(
                                vibrancyStyles.borderBottomWidth,
                                "0px",
                                `${winId} vibrancy borderBottomWidth`,
                            );
                            assert(
                                vibrancyStyles.frameBeforeBackdrop.includes(
                                    "blur(",
                                ),
                                `expected ${winId} .window-frame::before blur backdropFilter, got ${vibrancyStyles.frameBeforeBackdrop}`,
                            );
                        }

                        const notesFrame = windowFrame(page, "notes");
                        await page.evaluate(() => {
                            document.documentElement.dataset.glass = "off";
                        });
                        const fallbackBeforeContent = await notesFrame.evaluate(
                            (el) => getComputedStyle(el, "::before").content,
                        );
                        assertEquals(fallbackBeforeContent, "none");
                    } finally {
                        await page.evaluate((id) => {
                            document.getElementById(id)?.remove();
                        }, probeId);
                    }
                },
                { ...DESKTOP, deviceScaleFactor: 1.5 },
            ),
    );

    await t.step(
        "五窗口浮岛几何契约、标题栏侧栏开关稳定性及窄窗/全屏退化",
        () =>
            withUser("dw_step_16", "/", async (page) => {
                type WindowIslandSpec = {
                    id: "settings" | "ai" | "notes" | "apps" | "trash";
                    kind: "dual-pane-island" | "single-pane-glass";
                    ready: string;
                    island: string;
                    sidebar?: string;
                    firstSidebarControl?: string;
                };

                const specs: readonly WindowIslandSpec[] = [
                    {
                        id: "settings",
                        kind: "dual-pane-island",
                        ready: ".settings-layout",
                        island: ".settings-panel",
                        sidebar: ".settings-nav",
                        firstSidebarControl: ".settings-nav .settings-nav-item",
                    },
                    {
                        id: "ai",
                        kind: "dual-pane-island",
                        ready: ".ask-page-shell",
                        island: ".ask-workspace",
                        sidebar: ".ask-sidebar",
                        firstSidebarControl: ".ask-sidebar__new-btn",
                    },
                    {
                        id: "notes",
                        kind: "dual-pane-island",
                        ready: ".documents-layout",
                        island: ".documents-editor-pane",
                        sidebar: ".documents-sidebar",
                        firstSidebarControl: ".documents-sidebar-header input",
                    },
                    {
                        id: "apps",
                        kind: "single-pane-glass",
                        ready: ".workspace-body",
                        island: ".workspace-body",
                    },
                    {
                        id: "trash",
                        kind: "single-pane-glass",
                        ready: ".trash-page",
                        island: ".window-frame__content",
                    },
                ];

                const measureIsland = (
                    frame: Locator,
                    islandSel: string,
                    sidebarSel?: string,
                    firstControlSel?: string,
                ) => frame.evaluate(
                    (el, args) => {
                        const frameRect = el.getBoundingClientRect();
                        const frameStyle = getComputedStyle(el);
                        const borderLeft =
                            parseFloat(frameStyle.borderLeftWidth) || 0;
                        const borderRight =
                            parseFloat(frameStyle.borderRightWidth) || 0;
                        const borderBottom =
                            parseFloat(frameStyle.borderBottomWidth) || 0;
                        const island = el.querySelector<HTMLElement>(
                            args.islandSel,
                        )!;
                        const islandRect = island.getBoundingClientRect();
                        const islandStyle = getComputedStyle(island);
                        const sidebar = args.sidebarSel
                            ? el.querySelector<HTMLElement>(args.sidebarSel)
                            : null;
                        const firstControl = args.firstControlSel
                            ? el.querySelector<HTMLElement>(
                                args.firstControlSel,
                            )
                            : null;
                        return {
                            frameRect: {
                                left: frameRect.left,
                                right: frameRect.right,
                                top: frameRect.top,
                                bottom: frameRect.bottom,
                            },
                            islandRect: {
                                left: islandRect.left,
                                right: islandRect.right,
                                top: islandRect.top,
                                bottom: islandRect.bottom,
                            },
                            leftInset: islandRect.left -
                                (frameRect.left + borderLeft),
                            rightInset: (frameRect.right - borderRight) -
                                islandRect.right,
                            bottomInset: (frameRect.bottom - borderBottom) -
                                islandRect.bottom,
                            borderTopLeftRadius: parseFloat(
                                islandStyle.borderTopLeftRadius,
                            ),
                            borderBottomRightRadius: parseFloat(
                                islandStyle.borderBottomRightRadius,
                            ),
                            backgroundColor: islandStyle.backgroundColor,
                            marginRight: islandStyle.marginRight,
                            marginBottom: islandStyle.marginBottom,
                            sidebarBorderEnd: sidebar
                                ? getComputedStyle(sidebar)
                                    .borderInlineEndWidth
                                : null,
                            firstControlTop: firstControl
                                ? firstControl.getBoundingClientRect().top
                                : null,
                        };
                    },
                    { islandSel, sidebarSel, firstControlSel },
                );

                for (const spec of specs) {
                    const frame = windowFrame(page, spec.id);
                    await dockItem(page, spec.id).click();
                    await frame.locator(spec.ready).waitFor({
                        state: "visible",
                    });
                    await settleAnimations(
                        page,
                        `[data-window-id="${spec.id}"]`,
                    );

                    const metrics = await measureIsland(
                        frame,
                        spec.island,
                        spec.sidebar,
                        spec.firstSidebarControl,
                    );
                    if (spec.kind === "single-pane-glass") {
                        assertEquals(
                            metrics.leftInset,
                            0,
                            `${spec.id} single-pane glass left inset`,
                        );
                        assertEquals(
                            metrics.rightInset,
                            0,
                            `${spec.id} single-pane glass right inset`,
                        );
                        assertEquals(
                            metrics.bottomInset,
                            0,
                            `${spec.id} single-pane glass bottom inset`,
                        );
                        assertEquals(
                            metrics.borderTopLeftRadius,
                            0,
                            `${spec.id} single-pane glass borderTopLeftRadius`,
                        );
                        assertEquals(
                            metrics.backgroundColor,
                            "rgba(0, 0, 0, 0)",
                            `${spec.id} single-pane glass background should be transparent`,
                        );
                    } else {
                        assert(
                            metrics.borderTopLeftRadius > 0 &&
                                metrics.borderBottomRightRadius > 0,
                            `${spec.id} island radius should be > 0, got ${
                                JSON.stringify(metrics)
                            }`,
                        );
                        assert(
                            metrics.rightInset >= 5 && metrics.rightInset <= 7,
                            `${spec.id} island right inset expected 5..7px, got ${metrics.rightInset}`,
                        );
                        assert(
                            metrics.bottomInset >= 5 &&
                                metrics.bottomInset <= 7,
                            `${spec.id} island bottom inset expected 5..7px, got ${metrics.bottomInset}`,
                        );
                    }
                    if (spec.sidebar) {
                        assertEquals(
                            metrics.sidebarBorderEnd,
                            "0px",
                            `${spec.id} dual-pane sidebar borderInlineEndWidth`,
                        );
                    }
                    if (spec.firstSidebarControl) {
                        assert(
                            metrics.firstControlTop !== null,
                            `${spec.id} first sidebar control missing`,
                        );
                        const delta = Math.abs(
                            metrics.firstControlTop - metrics.islandRect.top,
                        );
                        assert(
                            delta <= 3,
                            `${spec.id} top baseline alignment delta expected <= 3px, got ${delta}`,
                        );
                    }
                    if (spec.id === "settings" || spec.id === "ai") {
                        assert(
                            metrics.islandRect.bottom <=
                                metrics.frameRect.bottom - 5,
                            `${spec.id} island bottom must not clip (${metrics.islandRect.bottom} vs ${metrics.frameRect.bottom})`,
                        );
                    }
                }

                // Unified search input visual contract across Notes, AI, and Apps + Notes top clearance.
                const readSearchMetrics = async (
                    id: "notes" | "ai" | "apps",
                    inputSel: string,
                    extra?: { workspaceSel?: string },
                ) => {
                    const frame = windowFrame(page, id);
                    await dockItem(page, id).click();
                    await frame.waitFor({ state: "visible" });
                    await settleAnimations(page, `[data-window-id="${id}"]`);
                    const input = frame.locator(inputSel).first();
                    await input.waitFor({ state: "visible" });
                    await settleAnimations(
                        page,
                        `[data-window-id="${id}"] ${inputSel}`,
                    );
                    return await frame.evaluate(
                        (el, args) => {
                            const inp = el.querySelector<HTMLInputElement>(
                                args.inputSel,
                            )!;
                            const inpRect = inp.getBoundingClientRect();
                            const inpStyle = getComputedStyle(inp);
                            const frameBg = getComputedStyle(el)
                                .backgroundColor;
                            const ws = args.workspaceSel
                                ? el.querySelector<HTMLElement>(
                                    args.workspaceSel,
                                )
                                : null;
                            return {
                                placeholder: inp.placeholder,
                                height: inpRect.height,
                                borderRadius: inpStyle.borderRadius,
                                backgroundColor: inpStyle.backgroundColor,
                                frameBg,
                                topClearance: ws
                                    ? inpRect.top -
                                        ws.getBoundingClientRect().top
                                    : null,
                            };
                        },
                        { inputSel, workspaceSel: extra?.workspaceSel },
                    );
                };

                const notesSearch = await readSearchMetrics(
                    "notes",
                    '.documents-sidebar-header input[data-variant="search"]',
                    { workspaceSel: ".documents-workspace" },
                );
                assert(
                    notesSearch.topClearance !== null &&
                        notesSearch.topClearance >= 2,
                    `notes search input top clearance expected >= 2px, got ${notesSearch.topClearance}`,
                );
                const aiSearch = await readSearchMetrics(
                    "ai",
                    '.ask-sidebar__search input[data-variant="search"]',
                );
                const appsSearch = await readSearchMetrics(
                    "apps",
                    '.library-apps-controls input[data-variant="search"]',
                );
                for (
                    const [label, metrics] of [
                        ["notes", notesSearch],
                        ["ai", aiSearch],
                        ["apps", appsSearch],
                    ] as const
                ) {
                    assertEquals(
                        metrics.placeholder,
                        "搜索",
                        `${label} search placeholder`,
                    );
                    assert(
                        Math.abs(metrics.height - notesSearch.height) <= 0.5,
                        `${label} search height (${metrics.height}) should match notes (${notesSearch.height})`,
                    );
                    assertEquals(
                        metrics.borderRadius,
                        notesSearch.borderRadius,
                        `${label} search borderRadius`,
                    );
                }
                assertEquals(
                    aiSearch.backgroundColor,
                    notesSearch.backgroundColor,
                    "AI and Notes sidebar search inputs should share computed backgroundColor",
                );
                assert(
                    appsSearch.backgroundColor !== "rgba(0, 0, 0, 0)" &&
                        appsSearch.backgroundColor !== "transparent",
                    `apps search input backgroundColor should be visibly filled, got ${appsSearch.backgroundColor}`,
                );
                assert(
                    notesSearch.backgroundColor !== "rgba(0, 0, 0, 0)" &&
                        notesSearch.backgroundColor !== "transparent",
                    `sidebar search input backgroundColor should be visibly filled, got ${notesSearch.backgroundColor}`,
                );
                // Even with data-glass="off", sidebar search input must remain visibly distinct from solid shell bg.
                await page.evaluate(() => {
                    document.documentElement.dataset.glass = "off";
                });
                const notesSearchGlassOff = await readSearchMetrics(
                    "notes",
                    '.documents-sidebar-header input[data-variant="search"]',
                );
                const aiSearchGlassOff = await readSearchMetrics(
                    "ai",
                    '.ask-sidebar__search input[data-variant="search"]',
                );
                const appsSearchGlassOff = await readSearchMetrics(
                    "apps",
                    '.library-apps-controls input[data-variant="search"]',
                );
                assertEquals(
                    aiSearchGlassOff.backgroundColor,
                    notesSearchGlassOff.backgroundColor,
                    "AI and Notes sidebar search bg should match under data-glass=off",
                );
                assert(
                    appsSearchGlassOff.backgroundColor !==
                            appsSearchGlassOff.frameBg &&
                        appsSearchGlassOff.backgroundColor !==
                            "rgba(0, 0, 0, 0)",
                    `apps search bg (${appsSearchGlassOff.backgroundColor}) must be distinct from solid apps canvas (${appsSearchGlassOff.frameBg})`,
                );
                assert(
                    notesSearchGlassOff.backgroundColor !==
                            notesSearchGlassOff.frameBg &&
                        notesSearchGlassOff.backgroundColor !==
                            "rgba(0, 0, 0, 0)",
                    `notes search bg (${notesSearchGlassOff.backgroundColor}) must be distinct from solid shell bg (${notesSearchGlassOff.frameBg})`,
                );
                await page.evaluate(() => {
                    document.documentElement.dataset.glass = "regular";
                });
                // Active window titlebar action opacity must remain stronger than inactive window actions.
                await page.mouse.move(10, 10);
                const actionOpacities = await page.evaluate(() => {
                    const activeBtn = document.querySelector<HTMLElement>(
                        '[data-window-id="apps"] .window-frame__actions .window-frame__button',
                    );
                    const inactiveBtn = document.querySelector<HTMLElement>(
                        '[data-window-id="notes"] .window-frame__actions .window-frame__button',
                    );
                    return {
                        activeState: activeBtn?.closest(".window-frame")
                            ?.getAttribute("data-active"),
                        inactiveState: inactiveBtn?.closest(".window-frame")
                            ?.getAttribute("data-active"),
                        activeOpacity: activeBtn
                            ? parseFloat(getComputedStyle(activeBtn).opacity)
                            : NaN,
                        inactiveOpacity: inactiveBtn
                            ? parseFloat(getComputedStyle(inactiveBtn).opacity)
                            : NaN,
                    };
                });
                assertEquals(actionOpacities.activeState, "true");
                assertEquals(actionOpacities.inactiveState, "false");
                assert(
                    actionOpacities.inactiveOpacity <
                        actionOpacities.activeOpacity,
                    `expected inactive titlebar action opacity (${actionOpacities.inactiveOpacity}) < active (${actionOpacities.activeOpacity})`,
                );

                // Titlebar leading sidebar toggle stability for notes and ai.
                const verifyToggleStability = async (
                    id: "notes" | "ai",
                    islandSel: string,
                    collapsedSel: string,
                    expandedSel: string,
                ) => {
                    const frame = windowFrame(page, id);
                    await dockItem(page, id).click();
                    await frame.waitFor({ state: "visible" });
                    await settleAnimations(page, `[data-window-id="${id}"]`);
                    const toggle = frame.locator(
                        ".window-frame__leading button",
                    ).first();
                    await toggle.waitFor({ state: "visible" });
                    const before = await toggle.boundingBox();
                    assert(before, `${id} leading toggle has boundingBox`);

                    await toggle.click();
                    await frame.locator(collapsedSel).waitFor({
                        state: "attached",
                    });
                    const afterCollapse = await toggle.boundingBox();
                    assert(afterCollapse);
                    assert(
                        Math.abs(afterCollapse.x - before.x) <= 1 &&
                            Math.abs(afterCollapse.y - before.y) <= 1,
                        `${id} toggle shifted on collapse: ${
                            JSON.stringify({ before, afterCollapse })
                        }`,
                    );
                    assertEquals(
                        await isFocused(toggle),
                        true,
                        `${id} toggle retains focus after collapse`,
                    );
                    const collapsedMetrics = await measureIsland(
                        frame,
                        islandSel,
                    );
                    assert(
                        collapsedMetrics.leftInset >= 5 &&
                            collapsedMetrics.leftInset <= 7,
                        `${id} collapsed island left inset expected 5..7px, got ${collapsedMetrics.leftInset}`,
                    );

                    await toggle.click();
                    await frame.locator(expandedSel).waitFor({
                        state: "attached",
                    });
                    const afterExpand = await toggle.boundingBox();
                    assert(afterExpand);
                    assert(
                        Math.abs(afterExpand.x - before.x) <= 1 &&
                            Math.abs(afterExpand.y - before.y) <= 1,
                        `${id} toggle shifted on expand: ${
                            JSON.stringify({ before, afterExpand })
                        }`,
                    );
                    assertEquals(
                        await isFocused(toggle),
                        true,
                        `${id} toggle retains focus after expand`,
                    );
                };

                await verifyToggleStability(
                    "notes",
                    ".documents-editor-pane",
                    ".documents-sidebar[hidden]",
                    ".documents-sidebar:not([hidden])",
                );
                await verifyToggleStability(
                    "ai",
                    ".ask-workspace",
                    '.ask-page-shell[data-sidebar-collapsed="true"]',
                    '.ask-page-shell:not([data-sidebar-collapsed="true"])',
                );

                // Fullscreen degradation for notes: margin & radius drop to 0px, leading toggle stays visible.
                const notes = windowFrame(page, "notes");
                await dockItem(page, "notes").click();
                await notes.waitFor({ state: "visible" });
                await notes.locator('[data-notes-action="create"]').click();
                // e2e-copy-ok: explicit a11y/label contract assertion
                await notes.getByRole("button", { name: "全屏编辑" }).click();
                await notes.locator("[data-window-fullscreen]").waitFor({
                    state: "attached",
                });
                const fsStyles = await notes.evaluate((el) => {
                    const pane = el.querySelector<HTMLElement>(
                        ".documents-editor-pane",
                    )!;
                    const leading = el.querySelector<HTMLElement>(
                        ".window-frame__leading",
                    );
                    const ps = getComputedStyle(pane);
                    return {
                        marginRight: ps.marginRight,
                        marginBottom: ps.marginBottom,
                        borderTopLeftRadius: ps.borderTopLeftRadius,
                        leadingDisplay: leading
                            ? getComputedStyle(leading).display
                            : null,
                    };
                });
                assertEquals(fsStyles.marginRight, "0px");
                assertEquals(fsStyles.marginBottom, "0px");
                assertEquals(fsStyles.borderTopLeftRadius, "0px");
                assertEquals(fsStyles.leadingDisplay !== "none", true);
                // e2e-copy-ok: explicit a11y/label contract assertion
                await notes.getByRole("button", { name: "退出全屏" }).click();
                await notes.locator("[data-window-fullscreen]").waitFor({
                    state: "detached",
                });

                // AI desktop fullscreen: single-row merged titlebar + floating sidebar drawer + Escape layering.
                const ai = windowFrame(page, "ai");
                await dockItem(page, "ai").click();
                await ai.waitFor({ state: "visible" });
                await ai.locator('[data-window-action="fullscreen"]').click();
                await ai.locator("[data-window-fullscreen]").waitFor({
                    state: "attached",
                });
                await ai.locator(".ask-header--in-titlebar").waitFor({
                    state: "visible",
                });
                assertEquals(
                    await ai.locator('[data-ask-action="history"]').count(),
                    1,
                );
                await ai.locator('[data-ask-action="history"]').click();
                await ai.locator("[data-ask-drawer]").waitFor({
                    state: "visible",
                });
                const aiFsCheck = await ai.evaluate((el) => {
                    const bar = el.querySelector<HTMLElement>(
                        ".window-frame__titlebar",
                    )!.getBoundingClientRect();
                    const drawer = el.querySelector<HTMLElement>(
                        "[data-ask-drawer]",
                    )!.getBoundingClientRect();
                    const layer = el.querySelector<HTMLElement>(
                        ".window-drawer-layer",
                    )!;
                    const list = el.querySelector<HTMLElement>(
                        "[data-ask-drawer] .ask-sidebar__list",
                    );
                    return {
                        backdrop: layer.getAttribute("data-backdrop"),
                        drawerTop: drawer.top,
                        titlebarBottom: bar.bottom,
                        drawerWidth: drawer.width,
                        listHOverflow: list
                            ? list.scrollWidth > list.clientWidth + 1
                            : false,
                    };
                });
                assertEquals(aiFsCheck.backdrop, "transparent");
                assert(
                    aiFsCheck.drawerTop >= aiFsCheck.titlebarBottom - 1,
                    `AI drawer overlaps titlebar: ${JSON.stringify(aiFsCheck)}`,
                );
                assertEquals(aiFsCheck.listHOverflow, false);
                // P1 guard: transparent backdrop must stay transparent in both light and dark themes.
                const prevTheme = await page.evaluate(() =>
                    document.documentElement.dataset.theme ?? ""
                );
                for (const theme of ["light", "dark"] as const) {
                    const bg = await ai.evaluate((el, t) => {
                        document.documentElement.dataset.theme = t;
                        const backdrop = el.querySelector<HTMLElement>(
                            ".window-drawer-backdrop",
                        )!;
                        return getComputedStyle(backdrop).backgroundColor;
                    }, theme);
                    assertEquals(
                        bg,
                        "rgba(0, 0, 0, 0)",
                        `AI PC fullscreen backdrop must be transparent in ${theme} theme`,
                    );
                }
                await page.evaluate((t) => {
                    if (t) document.documentElement.dataset.theme = t;
                    else delete document.documentElement.dataset.theme;
                }, prevTheme);
                await page.keyboard.press("Escape");
                await ai.locator("[data-ask-drawer]").waitFor({
                    state: "detached",
                });
                await ai.locator("[data-window-fullscreen]").waitFor({
                    state: "attached",
                });
                await page.keyboard.press("Escape");
                await ai.locator("[data-window-fullscreen]").waitFor({
                    state: "detached",
                });

                // Narrow degradation (<768px): island margin & top radius drop to 0px.
                await page.setViewportSize({ width: 390, height: 844 });
                for (
                    const [id, readySel, islandSel] of [
                        ["apps", ".workspace-body", ".workspace-body"],
                        ["trash", ".trash-page", ".window-frame__content"],
                        ["settings", ".settings-layout", ".settings-panel"],
                        ["ai", ".ask-page-shell", ".ask-workspace"],
                        [
                            "notes",
                            ".documents-layout",
                            ".documents-editor-pane",
                        ],
                    ] as const
                ) {
                    await dockItem(page, id).click();
                    const frame = windowFrame(page, id);
                    await frame.waitFor({ state: "visible" });
                    await frame.locator(readySel).waitFor({
                        state: "visible",
                    });
                    await page.waitForFunction(
                        (winId) =>
                            document.querySelector(
                                `[data-window-id="${winId}"]`,
                            )?.getAttribute("data-host-narrow") === "true",
                        id,
                    );
                    const narrowStyles = await frame.evaluate((el, sel) => {
                        const target = el.querySelector<HTMLElement>(sel)!;
                        const cs = getComputedStyle(target);
                        return {
                            marginRight: cs.marginRight,
                            marginBottom: cs.marginBottom,
                            borderTopLeftRadius: cs.borderTopLeftRadius,
                        };
                    }, islandSel);
                    assertEquals(
                        narrowStyles.marginRight,
                        "0px",
                        `${id} narrow marginRight`,
                    );
                    assertEquals(
                        narrowStyles.marginBottom,
                        "0px",
                        `${id} narrow marginBottom`,
                    );
                    assertEquals(
                        narrowStyles.borderTopLeftRadius,
                        "0px",
                        `${id} narrow borderTopLeftRadius`,
                    );
                }

                // 390px mobile fullscreen & single-toggle checks for AI and Notes.
                for (
                    const [id, actionSel, drawerSel] of [
                        [
                            "ai",
                            '[data-ask-action="history"]',
                            "[data-ask-drawer]",
                        ],
                        [
                            "notes",
                            'button[aria-controls="notes-sidebar"]',
                            "[data-notes-drawer]",
                        ],
                    ] as const
                ) {
                    await dockItem(page, id).click();
                    const frame = windowFrame(page, id);
                    await frame.waitFor({ state: "visible" });
                    await frame.locator('[data-window-action="fullscreen"]')
                        .click();
                    await frame.locator("[data-window-fullscreen]").waitFor({
                        state: "attached",
                    });
                    assertEquals(
                        await frame.locator(actionSel).count(),
                        1,
                        `${id} 390px fullscreen must have a single sidebar toggle`,
                    );
                    await frame.locator(actionSel).click();
                    await frame.locator(drawerSel).waitFor({
                        state: "visible",
                    });
                    const mobileCheck = await frame.evaluate(
                        (el, sel) => {
                            const bar = el.querySelector<HTMLElement>(
                                ".window-frame__titlebar",
                            )!.getBoundingClientRect();
                            const drawer = el.querySelector<HTMLElement>(sel)!
                                .getBoundingClientRect();
                            const list = el.querySelector<HTMLElement>(
                                "[data-ask-drawer] .ask-sidebar__list",
                            );
                            return {
                                drawerTop: drawer.top,
                                titlebarBottom: bar.bottom,
                                drawerWidth: drawer.width,
                                listHOverflow: list
                                    ? list.scrollWidth > list.clientWidth + 1
                                    : false,
                            };
                        },
                        drawerSel,
                    );
                    assert(
                        mobileCheck.drawerTop >= mobileCheck.titlebarBottom - 1,
                        `${id} 390px drawer overlaps titlebar: ${
                            JSON.stringify(mobileCheck)
                        }`,
                    );
                    assert(
                        mobileCheck.drawerWidth >= 290 &&
                            mobileCheck.drawerWidth <= 325,
                        `${id} 390px drawer width expected ~308px, got ${mobileCheck.drawerWidth}`,
                    );
                    assertEquals(
                        mobileCheck.listHOverflow,
                        false,
                        `${id} 390px list must not overflow horizontally`,
                    );
                    await page.keyboard.press("Escape");
                    await frame.locator(drawerSel).waitFor({
                        state: "hidden",
                    });
                    await page.keyboard.press("Escape");
                    await frame.locator("[data-window-fullscreen]").waitFor({
                        state: "detached",
                    });
                }
            }),
    );
});
