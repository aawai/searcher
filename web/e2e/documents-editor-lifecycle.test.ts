import { runE2eStep } from "./helpers/step.ts";
import { test } from "vitest";
import {
    assert,
    assertEquals,
    assertRejects,
    assertStringIncludes,
} from "@std/assert";
import { errors, type Locator, type Page, type Route } from "playwright";
import type {
    CreateDocumentInput,
    DocumentDto,
} from "../../src/shared/documents.ts";
import { settlePresentation } from "./helpers/browser.ts";
import { waitForDocument } from "./helpers/document-state.ts";
import {
    closeLibrary,
    ensureSidebarOpen,
    libraryPanel,
    openNoteRows,
    openNotes,
    switchDocumentMode,
} from "./helpers/library.ts";
import {
    apiRequest,
    openAuthenticatedPage,
    openE2eHarness,
} from "./helpers/production-app.ts";

// Documents editor lifecycle contracts: new note targets, IME composition
// guard, failed first creation guard, pin-to-home, autosave & retry, version
// conflict resolution, and version history error/retry/restore.

function fulfill500(route: Route, message: string) {
    return route.fulfill({
        status: 500,
        contentType: "application/json",
        body: JSON.stringify({ status: false, message }),
    });
}

test("production documents editor lifecycle contracts", async () => {
    await using harness = await openE2eHarness({
        app: { tempPrefix: "searcher_docs_editor_e2e_" },
    });
    const { origin } = harness;
    await using session = await openAuthenticatedPage(harness, {
        username: "documents_editor_lifecycle_tester",
        displayName: "Documents Editor Lifecycle Tester",
        contextOptions: {
            colorScheme: "light",
            viewport: { width: 1440, height: 900 },
        },
        beforeGoto: async ({ context }) => {
            const res = await context.request.patch(
                `${origin}/api/preferences`,
                {
                    headers: { Origin: origin },
                    data: { theme: "system" },
                },
            );
            assert(res.ok(), await res.text());
        },
    });
    const { page } = session;

    const createDocument = (input: CreateDocumentInput) =>
        apiRequest<DocumentDto>(page, "/api/documents", "POST", input);
    const readDocument = (id: string) =>
        apiRequest<DocumentDto>(page, `/api/documents/${id}`);

    const panel = libraryPanel(page);
    const editor = page.locator("[data-workspace-editor]");
    const titleBox = editor.locator('[data-notes-field="title"]');
    const saveStatus = (status: string) =>
        page.locator(`.document-save-status[data-status="${status}"]`);
    const row = (id: string) => panel.locator(`[data-document-id="${id}"]`);
    const btn = (scope: Page | Locator, name: string) =>
        scope.getByRole("button", { name, exact: true });
    const menuItem = (name: string) =>
        page.getByRole("menuitem", { name, exact: true });
    const waitForDocCreate = () =>
        page.waitForResponse((res) =>
            res.request().method() === "POST" &&
            new URL(res.url()).pathname === "/api/documents" && res.ok()
        );
    const expectTooltip = async (locator: Locator, expected: string) => {
        await locator.hover();
        await page.getByRole("tooltip", { name: expected }).waitFor();
    };

    async function reopenDocuments() {
        if (await panel.isVisible()) {
            await closeLibrary(page);
        }
        await openNoteRows(page);
    }

    async function backToLibrary() {
        await ensureSidebarOpen(page);
        await panel.locator("input[data-workspace-search]:visible").waitFor();
    }

    async function openEditor(id: string) {
        await reopenDocuments();
        await row(id).locator("h4 button").click();
        await editor.waitFor();
        await saveStatus("saved").waitFor();
    }

    async function openSource() {
        await switchDocumentMode(page, "source");
        const source = page.locator('[data-notes-field="source"]');
        await source.waitFor();
        return source;
    }

    const homePaper = (title: string) =>
        page.locator(".home-masthead__entry").filter({ hasText: title })
            .first();

    async function homeNotesSettled() {
        await page.waitForFunction(() =>
            document.querySelectorAll(".home-masthead__entry").length > 0
        );
        await settlePresentation(page);
    }

    await runE2eStep(
        "New note targets follow the open note or folder quick-create, never pin to home",
        async () => {
            const notebook = await apiRequest<{ id: string }>(
                page,
                "/api/document-notebooks",
                "POST",
                { name: "创建目标笔记本", parentId: null },
            );
            await openNotes(page);
            await ensureSidebarOpen(page);
            const create = panel.locator(
                '[data-notes-sidebar] [data-notes-action="create"]',
            );
            const tree = panel.locator("[data-notes-tree]");
            const saveNew = async (
                trigger: Locator,
                text: string,
            ) => {
                await trigger.click();
                const response = waitForDocCreate();
                await titleBox.fill(text);
                await page.keyboard.press("Control+s");
                return (await (await response).json()).data as DocumentDto;
            };

            // e2e-copy-ok: dynamic fixture entity text
            const targetFolder = tree.getByRole("treeitem", {
                name: "创建目标笔记本",
                exact: true,
            });
            await targetFolder.hover();
            const inNotebook = await saveNew(
                targetFolder.locator(
                    '[data-notes-action="create-in-notebook"]',
                ),
                "笔记本目标",
            );
            assertEquals(inNotebook.notebookId, notebook.id);
            assertEquals(inNotebook.isHomeFixed, false);
            // e2e-copy-ok: dynamic fixture entity text
            await tree.getByRole("treeitem", { name: "笔记本目标" }).waitFor();
            await expectTooltip(create, "在“创建目标笔记本”中新建文档");

            await openNoteRows(page);
            await expectTooltip(create, "新建文档");
            const recent = await saveNew(create, "最近目标");
            assertEquals(recent.notebookId, null);
            assertEquals(recent.isHomeFixed, false);
            await row(recent.id).waitFor();
        },
    );

    await runE2eStep(
        "New note composition waits for IME commit before creating",
        async () => {
            await reopenDocuments();
            await panel.locator(
                '[data-notes-sidebar] [data-notes-action="create"]',
            ).click();
            await titleBox.dispatchEvent("compositionstart", { data: "" });
            await titleBox.fill("组合输入");
            await assertRejects(
                () =>
                    page.waitForRequest(
                        (req) =>
                            req.method() === "POST" &&
                            new URL(req.url()).pathname === "/api/documents",
                        { timeout: 2000 },
                    ),
                errors.TimeoutError,
            );
            const created = waitForDocCreate();
            await titleBox.dispatchEvent("compositionend", {
                data: "组合输入",
            });
            const result = (await (await created).json()).data as DocumentDto;
            assertEquals(result.title, "组合输入");
        },
    );

    await runE2eStep(
        "Failed first creation retains content and guards switching notes",
        async () => {
            await reopenDocuments();
            await panel.locator(
                '[data-notes-sidebar] [data-notes-action="create"]',
            ).click();
            await page.route(
                "**/api/documents",
                (route) =>
                    route.request().method() === "POST"
                        ? route.abort("internetdisconnected")
                        : route.continue(),
            );
            await titleBox.fill("首次保存失败仍保留");
            await page.keyboard.press("Control+s");
            await saveStatus("error").waitFor();
            await panel.locator("[data-document-id] h4 button").first().click();
            const guard = page.getByRole("alertdialog");
            // e2e-copy-ok: localized feedback/confirm dialog contract assertion
            await guard.getByText("放弃未保存的修改？", { exact: true })
                .waitFor();
            await btn(guard, "继续编辑").click();
            assertEquals(await titleBox.inputValue(), "首次保存失败仍保留");
            await page.unroute("**/api/documents");
            const created = waitForDocCreate();
            await btn(editor, "重试").click();
            await created;
        },
    );

    await runE2eStep(
        "Editor: pin-to-home persists and reaches the Home papers",
        async () => {
            const title = "Pin Home Document";
            const doc = await createDocument({
                title,
                body: "Body that is pinned to Home",
            });
            await openEditor(doc.id);
            const more = btn(editor, "更多操作");

            await more.click();
            await menuItem("固定到首页").click();
            await waitForDocument(page, doc.id, (d) => d.isHomeFixed);

            await backToLibrary();
            await closeLibrary(page);
            await page.locator("#search-query:not([inert])").waitFor();
            await homeNotesSettled();
            await homePaper(title).waitFor();

            await openEditor(doc.id);
            await more.click();
            await menuItem("取消固定").click();
            await waitForDocument(page, doc.id, (d) => !d.isHomeFixed);
        },
    );

    await runE2eStep("Editor: autosave, failed save and retry", async () => {
        const doc = await createDocument({
            title: "Autosave Document",
            body: "autosave initial body",
        });
        await openEditor(doc.id);
        const source = await openSource();

        await source.fill("Fresh edited body for autosave lifecycle");
        await source.blur();
        await waitForDocument(
            page,
            doc.id,
            (d) => d.body === "Fresh edited body for autosave lifecycle",
        );
        await saveStatus("saved").waitFor();

        await page.route(`**/api/documents/${doc.id}`, (r) => r.abort());
        try {
            await source.fill("Offline draft body");
            await source.blur();
            await saveStatus("error").waitFor();
            assertEquals(await source.inputValue(), "Offline draft body");
        } finally {
            await page.unroute(`**/api/documents/${doc.id}`);
        }
        await btn(editor.locator(".document-editor-alert"), "重试").click();
        await saveStatus("saved").waitFor();
        assertEquals((await readDocument(doc.id)).body, "Offline draft body");
    });

    await runE2eStep(
        "Editor: version conflict offers cloud and local resolutions",
        async () => {
            const doc = await createDocument({
                title: "Conflict Document",
                body: "conflict base body",
            });
            await openEditor(doc.id);
            const source = await openSource();
            const conflict = page.locator(
                '[role="dialog"][data-dialog="conflict"]',
            );
            const remoteUpdate = async (body: string) => {
                const { version } = await readDocument(doc.id);
                await apiRequest(page, `/api/documents/${doc.id}`, "PATCH", {
                    body,
                    version,
                    origin: "manual",
                });
            };
            const resolveConflict = async (
                action: "server" | "local" | "new",
            ) => {
                await conflict.locator(`[data-conflict-action="${action}"]`)
                    .click();
                await page.getByRole("alertdialog").locator(
                    '[data-conflict-action="confirm"]',
                ).click();
                await conflict.waitFor({ state: "detached" });
            };

            await source.fill("Local conflicting edit body");
            await remoteUpdate("Remote update performed on server");
            await source.blur();
            await conflict.waitFor();
            for (
                const [selector, expected] of [
                    [
                        ".conflict-panel--server",
                        "Remote update performed on server",
                    ],
                    [
                        ".conflict-panel--local",
                        "Local conflicting edit body",
                    ],
                ] as const
            ) {
                const section = conflict.locator(selector);
                await section.waitFor();
                const text = await section.textContent() ?? "";
                assertStringIncludes(text, expected);
            }

            await resolveConflict("server");
            await page.waitForFunction(() =>
                document.querySelector<HTMLTextAreaElement>(
                    '[data-notes-field="source"]',
                )?.value === "Remote update performed on server"
            );
            await saveStatus("saved").waitFor();

            await source.fill("Local override content will prevail");
            await remoteUpdate("Server update version three");
            await source.blur();
            await conflict.waitFor();
            await resolveConflict("local");
            await waitForDocument(
                page,
                doc.id,
                (d) => d.body === "Local override content will prevail",
            );
        },
    );

    await runE2eStep(
        "Editor: version history error, retry and restore",
        async () => {
            const doc = await createDocument({
                title: "History Document",
                body: "history version one",
            });
            await apiRequest(page, `/api/documents/${doc.id}`, "PATCH", {
                body: "history version two",
                version: doc.version,
                origin: "manual",
            });
            await openEditor(doc.id);
            // e2e-copy-ok: legacy UI control pending dedicated hook
            const history = page.getByRole("dialog", {
                name: "历史版本",
                exact: true,
            });
            const openHistory = () =>
                btn(
                    editor.locator(".document-editor-header-actions"),
                    "历史版本",
                )
                    .click();

            await page.route(
                `**/api/documents/${doc.id}/versions`,
                (r) => fulfill500(r, "Failed to load versions"),
            );
            try {
                await openHistory();
                await history.locator('.status-banner[role="alert"]').waitFor();
            } finally {
                await page.unroute(`**/api/documents/${doc.id}/versions`);
            }
            await page.keyboard.press("Escape");
            await history.waitFor({ state: "detached" });
            await openHistory();
            await history.getByRole("button", { name: /^#2(?!\d)/ }).waitFor();
            await history.getByRole("button", { name: /^#1(?!\d)/ }).click();
            await btn(history, "恢复").click();
            await history.waitFor({ state: "detached" });
            const restored = await waitForDocument(
                page,
                doc.id,
                (d) => d.body === "history version one",
            );
            assert(restored.version > 2, "restore creates a new version");
            await saveStatus("saved").waitFor();
        },
    );
});
