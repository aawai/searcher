import { runE2eStep } from "./helpers/step.ts";
import { test } from "vitest";
import { assert, assertEquals } from "@std/assert";
import type { BrowserContextOptions, Locator, Page } from "playwright";
import { assertTouchSlot } from "./helpers/touch-target.ts";
import { assertNoHorizontalOverflow, settleAnimations, settlePresentation } from "./helpers/browser.ts";
import { dockItem, windowFrame } from "./helpers/dock.ts";
import { ensureSidebarOpen, openNoteRows } from "./helpers/library.ts";
import {
    apiRequest,
    type E2eHarness,
    loginAndVisit,
    openE2eHarness,
} from "./helpers/production-app.ts";

const APPS = '[data-window-id="apps"]';
const NOTES = '[data-window-id="notes"]';
const DESKTOP: BrowserContextOptions = {
    viewport: { width: 1440, height: 900 },
};

async function box(page: Page, selector: string) {
    await settleAnimations(page, selector);
    const rect = await page.locator(selector).boundingBox();
    assert(rect, `${selector} has a box`);
    return rect;
}

/** A new note opens immediately and is persisted after the first input. */
async function createNote(page: Page, title: string) {
    await ensureSidebarOpen(page);
    const frame = windowFrame(page, "notes");
    await frame.locator('[data-notes-action="create"]').click();
    const created = page.waitForResponse((response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname === "/api/documents" && response.ok()
    );
    await frame.locator('[data-notes-field="title"]').fill(
        title,
    );
    await created;
}

const isFocused = (locator: Locator) =>
    locator.evaluate((el) => el === document.activeElement);

async function openUser(
    harness: E2eHarness,
    username: string,
    path: string,
    options: BrowserContextOptions = DESKTOP,
) {
    const context = await harness.browser.newContext(options);
    const page = await context.newPage();
    const user = await harness.app.seedAskFixtureUser({ username });
    await loginAndVisit(page, harness.origin, path, user);
    return { context, page, [Symbol.asyncDispose]: () => context.close() };
}

test("添加应用打开方式：触屏可滚动至完整选项并单独选择", async () => {
    await using harness = await openE2eHarness();
    await using session = await openUser(harness, "apps_touch", "/?view=apps", {
        viewport: { width: 320, height: 568 },
        hasTouch: true,
    });
    const { page } = session;
    const apps = windowFrame(page, "apps");
    // e2e-copy-ok: the empty library action has no data hook.
    await apps.getByRole("button", { name: "添加应用", exact: true }).tap();
    await page.locator("#app-url-input").fill("https://example.com/".padEnd(240, "u"));
    await page.locator("#app-name-input").fill("应".repeat(173));
    await assertNoHorizontalOverflow(page, "long app form");
    const choices = page.getByRole("dialog").getByRole("radiogroup");
    await choices.scrollIntoViewIfNeeded();
    await settlePresentation(page);
    const options = choices.getByRole("radio");
    assertEquals(await options.count(), 3);
    for (const option of await options.all()) {
        const width = await option.evaluate((button) => {
            const range = document.createRange();
            range.selectNodeContents(button);
            const text = range.getBoundingClientRect();
            const box = button.getBoundingClientRect();
            return text.left >= box.left && text.right <= box.right
                ? box.width
                : 0;
        });
        assert(width > 0);
        await assertTouchSlot(option, width);
        await option.tap();
        await settlePresentation(page);
        assertEquals(await option.getAttribute("aria-checked"), "true");
    }
});

test("library windows contracts", async () => {
    await using harness = await openE2eHarness();
    const { origin } = harness;

    await runE2eStep(
        "应用窗口首次出现在任务栏图标旁，再次点击图标切换最小化与恢复",
        async () => {
            await using s = await openUser(harness, "lw_step_1", "/");
            const { page } = s;
            const icon = dockItem(page, "apps");
            const frame = windowFrame(page, "apps");

            await icon.click();
            await page.waitForURL(`${origin}/?view=apps`);
            await frame.waitFor({ state: "visible" });
            const anchored = await box(page, APPS);
            const iconBox = await icon.boundingBox();
            assert(iconBox);
            assert(
                anchored.y + anchored.height <= iconBox.y,
                "opens above the bottom Dock",
            );
            assert(
                Math.abs(
                    anchored.x + anchored.width / 2 -
                        (iconBox.x + iconBox.width / 2),
                ) <= 1,
                "centered on its icon",
            );

            await icon.click();
            await frame.waitFor({ state: "hidden" });
            await page.waitForURL(`${origin}/`);
            assertEquals(
                await icon.getAttribute("data-window-status"),
                "minimized",
            );
            await icon.click();
            await page.waitForURL(`${origin}/?view=apps`);
            await frame.waitFor({ state: "visible" });
            assertEquals(await box(page, APPS), anchored);

            await page.mouse.click(100, 450);
            await frame.waitFor({ state: "hidden" });
            await page.waitForURL(`${origin}/`);
            await icon.click();
            await frame.waitFor({ state: "visible" });

            await page.evaluate(() =>
                globalThis.dispatchEvent(new Event("blur"))
            );
            await settlePresentation(page, frame);
            assert(await frame.isVisible());

            await dockItem(page, "settings").click();
            await page.waitForURL(/\/settings/);
            await page.locator('[data-window-id="settings"][data-active="true"]').waitFor();
            assertEquals(
                await icon.getAttribute("data-window-status"),
                "visible",
            );
            await icon.click();
            await page.waitForURL(`${origin}/?view=apps`);
            await frame.waitFor({ state: "visible" });

            // e2e-copy-ok: legacy UI control pending dedicated hook
            await frame.getByRole("button", { name: "添加应用", exact: true })
                .click();
            const dialog = page.getByRole("dialog");
            await dialog.waitFor();
            await page.keyboard.press("Escape");
            await dialog.waitFor({ state: "detached" });
            assert(await frame.isVisible());
        },
    );

    await runE2eStep(
        "移动过的应用窗口点击图标仍切换显示，重开时记住位置",
        async () => {
            await using s = await openUser(harness, "lw_step_2", "/");
            const { page } = s;
            const icon = dockItem(page, "apps");
            const frame = windowFrame(page, "apps");
            await icon.click();
            await frame.waitFor({ state: "visible" });
            const before = await box(page, APPS);
            const titleBox = await frame.locator(".window-frame__title")
                .boundingBox();
            assert(titleBox);
            await page.mouse.move(titleBox.x + 4, titleBox.y + 4);
            await page.mouse.down();
            await page.evaluate(() =>
                new Promise((resolve) =>
                    requestAnimationFrame(() => requestAnimationFrame(resolve))
                )
            );
            assertEquals(await box(page, APPS), before);
            await page.mouse.move(titleBox.x - 116, titleBox.y + 4, {
                steps: 4,
            });
            await page.mouse.up();
            const moved = await box(page, APPS);
            assert(moved.x < before.x, "the title bar drags the window");

            await dockItem(page, "settings").click();
            await page.waitForURL(/\/settings/);
            assertEquals(
                await icon.getAttribute("data-window-status"),
                "visible",
            );
            assert(await frame.isVisible());

            await icon.click();
            await page.waitForURL(`${origin}/?view=apps`);
            assertEquals(await box(page, APPS), moved);
            await icon.click();
            await frame.waitFor({ state: "hidden" });
            assertEquals(
                await icon.getAttribute("data-window-status"),
                "minimized",
            );
            await icon.click();
            await frame.waitFor({ state: "visible" });
            assertEquals(await box(page, APPS), moved);

            await frame.locator('[data-window-action="close"]').click();
            await frame.waitFor({ state: "hidden" });
            await icon.click();
            await frame.waitFor({ state: "visible" });
            assertEquals(await box(page, APPS), moved);
        },
    );

    await runE2eStep("笔记窗口最小化保留编辑内容，Escape 直接最小化", async () => {
        await using s = await openUser(harness, "lw_step_3", "/");
        const { page } = s;
        const icon = dockItem(page, "notes");
        const frame = windowFrame(page, "notes");
        await icon.click();
        await page.waitForURL(`${origin}/?view=notes`);
        await createNote(page, "窗口内的笔记");
        const title = frame.locator('[data-notes-field="title"]');
        const editor = frame.locator(".ProseMirror");
        await editor.click();
        await page.keyboard.type("最小化后仍在编辑");

        await frame.locator('[data-window-action="minimize"]').click();
        await frame.waitFor({ state: "hidden" });
        await page.waitForURL(`${origin}/`);
        assertEquals(
            await icon.getAttribute("data-window-status"),
            "minimized",
        );
        await icon.click();
        await page.waitForURL(`${origin}/?view=notes`);
        await frame.waitFor({ state: "visible" });
        assertEquals(await title.inputValue(), "窗口内的笔记");
        assertEquals(await editor.textContent(), "最小化后仍在编辑");

        // ProseMirror 正文编辑态：第 1 下 Esc 仅 blur 退出编辑焦点，第 2 下再最小化
        await editor.click();
        await page.waitForFunction(() =>
            document.activeElement?.closest(".ProseMirror") !== null
        );
        await page.keyboard.press("Escape");
        await page.waitForFunction(() =>
            document.activeElement?.closest(".ProseMirror") === null
        );
        assert(await frame.isVisible());
        assertEquals(page.url(), `${origin}/?view=notes`);
        await page.keyboard.press("Escape");
        await frame.waitFor({ state: "hidden" });
        await page.waitForURL(`${origin}/`);

        // 标题框 / 非正文焦点：沿用原契约，第 1 下 Esc 直接最小化
        await icon.click();
        await frame.waitFor({ state: "visible" });
        await title.focus();
        await page.keyboard.press("Escape");
        await frame.waitFor({ state: "hidden" });
        await page.waitForURL(`${origin}/`);

        await icon.click();
        await frame.locator('[data-window-action="close"]').click();
        await frame.waitFor({ state: "hidden" });
        assertEquals(await icon.getAttribute("data-window-status"), null);
    });

    await runE2eStep(
        "全屏笔记覆盖视口，左上角保留侧栏抽屉开关，Escape 先关抽屉再退全屏",
        async () => {
            await using s = await openUser(
                harness,
                "lw_step_4",
                "/?view=notes",
            );
            const { page } = s;
            const frame = windowFrame(page, "notes");
            await createNote(page, "全屏笔记");
            // e2e-copy-ok: legacy UI control pending dedicated hook
            const sidebar = frame.getByRole("button", {
                name: "文档侧栏",
                exact: true,
            });
            const sidebarExpanded = await sidebar.getAttribute("aria-expanded");
            // e2e-copy-ok: explicit a11y/label contract assertion
            await frame.getByRole("button", { name: "全屏编辑" }).click();
            await page.waitForFunction((selector) => {
                const rect = document.querySelector(selector)
                    ?.getBoundingClientRect();
                return rect?.width === innerWidth &&
                    rect.height === innerHeight;
            }, NOTES);
            await dockItem(page, "notes").waitFor({ state: "detached" });
            assertEquals(await sidebar.isVisible(), true);
            assertEquals(await sidebar.getAttribute("aria-expanded"), "false");
            await sidebar.click();
            await frame.locator('[data-notes-drawer]').waitFor({
                state: "visible",
            });
            assertEquals(await sidebar.getAttribute("aria-expanded"), "true");
            // PC fullscreen drawer keeps transparent backdrop and stays open after selecting an existing note.
            assertEquals(
                await frame.locator(".window-drawer-layer").getAttribute(
                    "data-backdrop",
                ),
                "transparent",
            );
            const titlebarBox = await frame.locator(".window-frame__titlebar")
                .boundingBox();
            const drawerBox = await frame.locator("[data-notes-drawer]")
                .boundingBox();
            assert(titlebarBox && drawerBox);
            assert(
                drawerBox.y >= titlebarBox.y + titlebarBox.height - 1,
                `notes drawer top ${drawerBox.y} must clear titlebar bottom ${
                    titlebarBox.y + titlebarBox.height
                }`,
            );
            const firstNote = frame.locator('[data-notes-drawer] [role="treeitem"]')
                .first();
            await firstNote.waitFor({ state: "visible" });
            await firstNote.click();
            await page.waitForTimeout(250);
            assertEquals(
                await frame.locator("[data-notes-drawer]").isVisible(),
                true,
                "PC fullscreen drawer should remain open when switching notes",
            );
            // Single toggle button: no duplicate sidebar toggle rendered inside content/drawer.
            assertEquals(
                // e2e-copy-ok: explicit a11y/label contract assertion
                await frame.getByRole("button", {
                    name: "文档侧栏",
                    exact: true,
                }).count(),
                1,
            );
            // First Escape closes the drawer, leaving full screen active.
            await page.keyboard.press("Escape");
            await frame.locator('[data-notes-drawer]').waitFor({
                state: "hidden",
            });
            await frame.locator("[data-window-fullscreen]").waitFor({
                state: "attached",
            });
            // Second Escape exits full screen without minimizing the window.
            // e2e-copy-ok: explicit a11y/label contract assertion
            await frame.getByRole("button", { name: "退出全屏" }).focus();
            await page.keyboard.press("Escape");
            // e2e-copy-ok: explicit a11y/label contract assertion
            await frame.getByRole("button", { name: "全屏编辑" }).waitFor();
            assertEquals(
                await sidebar.getAttribute("aria-expanded"),
                sidebarExpanded,
            );
            assert(await frame.isVisible());
            assertEquals(page.url(), `${origin}/?view=notes`);
        },
    );

    await runE2eStep("大纲在窗口调整时保留展开状态，覆盖层不阻止编辑", async () => {
        await using s = await openUser(harness, "lw_step_5", "/?view=notes", {
            viewport: { width: 1600, height: 900 },
        });
        const { page } = s;
        const frame = windowFrame(page, "notes");
        await createNote(page, "大纲宽度测试");
        // e2e-copy-ok: explicit a11y/label contract assertion
        const outlineButton = frame.getByRole("button", {
            name: "大纲",
            exact: true,
        });
        const overlay = frame.locator(".document-outline-panel--overlay");
        const editor = frame.locator(".ProseMirror");

        await outlineButton.click();
        await overlay.waitFor({ state: "visible" });
        await editor.fill("覆盖层打开时仍可编辑");
        assertEquals(await editor.textContent(), "覆盖层打开时仍可编辑");
        // e2e-copy-ok: explicit a11y/label contract assertion
        await overlay.getByRole("button", { name: "收起大纲", exact: true })
            .focus();
        await page.keyboard.press("Escape");
        await overlay.waitFor({ state: "detached" });
        assertEquals(await isFocused(outlineButton), true);
        await outlineButton.click();
        await overlay.waitFor({ state: "visible" });

        const resizeLeftEdge = async (key: "ArrowLeft" | "ArrowRight") => {
            await frame.locator("[data-window-menu]").click();
            await page.locator('[data-window-submenu="move-resize"]').click();
            await page.locator('[data-window-op="resize-w"]').click();
            for (let i = 0; i < 18; i++) await page.keyboard.press(key);
            await page.keyboard.press("Enter");
        };

        await resizeLeftEdge("ArrowLeft");
        await frame.locator(
            ".document-outline-panel:not(.document-outline-panel--overlay)",
        ).waitFor({ state: "visible" });
        assertEquals(await editor.textContent(), "覆盖层打开时仍可编辑");

        await resizeLeftEdge("ArrowRight");
        await overlay.waitFor({ state: "visible" });

        await page.setViewportSize({ width: 390, height: 900 });
        await page.waitForFunction(() =>
            document.querySelector(
                '.documents-layout[data-outline-drawer="closed"]',
            ) !== null
        );
        const sidebarDismiss = frame.locator(
            '[data-notes-action="close-sidebar"]',
        );
        if (await sidebarDismiss.isVisible()) {
            const box = await sidebarDismiss.boundingBox();
            if (box) {
                await sidebarDismiss.click({
                    position: { x: box.width - 12, y: box.height / 2 },
                });
            }
        }
        await outlineButton.click();
        // e2e-copy-ok: explicit a11y/label contract assertion
        await frame.getByRole("dialog", { name: "文档大纲", exact: true })
            .waitFor({ state: "visible" });
        await page.setViewportSize({ width: 1600, height: 900 });
        await page.waitForFunction(() =>
            document.querySelector(".documents-layout")?.getAttribute(
                "data-outline-drawer",
            ) ===
                null
        );
        await frame.locator(".document-outline-panel").waitFor({
            state: "visible",
        });
        assertEquals(await outlineButton.getAttribute("aria-pressed"), "true");
        assertEquals(await editor.textContent(), "覆盖层打开时仍可编辑");
    });

    await runE2eStep(
        "窄窗口大纲右侧抽屉选择标题、关闭并与笔记侧栏互斥",
        async () => {
            await using s = await openUser(
                harness,
                "lw_step_6",
                "/?view=notes",
                {
                    viewport: { width: 390, height: 844 },
                },
            );
            const { page } = s;
            const frame = windowFrame(page, "notes");
            await createNote(page, "抽屉大纲测试");
            const editor = frame.locator(".ProseMirror");
            await editor.click();
            await page.keyboard.type("# ");
            await page.keyboard.type("抽屉标题");
            // e2e-copy-ok: dynamic fixture entity text
            await editor.locator("h1").filter({ hasText: "抽屉标题" })
                .waitFor();

            const layout = frame.locator(".documents-layout");
            // e2e-copy-ok: explicit a11y/label contract assertion
            const drawer = frame.getByRole("dialog", {
                name: "文档大纲",
                exact: true,
            });
            // e2e-copy-ok: explicit a11y/label contract assertion
            const outlineButton = frame.getByRole("button", {
                name: "大纲",
                exact: true,
            });
            // e2e-copy-ok: legacy UI control pending dedicated hook
            const sidebarButton = frame.getByRole("button", {
                name: "文档侧栏",
                exact: true,
            });
            // e2e-copy-ok: dynamic fixture entity text
            const heading = drawer.getByRole("button", {
                name: "抽屉标题",
                exact: true,
            });
            // e2e-copy-ok: explicit a11y/label contract assertion
            const dismiss = drawer.getByRole("button", {
                name: "关闭文档大纲",
                exact: true,
            });

            await outlineButton.click();
            await heading.click();
            await page.waitForFunction(() =>
                document.querySelector(
                    '.documents-layout[data-outline-drawer="closed"]',
                ) !== null
            );
            assertEquals(
                await outlineButton.getAttribute("aria-pressed"),
                "false",
            );
            await page.waitForFunction(() =>
                document.activeElement?.classList.contains("ProseMirror")
            );

            await outlineButton.click();
            await drawer.waitFor({ state: "visible" });
            assertEquals(
                await layout.locator(".documents-editor-pane").evaluate((el) =>
                    (el as HTMLElement).inert
                ),
                true,
            );
            await heading.focus();
            await page.keyboard.press("Tab");
            assertEquals(await isFocused(dismiss), true);
            await page.keyboard.press("Shift+Tab");
            assertEquals(await isFocused(heading), true);
            await page.waitForFunction(() => {
                const lr = document.querySelector(".documents-layout")
                    ?.getBoundingClientRect();
                const or = document.querySelector(
                    ".documents-outline-drawer .document-outline-sidebar",
                )?.getBoundingClientRect();
                return Boolean(lr && or) &&
                    Math.abs(or!.right - lr!.right) <= 1;
            });
            assertEquals(await layout.getAttribute("data-drawer"), "closed");

            await dismiss.click();
            await drawer.waitFor({ state: "hidden" });
            await outlineButton.click();
            // e2e-copy-ok: explicit a11y/label contract assertion
            await drawer.getByRole("button", { name: "收起大纲", exact: true })
                .click();
            await drawer.waitFor({ state: "hidden" });

            await sidebarButton.click();
            await page.waitForFunction(() =>
                document.querySelector(
                    '.documents-layout[data-drawer="open"]',
                ) !== null
            );
            assertEquals(
                await layout.getAttribute("data-outline-drawer"),
                "closed",
            );
            const dismissBackdrop = frame.locator(
                '[data-notes-action="close-sidebar"]',
            );
            const dismissBox = await dismissBackdrop.boundingBox();
            assert(dismissBox);
            await dismissBackdrop.click({
                position: {
                    x: dismissBox.width - 12,
                    y: dismissBox.height / 2,
                },
            });
            await outlineButton.click();
            await drawer.waitFor({ state: "visible" });
            await page.keyboard.press("Escape");
            await drawer.waitFor({ state: "hidden" });
            await page.waitForFunction(() =>
                document.activeElement?.getAttribute("aria-label") === "大纲"
            );
            assert(await frame.isVisible());

            await outlineButton.click();
            await drawer.waitFor({ state: "visible" });
            const before = await box(page, NOTES);
            await page.setViewportSize({ width: 450, height: 844 });
            await page.waitForFunction((width) => {
                const rect = document.querySelector('[data-window-id="notes"]')
                    ?.getBoundingClientRect();
                return rect !== undefined && rect.width !== width;
            }, before.width);
            assertEquals(
                await layout.getAttribute("data-outline-drawer"),
                "open",
            );
            await heading.waitFor();
        },
    );

    await runE2eStep(
        "窄屏应用与笔记窗口为单活动窗口，任务栏入口可切回另一窗口",
        async () => {
            await using s = await openUser(harness, "lw_step_7", "/", {
                viewport: { width: 390, height: 844 },
            });
            const { page } = s;
            const appsIcon = dockItem(page, "apps");
            const appsFrame = windowFrame(page, "apps");
            const notesFrame = windowFrame(page, "notes");
            await appsIcon.click();
            await appsFrame.waitFor({ state: "visible" });
            assert((await box(page, APPS)).width >= 340, "near full width");
            await dockItem(page, "notes").click();
            await notesFrame.waitFor({ state: "visible" });
            await appsFrame.waitFor({ state: "hidden" });
            assertEquals(
                await appsIcon.getAttribute("data-window-status"),
                "visible",
            );
            await appsIcon.click();
            await page.waitForURL(`${origin}/?view=apps`);
            await appsFrame.waitFor({ state: "visible" });
            await notesFrame.waitFor({ state: "hidden" });
        },
    );

    await runE2eStep(
        "后台笔记窗口含链接时页面保持可交互，Tab 跳过后台窗口",
        async () => {
            await using s = await openUser(harness, "lw_step_8", "/");
            const { page } = s;
            const answered = <T>(work: Promise<T>) =>
                Promise.race([
                    work,
                    new Promise<never>((_, reject) =>
                        setTimeout(
                            () => reject(new Error("page stopped responding")),
                            5000,
                        )
                    ),
                ]);
            await apiRequest(page, "/api/documents", "POST", {
                title: "链接笔记",
                body: "参见 [示例](https://example.com/) 一节。",
            });
            const rows = await openNoteRows(page);
            await rows.locator("[data-document-id] h4 button", {
                // e2e-copy-ok: dynamic fixture entity text
                hasText: "链接笔记",
            }).click();
            const link = windowFrame(page, "notes").locator(
                '.ProseMirror a[href="https://example.com/"]',
            );
            await link.waitFor();
            // Store a JS reference instead of mutating attributes inside
            // .ProseMirror (prosemirror-view 1.45 reconciles unknown attrs).
            await link.evaluate((el) => {
                (globalThis as { __probeLink?: Element }).__probeLink = el;
            });

            await dockItem(page, "settings").click();
            await windowFrame(page, "settings").waitFor({ state: "visible" });
            await answered(page.waitForTimeout(500));
            assertEquals(
                await answered(link.evaluate((el) => ({
                    sameNode: el ===
                        (globalThis as { __probeLink?: Element }).__probeLink,
                    tabindex: el.getAttribute("tabindex"),
                }))),
                { sameNode: true, tabindex: null },
            );

            const before = await page.evaluateHandle(() => {
                const frame = document.querySelector(
                    '[data-window-id="notes"]',
                )!;
                const stops = Array.from(
                    document.querySelectorAll<HTMLElement>(
                        "a[href], button, input",
                    ),
                ).filter((el) =>
                    el.tabIndex >= 0 && el.getClientRects().length > 0 &&
                    !el.closest(".window-frame, [data-background-layer]") &&
                    frame.compareDocumentPosition(el) &
                        Node.DOCUMENT_POSITION_PRECEDING
                );
                return stops.at(-1) ?? null;
            });
            const start = before.asElement();
            assert(start, "a Tab stop precedes the note window");
            await start.focus();
            await page.keyboard.press("Tab");
            assertEquals(
                await page.evaluate(() => ({
                    inNotes: Boolean(
                        document.activeElement?.closest(
                            '[data-window-id="notes"]',
                        ),
                    ),
                    onBody: document.activeElement === document.body,
                })),
                { inNotes: false, onBody: false },
            );
            await page.keyboard.press("Shift+Tab");
            assertEquals(
                await start.evaluate((el) => el === document.activeElement),
                true,
            );
        },
    );
});
