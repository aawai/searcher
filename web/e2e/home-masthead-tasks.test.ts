import { test } from "vitest";
import { assertEquals } from "@std/assert";
import type { Page } from "playwright";
import {
    createHomeNote,
    homeNote,
    openHomeNotesFixture,
    reloadHome,
    waitForNoteCards,
} from "./helpers/home-notes.ts";
import {
    clickIntoEditor,
    closeLibrary,
    libraryPanel,
    openNotes,
} from "./helpers/library.ts";
import { apiRequest } from "./helpers/production-app.ts";

const waitDocPatch = (page: Page, id: string) =>
    page.waitForResponse((res) =>
        res.request().method() === "PATCH" &&
        res.url().endsWith(`/api/documents/${id}`) && res.ok()
    );

const waitSectionCount = (page: Page, expected: string) =>
    page.waitForFunction(
        (text) =>
            document.querySelector(".home-masthead__section-count")
                ?.textContent === text,
        expected,
    );

const readDocBody = async (page: Page, id: string) =>
    (await apiRequest<{ body: string }>(page, `/api/documents/${id}`)).body;

test("masthead task checkboxes list open and completed tasks in order, toggle both ways, persist across reload, and save through the document version", async () => {
    await using fixture = await openHomeNotesFixture({
        viewport: { width: 1440, height: 900 },
    });
    const { page } = fixture;
    const note = await createHomeNote(page, {
        title: "直接勾选",
        body: "- [ ] 第一项\n- [x] 第二项\n\n```\n- [ ] 代码里的不是任务\n```",
    });
    await reloadHome(page);
    await waitForNoteCards(page, 1);

    const masthead = page.locator(".home-masthead");
    const tasksList = masthead.locator("[data-masthead-tasks]");
    await tasksList.waitFor();
    const allTaskItems = masthead.locator(".home-masthead__task");
    const completedToggle = masthead.locator(
        '[data-masthead-action="toggle-completed"]',
    );

    assertEquals(
        await masthead.locator(".home-masthead__section-count").first()
            .textContent(),
        "1 / 2",
    );
    // Open task stays visible; historical completed task starts collapsed.
    assertEquals(await tasksList.locator(".home-masthead__task").count(), 1);
    assertEquals(
        await tasksList.locator(".home-masthead__task-text").allTextContents(),
        ["第一项"],
    );
    assertEquals(await completedToggle.getAttribute("aria-expanded"), "false");
    await completedToggle.click();
    assertEquals(await completedToggle.getAttribute("aria-expanded"), "true");

    const assertAllTasks = async (
        countText: string,
        expectedTexts: string[],
        checked: (string | null)[],
    ) => {
        assertEquals(
            await masthead.locator(".home-masthead__section-count").first()
                .textContent(),
            countText,
        );
        assertEquals(await allTaskItems.count(), expectedTexts.length);
        assertEquals(
            await allTaskItems.locator(".home-masthead__task-text")
                .allTextContents(),
            expectedTexts,
        );
        for (let i = 0; i < checked.length; i++) {
            assertEquals(
                await allTaskItems.nth(i).getAttribute("data-checked"),
                checked[i],
            );
        }
    };

    await assertAllTasks("1 / 2", ["第一项", "第二项"], [null, "true"]);
    assertEquals(
        await allTaskItems.locator(".home-masthead__task-source")
            .allTextContents(),
        ["直接勾选", "直接勾选"],
    );

    await Promise.all([
        waitDocPatch(page, note.id),
        // e2e-copy-ok: dynamic fixture entity text
        allTaskItems.nth(0).getByRole("checkbox", { name: "第一项", exact: true })
            .click(),
    ]);
    await waitSectionCount(page, "2 / 2");
    assertEquals(
        await allTaskItems.nth(0).getAttribute("data-checked"),
        "true",
    );
    assertEquals(
        await readDocBody(page, note.id),
        "- [x] 第一项\n- [x] 第二项\n\n```\n- [ ] 代码里的不是任务\n```",
    );

    await reloadHome(page);
    await waitForNoteCards(page, 1);
    assertEquals(
        await masthead.locator(".home-masthead__section-count").first()
            .textContent(),
        "2 / 2",
    );
    await completedToggle.click();
    await assertAllTasks("2 / 2", ["第一项", "第二项"], ["true", "true"]);

    await Promise.all([
        waitDocPatch(page, note.id),
        // e2e-copy-ok: dynamic fixture entity text
        allTaskItems.nth(1).getByRole("checkbox", { name: "第二项", exact: true })
            .click(),
    ]);
    await waitSectionCount(page, "1 / 2");
    assertEquals(
        await allTaskItems.nth(0).getAttribute("data-checked"),
        null,
    );
    assertEquals(
        await allTaskItems.nth(0).locator(".home-masthead__task-text")
            .textContent(),
        "第二项",
    );
    assertEquals(
        await readDocBody(page, note.id),
        "- [x] 第一项\n- [ ] 第二项\n\n```\n- [ ] 代码里的不是任务\n```",
    );
});

test("masthead task toggles coalesce into one PATCH, Space toggles a focused task, and tasks stay interactive and synchronized while open in the editor", async () => {
    await using fixture = await openHomeNotesFixture({
        viewport: { width: 1440, height: 900 },
    });
    const { page } = fixture;
    const note = await createHomeNote(page, {
        title: "连续勾选",
        body: "- [ ] 甲\n- [ ] 乙\n- [ ] 丙",
    });
    await reloadHome(page);
    await waitForNoteCards(page, 1);

    let patches = 0;
    page.on("request", (req) => {
        if (
            req.method() === "PATCH" &&
            new URL(req.url()).pathname === `/api/documents/${note.id}`
        ) patches += 1;
    });

    const masthead = page.locator(".home-masthead");
    const tasksList = masthead.locator("[data-masthead-tasks]");
    await tasksList.waitFor();
    assertEquals(
        await masthead.locator(".home-masthead__section-count").first()
            .textContent(),
        "0 / 3",
    );

    const saved = waitDocPatch(page, note.id);
    // e2e-copy-ok: dynamic fixture entity text
    await tasksList.getByRole("checkbox", { name: "甲", exact: true }).click();
    // e2e-copy-ok: dynamic fixture entity text
    await tasksList.getByRole("checkbox", { name: "乙", exact: true }).focus();
    await page.keyboard.press("Space");
    await saved;
    await waitSectionCount(page, "2 / 3");
    await page.waitForTimeout(2000);
    assertEquals(patches, 1, "toggles inside one window save once");
    assertEquals(
        await readDocBody(page, note.id),
        "- [x] 甲\n- [x] 乙\n- [ ] 丙",
    );

    await homeNote(page, "连续勾选").click();
    await libraryPanel(page).waitFor();
    const editor = page.locator(".document-editor-container .ProseMirror");
    await editor.waitFor({ state: "visible" });

    // e2e-copy-ok: dynamic fixture entity text
    const remaining = tasksList.getByRole("checkbox", {
        name: "丙",
        exact: true,
    });
    assertEquals(await remaining.isDisabled(), false);
    await remaining.click();
    await page.waitForFunction(() =>
        document.querySelector(".home-masthead__section-count")?.textContent ===
            "3 / 3" &&
        document.querySelectorAll(
                '.document-editor-container .ProseMirror li[data-item-type="task"][data-checked="true"]',
            ).length === 3
    );

    await openNotes(page);
    await editor.waitFor({ state: "visible" });
    await clickIntoEditor(
        editor.locator('li[data-item-type="task"]').nth(2).locator("p"),
    );
    await page.keyboard.press("End");
    await page.keyboard.insertText("（补充）");
    // e2e-copy-ok: dynamic fixture entity text
    await tasksList.getByRole("checkbox", { name: "甲", exact: true }).click();

    await page.waitForFunction(() =>
        document.querySelector(".home-masthead__section-count")?.textContent ===
            "2 / 3" &&
        document.querySelector(
                '.document-editor-container .ProseMirror li[data-item-type="task"]',
            )?.getAttribute("data-checked") === "false"
    );
    await page.waitForFunction(
        async (id) => {
            const doc = (await (await fetch(`/api/documents/${id}`)).json())
                .data;
            return typeof doc?.body === "string" &&
                doc.body.trim() === "- [ ] 甲\n- [x] 乙\n- [x] 丙（补充）";
        },
        note.id,
    );
    assertEquals(
        await tasksList.locator(".home-masthead__task-text").allTextContents(),
        ["甲", "乙", "丙（补充）"],
    );
    await openNotes(page);
    await closeLibrary(page);
});

test("mobile narrow masthead quick-todo target picker selects a pinned document and persists the task into that document", async () => {
    await using fixture = await openHomeNotesFixture({
        viewport: { width: 390, height: 844 },
        hasTouch: true,
    });
    const { page } = fixture;
    const pinnedDoc = await createHomeNote(page, {
        title: "移动目标文档",
        body: "- [ ] 既有移动任务",
    });
    await reloadHome(page);

    const peek = page.locator(".home-masthead__peek");
    await peek.waitFor({ state: "visible" });
    await peek.tap();

    const masthead = page.locator('.home-masthead__sheet[data-open="true"]');
    await masthead.waitFor({ state: "visible" });

    const input = masthead.locator(".home-masthead__quick-todo-input");
    await input.waitFor({ state: "visible" });
    // Focus input first, then tap target picker directly to reproduce mobile blur-before-tap.
    await input.tap();
    const targetBtn = masthead.locator("[data-masthead-todo-target]");
    await targetBtn.waitFor({ state: "visible" });
    await targetBtn.tap();

    const radioItem = page.getByRole("menuitemradio").filter({
        // e2e-copy-ok: dynamic fixture entity text
        hasText: "移动目标文档",
    });
    await radioItem.waitFor({ state: "visible" });
    await radioItem.tap();
    await page.waitForFunction(
        () =>
            document.querySelector("[data-masthead-todo-target]")
                ?.getAttribute("data-non-default") === "true",
    );

    await input.fill("手机指定文档待办");
    const quickAddDone = page.waitForResponse((res) =>
        res.request().method() === "POST" &&
        res.url().endsWith("/api/documents/tasks/quick-add") && res.ok()
    );
    await masthead.locator('[data-masthead-action="submit-todo"]').tap();
    await quickAddDone;

    assertEquals(
        await readDocBody(page, pinnedDoc.id),
        "- [ ] 既有移动任务\n- [ ] 手机指定文档待办",
    );
    const inbox = await apiRequest<{ body: string } | null>(
        page,
        "/api/documents/inbox",
    );
    assertEquals(inbox, null);
});
