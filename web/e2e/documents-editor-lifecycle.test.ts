import { runE2eStep } from "./helpers/step.ts";
import { test } from "vitest";
import {
    assert,
    assertEquals,
    assertStringIncludes,
} from "@std/assert";
import type { Locator, Page, Request, Route } from "playwright";
import type {
    CreateDocumentInput,
    DocumentDto,
} from "../../src/shared/documents.ts";
import { settlePresentation } from "./helpers/browser.ts";
import { openDocumentPage } from "./helpers/documents.ts";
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

// Drive the full 1500ms debounce plus headroom, including any intervening
// frames/timers. Network, IndexedDB and SSE still complete on their own.
const advanceAutosave = (page: Page) => page.clock.runFor(2_000);

test("B05 browsing preserves original Markdown; adopted versions isolate undo", async () => {
    await using harness = await openE2eHarness({ domOnly: true });
    const body = "## 阅读标题\n\n第一行  \n第二行\n\n\n末段";
    await using session = await openDocumentPage(
        harness,
        "editor_baseline_tester",
        async ({ note }, context) => {
            await context.clock.install();
            return [
                await note({ title: "无末尾换行", body }),
                await note({ title: "有末尾换行", body: body + "\n" }),
            ];
        },
    );
    const { page, fixture: [a, b] } = session;
    const writes: string[] = [];
    page.on("request", (request) => {
        const path = new URL(request.url()).pathname;
        if (request.method() === "PATCH" && [a, b].some((doc) =>
            path === "/api/documents/" + doc.id
        )) writes.push(path);
    });
    const panel = await openNoteRows(page);
    const live = page.locator(".document-editor-container .ProseMirror");
    const source = page.locator('[data-notes-field="source"]');
    const saved = page.locator('.document-save-status[data-status="saved"]');
    const read = (id: string) =>
        apiRequest<DocumentDto>(page, "/api/documents/" + id);
    const remote = async (id: string, body: string) => {
        const { version } = await read(id);
        const result = await page.context().request.patch(
            harness.origin + "/api/documents/" + id,
            { headers: { Origin: harness.origin }, data: { body, version } },
        );
        assert(result.ok());
    };
    await runE2eStep("Cold open, pooled switches, outline and all modes", async () => {
        for (const [index, doc] of [a, b, a, b].entries()) {
            await panel.locator('[data-document-id="' + doc.id + '"] h4 button').click();
            await page.waitForFunction((title) =>
                document.querySelector<HTMLInputElement>('[data-notes-field="title"]')?.value === title,
                doc.title,
            );
            await saved.waitFor();
            await live.locator("h2").click();
            // e2e-copy-ok: localized outline trigger
            const toggle = page.getByRole("button", { name: "大纲", exact: true });
            if (await toggle.getAttribute("aria-pressed") !== "true") await toggle.click();
            await page.locator(".document-outline-item-btn").first().click();
            // Exercise pagination for both endings, then check the direct
            // rich-to-source path on each revisit.
            if (index < 2) {
                await switchDocumentMode(page, "page");
                await live.locator("h2").click();
            }
            await switchDocumentMode(page, "source");
            assertEquals(await source.inputValue(), doc.body);
            await switchDocumentMode(page, "continuous");
            await live.locator("h2").waitFor();
        }
        await advanceAutosave(page);
        const drafts = await page.evaluate(() => {
            const { promise, resolve, reject } = Promise.withResolvers<string[]>();
            const db = indexedDB.open("searcher-client");
            db.onerror = () => reject(db.error);
            db.onsuccess = () => {
                const keys = db.result.transaction("state").objectStore("state").getAllKeys();
                keys.onerror = () => reject(keys.error);
                keys.onsuccess = () => resolve(keys.result.map(String).filter((key) =>
                    key.startsWith("text:document:draft:")
                ));
                db.result.close();
            };
            return promise;
        });
        assertEquals(drafts, []);
        for (const doc of [a, b]) {
            const current = await read(doc.id);
            assertEquals(current.body, doc.body);
            assertEquals(current.updatedAt, doc.updatedAt);
            assertEquals(current.version, doc.version);
        }
        assertEquals(writes, []);
    });
    await runE2eStep("Block menu returns keyboard focus and undo restores original bytes", async () => {
        const heading = live.locator("h2");
        await heading.hover({ position: { x: 20, y: 8 } });
        await page.locator(".editor-block-handle").click();
        // e2e-copy-ok: keyboard block menu contract
        await page.getByRole("menuitem", { name: "向下移动", exact: true }).press("Enter");
        assert(await live.evaluate((node) => node === document.activeElement));
        assertEquals(await live.locator("p + h2").count(), 1);
        await page.keyboard.press("Control+z");
        assertEquals(await live.locator("p + h2").count(), 0);
        await advanceAutosave(page);
        await saved.waitFor();
    });
    await runE2eStep("Pasting into the rich editor creates a single undoable edit", async () => {
        await live.press("Control+End");
        await live.evaluate((node) => {
            const clipboardData = new DataTransfer();
            clipboardData.setData("text/plain", "粘贴正文");
            node.dispatchEvent(new ClipboardEvent("paste", {
                clipboardData,
                bubbles: true,
                cancelable: true,
            }));
        });
        assertStringIncludes(await live.innerText(), "粘贴正文");
        await live.press("Control+z");
        assert(!(await live.innerText()).includes("粘贴正文"));
        await advanceAutosave(page);
        await saved.waitFor();
    });
    await runE2eStep("Remote change resets rich and source undo and redo", async () => {
        for (const mode of ["continuous", "page", "source"] as const) {
            await switchDocumentMode(page, mode);
            const input = mode === "source" ? source : live;
            const local = "本地输入" + mode;
            await input.fill(local);
            await advanceAutosave(page);
            await waitForDocument(page, b.id, (doc) => doc.body.includes(local));
            await saved.waitFor();
            const replacement = "远端正文" + mode;
            const count = writes.length;
            await remote(b.id, replacement);
            await page.waitForFunction((value) => {
                const ta = document.querySelector<HTMLTextAreaElement>('[data-notes-field="source"]');
                return (ta?.value ?? document.querySelector(".document-editor-container .ProseMirror")?.textContent) === value;
            }, replacement);
            const before = await read(b.id);
            const value = () => mode === "source" ? source.inputValue() : live.textContent();
            await input.press("Control+z");
            assertEquals(await value(), replacement);
            await input.press("Control+Shift+z");
            await advanceAutosave(page);
            assertEquals((await read(b.id)).version, before.version);
            assertEquals(writes.length, count);
            assertEquals(await value(), replacement);
            await input.press("Control+End");
            const cdp = await page.context().newCDPSession(page);
            try {
                await cdp.send("Input.imeSetComposition", {
                    text: "xin",
                    selectionStart: 3,
                    selectionEnd: 3,
                });
                await cdp.send("Input.insertText", { text: "新" });
            } finally {
                await cdp.detach();
            }
            assertEquals(await value(), replacement + "新");
            await input.press("Control+z");
            assertEquals(await value(), replacement);
            await advanceAutosave(page);
            await saved.waitFor();
        }
        await source.press("Control+End");
        await source.press("Enter");
        await advanceAutosave(page);
        await waitForDocument(page, b.id, (doc) => doc.body === "远端正文source\n");
    });
});

test("production documents editor lifecycle contracts", async () => {
    await using harness = await openE2eHarness({
        domOnly: true,
        app: { tempPrefix: "searcher_docs_editor_e2e_" },
    });
    const { origin } = harness;
    await using session = await openDocumentPage(
        harness,
        "documents_editor_lifecycle_tester",
        async ({ notebook }, context) => {
            await context.clock.install();
            const [res, folder] = await Promise.all([
                context.request.patch(`${origin}/api/preferences`, {
                    headers: { Origin: origin },
                    data: { theme: "system" },
                }),
                notebook("创建目标笔记本"),
            ]);
            if (!res.ok()) throw new Error(await res.text());
            return folder;
        },
        {
            colorScheme: "light",
            viewport: { width: 1440, height: 900 },
        },
        "/",
        "Documents Editor Lifecycle Tester",
    );
    const { page, fixture: notebook } = session;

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
    const isDocCreate = (request: Request) =>
        request.method() === "POST" &&
        new URL(request.url()).pathname === "/api/documents";
    const waitForDocCreate = () =>
        page.waitForResponse((res) => isDocCreate(res.request()) && res.ok());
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
        await Promise.all([editor.waitFor(), saveStatus("saved").waitFor()]);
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
            await openNoteRows(page);
            await panel.locator(
                '[data-notes-sidebar] [data-notes-action="create"]',
            ).click();
            let creates = 0;
            const trackCreate = (request: Request) => {
                if (isDocCreate(request)) creates++;
            };
            page.on("request", trackCreate);
            await titleBox.dispatchEvent("compositionstart", { data: "" });
            await titleBox.fill("组合输入");
            await advanceAutosave(page);
            await saveStatus("dirty").waitFor();
            assertEquals(creates, 0);
            const created = waitForDocCreate();
            await titleBox.dispatchEvent("compositionend", {
                data: "组合输入",
            });
            await advanceAutosave(page);
            const result = (await (await created).json()).data as DocumentDto;
            page.off("request", trackCreate);
            assertEquals(creates, 1);
            assertEquals(result.title, "组合输入");
        },
    );

    await runE2eStep(
        "Failed first creation retains content and guards switching notes",
        async () => {
            await openNoteRows(page);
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
            const remoteUpdate = async (body: string, version: number) => {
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
            await remoteUpdate("Remote update performed on server", doc.version);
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

            await conflict.locator(".conflict-merge-toggle").click();
            const merge = conflict.locator(".conflict-merge-body textarea");
            const oversized = "界".repeat(1_000_001);
            await merge.fill(oversized);
            await conflict.locator('[data-conflict-action="merge"]').click();
            await page.getByRole("alertdialog").locator('[data-conflict-action="confirm"]').click();
            await conflict.getByRole("alert").waitFor();
            assertEquals((await merge.inputValue()).length, oversized.length);
            const unchanged = await readDocument(doc.id);
            assertEquals(unchanged.body, "Remote update performed on server");
            assertEquals(unchanged.version, doc.version + 1);
            await conflict.locator(".conflict-merge-toggle").click();
            await resolveConflict("server");
            await page.waitForFunction(() =>
                document.querySelector<HTMLTextAreaElement>(
                    '[data-notes-field="source"]',
                )?.value === "Remote update performed on server"
            );
            await saveStatus("saved").waitFor();

            const { version } = await readDocument(doc.id);
            await source.fill("Local override content will prevail");
            await remoteUpdate("Server update version three", version);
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
            await btn(history, "确认恢复").click();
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
