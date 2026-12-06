import { assert, assertEquals } from "@std/assert";
import type { BrowserContext, Page } from "playwright";
import {
    blankMenuItem,
    chooseContextMenu,
    dragPointerTo,
    homeGrid,
    homeTile,
    waitForApiResponse,
} from "./helpers/app-library.ts";
import { closeLibrary, openApps } from "./helpers/library.ts";
import { loginAndVisit, openE2eHarness } from "./helpers/production-app.ts";

const libraryTile = (page: Page, id: string) =>
    page.locator(`[data-library-view="apps"] [data-app-id="${id}"]`);

async function saveApp(
    context: BrowserContext,
    origin: string,
    data: Record<string, unknown>,
): Promise<{ id: string }> {
    if (data.isHomeFixed) {
        await context.request.patch(`${origin}/api/preferences`, {
            headers: { Origin: origin },
            data: { showHomeApps: true },
        });
    }
    const response = await context.request.post(`${origin}/api/webapps`, {
        headers: { Origin: origin },
        data,
    });
    assert(response.ok(), await response.text());
    return (await response.json()).data;
}

async function reloadHome(page: Page) {
    await page.reload();
    await homeGrid(page).waitFor();
}

async function submitAppForm(page: Page, url: string, name: string) {
    const form = page.locator(".app-form-dialog");
    await form.waitFor();
    assertEquals(
        await form.getByRole("switch", { name: "固定到首页", exact: true })
            .getAttribute("aria-checked"),
        "true",
    );
    await form.locator("#app-url-input").fill(url);
    await form.locator("#app-name-input").fill(name);
    const created = waitForApiResponse(page, "POST", "/api/webapps");
    await form.locator(".app-dialog-footer button[type=submit]").click();
    const response = await created;
    assertEquals(response.status(), 200);
    assertEquals((await response.json()).data.isHomeFixed, true);
    await form.waitFor({ state: "detached" });
}

async function openSignedIn(username: string, password: string) {
    const harness = await openE2eHarness();
    const creds = await harness.app.seedAskFixtureUser({ username, password });
    const { context, page } = await harness.newPage({
        viewport: { width: 1440, height: 900 },
        reducedMotion: "reduce",
    });
    await loginAndVisit(page, harness.origin, "/", creds);
    return { harness, context, page };
}

Deno.test("Apps pin and unpin from home and the library #285 Y8", async (t) => {
    const { harness, context, page } = await openSignedIn(
        "apps_pinning",
        "Apps-pinning-password-285!",
    );
    await using _cleanup = harness;
    const { origin } = harness;

    const pinned = await saveApp(context, origin, {
        name: "固定在首页",
        url: "https://pinned-app.example.test/",
        openMode: "new_tab",
        sortOrder: 0,
        isHomeFixed: true,
    });
    const unpinned = await saveApp(context, origin, {
        name: "只在资料库",
        url: "https://library-only.example.test/",
        openMode: "new_tab",
        sortOrder: 1,
    });
    const folderRes = await context.request.post(
        `${origin}/api/webapp-groups`,
        {
            headers: { Origin: origin },
            data: { name: "库文件夹", sortOrder: 2 },
        },
    );
    assert(folderRes.ok(), await folderRes.text());
    const unpinnedFolder = (await folderRes.json()).data as {
        id: string;
        isHomeFixed: boolean;
    };
    assertEquals(unpinnedFolder.isHomeFixed, false);
    await reloadHome(page);

    await t.step("home shows only the pinned root app", async () => {
        await homeTile(page, pinned.id).waitFor();
        assertEquals(await homeTile(page, unpinned.id).count(), 0);
        assertEquals(
            await homeGrid(page).locator(
                `.launcher-folder-item[data-folder-id="${unpinnedFolder.id}"]`,
            ).count(),
            0,
        );
        assertEquals(
            await homeGrid(page).locator('[data-library-cell="add"]').count(),
            0,
        );
    });

    await t.step(
        "unpin updates home immediately and survives reload",
        async () => {
            const patched = waitForApiResponse(
                page,
                "PATCH",
                `/api/webapps/${pinned.id}`,
            );
            await chooseContextMenu(
                page,
                homeTile(page, pinned.id),
                "取消首页固定",
            );
            assertEquals((await patched).status(), 200);
            await homeTile(page, pinned.id).waitFor({ state: "detached" });
            await homeGrid(page).locator('[data-library-cell="add"]').waitFor();
            assertEquals(
                await homeGrid(page).locator('[data-library-cell="add"]')
                    .count(),
                1,
            );
            await reloadHome(page);
            assertEquals(await homeTile(page, pinned.id).count(), 0);
            assertEquals(
                await homeGrid(page).locator('[data-library-cell="add"]')
                    .count(),
                1,
            );
        },
    );

    await t.step("home add defaults to pinned", async () => {
        const add = homeGrid(page).locator('[data-library-cell="add"]');
        await add.waitFor();
        await add.click();
        await submitAppForm(
            page,
            "https://home-added.example.test/",
            "首页添加",
        );
        await homeGrid(page).getByRole("button", {
            name: "打开 首页添加",
            exact: true,
        }).waitFor();
    });

    await t.step(
        "the library pins a folder and an app back onto home",
        async () => {
            await openApps(page);
            const folderTile = page.locator(
                `[data-library-view="apps"] .launcher-folder-item[data-folder-id="${unpinnedFolder.id}"]`,
            );
            await folderTile.waitFor();
            const folderPatched = waitForApiResponse(
                page,
                "PATCH",
                `/api/webapp-groups/${unpinnedFolder.id}`,
            );
            await chooseContextMenu(page, folderTile, "固定到首页");
            assertEquals((await folderPatched).status(), 200);
            await closeLibrary(page);
            const homeFolderTile = homeGrid(page).locator(
                `.launcher-folder-item[data-folder-id="${unpinnedFolder.id}"]`,
            );
            await homeFolderTile.waitFor();

            await openApps(page);
            await chooseContextMenu(page, folderTile, "取消固定");
            await closeLibrary(page);
            await homeFolderTile.waitFor({ state: "detached" });

            await openApps(page);
            await libraryTile(page, unpinned.id).waitFor();
            const patched = waitForApiResponse(
                page,
                "PATCH",
                `/api/webapps/${unpinned.id}`,
            );
            await chooseContextMenu(
                page,
                libraryTile(page, unpinned.id),
                "固定到首页",
            );
            assertEquals((await patched).status(), 200);
            await closeLibrary(page);
            await homeTile(page, unpinned.id).waitFor();
            await reloadHome(page);
            await homeTile(page, unpinned.id).waitFor();
        },
    );

    await t.step("the library add form defaults to pinned", async () => {
        await openApps(page);
        await page.locator("[data-library]").getByRole("button", {
            name: "添加应用",
            exact: true,
        }).click();
        await submitAppForm(
            page,
            "https://library-added.example.test/",
            "资料库添加",
        );
        await page.locator('[data-library-view="apps"] .webapp-name', {
            hasText: "资料库添加",
        }).waitFor();
        await closeLibrary(page);
        await homeGrid(page).getByRole("button", {
            name: "打开 资料库添加",
            exact: true,
        }).waitFor();
    });

    await t.step(
        "an unpinned app still opens from the library and search",
        async () => {
            await reloadHome(page);
            await context.route(
                "https://pinned-app.example.test/**",
                (route) =>
                    route.fulfill({
                        contentType: "text/html",
                        body: "<title>Pinned app</title>",
                    }),
            );
            await openApps(page);
            const opened = context.waitForEvent("page");
            await libraryTile(page, pinned.id).click();
            const fromLibrary = await opened;
            await fromLibrary.waitForURL("https://pinned-app.example.test/");
            await fromLibrary.close();
            await closeLibrary(page);

            await page.locator("#search-query").fill("固定在首页");
            const suggestion = page.getByRole("option").filter({
                hasText: "pinned-app.example.test",
            }).first();
            await suggestion.waitFor();
            const fromSearch = context.waitForEvent("page");
            await suggestion.click();
            const openedFromSearch = await fromSearch;
            await openedFromSearch.waitForURL(
                "https://pinned-app.example.test/",
            );
            await openedFromSearch.close();
        },
    );
});

Deno.test("Dropping one app onto another creates a pinned folder #285 Y8", async () => {
    const { harness, context, page } = await openSignedIn(
        "apps_drop_folder",
        "Apps-drop-folder-password-285!",
    );
    await using _cleanup = harness;
    const { origin } = harness;

    const first = await saveApp(context, origin, {
        name: "拖入目标",
        url: "https://drop-target.example.test/",
        sortOrder: 0,
        isHomeFixed: true,
    });
    const second = await saveApp(context, origin, {
        name: "被拖入",
        url: "https://drop-source.example.test/",
        sortOrder: 1,
        isHomeFixed: true,
    });
    await reloadHome(page);
    await blankMenuItem(page, "整理布局", ".launcher-plate");
    await page.locator(".home-managing-bar").waitFor();

    const target = homeTile(page, first.id);
    await dragPointerTo(
        page,
        homeTile(page, second.id),
        target,
        () =>
            target.locator("xpath=self::*[contains(@class,'is-over')]")
                .waitFor(),
    );
    const created = waitForApiResponse(page, "POST", "/api/webapp-groups");
    await page.mouse.up();
    const response = await created;
    assertEquals(response.status(), 200);
    const folder = (await response.json()).data as {
        id: string;
        isHomeFixed: boolean;
    };
    assertEquals(folder.isHomeFixed, true);
    await homeTile(page, first.id).waitFor({ state: "detached" });
    await homeTile(page, second.id).waitFor({ state: "detached" });
    await blankMenuItem(page, "完成整理", ".launcher-plate");
    await page.locator(".home-managing-bar").waitFor({ state: "detached" });

    const folderTile = homeGrid(page).locator(
        `.launcher-folder-item[data-folder-id="${folder.id}"]`,
    );
    await folderTile.waitFor();
    await folderTile.click();
    const popup = page.locator(".launcher-popup");
    await popup.waitFor();
    assertEquals(
        await popup.locator(".webapp-name").allTextContents(),
        ["拖入目标", "被拖入"],
    );
    await page.keyboard.press("Escape");
    await popup.waitFor({ state: "detached" });

    await reloadHome(page);
    await folderTile.waitFor();
    const apps = await context.request.get(`${origin}/api/webapps`);
    const listed = (await apps.json()).data as Array<{
        id: string;
        groupId: string | null;
    }>;
    assertEquals(
        listed.filter((item) => item.groupId === folder.id).map((item) =>
            item.id
        ).sort(),
        [first.id, second.id].sort(),
    );
});

Deno.test("Keyboard and touch can pin and unpin #285 Y8", async () => {
    const { harness, context, page } = await openSignedIn(
        "apps_pin_input",
        "Apps-pin-input-password-285!",
    );
    await using _cleanup = harness;
    const { origin } = harness;

    const keyboardApp = await saveApp(context, origin, {
        name: "键盘固定",
        url: "https://keyboard-pin.example.test/",
        sortOrder: 0,
        isHomeFixed: true,
    });
    const touchApp = await saveApp(context, origin, {
        name: "触屏固定",
        url: "https://touch-pin.example.test/",
        sortOrder: 1,
    });
    await reloadHome(page);

    const keyPinToggle = async (
        target: ReturnType<Page["locator"]>,
        name: string,
    ) => {
        await target.focus();
        await target.press("Shift+F10");
        const item = page.getByRole("menuitem", { name, exact: true });
        await item.waitFor();
        const patched = waitForApiResponse(
            page,
            "PATCH",
            `/api/webapps/${keyboardApp.id}`,
        );
        await item.press("Enter");
        assertEquals((await patched).status(), 200);
    };

    await keyPinToggle(
        homeTile(page, keyboardApp.id).locator(".webapp-icon"),
        "取消首页固定",
    );
    await homeTile(page, keyboardApp.id).waitFor({ state: "detached" });

    await openApps(page);
    await keyPinToggle(libraryTile(page, keyboardApp.id), "固定到首页");
    await closeLibrary(page);
    await homeTile(page, keyboardApp.id).waitFor();

    const { context: touchContext, page: touchPage } = await harness.newPage({
        viewport: { width: 390, height: 844 },
        reducedMotion: "reduce",
        isMobile: true,
        hasTouch: true,
        storageState: await context.storageState(),
    });
    await touchPage.goto(`${origin}/`);
    await homeGrid(touchPage).waitFor();
    const touchView = await openApps(touchPage);
    const target = touchView.locator(`[data-app-id="${touchApp.id}"]`);
    await target.waitFor();
    const box = (await target.boundingBox())!;
    const cdp = await touchContext.newCDPSession(touchPage);
    await cdp.send("Input.dispatchTouchEvent", {
        type: "touchStart",
        touchPoints: [{
            x: box.x + box.width / 2,
            y: box.y + box.height / 2,
            id: 1,
        }],
    });
    const touchPin = touchPage.getByRole("menuitem", {
        name: "固定到首页",
        exact: true,
    });
    await touchPin.waitFor();
    await cdp.send("Input.dispatchTouchEvent", {
        type: "touchEnd",
        touchPoints: [],
    });
    await touchPin.tap();
    await closeLibrary(touchPage);
    await reloadHome(touchPage);
    await homeTile(touchPage, touchApp.id).waitFor();
});
