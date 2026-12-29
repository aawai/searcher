import { test } from "vitest";
import { assertEquals } from "@std/assert";
import { settlePresentation } from "./helpers/browser.ts";
import { openDocumentPage } from "./helpers/documents.ts";
import {
    createHomeNote,
    homeNote,
    openHomeNotesFixture,
    reloadHome,
    waitForNoteCards,
} from "./helpers/home-notes.ts";
import { closeLibrary, libraryWindow, openNotes } from "./helpers/library.ts";
import { apiRequest, openE2eHarness } from "./helpers/production-app.ts";

test("只读文档在编辑器和首页拒绝待办及备用保存，退出后仅发送新操作", async () => {
    await using fixture = await openHomeNotesFixture({
        viewport: { width: 1440, height: 900 },
    });
    const { page } = fixture;
    const body = "- [ ] 待校对";
    const doc = await createHomeNote(page, { title: "校对稿", body });
    await reloadHome(page);
    await waitForNoteCards(page, 1);
    const writes: string[] = [];
    const path = `/api/documents/${doc.id}`;
    page.on("request", (request) => {
        const url = new URL(request.url()).pathname;
        if (
            (request.method() === "PATCH" && url === path) ||
            (request.method() === "POST" &&
                url === "/api/documents/tasks/quick-add")
        ) {
            writes.push(url);
        }
    });
    const frame = libraryWindow(page);
    const rich = frame.locator(".ProseMirror");
    const task = page
        .locator('[data-masthead-tasks] [data-slot="checkbox"]')
        .first();
    const open = async () => {
        await homeNote(page, "校对稿").click();
        await rich.waitFor();
    };
    await open();
    const printSize = async () => {
        await page.emulateMedia({ media: "print" });
        try {
            return await rich.evaluate((el) => getComputedStyle(el).fontSize);
        } finally {
            await page.emulateMedia({ media: "screen" });
        }
    };
    const initialPrintSize = await printSize();
    const initialSize = await rich.evaluate(
        (el) => getComputedStyle(el).fontSize,
    );
    const more = frame.locator('[data-notes-action="more"]');
    await more.click();
    await page.locator('[data-notes-action="reading-settings"]').hover();
    await page.locator('[data-notes-action="font-large"]').click();
    await page.locator('[data-notes-action="width-small"]').click();
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    await page
        .locator('[data-notes-action="reading-settings"]')
        .waitFor({ state: "hidden" });
    const largeSize = await rich.evaluate(
        (el) => getComputedStyle(el).fontSize,
    );
    assertEquals(parseFloat(largeSize) > parseFloat(initialSize), true);
    assertEquals(await printSize(), initialPrintSize);
    await more.click();
    await page.locator('[data-notes-action="enter-readonly"]').click();
    await frame.locator('.ProseMirror[contenteditable="false"]').waitFor();
    assertEquals(
        await frame.locator('[data-notes-field="title"]').isEditable(),
        false,
    );
    await rich.locator('input[type="checkbox"]:visible').first().click();
    await rich.press("Control+z");
    await rich.press("Control+s");
    await frame.locator("[data-doc-mode-trigger]").click();
    await page.locator('[data-doc-mode="source"]').click();
    const source = frame.locator('[data-notes-field="source"]');
    await source.waitFor();
    assertEquals(await source.isEditable(), false);
    await frame.locator("[data-doc-mode-trigger]").click();
    await page.locator('[data-doc-mode="continuous"]').click();
    await frame.locator('.ProseMirror[contenteditable="false"]').waitFor();
    assertEquals(
        await rich
            .locator('input[type="checkbox"]:visible')
            .first()
            .isChecked(),
        false,
    );
    await task.click();
    await page.locator(".home-masthead__quick-todo-error").waitFor();
    // A desktop click minimizes the editor without unmounting its session.
    await openNotes(page);
    await closeLibrary(page);
    await task.click();
    await page.locator(".home-masthead__quick-todo-error").waitFor();
    const masthead = page.locator(".home-masthead");
    const input = masthead.locator(".home-masthead__quick-todo-input");
    await input.focus();
    await masthead.locator("[data-masthead-todo-target]").click();
    // e2e-copy-ok: dynamic fixture entity text
    await page.getByRole("menuitemradio").filter({ hasText: "校对稿" }).click();
    await input.fill("保留这项输入");
    await input.press("Enter");
    await masthead.locator(".home-masthead__quick-todo-error").waitFor();
    assertEquals(await input.inputValue(), "保留这项输入");
    await open();
    await frame
        .locator('[data-reading-width="small"][data-reading-font="large"]')
        .waitFor();
    assertEquals(
        await rich.evaluate((el) => getComputedStyle(el).fontSize),
        largeSize,
    );
    await frame.locator('[data-notes-action="exit-readonly"]').click();
    await frame.locator('.ProseMirror[contenteditable="true"]').waitFor();
    await closeLibrary(page);
    await page.waitForTimeout(1700); // Beyond the home task debounce interval.
    assertEquals(writes, []);
    assertEquals((await apiRequest<{ body: string }>(page, path)).body, body);
    const saved = page.waitForResponse(
        (res) =>
            res.request().method() === "PATCH" &&
            res.url().endsWith(path) &&
            res.ok(),
    );
    await task.click();
    await saved;
    assertEquals(writes, [path]);
    assertEquals(
        (await apiRequest<{ body: string }>(page, path)).body,
        "- [x] 待校对",
    );
});

test("窄屏可触摸退出只读、键盘退出减干扰，保留既有全屏及工具栏状态", async () => {
    await using harness = await openE2eHarness();
    const title = "窄屏阅读";
    await using session = await openDocumentPage(
        harness,
        "doc_readonly_narrow",
        ({ note }) =>
            note({
                title,
                body: "保留布局",
                isHomeFixed: true,
                homeSortOrder: 0,
            }),
        {
            viewport: { width: 320, height: 568 },
            hasTouch: true,
            reducedMotion: "reduce",
        },
        "/?view=notes",
    );
    const { page } = session;
    const frame = libraryWindow(page);
    await frame.getByRole("treeitem", { name: title }).tap();
    await frame.locator(".ProseMirror").waitFor();
    await settlePresentation(page);
    const toolbar = frame.locator(".document-editor-toolbar");
    const visible = await toolbar.isVisible();
    const more = frame.locator('[data-notes-action="more"]');
    await more.tap();
    await page.locator('[data-notes-action="enter-readonly"]').tap();
    await frame.locator('[data-notes-action="exit-readonly"]').tap();
    await frame.locator('.ProseMirror[contenteditable="true"]').waitFor();
    await frame.locator('[data-window-action="fullscreen"]').tap();
    const fullscreen = frame.locator("[data-window-fullscreen]");
    await fullscreen.waitFor();
    await more.tap();
    await page.locator('[data-notes-action="toggle-quiet"]').tap();
    const exit = frame.locator('[data-notes-action="exit-quiet"]');
    await exit.waitFor();
    assertEquals(await toolbar.isVisible(), false);
    await page.keyboard.press("Escape");
    await exit.waitFor({ state: "hidden" });
    assertEquals(await fullscreen.isVisible(), true);
    assertEquals(await toolbar.isVisible(), visible);
    await more.tap();
    await page.locator('[data-notes-action="enter-readonly"]').tap();
    await frame.locator('[data-notes-action="exit-readonly"]').waitFor();
    await page.keyboard.press("Escape");
    await frame.locator('.ProseMirror[contenteditable="true"]').waitFor();
});
