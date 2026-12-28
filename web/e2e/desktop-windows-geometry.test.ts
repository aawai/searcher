import { runE2eStep } from "./helpers/step.ts";
import { test } from "vitest";
import sharp from "sharp";
import { assert, assertEquals } from "@std/assert";
import type {
    BrowserContext,
    BrowserContextOptions,
    Locator,
    Page,
} from "playwright";
import { ACCENT_IDS, VISUAL_STYLE_IDS } from "../../src/shared/contracts.ts";
import {
    checkSelectedFocus,
    checkWindowControls,
    frameEdge,
} from "./helpers/rendered-contrast.ts";
import { settleAnimations } from "./helpers/browser.ts";
import {
    dockItem,
    setDockEdgeViaManagement,
    windowFrame,
} from "./helpers/dock.ts";
import { highlightMenuItemBySelector } from "./helpers/menu.ts";
import {
    openAuthenticatedPage,
    openE2eHarness,
} from "./helpers/production-app.ts";
import { hitSize } from "./helpers/touch-target.ts";
import {
    choosePreset,
    DESKTOP,
    isFocused,
    waitForFrame,
    workArea,
} from "./helpers/window-geometry.ts";

test("desktop windows geometry contracts", async () => {
    await using harness = await openE2eHarness();

    const withUser = async <T>(
        username: string,
        path: string,
        fn: (page: Page, context: BrowserContext) => Promise<T>,
        opts?: {
            contextOptions?: BrowserContextOptions;
            withAiFixture?: boolean;
        },
    ): Promise<T> => {
        await using session = await openAuthenticatedPage(harness, {
            username,
            path,
            withAiFixture: opts?.withAiFixture ?? false,
            contextOptions: opts?.contextOptions ?? DESKTOP,
            waitFor: path === "/" ? "main.home" : null,
        });
        return await fn(session.page, session.context);
    };

    await runE2eStep(
        "窗口键盘操作可移动、取消，并调整所选边，且外观设置控件布局完整",
        () =>
            withUser("dwg_step_1", "/settings/appearance", async (page) => {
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

                // Appearance controls layout & keyboard navigation (moved from touch-resize step).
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
            }),
    );

    await runE2eStep("粗指针可通过窗口菜单拖动调整尺寸并取消或完成", () =>
        withUser(
            "dwg_step_2",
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
            },
            { contextOptions: { ...DESKTOP, hasTouch: true, isMobile: true } },
        ));

    await runE2eStep(
        "窗口位置预设：居中、左右半屏与默认大小避开任务栏并成为记忆位置",
        () =>
            withUser("dwg_step_3", "/settings/appearance", async (page) => {
                const frame = windowFrame(page, "settings");
                await frame.waitFor({ state: "visible" });
                await page.locator(".dock-container:not([inert])").waitFor({
                    state: "visible",
                });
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

                const initialRight = await halves("1440x900");
                const initialArea = await workArea(page);
                await choosePreset(page, frame, "center");
                await waitForFrame(page, "settings", {
                    x: initialArea.x +
                        (initialArea.width - initialRight.width) / 2,
                    y: initialArea.y +
                        (initialArea.height - initialRight.height) / 2,
                    width: initialRight.width,
                    height: initialRight.height,
                });
                await choosePreset(page, frame, "default");
                const size = {
                    width: Math.min(900, initialArea.width),
                    height: Math.min(680, initialArea.height),
                };
                await waitForFrame(page, "settings", {
                    x: initialArea.x + (initialArea.width - size.width) / 2,
                    y: initialArea.y + (initialArea.height - size.height) / 2,
                    ...size,
                });

                // A preset leaves maximized state and becomes the remembered place.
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

                // Two orthogonal Dock edges (all 4 edges + insets verified in dock-layout-touch.test.ts).
                for (const edge of ["left", "bottom"] as const) {
                    await setDockEdgeViaManagement(page, edge);
                    await page.locator(`.dock-container[data-edge="${edge}"]`)
                        .waitFor();
                    await halves(edge);
                }
            }),
    );

    await runE2eStep(
        "双栏 Vibrancy 窗口标题栏与内容区接缝无 1px 透底缝隙",
        () =>
            withUser(
                "dwg_step_4",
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
                { contextOptions: { ...DESKTOP, deviceScaleFactor: 1.5 } },
            ),
    );

    await runE2eStep(
        "窗口浮岛几何契约、标题栏侧栏开关稳定性及窄窗/全屏退化",
        () =>
            withUser(
                "dwg_step_5",
                "/",
                async (page) => {
                    type WindowIslandSpec = {
                        id: "settings" | "ai" | "notes" | "apps" | "trash";
                        kind: "dual-pane-island" | "single-pane-glass";
                        ready: string;
                        island: string;
                        sidebar?: string;
                        firstSidebarControl?: string;
                        searchInput?: string;
                        workspaceSel?: string;
                    };

                    const specs: readonly WindowIslandSpec[] = [
                        {
                            id: "settings",
                            kind: "dual-pane-island",
                            ready: ".settings-layout",
                            island: ".settings-panel",
                            sidebar: ".settings-nav",
                            firstSidebarControl:
                                ".settings-nav .settings-nav-item",
                        },
                        {
                            id: "ai",
                            kind: "dual-pane-island",
                            ready: ".ask-page-shell",
                            island: ".ask-workspace",
                            sidebar: ".ask-sidebar",
                            firstSidebarControl: ".ask-sidebar__new-btn",
                            searchInput:
                                '.ask-sidebar__search input[data-variant="search"]',
                        },
                        {
                            id: "notes",
                            kind: "dual-pane-island",
                            ready: ".documents-layout",
                            island: ".documents-editor-pane",
                            sidebar: ".documents-sidebar",
                            firstSidebarControl:
                                ".documents-sidebar-header input",
                            searchInput:
                                '.documents-sidebar-header input[data-variant="search"]',
                            workspaceSel: ".documents-workspace",
                        },
                        {
                            id: "trash",
                            kind: "single-pane-glass",
                            ready: ".trash-page",
                            island: ".window-frame__content",
                        },
                        {
                            id: "apps",
                            kind: "single-pane-glass",
                            ready: ".workspace-body",
                            island: ".workspace-body",
                            searchInput:
                                '.library-apps-controls input[data-variant="search"]',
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
                            const content = el.querySelector<HTMLElement>(
                                ".window-frame__content",
                            );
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
                                borderTopRightRadius: parseFloat(
                                    islandStyle.borderTopRightRadius,
                                ),
                                borderBottomRightRadius: parseFloat(
                                    islandStyle.borderBottomRightRadius,
                                ),
                                borderBottomLeftRadius: parseFloat(
                                    islandStyle.borderBottomLeftRadius,
                                ),
                                frameBottomRightRadius: parseFloat(
                                    frameStyle.borderBottomRightRadius,
                                ),
                                contentBottomRightRadius: content
                                    ? parseFloat(
                                        getComputedStyle(content)
                                            .borderBottomRightRadius,
                                    )
                                    : NaN,
                                backgroundColor: islandStyle.backgroundColor,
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

                    const readMountedSearch = async (
                        id: "notes" | "ai" | "apps",
                        inputSel: string,
                        workspaceSel?: string,
                    ) => {
                        await settleAnimations(
                            page,
                            `[data-window-id="${id}"] ${inputSel}`,
                        );
                        return await windowFrame(page, id).evaluate(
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
                            { inputSel, workspaceSel },
                        );
                    };

                    const searchMetrics: Partial<
                        Record<
                            "notes" | "ai" | "apps",
                            Awaited<ReturnType<typeof readMountedSearch>>
                        >
                    > = {};

                    // Single pass: open each window once for island geometry + search input metrics.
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
                                metrics.rightInset >= 5 &&
                                    metrics.rightInset <= 7,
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
                                metrics.firstControlTop -
                                    metrics.islandRect.top,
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

                        if (
                            spec.searchInput &&
                            (spec.id === "notes" || spec.id === "ai" ||
                                spec.id === "apps")
                        ) {
                            const input = frame.locator(spec.searchInput)
                                .first();
                            await input.waitFor({ state: "visible" });
                            searchMetrics[spec.id] = await readMountedSearch(
                                spec.id,
                                spec.searchInput,
                                spec.workspaceSel,
                            );
                        }
                    }

                    const notesSearch = searchMetrics.notes!;
                    const aiSearch = searchMetrics.ai!;
                    const appsSearch = searchMetrics.apps!;
                    assert(
                        notesSearch.topClearance !== null &&
                            notesSearch.topClearance >= 2,
                        `notes search input top clearance expected >= 2px, got ${notesSearch.topClearance}`,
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
                            Math.abs(metrics.height - notesSearch.height) <=
                                0.5,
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

                    // Toggle data-glass="off" once against already-mounted windows (no re-opening).
                    await page.evaluate(() => {
                        document.documentElement.dataset.glass = "off";
                    });
                    const notesSearchGlassOff = await readMountedSearch(
                        "notes",
                        '.documents-sidebar-header input[data-variant="search"]',
                    );
                    const aiSearchGlassOff = await readMountedSearch(
                        "ai",
                        '.ask-sidebar__search input[data-variant="search"]',
                    );
                    const appsSearchGlassOff = await readMountedSearch(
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

                    {
                        const apps = windowFrame(page, "apps");
                        const notes = windowFrame(page, "notes");
                        assertEquals(
                            await apps.getAttribute("data-active"),
                            "true",
                        );
                        assertEquals(
                            await notes.getAttribute("data-active"),
                            "false",
                        );
                        await choosePreset(page, apps, "right");
                        await dockItem(page, "notes").click();
                        await choosePreset(page, notes, "left");
                        await page.mouse.move(1, 1);
                        await checkWindowControls(notes, true);
                        await checkWindowControls(apps, false);
                        const activeEdge = await frameEdge(notes);
                        await dockItem(page, "apps").click();
                        await page.mouse.move(1, 1);
                        await checkWindowControls(notes, false);
                        await checkWindowControls(apps, true);
                        const inactiveEdge = await frameEdge(notes);
                        assert(
                            activeEdge.some(
                                (value, i) =>
                                    Math.abs(value - inactiveEdge[i]) > 0.01,
                            ),
                            "frame edge must distinguish the active window",
                        );
                        await choosePreset(page, apps, "default");
                        await dockItem(page, "notes").click();
                        await choosePreset(page, notes, "default");
                        await dockItem(page, "apps").click();
                    }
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
                        await settleAnimations(
                            page,
                            `[data-window-id="${id}"]`,
                        );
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

                    const ensureWindowActive = async (
                        id: "settings" | "ai" | "notes",
                    ) => {
                        const frame = windowFrame(page, id);
                        const active = await frame.isVisible() &&
                            await frame.getAttribute("data-active") === "true";
                        if (!active) {
                            await dockItem(page, id).click();
                            await frame.waitFor({ state: "visible" });
                        }
                        return frame;
                    };

                    // Pebble visual style: concentric 26px outer/inner shell and uniform 20px floating islands (including collapsed sidebar).
                    const prevVisualAttrs = await page.evaluate(() => {
                        const root = document.documentElement;
                        const prev = {
                            visualStyle: root.dataset.visualStyle ?? null,
                            visualOpaque: root.dataset.visualOpaque ?? null,
                        };
                        root.dataset.visualStyle = "pebble";
                        root.dataset.visualOpaque = "true";
                        return prev;
                    });
                    try {
                        const pebbleSpecs: ReadonlyArray<{
                            id: "settings" | "ai" | "notes";
                            islandSel: string;
                            collapsedSel?: string;
                            expandedSel?: string;
                        }> = [
                            { id: "settings", islandSel: ".settings-panel" },
                            {
                                id: "notes",
                                islandSel: ".documents-editor-pane",
                                collapsedSel: ".documents-sidebar[hidden]",
                                expandedSel: ".documents-sidebar:not([hidden])",
                            },
                            {
                                id: "ai",
                                islandSel: ".ask-workspace",
                                collapsedSel:
                                    '.ask-page-shell[data-sidebar-collapsed="true"]',
                                expandedSel:
                                    '.ask-page-shell:not([data-sidebar-collapsed="true"])',
                            },
                        ];
                        for (const pSpec of pebbleSpecs) {
                            const frame = await ensureWindowActive(pSpec.id);
                            await settleAnimations(
                                page,
                                `[data-window-id="${pSpec.id}"]`,
                            );
                            const m = await measureIsland(
                                frame,
                                pSpec.islandSel,
                            );
                            assertEquals(
                                m.frameBottomRightRadius,
                                26,
                                `pebble ${pSpec.id} frameBottomRightRadius`,
                            );
                            assertEquals(
                                m.contentBottomRightRadius,
                                26,
                                `pebble ${pSpec.id} contentBottomRightRadius`,
                            );
                            assert(
                                m.rightInset >= 5 && m.rightInset <= 7,
                                `pebble ${pSpec.id} rightInset expected 5..7px, got ${m.rightInset}`,
                            );
                            assert(
                                m.bottomInset >= 5 && m.bottomInset <= 7,
                                `pebble ${pSpec.id} bottomInset expected 5..7px, got ${m.bottomInset}`,
                            );
                            for (
                                const [corner, val] of [
                                    ["topLeft", m.borderTopLeftRadius],
                                    ["topRight", m.borderTopRightRadius],
                                    ["bottomRight", m.borderBottomRightRadius],
                                    ["bottomLeft", m.borderBottomLeftRadius],
                                ] as const
                            ) {
                                assertEquals(
                                    val,
                                    20,
                                    `pebble ${pSpec.id} ${corner} radius`,
                                );
                            }
                            if (pSpec.collapsedSel && pSpec.expandedSel) {
                                const toggle = frame.locator(
                                    ".window-frame__leading button",
                                ).first();
                                await toggle.click();
                                await frame.locator(pSpec.collapsedSel)
                                    .waitFor({ state: "attached" });
                                await settleAnimations(
                                    page,
                                    `[data-window-id="${pSpec.id}"]`,
                                );
                                const cm = await measureIsland(
                                    frame,
                                    pSpec.islandSel,
                                );
                                assert(
                                    cm.leftInset >= 5 && cm.leftInset <= 7,
                                    `pebble ${pSpec.id} collapsed leftInset expected 5..7px, got ${cm.leftInset}`,
                                );
                                assert(
                                    cm.rightInset >= 5 && cm.rightInset <= 7,
                                    `pebble ${pSpec.id} collapsed rightInset expected 5..7px, got ${cm.rightInset}`,
                                );
                                assert(
                                    cm.bottomInset >= 5 && cm.bottomInset <= 7,
                                    `pebble ${pSpec.id} collapsed bottomInset expected 5..7px, got ${cm.bottomInset}`,
                                );
                                for (
                                    const [corner, val] of [
                                        ["topLeft", cm.borderTopLeftRadius],
                                        ["topRight", cm.borderTopRightRadius],
                                        [
                                            "bottomRight",
                                            cm.borderBottomRightRadius,
                                        ],
                                        [
                                            "bottomLeft",
                                            cm.borderBottomLeftRadius,
                                        ],
                                    ] as const
                                ) {
                                    assertEquals(
                                        val,
                                        20,
                                        `pebble ${pSpec.id} collapsed ${corner} radius`,
                                    );
                                }
                                await toggle.click();
                                await frame.locator(pSpec.expandedSel)
                                    .waitFor({ state: "attached" });
                                await settleAnimations(
                                    page,
                                    `[data-window-id="${pSpec.id}"]`,
                                );
                            }
                        }
                    } finally {
                        await page.evaluate((prev) => {
                            const root = document.documentElement;
                            if (prev.visualStyle === null) {
                                delete root.dataset.visualStyle;
                            } else {
                                root.dataset.visualStyle = prev.visualStyle;
                            }
                            if (prev.visualOpaque === null) {
                                delete root.dataset.visualOpaque;
                            } else {
                                root.dataset.visualOpaque = prev.visualOpaque;
                            }
                        }, prevVisualAttrs);
                    }

                    // Fullscreen degradation for notes: margin & radius drop to 0px, leading toggle stays visible.
                    const notes = await ensureWindowActive("notes");
                    await notes.locator('[data-notes-action="create"]').click();
                    // e2e-copy-ok: explicit a11y/label contract assertion
                    await notes.getByRole("button", { name: "全屏编辑" })
                        .click();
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
                    await notes.getByRole("button", { name: "退出全屏" })
                        .click();
                    await notes.locator("[data-window-fullscreen]").waitFor({
                        state: "detached",
                    });

                    // AI desktop fullscreen: single-row merged titlebar + floating sidebar drawer + Escape layering.
                    const ai = windowFrame(page, "ai");
                    await dockItem(page, "ai").click();
                    await ai
                        .and(page.locator('[data-active="true"]'))
                        .waitFor();
                    await ai
                        .locator('[data-window-action="fullscreen"]')
                        .click();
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
                            listHOverflow: list
                                ? list.scrollWidth > list.clientWidth + 1
                                : false,
                        };
                    });
                    assertEquals(aiFsCheck.backdrop, "transparent");
                    assert(
                        aiFsCheck.drawerTop >= aiFsCheck.titlebarBottom - 1,
                        `AI drawer overlaps titlebar: ${
                            JSON.stringify(aiFsCheck)
                        }`,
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

                    // Narrow degradation (<768px) + 390px mobile fullscreen checks on representative windows in one pass.
                    await page.setViewportSize({ width: 390, height: 844 });
                    const narrowSpecs: ReadonlyArray<{
                        id: "apps" | "ai" | "notes";
                        readySel: string;
                        islandSel: string;
                        actionSel?: string;
                        drawerSel?: string;
                    }> = [
                        {
                            id: "apps",
                            readySel: ".workspace-body",
                            islandSel: ".workspace-body",
                        },
                        {
                            id: "ai",
                            readySel: ".ask-page-shell",
                            islandSel: ".ask-workspace",
                            actionSel: '[data-ask-action="history"]',
                            drawerSel: "[data-ask-drawer]",
                        },
                        {
                            id: "notes",
                            readySel: ".documents-layout",
                            islandSel: ".documents-editor-pane",
                            actionSel: 'button[aria-controls="notes-sidebar"]',
                            drawerSel: "[data-notes-drawer]",
                        },
                    ];
                    for (const spec of narrowSpecs) {
                        await dockItem(page, spec.id).click();
                        const frame = windowFrame(page, spec.id);
                        await frame.waitFor({ state: "visible" });
                        await frame.locator(spec.readySel).waitFor({
                            state: "visible",
                        });
                        await page.waitForFunction(
                            (winId) =>
                                document.querySelector(
                                    `[data-window-id="${winId}"]`,
                                )?.getAttribute("data-host-narrow") === "true",
                            spec.id,
                        );
                        const narrowStyles = await frame.evaluate((el, sel) => {
                            const target = el.querySelector<HTMLElement>(sel)!;
                            const cs = getComputedStyle(target);
                            return {
                                marginRight: cs.marginRight,
                                marginBottom: cs.marginBottom,
                                borderTopLeftRadius: cs.borderTopLeftRadius,
                            };
                        }, spec.islandSel);
                        assertEquals(
                            narrowStyles.marginRight,
                            "0px",
                            `${spec.id} narrow marginRight`,
                        );
                        assertEquals(
                            narrowStyles.marginBottom,
                            "0px",
                            `${spec.id} narrow marginBottom`,
                        );
                        assertEquals(
                            narrowStyles.borderTopLeftRadius,
                            "0px",
                            `${spec.id} narrow borderTopLeftRadius`,
                        );

                        const { actionSel, drawerSel } = spec;
                        if (actionSel && drawerSel) {
                            await frame.locator(
                                '[data-window-action="fullscreen"]',
                            ).click();
                            await frame.locator("[data-window-fullscreen]")
                                .waitFor({ state: "attached" });
                            assertEquals(
                                await frame.locator(actionSel).count(),
                                1,
                                `${spec.id} 390px fullscreen must have a single sidebar toggle`,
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
                                    const drawer = el.querySelector<
                                        HTMLElement
                                    >(sel)!.getBoundingClientRect();
                                    const list = el.querySelector<HTMLElement>(
                                        "[data-ask-drawer] .ask-sidebar__list",
                                    );
                                    return {
                                        drawerTop: drawer.top,
                                        titlebarBottom: bar.bottom,
                                        drawerWidth: drawer.width,
                                        listHOverflow: list
                                            ? list.scrollWidth >
                                                list.clientWidth + 1
                                            : false,
                                    };
                                },
                                drawerSel,
                            );
                            assert(
                                mobileCheck.drawerTop >=
                                    mobileCheck.titlebarBottom - 1,
                                `${spec.id} 390px drawer overlaps titlebar: ${
                                    JSON.stringify(mobileCheck)
                                }`,
                            );
                            assert(
                                mobileCheck.drawerWidth >= 290 &&
                                    mobileCheck.drawerWidth <= 325,
                                `${spec.id} 390px drawer width expected ~308px, got ${mobileCheck.drawerWidth}`,
                            );
                            assertEquals(
                                mobileCheck.listHOverflow,
                                false,
                                `${spec.id} 390px list must not overflow horizontally`,
                            );
                            await page.keyboard.press("Escape");
                            await frame.locator(drawerSel).waitFor({
                                state: "hidden",
                            });
                            await page.keyboard.press("Escape");
                            await frame.locator("[data-window-fullscreen]")
                                .waitFor({ state: "detached" });
                        }
                    }
                },
                { withAiFixture: true },
            ),
    );
});

test("selected settings navigation has an independent keyboard outline", async () => {
    await using harness = await openE2eHarness();
    await using session = await openAuthenticatedPage(harness, {
        username: "settings_focus",
        path: "/settings/appearance",
        contextOptions: {
            viewport: { width: 1280, height: 800 },
            reducedMotion: "reduce",
        },
    });
    const { page } = session;
    for (const style of VISUAL_STYLE_IDS) {
        await page.locator(`[data-visual-style-option="${style}"]`).click();
        for (const theme of ["light", "dark"]) {
            await page.locator(`[data-theme-option="${theme}"]`).click();
            for (const accent of ACCENT_IDS) {
                const swatch = page.locator(
                    `.accent-swatch-color[data-accent="${accent}"]`,
                );
                await swatch.click();
                await page
                    .locator(
                        `html[data-theme="${theme}"][data-accent="${accent}"]`,
                    )
                    .waitFor();
                await checkSelectedFocus(
                    page,
                    `${style}/${theme}/${accent}/DPR1`,
                );
            }
        }
    }
    await page.locator('.accent-swatch-color[data-accent="wallpaper"]').click();
    await page.getByTestId("wallpaper-file-input").setInputFiles({
        name: "teal.png",
        mimeType: "image/png",
        buffer: await sharp({
            create: { width: 640, height: 360, channels: 3, background: "#147c78" },
        }).png().toBuffer(),
    });
    await page.waitForFunction(() =>
        Boolean(document.documentElement.style.getPropertyValue("--wallpaper-accent"))
    );
    await checkSelectedFocus(page, "wallpaper");
    await page.locator("[data-high-contrast-toggle]").click();
    await checkSelectedFocus(page, "high contrast");
    await page.emulateMedia({ forcedColors: "active" });
    await checkSelectedFocus(page, "forced colors");
});

for (const style of VISUAL_STYLE_IDS) {
    test(`settings titlebar contrast: ${style} in both window roles and interaction states`, async () => {
        await using harness = await openE2eHarness();
        await using session = await openAuthenticatedPage(harness, {
            username: "settings_ink",
            path: "/settings/appearance",
            contextOptions: {
                viewport: { width: 1600, height: 900 },
                reducedMotion: "reduce",
            },
        });
        const { page } = session;
        const settings = windowFrame(page, "settings");
        await choosePreset(page, settings, "left");
        await dockItem(page, "apps").click();
        await choosePreset(page, windowFrame(page, "apps"), "right");
        await dockItem(page, "settings").click();
        const controls = settings.locator(".window-frame__actions button:visible");
        const menu = settings.locator("[data-window-menu]");
        await page.locator(`[data-visual-style-option="${style}"]`).click();
        for (const theme of ["light", "dark"]) {
            await page.locator(`[data-theme-option="${theme}"]`).click();
            await page.mouse.move(1, 1);
            await checkWindowControls(settings, true);
            await settings.locator(".window-frame__titlebar").focus();
            for (let i = 0; i < 8 && !(await isFocused(menu)); i++) {
                await page.keyboard.press("Tab");
            }
            const buttons = await controls.all();
            for (const button of buttons) {
                assert(await button.evaluate((el) => el.matches(":focus-visible")));
                await checkWindowControls(settings, true);
                await page.keyboard.press("Tab");
            }
            await menu.click();
            await page.getByRole("menu").waitFor();
            await checkWindowControls(settings, true);
            await page.keyboard.press("Escape");
            await page.getByRole("menu").waitFor({ state: "hidden" });
            for (const active of [true, false]) {
                if (!active) {
                    await dockItem(page, "apps").click();
                    await page.mouse.move(1, 1);
                    await checkWindowControls(settings, false);
                }
                for (const button of buttons) {
                    await button.hover();
                    await checkWindowControls(settings, active);
                    // The menu opens on down; other non-dismiss actions activate
                    // the background window on down rather than staying inactive.
                    if (await button.getAttribute("data-window-menu") !== null ||
                        (!active && await button.getAttribute("data-window-dismiss") === null)) continue;
                    await page.mouse.down();
                    try {
                        assert(await button.evaluate((el) => el.matches(":active")));
                        await checkWindowControls(settings, active);
                    } finally {
                        await page.mouse.move(1, 1);
                        await page.mouse.up();
                    }
                }
            }
            await dockItem(page, "settings").click();
            await settings.and(page.locator('[data-active="true"]')).waitFor();
        }
    });
}
