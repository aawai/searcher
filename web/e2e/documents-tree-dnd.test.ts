import { test } from "vitest";
import { assert, assertEquals, assertObjectMatch } from "@std/assert";
import type {
    CDPSession,
    Locator,
    Page,
} from "playwright";
import { ensureSidebarOpen, libraryWindow } from "./helpers/library.ts";
import { type DocumentSeed, openTreeFixture } from "./helpers/documents.ts";

async function seed({ notebook, note }: DocumentSeed) {
    const a = await notebook("甲");
    const child = await notebook("甲子", a.id);
    const b = await notebook("乙");
    const c = await notebook("丙");
    const one = await note({ title: "甲一", body: "甲一", notebookId: a.id });
    const two = await note({ title: "甲二", body: "甲二", notebookId: a.id });
    const root = await note({ title: "根一", body: "根一", notebookId: null });
    return { a, b, c, child, one, two, root };
}

function tree(page: Page) {
    const frame = libraryWindow(page, "notes");
    const container = frame.locator("[data-notes-tree]");
    return {
        frame,
        container,
        item: (name: string) =>
            container.getByRole("treeitem", { name, exact: true }),
        labels: () =>
            container.getByRole("treeitem").evaluateAll((items) =>
                items.map((item) => item.getAttribute("aria-label"))
            ),
    };
}

function waitForOrder(page: Page, ...orderedNames: string[]) {
    return page.waitForFunction(
        (names) => {
            const labels = [
                ...document.querySelectorAll(
                    '[data-window-id="notes"] [role="treeitem"]',
                ),
            ].map((el) => el.getAttribute("aria-label"));
            const idx = names.map((name) => labels.indexOf(name));
            return idx.every((n, i) => n >= 0 && (i === 0 || idx[i - 1] < n));
        },
        orderedNames,
    );
}

const waitForPost = (page: Page, pathname: string) =>
    page.waitForResponse((res) =>
        res.request().method() === "POST" &&
        new URL(res.url()).pathname === pathname
    );

async function startDrag(page: Page, source: Locator) {
    const box = (await source.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + 10, box.y + box.height / 2, {
        steps: 3,
    });
}

async function hoverDrop(page: Page, target: Locator, fraction: number) {
    const box = (await target.boundingBox())!;
    await page.mouse.move(
        box.x + box.width / 2,
        box.y + box.height * fraction,
        { steps: 5 },
    );
}

async function dragAndExpectPost(
    page: Page,
    source: Locator,
    target: Locator,
    fraction: number,
    pathname: string,
    expectedBody?: Record<string, unknown>,
) {
    const pending = waitForPost(page, pathname);
    await startDrag(page, source);
    await hoverDrop(page, target, fraction);
    const kind = await target.getAttribute("data-kind");
    const expectedZone = kind === "notebook"
        ? fraction < 0.25 ? "before" : fraction > 0.75 ? "after" : "inside"
        : fraction < 0.5
        ? "before"
        : "after";
    await target.and(page.locator(`[data-drop-zone="${expectedZone}"]`))
        .waitFor();
    await page.mouse.up();
    const res = await pending;
    assert(res.ok());
    if (expectedBody !== undefined) {
        assertObjectMatch(res.request().postDataJSON(), expectedBody);
    }
}

function dispatchTouch(
    session: CDPSession,
    type: "touchStart" | "touchMove" | "touchEnd",
    touchPoints: Array<{ x: number; y: number; id: number }> = [],
) {
    return session.send("Input.dispatchTouchEvent", { type, touchPoints });
}

test("笔记本树拖拽：笔记排序、跨笔记本移动、取消与失败回滚", async () => {
    await using fx = await openTreeFixture(tree, seed);
    const { page, ui, ids } = fx;
    await ui.item("根一").waitFor();
    await ui.item("甲").click();
    await ui.item("甲一").waitFor();

    // Drop on the upper half of a note to insert before it in the same scope.
    const docPosPath = `/api/documents/${ids.one.id}/position`;
    await dragAndExpectPost(
        page,
        ui.item("甲一"),
        ui.item("甲二"),
        0.2,
        docPosPath,
        {
            notebookId: ids.a.id,
            beforeId: ids.two.id,
        },
    );
    await waitForOrder(page, "甲一", "甲二");

    await page.reload();
    await ensureSidebarOpen(page);
    await ui.item("甲").waitFor();
    if (await ui.item("甲").getAttribute("aria-expanded") !== "true") {
        await ui.item("甲").click();
    }
    await ui.item("甲一").waitFor();
    await ui.item("甲二").waitFor();
    const labels = await ui.labels();
    assert(
        labels.indexOf("甲一") < labels.indexOf("甲二"),
        "order survives reload",
    );

    // The middle of a notebook moves the note to the top of that notebook;
    // hovering a collapsed notebook expands it after the dwell delay.
    const move = waitForPost(page, docPosPath);
    await startDrag(page, ui.item("甲一"));
    await hoverDrop(page, ui.item("乙"), 0.5);
    await ui.item("乙").and(page.locator('[aria-expanded="true"]')).waitFor();
    await page.mouse.up();
    const moved = await move;
    assert(moved.ok());
    assertObjectMatch(moved.request().postDataJSON(), { notebookId: ids.b.id });
    await waitForOrder(page, "甲二", "乙", "甲一", "丙");

    // Escape cancels without issuing a position request.
    let positions = 0;
    const observe = (req: { method(): string; url(): string }) => {
        if (
            req.method() === "POST" &&
            new URL(req.url()).pathname.endsWith("/position")
        ) positions++;
    };
    page.on("request", observe);
    await startDrag(page, ui.item("甲一"));
    await hoverDrop(page, ui.item("根一"), 0.8);
    await ui.item("根一").and(page.locator('[data-drop-zone="after"]')).waitFor();
    await page.keyboard.press("Escape");
    await page.mouse.up();
    assertEquals(positions, 0);
    await ui.item("甲一").waitFor();
    page.off("request", observe);

    // A failed move leaves the original visible scope intact.
    await page.route(
        `**${docPosPath}`,
        (route) => route.fulfill({ status: 500, body: "failure" }),
    );
    const failed = page.waitForResponse((res) =>
        new URL(res.url()).pathname === docPosPath && res.status() === 500
    );
    await startDrag(page, ui.item("甲一"));
    await hoverDrop(page, ui.item("根一"), 0.8);
    await ui.item("根一").and(page.locator('[data-drop-zone="after"]')).waitFor();
    await page.mouse.up();
    await failed;
    await waitForOrder(page, "甲二", "乙", "甲一", "丙");
    await page.unroute(`**${docPosPath}`);
});

test("笔记本树拖拽：笔记本层级、非法落点与键盘移动", async () => {
    await using fx = await openTreeFixture(tree, seed);
    const { page, ui, ids } = fx;
    await ui.item("根一").waitFor();
    await ui.item("甲").click();
    await ui.item("甲子").waitFor();

    // A notebook with children cannot become a child itself.
    let moves = 0;
    const observe = (req: { method(): string; url(): string }) => {
        if (
            req.method() === "POST" &&
            new URL(req.url()).pathname.endsWith("/move")
        ) moves++;
    };
    page.on("request", observe);
    await startDrag(page, ui.item("甲"));
    await ui.item("甲子").waitFor({ state: "detached" });
    await hoverDrop(page, ui.item("乙"), 0.5);
    await page.mouse.up();
    assertEquals(moves, 0);
    await ui.item("甲子").waitFor();
    page.off("request", observe);

    // A leaf notebook may become the last child of a root notebook.
    const moveCPath = `/api/document-notebooks/${ids.c.id}/move`;
    await dragAndExpectPost(
        page,
        ui.item("丙"),
        ui.item("乙"),
        0.5,
        moveCPath,
        {
            parentId: ids.b.id,
        },
    );
    if (await ui.item("乙").getAttribute("aria-expanded") !== "true") {
        await ui.item("乙").click();
    }
    await ui.item("丙").and(page.locator('[aria-level="2"]')).waitFor();

    // The upper edge of the first root note places a notebook at the end of the root.
    await dragAndExpectPost(
        page,
        ui.item("丙"),
        ui.item("根一"),
        0.2,
        moveCPath,
        {
            parentId: null,
        },
    );
    await ui.item("丙").and(page.locator('[aria-level="1"]')).waitFor();

    // Notes also offer keyboard-accessible reordering through their menu.
    await ui.item("甲二").click({ button: "right" });
    await page.getByRole("menu").locator('[data-notes-action="move-down"]')
        .click();
    await waitForOrder(page, "甲一", "甲二");
});

test("笔记本树拖拽：触屏长按后移动笔记", async () => {
    await using fx = await openTreeFixture(tree, seed, {
        viewport: { width: 390, height: 844 },
        hasTouch: true,
        isMobile: true,
    });
    const { page, context, ui, ids } = fx;
    await ui.item("根一").waitFor();
    const session = await context.newCDPSession(page);
    const source = (await ui.item("根一").boundingBox())!;
    const target = (await ui.item("乙").boundingBox())!;
    const moved = waitForPost(page, `/api/documents/${ids.root.id}/position`);
    await dispatchTouch(session, "touchStart", [{
        x: source.x + source.width / 2,
        y: source.y + source.height / 2,
        id: 1,
    }]);
    await page.waitForTimeout(550);
    await dispatchTouch(session, "touchMove", [{
        x: target.x + target.width / 2,
        y: target.y + target.height / 2,
        id: 1,
    }]);
    await dispatchTouch(session, "touchEnd");
    const response = await moved;
    assert(response.ok());
    assertObjectMatch(response.request().postDataJSON(), { notebookId: ids.b.id });
    assertEquals(await page.getByRole("menu").count(), 0);
});

test("笔记本树拖拽：触屏快速滑动节点滚动侧栏而不拖拽", async () => {
    await using fx = await openTreeFixture(tree, async ({ notebook }) => {
        for (let index = 0; index < 20; index++) {
            await notebook(`滑动笔记本${index}`);
        }
    }, {
        viewport: { width: 390, height: 600 },
        hasTouch: true,
        isMobile: true,
    });
    const { page, context, ui } = fx;
    await ui.item("滑动笔记本0").waitFor();
    const initial = await ui.frame.locator(".documents-sidebar-scroll")
        .evaluate((el) => el.scrollTop);
    let moves = 0;
    page.on("request", (req) => {
        if (
            req.method() === "POST" &&
            /\/(move|position)$/.test(new URL(req.url()).pathname)
        ) moves++;
    });
    const box = (await ui.item("滑动笔记本0").boundingBox())!;
    const session = await context.newCDPSession(page);
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    await dispatchTouch(session, "touchStart", [{ x, y, id: 1 }]);
    for (let distance = 20; distance <= 140; distance += 20) {
        await dispatchTouch(session, "touchMove", [{
            x,
            y: y - distance,
            id: 1,
        }]);
    }
    await dispatchTouch(session, "touchEnd");
    await page.waitForFunction(({ start }) => {
        const scroll = document.querySelector(
            '[data-window-id="notes"] .documents-sidebar-scroll',
        );
        return scroll !== null && scroll.scrollTop > start;
    }, { start: initial });
    assertEquals(moves, 0);
    assertEquals(await page.getByRole("menu").count(), 0);
});

test("笔记本树拖拽：同级重排、跨父级插入及编辑中移动", async () => {
    await using fx = await openTreeFixture(tree, async (api) => {
        const ids = await seed(api);
        await api.notebook("乙子", ids.b.id);
        return ids;
    });
    const { page, ui, ids } = fx;
    await ui.item("根一").waitFor();

    const moveCPath = `/api/document-notebooks/${ids.c.id}/move`;
    await dragAndExpectPost(
        page,
        ui.item("丙"),
        ui.item("乙"),
        0.2,
        moveCPath,
        {
            parentId: null,
            beforeId: ids.b.id,
        },
    );
    await waitForOrder(page, "丙", "乙");

    await startDrag(page, ui.item("丙"));
    await hoverDrop(page, ui.item("乙"), 0.5);
    await ui.item("乙").and(page.locator('[data-drop-zone="inside"]'))
        .waitFor();
    const nest = waitForPost(page, moveCPath);
    await page.mouse.up();
    assert((await nest).ok());
    // A drop opens its destination notebook so the moved item stays visible.
    await ui.item("乙").and(page.locator('[aria-expanded="true"]')).waitFor();
    await ui.item("丙").and(page.locator('[aria-level="2"]')).waitFor();
    await ui.item("甲").click();
    await ui.item("甲子").waitFor();

    await dragAndExpectPost(
        page,
        ui.item("甲子"),
        ui.item("丙"),
        0.2,
        `/api/document-notebooks/${ids.child.id}/move`,
        { parentId: ids.b.id, beforeId: ids.c.id },
    );
    await waitForOrder(page, "乙子", "甲子", "丙");

    // Position changes do not increment the editor version or create a save conflict.
    await ui.item("甲一").click();
    const title = ui.frame.locator('[data-notes-field="title"]');
    await title.waitFor();
    await dragAndExpectPost(
        page,
        ui.item("甲一"),
        ui.item("根一"),
        0.8,
        `/api/documents/${ids.one.id}/position`,
    );
    const save = page.waitForResponse((res) =>
        res.request().method() === "PATCH" &&
        new URL(res.url()).pathname === `/api/documents/${ids.one.id}`
    );
    await title.fill("移动后继续编辑");
    assert((await save).ok());
    assertEquals(
        await page.locator('[role="dialog"][data-dialog="conflict"]').count(),
        0,
    );
});
