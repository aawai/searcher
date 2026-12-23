import {
    assert,
    assertEquals,
    assertRejects,
    assertStringIncludes,
} from "@std/assert";
import {
    errors,
    type Locator,
    type Page,
    type Request,
    type Route,
} from "playwright";
import type {
    CreateDocumentInput,
    DocumentDto,
    DocumentPageDto,
} from "../../src/shared/documents.ts";
import { settlePresentation } from "./helpers/browser.ts";
import { waitForDocument } from "./helpers/document-state.ts";
import {
    closeLibrary,
    ensureSidebarOpen,
    libraryPanel,
    libraryWindow,
    openNoteRows,
    openNotes,
    switchDocumentMode,
} from "./helpers/library.ts";
import {
    apiRequest,
    openE2eHarness,
    registerUser,
} from "./helpers/production-app.ts";

// Documents workspace library contracts: scopes, search, row actions, create /
// trash / restore, editor presentation (pin to home), save lifecycle,
// conflict resolution, version history, overflow and Home paper isolation.

function fulfill500(route: Route, message: string) {
    return route.fulfill({
        status: 500,
        contentType: "application/json",
        body: JSON.stringify({ status: false, message }),
    });
}

async function assertResponsiveLibraryLayout(
    page: Page,
    vp: { width: number; height: number },
    scheme: "light" | "dark",
) {
    await page.setViewportSize(vp);
    await page.emulateMedia({ colorScheme: scheme });
    await page.waitForFunction(
        (expected) => document.documentElement.dataset.theme === expected,
        scheme,
    );
    const panel = libraryPanel(page);
    if (!(await panel.isVisible())) await openNoteRows(page);
    await page.waitForFunction(
        (width) => {
            const frame = document.querySelector<HTMLElement>(
                '[data-window-id="notes"]',
            );
            if (!frame) return false;
            const rect = frame.getBoundingClientRect();
            return rect.width > 0 && rect.right <= width + 0.5 &&
                (width >= 1024 || rect.width >= width - 40);
        },
        vp.width,
    );
    await ensureSidebarOpen(page);
    const label = `${vp.width}x${vp.height} ${scheme}`;

    const header = panel.locator(".window-frame__titlebar");
    await header.waitFor();
    assert(
        ((await header.boundingBox())?.y ?? -1) >= 0,
        `${label}: header must stay in the viewport`,
    );

    // The window's resize handles overhang its frame by design, so overflow is
    // judged on the library body (the floating sidebar drawer lives in
    // `.window-frame__overlays`, a sibling of `.library-window`).
    const overflow = await panel.evaluate((el) => {
        const body = el.querySelector(".workspace-body");
        const list = el.querySelector(".documents-workspace-list");
        const library = el.querySelector(".library-window");
        if (!body || !list || !library) {
            throw new Error("Documents list or body missing");
        }
        const nav = el.querySelector(
            "#notes-sidebar .documents-sidebar-scroll",
        );
        return {
            horizontal: list.scrollWidth > list.clientWidth + 2 ||
                body.scrollWidth > body.clientWidth + 2 ||
                library.scrollWidth > library.clientWidth + 2,
            vertical: nav !== null && nav.scrollHeight > nav.clientHeight,
        };
    });
    assertEquals(
        overflow.horizontal,
        false,
        `${label}: no horizontal overflow`,
    );
    assertEquals(
        overflow.vertical,
        true,
        `${label}: 16+ rows must scroll vertically`,
    );

    const longRow = panel.locator("[data-document-id]", {
        hasText: "LongTitle_",
    }).first();
    await longRow.waitFor();
    assertEquals(
        await longRow.evaluate((el) => el.scrollWidth > el.clientWidth + 2),
        false,
        `${label}: long title row must not overflow`,
    );

    const box = await libraryWindow(page, "notes").boundingBox();
    assert(box, `${label}: notes window is rendered`);
    assert(
        box.x >= 0 && box.y >= 0 &&
            box.x + box.width <= vp.width + 0.5 &&
            box.y + box.height <= vp.height + 0.5,
        `${label}: window must stay inside the viewport`,
    );
    if (vp.width < 1024) {
        assertEquals(
            await page.locator("[data-window-id]:not([hidden])").count(),
            1,
            `${label}: narrow viewport shows a single window`,
        );
    }
}

Deno.test("production documents library workspace contracts", async (t) => {
    await using harness = await openE2eHarness({
        app: { tempPrefix: "searcher_docs_e2e_" },
    });
    const { origin } = harness;
    const { page } = await harness.newPage({
        colorScheme: "light",
        viewport: { width: 1440, height: 900 },
    });

    async function visit(path: string, target: Page = page) {
        const res = await target.goto(origin + path);
        assertEquals(res?.status(), 200, path);
        await target.locator(path === "/trash" ? ".trash-page" : "main.home")
            .waitFor();
    }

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
        await visit("/");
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

    const waitForRowCount = (count: number) =>
        page.waitForFunction(
            (expected) =>
                document.querySelectorAll(
                    '[data-library="notes"] [data-document-id]',
                ).length === expected,
            count,
        );

    const homePaper = (title: string) =>
        page.locator(".home-masthead__entry").filter({ hasText: title })
            .first();

    async function homeNotesSettled() {
        await page.waitForFunction(() =>
            document.querySelectorAll(".home-masthead__entry").length > 0
        );
        await settlePresentation(page);
    }

    await registerUser(page, origin, {
        username: "documents_library_tester",
        displayName: "Documents Library Tester",
        password: "Documents-password-242!",
        theme: "system",
    });
    await visit("/");

    await t.step(
        "Library: empty state, body search and no-result recovery",
        async () => {
            await openNoteRows(page);
            const frame = libraryWindow(page, "notes");
            assertEquals(
                await frame.locator(".window-frame__title").textContent(),
                "文档",
            );
            const box = await frame.boundingBox();
            assert(box);
            assert(
                Math.abs(box.width - 960) <= 1 && box.height <= 721 &&
                    box.x >= 0 && box.y >= 0 &&
                    box.x + box.width <= 1440 && box.y + box.height <= 900,
                JSON.stringify(box),
            );

            const sidebarNav = panel.locator("[data-notes-sidebar]");
            const empty = sidebarNav.locator('[data-slot="empty-state"]');
            await empty.waitFor();
            await sidebarNav.locator('[data-notes-action="create"]').waitFor();

            await createDocument({
                title: "Alpha Search Document",
                body: "Alpha search body content with unique keyword",
            });
            await reopenDocuments();
            await waitForRowCount(1);
            assertEquals(await empty.count(), 0);

            const search = panel.locator(
                "input[data-workspace-search]:visible",
            );
            assertEquals(await search.getAttribute("aria-label"), "搜索文档");
            await search.fill("unique keyword");
            // e2e-copy-ok: legacy UI control pending dedicated hook
            await panel.getByRole("heading", { name: "搜索结果", level: 3 })
                .waitFor();
            await waitForRowCount(1);
            await search.fill("NonExistentTerm_XYZ_404");
            await empty.waitFor();
            assertStringIncludes(
                await empty.textContent() ?? "",
                "无匹配结果",
            );
            await waitForRowCount(0);

            await btn(panel, "清空搜索").click();
            await waitForRowCount(1);
            assertEquals(await search.inputValue(), "");
            assertEquals(await empty.count(), 0);
        },
    );

    await t.step(
        "Library: all / recent / home / favorite scopes and title search",
        async () => {
            const existing = await apiRequest<DocumentPageDto>(
                page,
                "/api/documents?scope=all",
            );
            for (const item of existing.items) {
                const current = await readDocument(item.id);
                await apiRequest(
                    page,
                    `/api/documents/${item.id}?version=${current.version}`,
                    "DELETE",
                );
            }
            const fixtures: CreateDocumentInput[] = [
                {
                    title: "Alpha Document",
                    body: "Body for alpha document",
                    isHomeFixed: true,
                },
                {
                    title: "Beta Document",
                    body: "Body for beta document",
                    isFavorite: true,
                },
                {
                    title: "Gamma Document",
                    body: "Body for gamma document",
                    isHomeFixed: true,
                    isFavorite: true,
                },
                { title: "Delta Document", body: "Body for delta document" },
            ];
            for (const input of fixtures) await createDocument(input);

            await reopenDocuments();
            const section = (name: string) =>
                panel.getByRole("heading", { name, level: 3 });

            await section("最近文档").waitFor();
            await waitForRowCount(4);
            assertEquals(
                await panel.locator("[data-document-id] [data-pinned]").count(),
                0,
            );
            assertEquals(await panel.getByRole("radio").count(), 0);

            await btn(panel, "收藏").click();
            await section("收藏文档").waitFor();
            await btn(panel, "打开文档：Beta Document").waitFor();
            await waitForRowCount(2);
            const text = await panel.textContent() ?? "";
            assertStringIncludes(text, "Beta Document");
            assertStringIncludes(text, "Gamma Document");
            assertEquals(text.includes("Delta Document"), false);
            assertEquals(
                await btn(panel, "收藏").getAttribute("aria-pressed"),
                "true",
            );

            await panel.locator('[data-notes-view="recent"]').click();
            await section("最近文档").waitFor();
            await waitForRowCount(4);

            await panel.locator('[data-notes-view="tree"]').click();
            const tree = panel.locator("[data-notes-tree]");
            await tree.getByRole("treeitem", { name: "Delta Document" })
                .waitFor();
            assertEquals(
                await tree.getByRole("treeitem", { name: /Document/ }).count(),
                4,
            );
            await btn(panel, "最近").click();
            await waitForRowCount(4);

            const search = panel.locator(
                "input[data-workspace-search]:visible",
            );
            await search.fill("Delta");
            await section("搜索结果").waitFor();
            await waitForRowCount(1);
            assertStringIncludes(
                await panel.locator("[data-document-id]").textContent() ?? "",
                "Delta Document",
            );
            await search.fill("Document");
            await waitForRowCount(4);
            await search.fill("");
            await section("最近文档").waitFor();
            await waitForRowCount(4);
        },
    );

    await t.step(
        "Library: row actions (favorite, rename) never enter the editor; title opens it",
        async () => {
            const doc = await createDocument({
                title: "Row Action Document",
                body: "Body for row actions",
            });
            await reopenDocuments();
            const target = row(doc.id);
            await target.waitFor();
            // e2e-copy-ok: explicit a11y/label contract assertion
            const actions = target.getByRole("button", { name: /^文档操作：/ });

            await actions.click();
            for (
                const name of ["重命名", "收藏", "移动到", "移至回收站"]
            ) {
                await menuItem(name).waitFor();
            }

            await menuItem("收藏").click();
            await waitForDocument(page, doc.id, (d) => d.isFavorite);
            await target.locator("[data-favorite]").waitFor();
            assertEquals(await editor.count(), 0);
            await btn(panel, "收藏").click();
            await target.waitFor();
            await btn(panel, "最近").click();
            await target.waitFor();

            await actions.click();
            await menuItem("重命名").click();
            const renameInput = target.locator("[data-inline-rename-input]");
            await renameInput.waitFor({ state: "visible" });
            assertEquals(await page.locator('[role="dialog"]:visible').count(), 0);
            await renameInput.fill("Renamed Row Document");
            await renameInput.press("Enter");
            await renameInput.waitFor({ state: "detached" });
            await target.locator(".documents-summary-title-text", {
                hasText: "Renamed Row Document",
            }).waitFor();
            assertEquals(
                (await readDocument(doc.id)).title,
                "Renamed Row Document",
            );
            assertEquals(await editor.count(), 0);

            await target.locator("h4 button").click();
            await editor.waitFor();
            assertEquals(await titleBox.inputValue(), "Renamed Row Document");
            await backToLibrary();
            await target.waitFor();
        },
    );

    await t.step(
        "Library: create a note, move to trash, restore from Trash",
        async () => {
            await reopenDocuments();
            const title = "UI Created Document";
            const newNoteBtn = panel.locator(
                '[data-notes-sidebar] [data-notes-action="create"]',
            );

            let creates = 0;
            const onRequest = (req: Request) => {
                if (
                    req.method() === "POST" &&
                    new URL(req.url()).pathname === "/api/documents"
                ) creates++;
            };
            page.on("request", onRequest);
            await newNoteBtn.click();
            await editor.waitFor();
            assertEquals(await titleBox.inputValue(), "");
            assertEquals(
                await titleBox.evaluate((el) => el === document.activeElement),
                true,
            );
            assertEquals(creates, 0);
            await newNoteBtn.click();
            assertEquals(
                await titleBox.evaluate((el) => el === document.activeElement),
                true,
            );
            await panel.locator("[data-document-id] h4 button").first().click();
            assertEquals(creates, 0);
            await newNoteBtn.click();
            await titleBox.waitFor();
            await titleBox.evaluate((el) =>
                el.setAttribute("data-instance-proof", "new-note")
            );
            const createdResponse = waitForDocCreate();
            await titleBox.fill(title);
            await createdResponse;
            await page.waitForFunction(() =>
                document.querySelector('[data-instance-proof="new-note"]') ===
                    document.activeElement
            );
            assertEquals(creates, 1);
            page.off("request", onRequest);

            await backToLibrary();
            const created = panel.locator("[data-document-id]", {
                hasText: title,
            });
            await created.waitFor();
            const id = await created.getAttribute("data-document-id");
            assert(id, "created document row must expose its id");

            // e2e-copy-ok: explicit a11y/label contract assertion
            await created.getByRole("button", { name: /^文档操作：/ }).click();
            await menuItem("移至回收站").click();
            const confirm = page.getByRole("alertdialog");
            await confirm.waitFor();
            await btn(confirm, "移至回收站").click();
            await confirm.waitFor({ state: "detached" });
            await created.waitFor({ state: "detached" });
            const trashed = await apiRequest<{ items: Array<{ id: string }> }>(
                page,
                "/api/documents/trash",
            );
            assertEquals(trashed.items.some((item) => item.id === id), true);

            await visit("/trash");
            // e2e-copy-ok: legacy UI control pending dedicated hook
            await page.getByRole("tab", { name: /^文档/ }).click();
            await btn(
                page.locator(".trash-table-view tr", { hasText: title }),
                "恢复",
            ).click();
            // e2e-copy-ok: localized feedback/confirm dialog contract assertion
            await page.locator(".trash-status", { hasText: "文档已恢复" })
                .waitFor();
            await waitForDocument(page, id, (d) => d.title === title);

            await reopenDocuments();
            await row(id).waitFor();
        },
    );

    await t.step(
        "New note targets follow the open note or folder quick-create, never pin to home",
        async () => {
            const notebook = await apiRequest<{ id: string }>(
                page,
                "/api/document-notebooks",
                "POST",
                { name: "创建目标笔记本", parentId: null },
            );
            await visit("/");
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

    await t.step(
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

    await t.step(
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

    await t.step(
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

    await t.step("Editor: autosave, failed save and retry", async () => {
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
            await saveStatus("error").waitFor();
            assertEquals(await source.inputValue(), "Offline draft body");
        } finally {
            await page.unroute(`**/api/documents/${doc.id}`);
        }
        await btn(editor.locator(".document-editor-alert"), "重试").click();
        await saveStatus("saved").waitFor();
        assertEquals((await readDocument(doc.id)).body, "Offline draft body");
    });

    await t.step(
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
            await conflict.waitFor();
            await resolveConflict("local");
            await waitForDocument(
                page,
                doc.id,
                (d) => d.body === "Local override content will prevail",
            );
        },
    );

    await t.step(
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

    await t.step("Library: API failure keeps a retry path", async () => {
        const isList = (url: URL) => url.pathname === "/api/documents";
        await page.route(
            isList,
            (r) =>
                r.request().method() === "GET"
                    ? fulfill500(r, "Documents service temporarily unavailable")
                    : r.continue(),
        );
        try {
            await reopenDocuments();
            const banner = panel.locator('.status-banner[role="alert"]');
            await banner.waitFor();
            assertStringIncludes(
                await banner.textContent() ?? "",
                "Documents service temporarily unavailable",
            );
            await page.unroute(isList);
            await btn(banner, "重试").click();
            await banner.waitFor({ state: "detached" });
            await panel.locator("[data-document-id]").first().waitFor();
        } finally {
            await page.unroute(isList);
        }
    });

    await t.step(
        "Library: long titles and many rows never overflow at desktop (1440) and mobile (390)",
        async () => {
            await createDocument({
                title: "LongTitle_" + "A".repeat(120) +
                    "_UnbrokenStringWithoutSpaces1234567890",
                body:
                    "Long markdown content.\n\n```ts\nconst token = 'very_long_code_line_without_breaks_1234567890_abcdefghijklmnopqrstuvwxyz';\n```",
            });
            for (let i = 1; i <= 15; i++) {
                await createDocument({
                    title: `Overflow Document ${i}`,
                    body: `Body content for overflow item ${i}`,
                });
            }
            await reopenDocuments();
            await page.waitForFunction(() =>
                document.querySelectorAll(
                    '[data-library="notes"] [data-document-id]',
                ).length >= 16
            );

            for (
                const vp of [
                    { width: 1440, height: 900 },
                    { width: 390, height: 844 },
                ] as const
            ) {
                for (const scheme of ["light", "dark"] as const) {
                    await assertResponsiveLibraryLayout(page, vp, scheme);
                }
            }
            await page.setViewportSize({ width: 1440, height: 900 });
            await page.emulateMedia({ colorScheme: "light" });
        },
    );

    await t.step(
        "Library: pinned notes stay on the unchanged home beside the library",
        async () => {
            const title = "Geometry Home Paper";
            await createDocument({ title, body: "Stable", isHomeFixed: true });
            await visit("/");
            await homeNotesSettled();

            const paper = homePaper(title);
            await paper.waitFor();

            await openNoteRows(page);
            await panel.locator("[data-document-id]").first().waitFor();
            assert(await paper.boundingBox());
            assertEquals(
                await paper.evaluate((node) =>
                    Boolean(node.closest("[inert]"))
                ),
                false,
            );
            await closeLibrary(page);
            await page.locator("#search-query:not([inert])").waitFor();
            await homeNotesSettled();

            await paper.waitFor();
            assertEquals(
                await page.locator("#search-query").isEnabled(),
                true,
                "calm home search is usable after closing details",
            );
        },
    );

    await t.step(
        "Two-tier sidebar: pinned inbox, tasks overview and snippets grid",
        async () => {
            await createDocument({
                title: "Docker Cleanup Snippet",
                body: "```sh\ndocker system prune -af\n```",
                kind: "snippet",
            });
            await visit("/?view=notes");
            await ensureSidebarOpen(page);

            const sidebarNav = panel.locator("[data-notes-sidebar]");
            // Untitled two-tier sidebar has no static 笔记本 / 文件夹 heading button.
            assertEquals(
                // e2e-copy-ok: verifies removed static heading contract
                await sidebarNav.getByRole("button", {
                    name: "笔记本",
                    exact: true,
                }).count(),
                0,
            );
            assertEquals(
                // e2e-copy-ok: verifies removed static heading contract
                await sidebarNav.getByRole("button", {
                    name: "文件夹",
                    exact: true,
                }).count(),
                0,
            );

            // Verify removed redundant sidebar 速记 slot and calm 目录 label.
            assertEquals(
                await sidebarNav.locator("[data-notes-inbox]").count(),
                0,
            );
            await sidebarNav.locator(".documents-section-label", {
                // e2e-copy-ok: verifies calm sidebar directory label contract
                hasText: "目录",
            }).waitFor({ state: "visible" });

            // Switch to 待办 overview and quick-add a standalone task (no 速记 group header).
            await sidebarNav.locator('[data-notes-view="tasks"]').click();
            const tasksView = panel.locator(
                '[data-documents-overview="tasks"]',
            );
            await tasksView.waitFor({ state: "visible" });
            const quickAdd = tasksView.locator(
                ".documents-tasks-quick-add__input",
            );
            await quickAdd.fill("买牛奶和咖啡");
            await quickAdd.press("Enter");
            await tasksView.locator(".documents-tasks-text", {
                // e2e-copy-ok: dynamic fixture entity text
                hasText: "买牛奶和咖啡",
            }).waitFor({ state: "visible" });
            assertEquals(
                await tasksView.locator(
                    '[data-task-group-kind="inbox"] .documents-tasks-group__head',
                ).count(),
                0,
            );

            // Verify no 编辑文档 button exists in 待办 overview.
            assertEquals(
                await tasksView.locator('[data-tasks-action="open-inbox"]')
                    .count(),
                0,
            );

            // Delete the task inline, verify undo restores it, then delete it again.
            const taskRow = tasksView.locator(".documents-tasks-row", {
                // e2e-copy-ok: dynamic fixture entity text
                hasText: "买牛奶和咖啡",
            });
            await taskRow.hover();
            await taskRow.locator('[data-tasks-action="delete-task"]').click();
            await taskRow.waitFor({ state: "detached" });

            const undoBtn = libraryWindow(page, "notes").locator(
                '[data-tasks-action="undo-delete"]',
            );
            await undoBtn.waitFor({ state: "visible" });
            await undoBtn.click();
            await taskRow.waitFor({ state: "visible" });

            await taskRow.hover();
            await taskRow.locator('[data-tasks-action="delete-task"]').click();
            await taskRow.waitFor({ state: "detached" });

            // Switch to 片段 grid and confirm snippet card renders with language and code.
            await sidebarNav.locator('[data-notes-view="snippets"]').click();
            const snippetsView = panel.locator(
                '[data-documents-overview="snippets"]',
            );
            await snippetsView.waitFor({ state: "visible" });
            const card = snippetsView.locator(".documents-snippet-card", {
                hasText: "Docker Cleanup Snippet",
            });
            await card.waitFor({ state: "visible" });
            assertStringIncludes(
                await card.textContent() ?? "",
                "docker system prune -af",
            );
            assertEquals(
                await card.locator(".documents-snippet-card__lang")
                    .textContent(),
                "sh",
            );
        },
    );
});
