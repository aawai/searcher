import { runE2eStep } from "./helpers/step.ts";
import { test } from "vitest";
import { assertEquals, assertRejects } from "@std/assert";
import { errors, type Locator, type Page } from "playwright";
import {
    createHomeNote,
    homeNote,
    waitForNoteCards,
} from "./helpers/home-notes.ts";
import { libraryWindow, openNoteRows } from "./helpers/library.ts";
import {
    apiRequest,
    loginAndVisit,
    openE2eHarness,
} from "./helpers/production-app.ts";

const isFocused = (locator: Locator) =>
    locator.evaluate((el) => el === document.activeElement);

const titleInput = (scope: Page | Locator) =>
    scope.locator('[data-notes-field="title"]');

test("打开已有笔记不聚焦标题，新建笔记仍聚焦标题", async () => {
    await using harness = await openE2eHarness();
    const user = await harness.app.seedAskFixtureUser();
    const { page } = await harness.newPage({
        viewport: { width: 1440, height: 900 },
    });
    await loginAndVisit(page, harness.origin, "/", user);
    const doc = await createHomeNote(page, {
        title: "焦点入口笔记",
        body: "正文",
    });
    await page.reload();

    const frame = libraryWindow(page, "notes");
    const title = titleInput(frame);
    const assertNotFocused = async (target: Locator = title) => {
        await target.waitFor();
        assertEquals(await target.inputValue(), "焦点入口笔记");
        assertEquals(await isFocused(target), false);
    };

    await waitForNoteCards(page, 1);
    await homeNote(page, "焦点入口笔记").click();
    await assertNotFocused();
    await frame.locator('[data-window-action="close"]').click();
    await frame.waitFor({ state: "hidden" });

    await page.locator('[data-dock-id="notes"]').click();
    const treeItem = frame.locator("[data-notes-tree]")
        // e2e-copy-ok: dynamic fixture entity text
        .getByRole("treeitem", { name: "焦点入口笔记" });
    await treeItem.click();
    await assertNotFocused();
    assertEquals(
        await treeItem.evaluate((el) => el.contains(document.activeElement)),
        true,
    );
    await openNoteRows(page);
    await frame.locator(`[data-document-id="${doc.id}"] h4 button`).click();
    await assertNotFocused();

    await frame.locator('[data-notes-action="create"]').click();
    await page.waitForFunction(() =>
        document.activeElement?.getAttribute("data-notes-field") === "title"
    );
    assertEquals(await isFocused(title), true);

    const storageState = await harness.sessionOf(user);
    await harness.withPage(
        { viewport: { width: 1440, height: 900 }, storageState },
        async (deep) => {
            await deep.addInitScript((id) => {
                history.replaceState({
                    usr: { openDocumentId: id },
                    key: "focus-link",
                    idx: 0,
                }, "");
            }, doc.id);
            await deep.goto(harness.origin + "/");
            await assertNotFocused(titleInput(deep));
        },
    );

    await harness.withPage(
        { viewport: { width: 390, height: 844 }, storageState },
        async (narrow) => {
            await narrow.goto(harness.origin + "/?view=notes");
            const narrowFrame = libraryWindow(narrow, "notes");
            // e2e-copy-ok: legacy UI control pending dedicated hook
            const toggle = narrowFrame.getByRole("button", {
                name: "文档侧栏",
                exact: true,
            });
            const drawerState = (state: "open" | "closed") =>
                narrowFrame.locator(`.documents-layout[data-drawer='${state}']`)
                    .waitFor();

            await titleInput(narrowFrame).waitFor();
            await toggle.click();
            await drawerState("open");
            // e2e-copy-ok: dynamic fixture entity text
            await narrowFrame.getByRole("treeitem", { name: "焦点入口笔记" })
                .click();
            await drawerState("closed");
            await narrow.waitForFunction(() =>
                document.activeElement?.getAttribute("aria-label") ===
                    "文档侧栏"
            );
            assertEquals(await isFocused(toggle), true);
            assertEquals(await isFocused(titleInput(narrowFrame)), false);

            // Reopening the drawer lands on the current note, never in the search
            // field; a pointer opening draws no focus ring.
            await toggle.click();
            await drawerState("open");
            // e2e-copy-ok: dynamic fixture entity text
            const current = narrowFrame.getByRole("treeitem", {
                name: "焦点入口笔记",
            });
            await narrow.waitForFunction(() =>
                document.activeElement?.getAttribute("role") === "treeitem"
            );
            assertEquals(
                await current.evaluate((el) => ({
                    focused: el === document.activeElement,
                    ring: el.matches(":focus-visible"),
                })),
                { focused: true, ring: false },
            );
            await narrow.keyboard.press("Escape");
            await drawerState("closed");
        },
    );
});

test("Documents focus boundaries, IME composition and leave flush contracts", async () => {
    await using harness = await openE2eHarness();
    const credentials = await harness.app.seedAskFixtureUser({
        username: "doc_focus_user",
        password: "Doc-focus-pass-123!",
    });
    const { page } = await harness.newPage({
        viewport: { width: 1440, height: 900 },
    });
    await loginAndVisit(page, harness.origin, "/", credentials);

    const doc = await apiRequest<{ id: string; version: number }>(
        page,
        "/api/documents",
        "POST",
        { title: "Focus契约", body: "初始正文" },
    );
    await page.reload();
    await openNoteRows(page);
    await page.locator(`[data-document-id="${doc.id}"] h4 button`).click();

    const editor = page.locator(".document-editor-container");
    const title = titleInput(editor);
    await title.waitFor();
    const prosemirror = editor.locator(".ProseMirror");
    await prosemirror.waitFor();

    const isDocPatch = (method: string, url: string) =>
        method === "PATCH" && url.endsWith(`/api/documents/${doc.id}`);
    const waitForPatch = () =>
        page.waitForResponse((res) =>
            isDocPatch(res.request().method(), res.url()) &&
            res.status() === 200
        );
    const assertNoPatch = (timeout: number) =>
        assertRejects(
            () =>
                page.waitForRequest(
                    (req) => isDocPatch(req.method(), req.url()),
                    { timeout },
                ),
            errors.TimeoutError,
        );

    const writes: Array<{ title?: string; body?: string; origin?: string }> =
        [];
    page.on("request", (req) => {
        if (isDocPatch(req.method(), req.url())) {
            writes.push(req.postDataJSON());
        }
    });

    await runE2eStep(
        "clean focus navigation within editor never triggers PATCH",
        async () => {
            const countBefore = writes.length;
            await title.focus();
            await prosemirror.focus();
            await editor.locator("[data-doc-mode-trigger]")
                .focus();
            await assertNoPatch(500);
            assertEquals(
                writes.length,
                countBefore,
                "Clean internal focus must not trigger PATCH",
            );
        },
    );

    await runE2eStep(
        "leaving editor with dirty title flushes exactly once via PATCH",
        async () => {
            const countBefore = writes.length;
            await title.fill("失去焦点自动保存标题");
            const patchPromise = waitForPatch();
            await page.locator("input[data-workspace-search]:visible").click();
            await patchPromise;
            assertEquals(
                writes.length,
                countBefore + 1,
                "Leaving editor must flush dirty content exactly once",
            );
            assertEquals(await title.inputValue(), "失去焦点自动保存标题");
        },
    );

    await runE2eStep(
        "IME composition on title blocks autosave until committed",
        async () => {
            const countBefore = writes.length;
            await title.focus();
            await title.dispatchEvent("compositionstart", { data: "" });
            await title.fill("正在输入的未完成拼音");
            // No write may arrive even after the 1500ms autosave debounce.
            await assertNoPatch(1600);
            assertEquals(
                writes.length,
                countBefore,
                "In-flight IME composition must block autosave",
            );

            await title.dispatchEvent("compositionend", {
                data: "已完成输入标题",
            });
            await title.fill("已完成输入标题");
            await waitForPatch();
            assertEquals(
                writes.length,
                countBefore + 1,
                "Committed title must autosave once composition completes",
            );
        },
    );
});
