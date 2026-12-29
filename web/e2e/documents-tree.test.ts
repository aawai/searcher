import { test } from "vitest";
import { assert, assertEquals, assertMatch } from "@std/assert";
import type { BrowserContextOptions, Locator, Page } from "playwright";
import { getDocumentPosition, getNotebookPath } from "../../src/shared/documents.ts";
import { libraryWindow } from "./helpers/library.ts";
import { type DocumentSeed, openTreeFixture } from "./helpers/documents.ts";
const TOUCH_MOBILE: BrowserContextOptions = {
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
};

async function seed({ notebook, note }: DocumentSeed) {
    const { id: work } = await notebook("工作");
    const { id: weekly } = await notebook("周报", work);
    const { id: reading } = await notebook("读书");
    const docs = [
        { title: "工作笔记", body: "w", notebookId: work },
        { title: "周报一", body: "w1", notebookId: weekly },
        ...Array.from({ length: 25 }, (_, i) => ({
            title: `读书${String(i + 1).padStart(2, "0")}`,
            body: "r",
            notebookId: reading,
        })),
        { title: "散记置顶", body: "s", isHomeFixed: true, isFavorite: true },
        { title: "散记二", body: "s2" },
    ];
    for (const doc of docs) {
        await note(doc);
    }
    return { work, weekly, reading };
}

function sidebar(page: Page) {
    const frame = libraryWindow(page, "notes");
    const nav = frame.locator("[data-notes-sidebar]");
    const tree = frame.locator("[data-notes-tree]");
    const button = (name: string | RegExp) =>
        nav.getByRole(
            "button",
            typeof name === "string" ? { name, exact: true } : { name },
        );
    return {
        frame,
        tree,
        button,
        /** The node is the tree's selection; selection settles a tick after the route does. */
        selected: (name: string) =>
            frame.locator(
                `[role="treeitem"][aria-label="${name}"][aria-selected="true"]`,
            ).waitFor(),
        item: (name: string | RegExp) =>
            tree.getByRole(
                "treeitem",
                typeof name === "string" ? { name, exact: true } : { name },
            ),
        newNote: nav.locator('[data-notes-action="create"]'),
        newNotebook: nav.locator('[data-notes-action="create-notebook"]'),
        search: frame.locator("[data-workspace-search]"),
        title: frame.locator('[data-notes-field="title"]'),
        mode: () =>
            frame.locator("[data-sidebar-mode]").getAttribute(
                "data-sidebar-mode",
            ),
    };
}

const expanded = (locator: Locator) => locator.getAttribute("aria-expanded");
const isFocused = (locator: Locator) =>
    locator.evaluate((el) => el === document.activeElement);

test("批量移动只选已加载页，复核失败项时不重排成功项", async () => {
    await using fx = await openTreeFixture(sidebar, seed);
    const { page, ui, context, origin } = fx;
    await ui.item("读书").click();
    await ui.item("读书25").waitFor();
    const choose = ui.button("批量移动");
    const dialog = page.getByRole("dialog");
    const check = (title: string) => dialog.getByRole("checkbox", { name: new RegExp(title) });
    const submit = (name: RegExp) => dialog.getByRole("button", { name }).click();
    await choose.click();
    await check("读书25").check();
    assertEquals(await check("读书01").count(), 0);
    await submit(/^取消$/);
    await ui.item("加载更多").click();
    await ui.item("读书01").waitFor();
    await choose.click();
    assertEquals(await check("读书25").isChecked(), false);
    await check("读书25").check();
    await check("读书01").check();
    await submit(/^预览移动（2）/);
    const seen: string[][] = [];
    await page.route("**/api/document-positions", async (route) => {
        const payload = route.request().postDataJSON();
        seen.push(payload.items.map((item: { id: string }) => item.id));
        if (seen.length === 1) {
            const { id, source } = payload.items[1];
            const raced = await context.request.post(`${origin}/api/documents/${id}/position`, {
                headers: { Origin: origin },
                data: { source, notebookId: source.notebookId, targetPath: source.path },
            });
            assert(raced.ok());
        }
        await route.continue();
    });
    await submit(/^确认移动（2）/);
    await dialog.locator('[data-move-result="moved"]').waitFor();
    await submit(/^重试失败项（1）/);
    await submit(/^预览移动（1）/);
    await submit(/^确认移动（1）/);
    await submit(/^完成$/);
    assertEquals(seen[1], [seen[0][1]]);
    await ui.item("读书01").and(page.locator('[aria-level="1"]')).waitFor();
    await ui.item("读书25").and(page.locator('[aria-level="1"]')).waitFor();
    const read = await context.request.get(`${origin}/api/documents?scope=uncategorized`);
    const { data } = await read.json();
    assertEquals(data.items.slice(0, 2).map((doc: { id: string }) => doc.id), [seen[0][1], seen[0][0]]);
});

test("批量移动切换列表不沿用选择，响应丢失后只核实位置", async () => {
    await using fx = await openTreeFixture(sidebar, async ({ note }) => {
        const first = await note({ title: "收藏文档", body: "A", isFavorite: true });
        await note({ title: "最近文档", body: "B" });
        return first;
    });
    const { page, ui, ids, origin, context } = fx;
    const dialog = page.getByRole("dialog");
    const checkbox = dialog.locator(`[data-move-id="${ids.id}"]`).getByRole("checkbox");
    const submit = (name: RegExp) => dialog.getByRole("button", { name }).click();
    await ui.button("最近").click();
    await ui.button("批量移动").click();
    await checkbox.check();
    await submit(/^取消$/);
    await ui.button("收藏").click();
    await ui.button("批量移动").click();
    await checkbox.waitFor();
    assertEquals(await checkbox.isChecked(), false);
    assertEquals(await dialog.getByRole("checkbox").count(), 1);
    await checkbox.check();
    await submit(/^预览移动/);
    let submits = 0;
    await page.route("**/api/document-positions", async (route) => {
        submits++;
        const result = await route.fetch();
        assert(result.ok());
        await route.abort("failed");
    });
    await submit(/^确认移动/);
    await submit(/^核实位置$/);
    await dialog.locator(`[data-move-id="${ids.id}"][data-move-result="skipped"]`).waitFor();
    await submit(/^完成$/);
    assertEquals(submits, 1);
    const response = await context.request.get(`${origin}/api/documents/${ids.id}`);
    assertEquals((await response.json()).data.positionRevision, ids.positionRevision + 1);
});

test("笔记本树：结构、键盘、懒加载、根目录与收藏标记", async () => {
    const listRequests: string[] = [];
    await using fx = await openTreeFixture(sidebar, async (api, context) => {
        const ids = await seed(api);
        context.on("request", (request) => {
            const url = new URL(request.url());
            if (
                url.pathname === "/api/documents" && url.searchParams.has("scope")
            ) {
                listRequests.push(url.search);
            }
        });
        return ids;
    });
    const { page, ui, ids } = fx;
    await ui.tree.waitFor();

    // Structure: search + create row, fixed entries, notebook area, trash; no legacy filters.
    await ui.search.waitFor();
    await ui.newNote.waitFor();
    await ui.newNotebook.waitFor();
    for (const name of ["待办", "片段", "最近", "收藏", "回收站"]) {
        await ui.button(name).waitFor();
    }
    assertEquals(await ui.frame.locator("[data-notes-inbox]").count(), 0);
    assertEquals(await ui.button("笔记本").count(), 0);
    assertEquals(await ui.button("文件夹").count(), 0);
    assertEquals(await ui.frame.getByRole("radio").count(), 0);
    assertEquals(await ui.frame.getByRole("combobox").count(), 0);
    assertEquals(await ui.button("管理笔记本").count(), 0);

    await ui.item("散记置顶，已收藏").waitFor();
    assertEquals(
        await ui.tree.getByRole("treeitem").evaluateAll((items) =>
            items.map((item) => item.getAttribute("aria-label"))
        ),
        ["工作", "读书", "散记二", "散记置顶，已收藏"],
    );
    assertEquals(
        listRequests.filter((s) => s.includes("scope=notebook")).length,
        0,
        "notebooks load only when opened",
    );
    assert(
        listRequests.some((s) => s.includes("scope=uncategorized")),
        "root notes load on mount",
    );

    // Keyboard: one tab stop, arrows, expand/collapse, Home/End, Enter.
    assertEquals(
        await ui.tree.locator('[role="treeitem"][tabindex="0"]').count(),
        1,
    );
    await ui.item("工作").focus();
    await page.keyboard.press("ArrowRight");
    assertEquals(await expanded(ui.item("工作")), "true");
    await ui.item("周报").waitFor();
    await ui.item("工作笔记").waitFor();

    for (
        const [key, expectedFocus] of [
            ["ArrowRight", "周报"],
            ["ArrowLeft", "工作"],
            ["End", "散记置顶，已收藏"],
            ["Home", "工作"],
        ] as const
    ) {
        await page.keyboard.press(key);
        assert(await isFocused(ui.item(expectedFocus)));
    }
    await page.keyboard.press("ArrowLeft");
    assertEquals(await expanded(ui.item("工作")), "false");
    await page.keyboard.press("Enter"); // toggles without taking active state
    assertEquals(await expanded(ui.item("工作")), "true");
    assertEquals(await ui.item("工作").getAttribute("aria-selected"), "false");
    assertEquals(await ui.item("工作").getAttribute("aria-current"), null);
    await page.keyboard.press("ArrowDown"); // 周报 (sub-notebooks come first)
    await page.keyboard.press("ArrowDown"); // 工作笔记
    await page.keyboard.press("Enter");
    await ui.title.waitFor();
    assertEquals(await ui.title.inputValue(), "工作笔记");
    await ui.selected("工作笔记");
    assertEquals(await ui.item("工作笔记").getAttribute("aria-current"), "page");
    assertEquals(await ui.item("工作").getAttribute("aria-selected"), "false");

    // Lazy pagination: 读书 loads 20, its own 加载更多 loads the rest.
    assertEquals(listRequests.filter((s) => s.includes(ids.reading)).length, 0);
    await ui.item("读书").click();
    await ui.item("读书25").waitFor();
    assertEquals(await ui.item(/^读书\d\d$/).count(), 20);
    assert(listRequests.some((s) => s.includes(ids.reading)));
    await ui.item("加载更多").focus();
    await page.keyboard.press("Enter");
    await ui.item("加载更多").waitFor({ state: "detached" });
    await ui.item("读书01").waitFor();
    assertEquals(await ui.item(/^读书\d\d$/).count(), 25);

    // Root notes are visible without expanding a synthetic notebook; pin marker is omitted from sidebar rows.
    const pinned = ui.item(/^散记置顶/);
    await pinned.waitFor();
    await ui.item("散记二").waitFor();
    assertEquals(await pinned.locator("[data-pinned]").count(), 0);
    assertEquals(await pinned.locator("[data-favorite]").count(), 1);
    assertEquals(await ui.item("散记二").locator("[data-pinned]").count(), 0);
    assertEquals(await pinned.getAttribute("aria-level"), "1");
    assertEquals(await ui.item("未分类").count(), 0);
});

test("返回目录后重新定位外部移走的当前文档，保留其他文件夹的分页请求", async () => {
    await using fx = await openTreeFixture(sidebar, async ({ notebook, note }) => {
        const target = await notebook("归档");
        const other = await notebook("资料");
        for (let i = 1; i <= 21; i++) {
            await note({ title: `资料${i}`, body: "内容", notebookId: other.id });
        }
        const doc = await note({ title: "待归档", body: "正文", notebookId: null });
        return { doc, target, other };
    });
    const { page, context, origin, ids, ui } = fx;
    const notebooks = (await (await context.request.get(`${origin}/api/document-notebooks`)).json()).data;
    await ui.item("待归档").click();
    await ui.selected("待归档");
    await ui.item("资料").click();
    const more = (url: URL) => url.pathname === "/api/documents" &&
        url.searchParams.get("notebookId") === ids.other.id && url.searchParams.has("cursor");
    const gate = Promise.withResolvers<void>();
    await page.route(more, async (route) => {
        await gate.promise;
        await route.continue();
    });
    try {
        const pending = page.waitForRequest((request) => more(new URL(request.url())));
        await ui.item("加载更多").click();
        await pending;
        await ui.search.fill("待归档");
        await ui.button("打开文档：待归档").waitFor();
        const moved = await context.request.post(`${origin}/api/documents/${ids.doc.id}/position`, {
            headers: { Origin: origin },
            data: {
                source: getDocumentPosition(ids.doc, notebooks),
                notebookId: ids.target.id,
                targetPath: getNotebookPath(notebooks, ids.target.id),
            },
        });
        assert(moved.ok());
        await ui.search.fill("");
        await ui.item("归档").and(page.locator('[aria-expanded="true"]')).waitFor();
        await ui.selected("待归档");
        await ui.newNote.hover();
        // e2e-copy-ok: the dynamic create target must identify the destination folder.
        await page.getByRole("tooltip", { name: "在“归档”中新建文档" }).waitFor();
    } finally {
        gate.resolve();
    }
    await ui.item("资料1").waitFor();
});

test("笔记本树：根目录分页", async () => {
    await using fx = await openTreeFixture(sidebar, async ({ note }) => {
        for (let index = 1; index <= 25; index++) {
            await note({
                title: `根笔记${String(index).padStart(2, "0")}`,
                body: "root",
            });
        }
    });
    const { ui } = fx;
    await ui.item("根笔记25").waitFor();
    assertEquals(await ui.item(/^根笔记\d\d$/).count(), 20);
    assertEquals(await ui.item("加载更多").getAttribute("aria-level"), "1");
    await ui.item("加载更多").click();
    await ui.item("根笔记01").waitFor();
    assertEquals(await ui.item(/^根笔记\d\d$/).count(), 25);
    assertEquals(await ui.item("加载更多").count(), 0);
});

test("笔记本树：右键 / ⋯ / 键盘菜单、创建目标、模式切换与延迟创建落点", async () => {
    await using fx = await openTreeFixture(sidebar, seed);
    const { page, origin, ui } = fx;
    await ui.tree.waitFor();

    const menu = page.getByRole("menu");
    const menuNames = async () =>
        (await menu.getByRole("menuitem").allTextContents()).map((t) =>
            t.trim()
        );
    const closeMenu = async () => {
        await page.keyboard.press("Escape");
        await menu.waitFor({ state: "detached" });
    };
    const expectTooltip = async (locator: Locator, expected: string) => {
        await locator.hover();
        await page.getByRole("tooltip", { name: expected }).waitFor();
    };

    // One menu, four doors: right click, visible ⋯, ContextMenu key, Shift+F10.
    await ui.item("工作").click();
    const notebookMenu = [
        "新建文档",
        "新建子文件夹",
        "重命名",
        "移动",
        "上移",
        "下移",
        "删除",
    ];
    const doors: Array<() => Promise<void>> = [
        () => ui.item("工作").click({ button: "right" }),
        async () => {
            await ui.item("工作").hover();
            await ui.button("文件夹操作：工作").click();
        },
        async () => {
            await ui.item("工作").focus();
            await page.keyboard.press("ContextMenu");
        },
        () => page.keyboard.press("Shift+F10"),
    ];
    for (const [index, openDoor] of doors.entries()) {
        await openDoor();
        await menu.waitFor();
        assertEquals(await menuNames(), notebookMenu);
        await closeMenu();
        if (index === 2) {
            assert(
                await isFocused(ui.item("工作")),
                "focus returns to the node",
            );
        }
    }

    // A sub-notebook cannot have children; a note offers the note actions, not 新建.
    await ui.item("周报").click({ button: "right" });
    await menu.waitFor();
    assertEquals((await menuNames()).includes("新建子文件夹"), false);
    await closeMenu();

    await ui.item("工作笔记").click({ button: "right" });
    await menu.waitFor();
    assertEquals(await menuNames(), [
        "收藏",
        "固定到首页",
        "锁定文档",
        "重命名",
        "移动到",
        "上移",
        "下移",
        "移至回收站",
    ]);
    await closeMenu();

    // Menu actions use inline rename on the tree node (no modal dialog).
    await ui.item("读书").click({ button: "right" });
    await page.locator('[data-notes-action="rename"]').click();
    const renameInput = ui.tree.locator("[data-inline-rename-input]");
    await renameInput.waitFor({ state: "visible" });
    assertEquals(await page.locator('[role="dialog"]:visible').count(), 0);
    await renameInput.fill("阅读");
    await renameInput.press("Enter");
    await renameInput.waitFor({ state: "detached" });
    await ui.item("阅读").waitFor();
    await ui.item("读书").waitFor({ state: "detached" });

    // Scheme A: opening/closing folders never steals active state from the open note,
    // and top-level create buttons follow only the open note (or root).
    // 工作 is already expanded from the door checks above.
    await ui.item("工作笔记").click();
    await ui.title.waitFor();
    assertEquals(await ui.title.inputValue(), "工作笔记");
    await ui.selected("工作笔记");
    assertEquals(await ui.item("工作笔记").getAttribute("aria-current"), "page");
    await expectTooltip(ui.newNote, "在“工作”中新建文档");
    await expectTooltip(ui.newNotebook, "新建文件夹");

    // Expanding/collapsing another folder keeps 工作笔记 as the only active item.
    await ui.item("阅读").click();
    assertEquals(await expanded(ui.item("阅读")), "true");
    assertEquals(await ui.item("阅读").getAttribute("aria-current"), null);
    assertEquals(await ui.item("阅读").getAttribute("aria-selected"), "false");
    assertEquals(await ui.item("工作笔记").getAttribute("aria-current"), "page");
    await ui.item("阅读").click(); // collapsed
    assertEquals(await ui.item("工作笔记").getAttribute("aria-current"), "page");

    // Hover quick + on a folder creates a note directly inside that folder without stealing active state.
    const created = page.waitForResponse((res) =>
        res.request().method() === "POST" &&
        new URL(res.url()).pathname === "/api/documents" && res.ok()
    );
    await ui.item("阅读").hover();
    await ui.item("阅读").locator('[data-notes-action="create-in-notebook"]')
        .click();
    await ui.title.fill("新读书笔记");
    const body = await (await created).json();
    assertEquals(body.data.notebookId !== null, true);
    assertEquals(body.data.isHomeFixed, false);
    await ui.item("新读书笔记").waitFor();
    await ui.selected("新读书笔记");
    assertEquals(await expanded(ui.item("阅读")), "true");

    // List mode: fixed entries replace the tree; create target falls back to root.
    await ui.button("最近").click();
    assertEquals(await ui.mode(), "list");
    assertEquals(await ui.tree.count(), 0);
    assertEquals(await ui.button("最近").getAttribute("aria-pressed"), "true");
    await ui.button(/^打开文档：/).first().waitFor();
    await expectTooltip(ui.newNote, "新建文档");

    await ui.button("收藏").click();
    await ui.button("打开文档：散记置顶").waitFor();
    await ui.button("打开文档：新读书笔记").waitFor({ state: "detached" });
    assertEquals(await ui.button(/^打开文档：/).count(), 1);
    assertEquals(
        await ui.frame.locator("[data-document-id] [data-pinned]").count(),
        0,
        "pin marker omitted from sidebar list rows",
    );

    // Start on another document so opening the expanded result must navigate.
    await ui.button("打开文档：散记置顶").click();
    await page.waitForFunction(() =>
        document.querySelector<HTMLInputElement>('[data-window-id="notes"] [data-notes-field="title"]')
            ?.value === "散记置顶"
    );
    await ui.search.fill("读书笔记");
    await ui.frame.locator('[data-notes-action="clear-empty-query"]').waitFor();
    assertEquals(await ui.button(/^打开文档：/).count(), 0);
    await ui.button("扩大到全部文档").click();
    await ui.button("打开文档：新读书笔记").click();
    await page.waitForFunction(() =>
        document.querySelector<HTMLInputElement>('[data-window-id="notes"] [data-notes-field="title"]')
            ?.value === "新读书笔记"
    );
    assertEquals(await ui.mode(), "list");
    await expectTooltip(ui.newNote, "新建文档");
    await ui.search.fill("");
    await ui.button("打开文档：散记置顶").waitFor();
    assertEquals(await ui.button("收藏").getAttribute("aria-pressed"), "true");

    // In list mode the heading row shows the scope name and keeps create buttons;
    // returning to the tree keeps its expansion and selection.
    const backToTree = ui.button(/^返回目录/);
    assertEquals(await backToTree.textContent(), "收藏");
    await ui.newNote.waitFor();
    await ui.newNotebook.waitFor();
    await backToTree.click();
    await ui.tree.waitFor();
    assertEquals(await ui.mode(), "tree");
    assertEquals(await expanded(ui.item("阅读")), "true");
    await ui.selected("新读书笔记");

    // The focused notebook still scopes the search. Expand before opening a different folder.
    await ui.search.fill("工作笔记");
    await ui.frame.locator('[data-notes-action="clear-empty-query"]').waitFor();
    assertEquals(await ui.button(/^打开文档：/).count(), 0);
    await ui.button("扩大到全部文档").click();
    await ui.button("打开文档：工作笔记").click();
    await page.waitForFunction(
        (name) =>
            document.querySelector<HTMLInputElement>(
                '[data-window-id="notes"] [data-notes-field="title"]',
            )?.value === name,
        "工作笔记",
    );
    await ui.search.fill("");
    await ui.tree.waitFor();
    await ui.item("工作笔记").waitFor();
    await ui.selected("工作笔记");

    // Clicking tree whitespace preserves the active open note and its create target.
    const treeBox = (await ui.tree.boundingBox())!;
    const firstBox = (await ui.item("工作").boundingBox())!;
    const secondBox = (await ui.item("周报").boundingBox())!;
    await ui.tree.click({
        position: {
            x: 10,
            y: (firstBox.y + firstBox.height + secondBox.y) / 2 - treeBox.y,
        },
    });
    assertEquals(
        await ui.item("工作笔记").getAttribute("aria-current"),
        "page",
    );
    await expectTooltip(ui.newNote, "在“工作”中新建文档");
    await ui.button("回收站").click();
    await page.waitForURL(origin + "/trash");
});

test("笔记本树：触屏长按打开同一份菜单，松手不触发节点", async () => {
    await using fx = await openTreeFixture(sidebar, seed, TOUCH_MOBILE);
    const { page, context, ui } = fx;
    await ui.tree.waitFor();

    const session = await context.newCDPSession(page);
    const longPress = async (target: Locator) => {
        const box = (await target.boundingBox())!;
        await session.send("Input.dispatchTouchEvent", {
            type: "touchStart",
            touchPoints: [{
                x: box.x + box.width / 3,
                y: box.y + box.height / 2,
                id: 1,
            }],
        });
        await page.waitForTimeout(700);
        await session.send("Input.dispatchTouchEvent", {
            type: "touchEnd",
            touchPoints: [],
        });
    };
    const menu = page.getByRole("menu");
    const closeMenu = async () => {
        await page.keyboard.press("Escape");
        await menu.waitFor({ state: "detached" });
    };

    await longPress(ui.item("工作"));
    await menu.waitFor();
    assertMatch(
        (await menu.getByRole("menuitem").allTextContents()).join(","),
        /新建文档.*新建子文件夹.*删除/,
    );
    await page.waitForTimeout(400); // the delayed compatibility click
    assertEquals(
        await expanded(ui.item("工作")),
        "false",
        "releasing the press does not toggle the node",
    );
    await closeMenu();

    // A short tap still toggles; per-row ⋯ stays hidden on coarse pointer touch devices.
    await ui.item("工作").tap();
    assertEquals(await expanded(ui.item("工作")), "true");
    await ui.item("工作笔记").waitFor();
    const rowActionOpacity = await ui.button("文档操作：工作笔记").evaluate(
        (el) => getComputedStyle(el).opacity,
    );
    assertEquals(rowActionOpacity, "0");

    // Long-pressing a note opens its menu without opening the note.
    await longPress(ui.item("工作笔记"));
    await menu.waitFor();
    await page.waitForTimeout(400);
    assertEquals(
        await ui.title.count(),
        0,
        "the note is not opened by the release",
    );
    await page.keyboard.press("Escape");
    await menu.waitFor({ state: "detached" });

    // Tapping a note opens it; the editor header menu provides favorite & trash fallback actions.
    await ui.item("工作笔记").tap();
    await ui.title.waitFor();
    await ui.frame.locator(".document-editor-header button[aria-haspopup='menu']")
        .last()
        .tap();
    await menu.waitFor();
    assertEquals(
        await menu.locator('[data-notes-action="toggle-favorite"]').count(),
        1,
    );
    assertEquals(
        await menu.locator('[data-notes-action="trash"]').count(),
        1,
    );
    await page.keyboard.press("Escape");
});
