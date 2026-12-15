import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import type { Page } from "playwright";
import { settlePresentation } from "./helpers/browser.ts";
import {
    blankMenuItem,
    blankPoint,
    chooseContextMenu,
    dragPointerTo,
    homeGrid as getHomeGrid,
    homeTiles as getHomeTiles,
    openBlankMenu,
    openMoreApps,
    readTileIds,
    waitForApiResponse,
} from "./helpers/app-library.ts";
import { assertLargeFolderGeometry } from "./helpers/launcher-geometry.ts";
import { closeLibrary } from "./helpers/library.ts";
import {
    apiJson,
    openE2eHarness,
    registerUser,
} from "./helpers/production-app.ts";

interface ServerApp {
    id: string;
    groupId: string | null;
    sortOrder: number;
}

// Run with: NODE_ENV=test deno test -A web/e2e/launcher.test.ts
// The home page is the app library (#244): folders open in a popup, layout
// changes happen in 整理 mode on home.
Deno.test("production launcher contracts - Issue #47 / #244", async (t) => {
    await using harness = await openE2eHarness({
        app: { tempPrefix: "searcher_launcher_" },
    });
    const { browser, origin } = harness;
    const { context, page } = await harness.newPage({ colorScheme: "light" });
    // Launcher interactions must not depend on real website/DNS backfill.
    await context.route(
        "**/api/webapps/*/fetch-icon",
        (route) => route.abort(),
    );

    const showHome = async (target: Page = page) => {
        const res = await target.goto(`${origin}/`);
        assertEquals(res?.status(), 200, "/");
        await target.locator("main").waitFor();
        await target.locator(".launcher-grid--home").waitFor();
    };

    await registerUser(page, origin, {
        username: "launcher_user_47",
        password: "Launcher-Password-47!",
        displayName: "Launcher Tester",
        showHomeApps: true,
    });
    await page.setViewportSize({ width: 1280, height: 800 });
    await showHome();

    const homeGrid = getHomeGrid(page);
    const homeTiles = getHomeTiles(page);
    const popup = page.locator(".launcher-popup");
    const menu = page.locator('[data-slot="context-menu-content"]');
    const homeApp = (name: string) =>
        homeGrid.locator(".launcher-tile", {
            has: page.locator(".webapp-name", { hasText: name }),
        });
    const homeFolder = (name: string) =>
        homeGrid.locator(".launcher-folder-item", {
            has: page.locator(".launcher-folder-name", { hasText: name }),
        });
    const enterArranging = () => blankMenuItem(page, "整理布局");
    const exitArranging = () => blankMenuItem(page, "完成整理");

    const serverApps = async () =>
        (await apiJson<ServerApp[]>(page, "/api/webapps")).data;

    const serverRoot = async () => {
        const apps = await serverApps();
        const groups = (await apiJson<{ id: string; sortOrder: number }[]>(
            page,
            "/api/webapp-groups",
        )).data;
        return [
            ...apps.filter((item) => !item.groupId).map((item) => ({
                id: item.id,
                rank: item.sortOrder,
            })),
            ...groups.map((item) => ({
                id: "folder:" + item.id,
                rank: item.sortOrder,
            })),
        ].sort((a, b) => a.rank - b.rank);
    };

    await t.step(
        "0. Empty library: the add cell is the only content; 整理 hides it; blank menu offers folder and arrange",
        async () => {
            await homeGrid.locator('[data-library-cell="add"]').waitFor();
            assertEquals(await homeTiles.count(), 0);
            assertEquals(
                await homeGrid.locator('[data-library-cell="add"]').count(),
                1,
            );
            const content = await openBlankMenu(page);
            for (const name of ["新建文件夹", "整理布局"]) {
                assertEquals(
                    await content.getByRole("menuitem", { name, exact: true })
                        .count(),
                    1,
                    name,
                );
            }
            await page.keyboard.press("Escape");
            await content.waitFor({ state: "detached" });

            await enterArranging();
            try {
                await page.locator(".home-managing-bar").waitFor();
                assertEquals(
                    await homeGrid.locator('[data-library-cell="add"]').count(),
                    0,
                );
            } finally {
                await exitArranging();
                await page.locator(".home-managing-bar").waitFor({
                    state: "detached",
                });
            }
            await homeGrid.locator('[data-library-cell="add"]').waitFor();
        },
    );

    // Seed test data: 2 folders, 3 apps (1 in folder, 2 loose)
    const { data: group1 } = await apiJson<{ id: string }>(
        page,
        "/api/webapp-groups",
        "POST",
        {
            name: "Dev Tools",
            sortOrder: 0,
            folderSize: "small",
            isHomeFixed: true,
        },
    );
    await apiJson(page, "/api/webapp-groups", "POST", {
        name: "Empty Folder",
        sortOrder: 1,
        folderSize: "small",
        isHomeFixed: true,
    });
    const { data: appGitHub } = await apiJson<{ id: string }>(
        page,
        "/api/webapps",
        "POST",
        {
            name: "GitHub",
            url: "https://github.com",
            sortOrder: 0,
            isHomeFixed: true,
        },
    );
    const { data: appLinear } = await apiJson<{ id: string }>(
        page,
        "/api/webapps",
        "POST",
        {
            name: "Linear",
            url: "https://linear.app",
            sortOrder: 1,
            isHomeFixed: true,
        },
    );
    const { data: appGitLab } = await apiJson<{ id: string }>(
        page,
        "/api/webapps",
        "POST",
        {
            name: "GitLab",
            url: "https://gitlab.com",
            groupId: group1.id,
            sortOrder: 0,
        },
    );
    await showHome();

    await t.step(
        "1. Home shows loose apps and folders; folder members stay inside their folder",
        async () => {
            assertEquals(
                await page.locator('[data-workspace="apps"]').count(),
                0,
            );
            const rootAppNames = await homeGrid.locator(
                ".launcher-tile .webapp-name",
            ).allTextContents();
            assertEquals(rootAppNames.includes("GitHub"), true);
            assertEquals(rootAppNames.includes("Linear"), true);
            assertEquals(rootAppNames.includes("GitLab"), false);
            const folderNames = await homeGrid.locator(
                ".launcher-folder-name",
            ).allTextContents();
            assertEquals(folderNames.includes("Dev Tools"), true);
            assertEquals(folderNames.includes("Empty Folder"), true);
            assertEquals(
                await homeGrid.locator('[data-library-cell="add"]').count(),
                0,
            );
            assertEquals(
                await homeGrid.locator('[data-library-cell="more"]').count(),
                0,
            );
        },
    );

    await t.step(
        "2. Folder opens in a popup over home; Escape and close button restore focus to the folder",
        async () => {
            const folder = homeFolder("Dev Tools");
            const waitFolderFocus = () =>
                page.waitForFunction(
                    (id) =>
                        document.querySelector(`[data-folder-id="${id}"]`)
                            ?.contains(document.activeElement) === true,
                    group1.id,
                );
            await folder.click();
            await popup.waitFor();
            assertEquals(page.url(), `${origin}/`);
            await page.getByRole("dialog", { name: "Dev Tools", exact: true })
                .waitFor();
            assertEquals(
                await popup.locator(".launcher-popup-count").textContent(),
                "1 个应用",
            );
            assertEquals(
                await popup.locator(".webapp-name").allTextContents(),
                ["GitLab"],
            );
            await page.keyboard.press("Escape");
            await popup.waitFor({ state: "detached" });
            await waitFolderFocus();

            await folder.click();
            await popup.waitFor();
            await popup.getByRole("button", { name: "关闭", exact: true })
                .click();
            await popup.waitFor({ state: "detached" });
            await waitFolderFocus();
        },
    );

    await t.step(
        "2b. Opening a folder popup moves keyboard focus into it",
        async () => {
            await homeFolder("Dev Tools").click();
            try {
                await page.waitForFunction(() =>
                    document.querySelector(".launcher-popup")
                        ?.contains(document.activeElement) === true
                );
            } finally {
                await page.keyboard.press("Escape");
                await popup.waitFor({ state: "detached" });
            }
        },
    );

    await t.step(
        "folder morph snapshots, reduced motion and unsupported fallback",
        async () => {
            type TransitionRecord = {
                before: string[];
                after: string[];
                animations: { pseudo: string; properties: string[] }[];
            };
            await page.evaluate(() => {
                const win = globalThis as unknown as {
                    folderTransitions: Array<{
                        before: string[];
                        after: string[] | null;
                        animations:
                            | Array<{
                                pseudo: string | null | undefined;
                                properties: string[];
                            }>
                            | null;
                    }>;
                };
                win.folderTransitions = [];
                const original = document.startViewTransition.bind(document);
                const named = () =>
                    [...document.querySelectorAll("*")]
                        .map((e) => (e as HTMLElement).style.viewTransitionName)
                        .filter((name) => name && name !== "none");
                document.startViewTransition = ((
                    callback: () => Promise<void> | void,
                ) => {
                    const record: (typeof win.folderTransitions)[number] = {
                        before: named(),
                        after: null,
                        animations: null,
                    };
                    win.folderTransitions.push(record);
                    const transition = original(async () => {
                        await callback();
                        record.after = named();
                    });
                    transition.ready.then(() => {
                        record.animations = document.documentElement
                            .getAnimations({ subtree: true })
                            .map((a) => ({
                                pseudo: (a.effect as KeyframeEffect | null)
                                    ?.pseudoElement,
                                properties: [
                                    ...new Set(
                                        (a.effect as KeyframeEffect)
                                            .getKeyframes()
                                            .flatMap((f) => Object.keys(f)),
                                    ),
                                ].filter((k) =>
                                    ![
                                        "offset",
                                        "easing",
                                        "composite",
                                        "computedOffset",
                                    ].includes(k)
                                ),
                            }))
                            .filter((a) =>
                                a.pseudo?.startsWith("::view-transition")
                            );
                    });
                    return transition;
                }) as typeof document.startViewTransition;
            });

            const waitTransition = (idx: number) =>
                page.waitForFunction((i) => {
                    const records = Reflect.get(
                        globalThis,
                        "folderTransitions",
                    );
                    return records[i]?.animations &&
                        !document.documentElement.classList.contains(
                            "shared-element-transition",
                        );
                }, idx);
            const waitFolderBgFocus = () =>
                page.waitForFunction(
                    (id) =>
                        document.querySelector(
                            `[data-folder-id="${id}"] .launcher-folder-background`,
                        ) === document.activeElement,
                    group1.id,
                );

            for (const reduced of [false, true]) {
                await page.emulateMedia({
                    reducedMotion: reduced ? "reduce" : "no-preference",
                });
                const index = reduced ? 2 : 0;
                await homeFolder("Dev Tools").locator(
                    ".launcher-folder-background",
                ).click();
                await waitTransition(index);
                await page.waitForFunction(() =>
                    document.activeElement?.getAttribute("aria-label") ===
                        "添加应用到 Dev Tools"
                );
                await page.keyboard.press("Escape");
                await waitTransition(index + 1);
                await waitFolderBgFocus();

                const records = await page.evaluate<TransitionRecord[]>(
                    "globalThis.folderTransitions",
                );
                for (const record of records.slice(index, index + 2)) {
                    assertEquals(record.before.length, 1);
                    assertEquals(record.after, record.before);
                    const animations = record.animations.filter((a) =>
                        a.pseudo.includes(record.before[0])
                    );
                    assert(animations.length > 0);
                    if (reduced) {
                        assert(
                            animations.every((a) =>
                                (a.pseudo.startsWith("::view-transition-old") ||
                                    a.pseudo.startsWith(
                                        "::view-transition-new",
                                    )) &&
                                a.properties.length === 1 &&
                                a.properties[0] === "opacity"
                            ),
                        );
                    } else {
                        assert(
                            animations.some((a) =>
                                a.properties.some((p) =>
                                    ["transform", "width", "height"].includes(p)
                                )
                            ),
                        );
                    }
                }
                assertEquals(
                    new Set(records.map((r) => r.before[0])).size,
                    records.length,
                );
            }

            await page.evaluate(() =>
                Object.defineProperty(document, "startViewTransition", {
                    value: undefined,
                    configurable: true,
                })
            );
            await homeFolder("Dev Tools").locator(".launcher-folder-background")
                .click();
            await popup.waitFor();
            await page.keyboard.press("Escape");
            await popup.waitFor({ state: "detached" });
            assertEquals(
                await page.evaluate<number>(
                    "globalThis.folderTransitions.length",
                ),
                4,
            );
            assertEquals(
                await page.evaluate(() =>
                    document.documentElement.classList.contains(
                        "shared-element-transition",
                    )
                ),
                false,
            );
            await waitFolderBgFocus();
            await page.evaluate(() =>
                Reflect.deleteProperty(document, "startViewTransition")
            );
            await page.emulateMedia({ reducedMotion: "no-preference" });
        },
    );

    await t.step(
        "3. Blank menu creates folders; 整理 mode disables 新建文件夹 and hides the add cell",
        async () => {
            for (const name of ["Social Media", "Productivity"]) {
                await blankMenuItem(page, "新建文件夹");
                const dialog = page.getByRole("dialog", {
                    name: "新建文件夹",
                    exact: true,
                });
                await dialog.waitFor();
                const input = dialog.locator("#folder-name-input");
                const submit = dialog.locator('button[type="submit"]');
                await input.fill("   ");
                assertEquals(await submit.isDisabled(), true);
                await input.fill(name);
                await submit.click();
                await dialog.waitFor({ state: "detached" });
                await homeFolder(name).waitFor();
            }

            await enterArranging();
            await page.locator(".home-managing-bar").waitFor();
            const arranging = await openBlankMenu(page);
            assertEquals(
                await arranging.getByRole("menuitem", {
                    name: "完成整理",
                    exact: true,
                }).count(),
                1,
            );
            assertEquals(
                await arranging.getByRole("menuitem", {
                    name: "新建文件夹",
                    exact: true,
                }).isDisabled(),
                true,
            );
            await page.keyboard.press("Escape");
            await arranging.waitFor({ state: "detached" });
            await exitArranging();
            await page.locator(".home-managing-bar").waitFor({
                state: "detached",
            });
        },
    );

    await t.step(
        "3b. with tiles on home the add cell is not rendered — 整理 included",
        async () => {
            assert((await homeTiles.count()) > 0, "home has tiles");
            assertEquals(
                await homeGrid.locator('[data-library-cell="add"]').count(),
                0,
            );
            await enterArranging();
            try {
                await page.locator(".home-managing-bar").waitFor();
                assertEquals(
                    await homeGrid.locator('[data-library-cell="add"]').count(),
                    0,
                );
            } finally {
                await exitArranging();
                await page.locator(".home-managing-bar").waitFor({
                    state: "detached",
                });
            }
            assertEquals(
                await homeGrid.locator('[data-library-cell="add"]').count(),
                0,
            );
        },
    );

    await t.step(
        "4. Folder context actions: resize, rename, delete with confirmation",
        async () => {
            const folder = homeFolder("Productivity");
            await folder.click({ button: "right" });
            await menu.waitFor();
            for (const name of ["整理布局", "完成整理", "新建文件夹"]) {
                assertEquals(
                    await menu.getByRole("menuitem", { name, exact: true })
                        .count(),
                    0,
                    name,
                );
            }
            await menu.getByRole("menuitem", {
                name: "切换为大文件夹",
                exact: true,
            }).click();
            await menu.waitFor({ state: "detached" });
            await page.locator(".launcher-folder-item--large").waitFor();
            await assertLargeFolderGeometry(
                homeGrid.locator(".launcher-tile", {
                    has: page.locator(".launcher-folder-item--large"),
                }),
                true,
            );

            await chooseContextMenu(page, folder, "重命名");
            const dialog = page.getByRole("dialog", {
                name: "重命名文件夹",
                exact: true,
            });
            await dialog.waitFor();
            const input = dialog.locator("#folder-name-input");
            assertEquals(await input.inputValue(), "Productivity");
            await input.fill("Office Suite");
            await dialog.locator('button[type="submit"]').click();
            await dialog.waitFor({ state: "detached" });
            await homeFolder("Office Suite").waitFor();

            await chooseContextMenu(
                page,
                homeFolder("Office Suite"),
                "删除文件夹",
            );
            const alert = page.locator('[data-slot="alert-dialog-content"]');
            await alert.waitFor();
            await alert.locator('button[data-slot="alert-dialog-action"]')
                .click();
            await alert.waitFor({ state: "detached" });
            await homeFolder("Office Suite").waitFor({ state: "detached" });
        },
    );

    await t.step(
        "5. Search suggestions list apps once and open a matching folder on home",
        async () => {
            const search = page.getByPlaceholder("搜索或输入网址");
            await search.fill("git");
            const items = page.locator(".suggestion-item .suggestion-text");
            await items.filter({ hasText: "GitLab" }).first().waitFor();
            const texts = await items.allTextContents();
            assertEquals(texts.filter((text) => text === "GitHub").length, 1);
            assertEquals(texts.filter((text) => text === "GitLab").length, 1);

            await search.fill("Dev To");
            await page.locator(".suggestion-item", { hasText: "文件夹" })
                .filter({ hasText: "Dev Tools" }).click();
            await popup.waitFor();
            assertEquals(
                await popup.locator(".launcher-popup-title").textContent(),
                "Dev Tools",
            );
            await page.keyboard.press("Escape");
            await popup.waitFor({ state: "detached" });
            await search.fill("");
            await page.getByRole("listbox", { name: "搜索建议" }).waitFor({
                state: "hidden",
            });
        },
    );

    await t.step(
        "6. App menu moves an app into a folder and back out",
        async () => {
            await homeApp("GitHub").locator(".launcher-app").click({
                button: "right",
            });
            await menu.waitFor();
            assertEquals(
                await menu.getByRole("menuitem", {
                    name: "新建文件夹",
                    exact: true,
                }).count(),
                0,
            );
            await menu.getByRole("menuitem", {
                name: "移至文件夹",
                exact: true,
            }).click();
            await page.getByRole("menu", { name: "移至文件夹" })
                .getByRole("menuitem", {
                    name: "Dev Tools",
                    exact: true,
                }).click();
            await homeApp("GitHub").waitFor({ state: "detached" });

            await homeFolder("Dev Tools").click();
            await popup.waitFor();
            assertEquals(
                (await popup.locator(".webapp-name").allTextContents())
                    .includes("GitHub"),
                true,
            );
            const popupGitHub = popup.locator(".launcher-app", {
                has: page.locator(".webapp-name", { hasText: "GitHub" }),
            });
            await chooseContextMenu(page, popupGitHub, "移出文件夹");
            await popupGitHub.waitFor({ state: "detached" });
            await page.keyboard.press("Escape");
            await popup.waitFor({ state: "detached" });
            await homeApp("GitHub").waitFor();
        },
    );

    await t.step(
        "7. App -> folder pointer drop: drop-target feedback and failure rollback",
        async () => {
            await enterArranging();
            await page.route("**/api/webapps/*", (route) => {
                if (route.request().method() === "PATCH") {
                    void route.fulfill({
                        status: 500,
                        contentType: "application/json",
                        body: JSON.stringify({
                            code: 500,
                            message: "Simulated DnD move network failure",
                        }),
                    });
                } else void route.continue();
            });
            await dragPointerTo(
                page,
                homeApp("Linear"),
                homeGrid.locator(`[data-folder-id="${group1.id}"]`).first(),
                async () => {
                    await homeGrid.locator(
                        ".launcher-tile.is-folder-drop-target",
                    ).waitFor();
                    await page.locator(".launcher-folder-drop-badge").first()
                        .waitFor();
                },
            );
            await page.mouse.up();

            const banner = page.getByRole("alert").filter({
                hasText: "布局保存失败",
            });
            await banner.waitFor();
            assertStringIncludes(
                await banner.textContent() ?? "",
                "Simulated DnD move network failure",
            );
            await homeApp("Linear").waitFor();
            await page.unroute("**/api/webapps/*");
            await banner.getByRole("button", { name: "关闭", exact: true })
                .click();
            await banner.waitFor({ state: "detached" });
            await exitArranging();

            await showHome();
            assertEquals(
                (await serverApps()).find((item) => item.id === appLinear.id)
                    ?.groupId,
                null,
            );
        },
    );

    await t.step(
        "8. App -> folder pointer drop: success persists across reload",
        async () => {
            await enterArranging();
            await dragPointerTo(
                page,
                homeApp("Linear"),
                homeGrid.locator(`[data-folder-id="${group1.id}"]`).first(),
                () =>
                    homeGrid.locator(".launcher-tile.is-folder-drop-target")
                        .waitFor(),
            );
            const saved = waitForApiResponse(
                page,
                "PATCH",
                `/api/webapps/${appLinear.id}`,
            );
            await page.mouse.up();
            assertEquals((await saved).status(), 200);
            await homeApp("Linear").waitFor({ state: "detached" });
            await exitArranging();

            await showHome();
            assertEquals(
                (await serverApps()).find((item) => item.id === appLinear.id)
                    ?.groupId,
                group1.id,
            );
        },
    );

    await t.step(
        "9. Folder popup reorder changes only member order",
        async () => {
            const before = await serverApps();
            await homeFolder("Dev Tools").click();
            await popup.waitFor();
            const members = popup.locator(".launcher-tile[data-tile-id]");
            assertEquals(await readTileIds(members), [
                appGitLab.id,
                appLinear.id,
            ]);
            await chooseContextMenu(
                page,
                popup.locator(".launcher-app", {
                    has: page.locator(".webapp-name", { hasText: "Linear" }),
                }),
                "整理布局",
            );
            await popup.locator(".launcher-tile.is-managing").first().waitFor();

            await dragPointerTo(
                page,
                members.nth(1),
                members.nth(0),
                () => members.nth(0).locator(".webapp-icon").waitFor(),
            );
            const saved = waitForApiResponse(
                page,
                "PUT",
                "/api/webapps/reorder",
            );
            await page.mouse.up();
            assertEquals((await saved).status(), 200);
            assertEquals(await readTileIds(members), [
                appLinear.id,
                appGitLab.id,
            ]);

            await chooseContextMenu(
                page,
                popup.locator(".launcher-app").first(),
                "完成整理",
            );
            await page.keyboard.press("Escape");
            await popup.waitFor({ state: "detached" });
            await page.locator(".home-managing-bar").waitFor({
                state: "detached",
            });

            await showHome();
            const after = await serverApps();
            assertEquals(
                after.filter((item) => item.groupId === group1.id)
                    .sort((a, b) => a.sortOrder - b.sortOrder)
                    .map((item) => item.id),
                [appLinear.id, appGitLab.id],
            );
            const rootRanks = (items: ServerApp[]) =>
                items.filter((item) => item.groupId !== group1.id)
                    .map((item) => ({ id: item.id, sortOrder: item.sortOrder }))
                    .sort((a, b) => a.id.localeCompare(b.id));
            assertEquals(rootRanks(after), rootRanks(before));
        },
    );

    await t.step(
        "10. 整理 mode arrow keys move a tile in visual order and persist atomically",
        async () => {
            await enterArranging();
            const before = await readTileIds(homeTiles);
            assertEquals(before.length >= 2, true);
            const expected = [before[1], before[0], ...before.slice(2)];
            await homeTiles.first().locator("button").first().focus();
            const persisted = waitForApiResponse(
                page,
                "PUT",
                "/api/webapps/reorder",
            );
            await page.keyboard.press("ArrowRight");
            assertEquals((await persisted).status(), 200);
            assertEquals(await readTileIds(homeTiles), expected);
            await exitArranging();

            await showHome();
            assertEquals(await readTileIds(homeTiles), expected);
            const root = await serverRoot();
            assertEquals(root.map((item) => item.id), expected);
            assertEquals(
                root.map((item) => item.rank),
                expected.map((_, index) => index),
            );
        },
    );

    await t.step(
        "11. Folder across app preserves mixed order on reload",
        async () => {
            await showHome();
            await enterArranging();
            const before = await readTileIds(homeTiles);
            const expected = [...before];
            const from = before.indexOf("folder:" + group1.id);
            const to = before.indexOf(appGitHub.id);
            assertEquals(from >= 0 && to >= 0, true);
            expected.splice(to, 0, ...expected.splice(from, 1));
            const target = homeGrid.locator(
                `.launcher-tile[data-tile-id="${appGitHub.id}"]`,
            );
            await dragPointerTo(
                page,
                homeGrid.locator(
                    `.launcher-tile[data-tile-id="folder:${group1.id}"]`,
                ),
                target,
                () =>
                    target.locator("xpath=self::*[contains(@class,'is-over')]")
                        .waitFor(),
            );
            const saved = waitForApiResponse(
                page,
                "PUT",
                "/api/webapps/reorder",
            );
            await page.mouse.up();
            assertEquals((await saved).status(), 200);
            assertEquals(await readTileIds(homeTiles), expected);
            await showHome();
            assertEquals(await readTileIds(homeTiles), expected);
            assertEquals(
                (await serverRoot()).map((item) => item.id),
                expected,
            );
        },
    );

    await t.step(
        "12. 更多（N） opens the library app view instead of a popup",
        async () => {
            for (let index = 1; index <= 8; index++) {
                const added = await apiJson(page, "/api/webapps", "POST", {
                    name: `Overflow ${index}`,
                    url: `https://example.org/overflow-${index}`,
                    sortOrder: 100 + index,
                    isHomeFixed: true,
                });
                assertEquals(added.status, 200);
            }
            await page.setViewportSize({ width: 1280, height: 440 });
            await showHome();
            const more = homeGrid.locator('[data-library-cell="more"]');
            await more.waitFor();
            const total = (await serverRoot()).length;
            const shown = await homeTiles.count();
            assertEquals(
                await more.getAttribute("aria-label"),
                `更多（${total - shown}）`,
            );
            assertEquals(
                await homeGrid.locator('[data-library-cell="add"]').count(),
                0,
            );
            const library = await openMoreApps(page, more);
            await library.getByText("全部应用", { exact: true }).waitFor();
            assertEquals(
                await library.locator(
                    "[data-library-apps-grid] > :is(.launcher-app, .launcher-folder-item)",
                ).count(),
                total,
            );
            assertEquals(
                await page.locator("[data-library]").getByRole("button", {
                    name: "添加应用",
                    exact: true,
                }).count(),
                1,
            );
            await closeLibrary(page);
            await page.setViewportSize({ width: 1280, height: 800 });
            await showHome();
        },
    );

    await t.step(
        "13. Real touch drag moves an app into a folder; long press and swipe on blank surface behave",
        async () => {
            const touchContext = await browser.newContext({
                viewport: { width: 390, height: 844 },
                hasTouch: true,
                isMobile: true,
                storageState: await context.storageState(),
            });
            await touchContext.route(
                "**/api/webapps/*/fetch-icon",
                (route) => route.abort(),
            );
            try {
                const touchPage = await touchContext.newPage();
                await showHome(touchPage);
                await settlePresentation(touchPage);
                const touchGrid = getHomeGrid(touchPage);
                const touchMenu = touchPage.locator(
                    '[data-slot="context-menu-content"]',
                );
                const cdp = await touchContext.newCDPSession(touchPage);
                const touch = (
                    type: "touchStart" | "touchMove" | "touchEnd",
                    point?: { x: number; y: number; id?: number },
                ) => cdp.send("Input.dispatchTouchEvent", {
                    type,
                    touchPoints: point
                        ? [{ x: point.x, y: point.y, id: point.id ?? 1 }]
                        : [],
                });

                // 13a. A touch that moves before the long-press delay scrolls and
                // must not open the menu. The 600ms wait is the long-press window.
                const blank = await blankPoint(touchPage);
                await touch("touchStart", blank);
                await touch("touchMove", { x: blank.x, y: blank.y - 30 });
                await touchPage.waitForTimeout(600);
                await touch("touchEnd");
                assertEquals(await touchMenu.count(), 0);

                // 13b. Long press on the blank surface opens the surface menu.
                const pressPoint = await blankPoint(touchPage);
                await touch("touchStart", { ...pressPoint, id: 2 });
                await touchMenu.waitFor();
                await touch("touchEnd");
                for (const name of ["新建文件夹", "整理布局"]) {
                    assertEquals(
                        await touchMenu.getByRole("menuitem", {
                            name,
                            exact: true,
                        }).count(),
                        1,
                        name,
                    );
                }
                await touchMenu.getByRole("menuitem", {
                    name: "整理布局",
                    exact: true,
                }).click();
                await touchMenu.waitFor({ state: "detached" });

                const folder = (await apiJson<{ id: string; name: string }[]>(
                    page,
                    "/api/webapp-groups",
                )).data.find((item) => item.name === "Empty Folder")!;
                const source = touchGrid.locator(
                    `.launcher-tile[data-tile-id="${appGitHub.id}"]`,
                );
                const target = touchGrid.locator(
                    `.launcher-tile[data-tile-id="folder:${folder.id}"]`,
                );
                await settlePresentation(touchPage);
                const a = (await source.boundingBox())!;
                const b = (await target.boundingBox())!;
                assertEquals([a.width, a.height], [68, 68]);
                assertEquals([b.width, b.height], [68, 68]);
                await touch("touchStart", {
                    x: a.x + a.width / 2,
                    y: a.y + a.height / 2,
                });
                await touch("touchMove", {
                    x: a.x + a.width / 2 + 12,
                    y: a.y + a.height / 2 + 12,
                });
                await touch("touchMove", {
                    x: b.x + b.width / 2,
                    y: b.y + b.height / 2,
                });
                await touchPage.locator(".launcher-folder-drop-badge").first()
                    .waitFor();
                const overlay = touchPage.locator(".launcher-overlay");
                await overlay.waitFor();
                const overlayBox = (await overlay.boundingBox())!;
                assertEquals([overlayBox.width, overlayBox.height], [68, 68]);
                assertEquals(
                    Math.abs(
                        overlayBox.x + overlayBox.width / 2 -
                            (b.x + b.width / 2),
                    ) < 1,
                    true,
                );
                assertEquals(
                    Math.abs(
                        overlayBox.y + overlayBox.height / 2 -
                            (b.y + b.height / 2),
                    ) < 1,
                    true,
                );
                const saved = waitForApiResponse(
                    touchPage,
                    "PATCH",
                    `/api/webapps/${appGitHub.id}`,
                );
                await touch("touchEnd");
                assertEquals((await saved).status(), 200);
                assertEquals(
                    (await serverApps()).find((item) =>
                        item.id === appGitHub.id
                    )?.groupId,
                    folder.id,
                );
                await touchPage.locator(".launcher-drag-overlay").waitFor({
                    state: "detached",
                });
                await touchPage.getByRole("button", {
                    name: "完成",
                    exact: true,
                }).click({ delay: 60 });
                await touchPage.locator(".home-managing-bar").waitFor({
                    state: "detached",
                });
                await settlePresentation(touchPage);

                // 13c. Long press on a tile opens that tile's own menu, never
                // the surface menu, and does not navigate or open the folder.
                for (
                    const [selector, item] of [
                        [".launcher-app", "编辑"],
                        [
                            ".launcher-folder-item--small, .launcher-folder-item--large",
                            "打开",
                        ],
                    ] as const
                ) {
                    const bounds = (await touchGrid.locator(selector).first()
                        .boundingBox())!;
                    await touch("touchStart", {
                        x: bounds.x + bounds.width / 2,
                        y: bounds.y + bounds.height / 2,
                        id: 4,
                    });
                    await touchMenu.waitFor();
                    await touch("touchEnd");
                    assertEquals(
                        await touchMenu.getByRole("menuitem", {
                            name: item,
                            exact: true,
                        }).count(),
                        1,
                        item,
                    );
                    assertEquals(
                        await touchMenu.getByRole("menuitem", {
                            name: "新建文件夹",
                            exact: true,
                        }).count(),
                        0,
                    );
                    assertEquals(touchPage.url(), `${origin}/`);
                    assertEquals(
                        await touchPage.locator(".launcher-popup").count(),
                        0,
                    );
                    await touchPage.keyboard.press("Escape");
                    await touchMenu.waitFor({ state: "detached" });
                }
            } finally {
                await touchContext.close();
            }
        },
    );
});
