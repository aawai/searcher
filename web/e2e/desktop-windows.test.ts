import { runE2eStep } from "./helpers/step.ts";
import { test } from "vitest";
import { assert, assertEquals } from "@std/assert";
import type {
    BrowserContext,
    BrowserContextOptions,
    Locator,
    Page,
} from "playwright";
import { settleAnimations } from "./helpers/browser.ts";
import { dockItem, windowFrame } from "./helpers/dock.ts";
import {
    createWebApp,
    openAuthenticatedPage,
    openE2eHarness,
    type SeededSessionUser,
} from "./helpers/production-app.ts";
import {
    choosePreset,
    DESKTOP,
    isFocused,
    waitForFrame,
    workArea,
} from "./helpers/window-geometry.ts";

test("desktop windows contracts", async () => {
    await using harness = await openE2eHarness({ domOnly: true });
    const { origin } = harness;

    const withUser = async <T>(
        username: string,
        path: string,
        fn: (page: Page, context: BrowserContext) => Promise<T>,
        opts?: {
            contextOptions?: BrowserContextOptions;
            beforeGoto?: (ctx: {
                context: BrowserContext;
                user: SeededSessionUser;
            }) => Promise<void>;
        },
    ): Promise<T> => {
        await using session = await openAuthenticatedPage(harness, {
            username,
            path,
            plainAppearance: true,
            contextOptions: opts?.contextOptions ?? DESKTOP,
            beforeGoto: opts?.beforeGoto,
            // A guest settings frame is replaced when the session is confirmed.
            waitFor: path === "/"
                ? "main.home"
                : '[data-window-id="settings"] [data-window-action="minimize"]',
        });
        return await fn(session.page, session.context);
    };

    await runE2eStep(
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
                await settings.locator('a[href="/settings/appearance"][aria-current="page"]').waitFor();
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

    await runE2eStep(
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

    await runE2eStep(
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

    await runE2eStep(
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

    await runE2eStep(
        "回收站恢复后应用库与原撤销提示同步",
        () =>
            withUser(
                "dw_step_9",
                "/",
                async (page) => {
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
                    const row = windowFrame(page, "trash").locator("tr").filter(
                        {
                            // e2e-copy-ok: dynamic fixture entity text
                            hasText: "窗口同步应用",
                        },
                    );
                    // e2e-copy-ok: legacy UI control pending dedicated hook
                    await row.getByRole("button", { name: "恢复", exact: true })
                        .click();
                    await row.waitFor({ state: "hidden" });
                    await dockItem(page, "apps").click();
                    await tile.waitFor({ state: "visible" });
                    await undo.waitFor({ state: "hidden" });
                },
                {
                    beforeGoto: async ({ context }) => {
                        await createWebApp(context, origin, {
                            name: "窗口同步应用",
                            url: "https://example.invalid",
                            openMode: "global",
                        });
                    },
                },
            ),
    );

    await runE2eStep(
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
                await settings.and(page.locator('[data-active="true"]')).waitFor();
                await dockItem(page, "trash").click();
                await page.waitForURL(`${origin}/trash`);
                await trash.and(page.locator('[data-active="true"]')).waitFor();
                await focused.focus();
                historyLength = await page.evaluate(() => history.length);
                await settings.locator('[data-window-action="minimize"]')
                    .click();
                await settings.waitFor({ state: "hidden" });
                assertEquals(new URL(page.url()).pathname, "/trash");
                assertEquals(
                    await page.evaluate(() => history.length),
                    historyLength,
                );
                assertEquals(await isFocused(focused), true);
                assertEquals(
                    await settings.locator(".settings-layout").count(),
                    1,
                );
            }),
    );

    // WCAG 2.4.11: behind an active window the desktop is a background layer,
    // so Tab never lands on desktop controls the window may cover entirely.
    await runE2eStep(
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

    await runE2eStep(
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

                await icon.click();
                await settled();
                const byMouse = await ring(titlebar);
                assertEquals(byMouse.focused, true);
                assertEquals(
                    byMouse.focusVisible,
                    false,
                    JSON.stringify(byMouse),
                );
                assertEquals(byMouse.outline, "none", JSON.stringify(byMouse));

                await icon.click();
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

    await runE2eStep("触屏点击任务栏活动图标：最小化，再点击恢复", () =>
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
                contextOptions: {
                    viewport: { width: 390, height: 844 },
                    hasTouch: true,
                    isMobile: true,
                },
            },
        ));

    await runE2eStep(
        "访客设置复用统一窗口（桌面与移动端）：保留壁纸与顶栏开关，无最小化且关闭不闪 404",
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

                // Mobile 390x844 guest settings unified window check.
                await page.setViewportSize({ width: 390, height: 844 });
                await page.goto(`${origin}/`);
                await page.locator('[data-topbar-action="settings"]').click();
                await page.waitForURL(`${origin}/settings`);
                await settings.waitFor({ state: "visible" });
                await page.locator(".settings-layout").waitFor({
                    state: "visible",
                });
                assertEquals(await page.locator("nav.dock-bar").count(), 0);
                assertEquals(
                    await page.locator("[data-window-id]").count(),
                    1,
                );
                assertEquals(
                    await settings.locator('[data-window-action="minimize"]')
                        .count(),
                    0,
                );
                await page.locator('[data-topbar-action="home"]').click();
                await page.waitForURL(`${origin}/`);
                await settings.waitFor({ state: "hidden" });
                await page.locator("main.home").waitFor({ state: "visible" });
            }),
    );

    await runE2eStep(
        "点击下层应用或笔记窗口主体区域可激活至顶层，关闭/最小化按钮仍不抢焦点",
        () =>
            withUser("dw_step_14", "/", async (page) => {
                const notes = windowFrame(page, "notes");
                const apps = windowFrame(page, "apps");
                const settings = windowFrame(page, "settings");
                const assertStack = async (front: string, back: string, message: string) => {
                    const [top, bottom] = await page.evaluate((ids) =>
                        ids.map((id) => {
                            const frame = document.querySelector(`[data-window-id="${id}"]`)!;
                            return {
                                active: frame.getAttribute("data-active"),
                                z: Number(getComputedStyle(frame).zIndex),
                            };
                        }), [front, back]);
                    assertEquals(top.active, "true");
                    assertEquals(bottom.active, "false");
                    assert(top.z > bottom.z, message);
                };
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
                await assertStack(
                    "settings",
                    "notes",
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
                await assertStack(
                    "notes",
                    "settings",
                    "clicking notes body should raise notes above settings",
                );

                // Click inside background settings body (not its titlebar) -> settings rises back to top.
                await clickSettingsBody();
                await page.waitForURL(`${origin}/settings`);
                await page.locator(
                    '[data-window-id="settings"][data-active="true"]',
                ).waitFor();
                await assertStack(
                    "settings",
                    "notes",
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
                await assertStack(
                    "settings",
                    "apps",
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
                await assertStack(
                    "apps",
                    "settings",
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
});
