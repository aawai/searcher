import { test } from "vitest";
import { assert, assertEquals } from "@std/assert";
import type { Locator, Route } from "playwright";
import {
    chooseContextMenu,
    readTileIds,
    waitForApiResponse,
} from "./helpers/app-library.ts";
import { openApps } from "./helpers/library.ts";
import {
    openAuthenticatedPage,
    openE2eHarness,
    seedSessionUser,
    visitWithSession,
} from "./helpers/production-app.ts";

test("apps concurrent optimistic sorting converges to confirmed server order #141", async () => {
    await using harness = await openE2eHarness({ domOnly: true });
    const { origin } = harness;
    await using account = await openAuthenticatedPage(harness, {
        plainAppearance: true,
        username: "apps_ordering",
        displayName: "Ordering tester",
        contextOptions: { viewport: { width: 1440, height: 900 } },
    });
    const { page } = account;
    for (let index = 0; index < 3; index++) {
        const res = await page.request.post(`${origin}/api/webapps`, {
            headers: { Origin: origin },
            data: {
                name: `Order ${index}`,
                url: `https://order${index}.example/`,
                sortOrder: index,
            },
        });
        assertEquals(res.status(), 200);
    }
    await page.reload();
    await openApps(page);
    const grid = page.locator("[data-library-apps-grid]");
    const tiles = grid.locator(".launcher-tile[data-tile-id]");
    await tiles.first().waitFor();
    await page.locator('[data-apps-action="more"]').click();
    await page.locator('[data-apps-action="organize"]').click();
    await page.locator('button[data-apps-action="done"]').waitFor();

    const initial = await readTileIds(tiles);
    assertEquals(initial.length, 3);
    const routes: Route[] = [];
    await page.route("**/api/webapps/reorder", (route) => {
        routes.push(route);
    });

    const waitLibraryOrder = (expected: (string | null)[]) =>
        page.waitForFunction(
            (order) =>
                JSON.stringify(
                    Array.from(
                        document.querySelectorAll(
                            "[data-library-apps-grid] .launcher-tile[data-tile-id]",
                        ),
                        (node) => node.getAttribute("data-tile-id"),
                    ),
                ) === JSON.stringify(order),
            expected,
        );

    const moveRight = async (index: number, expected: (string | null)[]) => {
        const requested = page.waitForRequest((req) =>
            new URL(req.url()).pathname === "/api/webapps/reorder" &&
            req.method() === "PUT"
        );
        await tiles.nth(index).locator("button").first().focus();
        await page.keyboard.press("ArrowRight");
        await requested;
        await waitLibraryOrder(expected);
    };

    const afterFirst = [initial[1], initial[0], initial[2]];
    const afterSecond = [initial[1], initial[2], initial[0]];
    await moveRight(0, afterFirst);
    await moveRight(1, afterSecond);
    if (routes.length !== 2) {
        throw new Error(`Expected two pending gestures, got ${routes.length}`);
    }
    const newer = await routes[1].fetch();
    await routes[1].fulfill({ response: newer });
    await routes[0].fulfill({
        status: 503,
        contentType: "application/json",
        body: JSON.stringify({
            status: false,
            error: "Controlled ordering failure",
        }),
    });
    // e2e-copy-ok: asserts localized error feedback alert is displayed
    await page.getByRole("alert").filter({ hasText: "操作失败" }).waitFor();
    const server = await page.request.get(`${origin}/api/webapps`);
    const confirmed = (await server.json()).data
        .toSorted((a: { sortOrder: number }, b: { sortOrder: number }) =>
            a.sortOrder - b.sortOrder
        )
        .map((item: { id: string }) => item.id);
    assertEquals(confirmed, afterSecond);
    await waitLibraryOrder(confirmed);
    await page.locator('button[data-apps-action="done"]').click();
    await page.reload();
    await tiles.first().waitFor();
    assertEquals(await readTileIds(tiles), confirmed);
});

test("app menu ordering persists in the apps window and in folders", async () => {
    await using harness = await openE2eHarness({ domOnly: true });
    const { app, origin } = harness;

    for (const touch of [false, true]) {
        const user = await seedSessionUser(app, {
            plainAppearance: true,
            username: touch ? "menu_order_touch" : "menu_order_mouse",
        });
        await harness.withPage(
            {
                viewport: { width: 1440, height: 900 },
                isMobile: touch,
                hasTouch: touch,
                reducedMotion: "reduce",
            },
            async (page, context) => {
                await visitWithSession(page, app, user);
                const post = async (
                    path: string,
                    data: unknown,
                ): Promise<string> => {
                    const res = await page.request.post(origin + path, {
                        headers: { Origin: origin },
                        data,
                    });
                    assert(res.ok(), await res.text());
                    return (await res.json()).data.id;
                };
                const first = await post("/api/webapps", {
                    name: "排序甲",
                    url: "https://order-a.example/",
                    sortOrder: 0,
                });
                const middle = await post("/api/webapps", {
                    name: "排序中",
                    url: "https://order-mid.example/",
                    sortOrder: 1,
                });
                const last = await post("/api/webapps", {
                    name: "排序乙",
                    url: "https://order-b.example/",
                    sortOrder: 2,
                });
                const folder = await post("/api/webapp-groups", {
                    name: "排序文件夹",
                    folderSize: "small",
                    sortOrder: 3,
                });
                const memberA = await post("/api/webapps", {
                    name: "文件甲",
                    url: "https://member-a.example/",
                    groupId: folder,
                    sortOrder: 0,
                });
                const memberB = await post("/api/webapps", {
                    name: "文件乙",
                    url: "https://member-b.example/",
                    groupId: folder,
                    sortOrder: 1,
                });
                await page.reload();

                const cdp = touch ? await context.newCDPSession(page) : null;
                const openMenu = async (tile: Locator) => {
                    if (!cdp) {
                        await tile.click({ button: "right" });
                    } else {
                        const box = await tile.boundingBox();
                        assert(box);
                        await cdp.send("Input.dispatchTouchEvent", {
                            type: "touchStart",
                            touchPoints: [{
                                x: box.x + box.width / 2,
                                y: box.y + box.height / 2,
                                id: 1,
                            }],
                        });
                        await page.getByRole("menu").waitFor();
                        await cdp.send("Input.dispatchTouchEvent", {
                            type: "touchEnd",
                            touchPoints: [],
                        });
                    }
                    await page.getByRole("menu").waitFor();
                };
                const choose = async (action: "move-up" | "move-down") => {
                    const saved = waitForApiResponse(
                        page,
                        "PUT",
                        "/api/webapps/reorder",
                        true,
                    );
                    await page.locator(`[data-apps-action="${action}"]`)
                        .click();
                    await saved;
                };

                await openApps(page);
                const grid = page.locator("[data-library-apps-grid]");
                const windowTiles = grid.locator(
                    ".launcher-tile[data-tile-id]",
                );
                await windowTiles.first().waitFor();
                assertEquals(await readTileIds(windowTiles), [
                    first,
                    middle,
                    last,
                    `folder:${folder}`,
                ]);
                await openMenu(grid.locator(`[data-tile-id="${first}"]`));
                assert(
                    await page.locator('[data-apps-action="move-up"]')
                        .isDisabled(),
                );
                await choose("move-down");
                const expectedWindow = [
                    middle,
                    first,
                    last,
                    `folder:${folder}`,
                ];
                assertEquals(await readTileIds(windowTiles), expectedWindow);
                await page.reload();
                await windowTiles.first().waitFor();
                assertEquals(await readTileIds(windowTiles), expectedWindow);

                const openGridFolder = () =>
                    grid.locator(
                        `[data-folder-id="${folder}"] .launcher-folder-background`,
                    ).click();
                await openGridFolder();
                const members = grid.locator(".launcher-tile[data-tile-id]");
                await members.first().waitFor();
                await openMenu(grid.locator(`[data-tile-id="${memberB}"]`));
                assert(
                    await page.locator('[data-apps-action="move-down"]')
                        .isDisabled(),
                );
                await choose("move-up");
                assertEquals(await readTileIds(members), [memberB, memberA]);
                await page.reload();
                await openGridFolder();
                await members.first().waitFor();
                assertEquals(await readTileIds(members), [memberB, memberA]);
            },
        );
    }
});
