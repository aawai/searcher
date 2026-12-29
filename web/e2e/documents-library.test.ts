import { runE2eStep } from "./helpers/step.ts";
import { test } from "vitest";
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import type { Locator, Page, Request, Route } from "playwright";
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
} from "./helpers/library.ts";
import {
    apiRequest,
    openAuthenticatedPage,
    openE2eHarness,
} from "./helpers/production-app.ts";

// Documents workspace library contracts: scopes, search, row actions, create /
// trash / restore, API failure recovery, responsive overflow, Home paper
// isolation, and two-tier sidebar overviews.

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
    const current = page.viewportSize();
    if (current?.width !== vp.width || current.height !== vp.height) {
        await page.setViewportSize(vp);
    }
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

    // The window's resize handles overhang its frame by design, so overflow is
    // judged on the library body (the floating sidebar drawer lives in
    // `.window-frame__overlays`, a sibling of `.library-window`).
    const overflow = await panel.evaluate((el) => {
        const header = el.querySelector(".window-frame__titlebar");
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
            headerY: header?.getBoundingClientRect().y ?? -1,
            horizontal: list.scrollWidth > list.clientWidth + 2 ||
                body.scrollWidth > body.clientWidth + 2 ||
                library.scrollWidth > library.clientWidth + 2,
            vertical: nav !== null && nav.scrollHeight > nav.clientHeight,
        };
    });
    assert(
        overflow.headerY >= 0,
        `${label}: header must stay in the viewport`,
    );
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

test("production documents library workspace contracts", async () => {
    await using harness = await openE2eHarness({
        domOnly: true,
        app: { tempPrefix: "searcher_docs_e2e_" },
    });
    const { origin } = harness;
    await using session = await openAuthenticatedPage(harness, {
        plainAppearance: true,
        username: "documents_library_tester",
        displayName: "Documents Library Tester",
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

    async function reopenDocuments() {
        if (new URL(page.url()).pathname !== "/") {
            await visit("/");
        } else if (await panel.isVisible()) {
            await closeLibrary(page);
        }
        await openNoteRows(page);
    }

    async function backToLibrary() {
        await ensureSidebarOpen(page);
        await panel.locator("input[data-workspace-search]:visible").waitFor();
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

    await runE2eStep(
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

    await runE2eStep(
        "Library: all / recent / home / favorite scopes and title search",
        async () => {
            const existing = await apiRequest<DocumentPageDto>(
                page,
                "/api/documents?scope=all",
            );
            await Promise.all(
                existing.items.map(async (item) => {
                    const current = await readDocument(item.id);
                    await apiRequest(
                        page,
                        `/api/documents/${item.id}?version=${current.version}`,
                        "DELETE",
                    );
                }),
            );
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
            await Promise.all(fixtures.map((input) => createDocument(input)));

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

    await runE2eStep(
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
            await Promise.all(
                ["重命名", "收藏", "移动到", "移至回收站"].map((name) =>
                    menuItem(name).waitFor()
                ),
            );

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

    await runE2eStep(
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
            await page.keyboard.press("Control+s");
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

    await runE2eStep("Library: API failure keeps a retry path", async () => {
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

    await runE2eStep(
        "Library: long titles and many rows never overflow at desktop (1440) and mobile (390)",
        async () => {
            await Promise.all([
                createDocument({
                    title: "LongTitle_" + "A".repeat(120) +
                        "_UnbrokenStringWithoutSpaces1234567890",
                    body:
                        "Long markdown content.\n\n```ts\nconst token = 'very_long_code_line_without_breaks_1234567890_abcdefghijklmnopqrstuvwxyz';\n```",
                }),
                ...Array.from({ length: 15 }, (_, i) =>
                    createDocument({
                        title: `Overflow Document ${i + 1}`,
                        body: `Body content for overflow item ${i + 1}`,
                    })),
            ]);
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

    await runE2eStep(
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

    await runE2eStep(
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
