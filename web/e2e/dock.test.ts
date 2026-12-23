import { assert, assertEquals } from "@std/assert";
import { eq } from "drizzle-orm";
import type {
    BrowserContext,
    BrowserContextOptions,
    CDPSession,
    Locator,
    Page,
} from "playwright";
import { users } from "../../src/db/schema.ts";
import {
    closeDockSettings,
    collapseDockViaMenu,
    dockAppButton,
    dockItem,
    dockManagementModal,
    dockNav,
    dockOptionsMenu,
    dockSettingsSection,
    expandBall,
    openDockManagement,
    openDockOptions,
    setDockEdgeViaManagement,
    userMenuTrigger,
} from "./helpers/dock.ts";
import { closeLibrary, libraryWindow } from "./helpers/library.ts";
import {
    createWebApp,
    type E2eHarness,
    loginAndVisit,
    openE2eHarness,
    registerUser,
} from "./helpers/production-app.ts";

const DEFAULT_SYSTEM_ORDER = [
    "home",
    "apps",
    "notes",
    "ai",
    "settings",
    "trash",
] as const;

const DESKTOP_1280: BrowserContextOptions = {
    viewport: { width: 1280, height: 800 },
};

const MOBILE_TOUCH: BrowserContextOptions = {
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
};

function waitForDockEdge(page: Page, edge: string) {
    return page.locator(
        `.app-shell[data-dock-edge="${edge}"], .dock-container[data-edge="${edge}"]`,
    ).first().waitFor();
}

function waitForDockOrder(
    page: Page,
    attr: "data-dock-id" | "data-dock-app-id",
    expected: readonly string[],
) {
    return page.waitForFunction(
        ([selector, target, sliceLen]) =>
            Array.from(
                document.querySelectorAll<HTMLElement>(selector),
                (item) => item.getAttribute(selector.slice(1, -1)),
            ).slice(0, sliceLen ?? undefined).join(",") === target,
        [
            `[${attr}]`,
            expected.join(","),
            attr === "data-dock-app-id" ? expected.length : null,
        ] as const,
    );
}

function waitForAppUnpinned(page: Page, id: string) {
    return page.waitForFunction(async (appId) => {
        const res = await fetch("/api/preferences");
        return !(await res.json()).data.dock.appIds.includes(appId);
    }, id);
}

function waitForClientState(page: Page, needles: readonly string[]) {
    return page.waitForFunction(async (expected) => {
        const opened = Promise.withResolvers<IDBDatabase>();
        const openReq = indexedDB.open("searcher-client", 1);
        openReq.onsuccess = () => opened.resolve(openReq.result);
        openReq.onerror = () => opened.reject(openReq.error);
        const db = await opened.promise;
        const loaded = Promise.withResolvers<unknown[]>();
        const req = db.transaction("state").objectStore("state").getAll();
        req.onsuccess = () => loaded.resolve(req.result);
        req.onerror = () => loaded.reject(req.error);
        const values = await loaded.promise;
        db.close();
        return values.some((value) => {
            const json = JSON.stringify(value) ?? "";
            return expected.every((needle) => json.includes(needle));
        });
    }, [...needles]);
}

async function assertSystemVisible(page: Page, ids: readonly string[]) {
    for (const id of ids) {
        assertEquals(await dockItem(page, id).isVisible(), true);
    }
}

async function assertAvatarMenu(
    page: Page,
    expected: readonly string[],
    absent: readonly string[],
) {
    await userMenuTrigger(page).click();
    const menu = page.locator('[role="menu"]');
    await menu.waitFor({ state: "visible" });
    const cleaned = (await menu.getByRole("menuitem").allInnerTexts())
        .map((text) => text.trim().replace(/\s+/g, " "));
    for (const label of expected) {
        assertEquals(cleaned.includes(label), true, `${label} must be present`);
    }
    for (const label of absent) {
        assertEquals(cleaned.includes(label), false, `${label} must be absent`);
    }
    assertEquals(
        cleaned.length,
        expected.length,
        `expected ${expected.length} items, got: ${cleaned.join(", ")}`,
    );
    await page.keyboard.press("Escape");
    await menu.waitFor({ state: "hidden" });
}

function dispatchTouch(
    session: CDPSession,
    type: "touchStart" | "touchMove" | "touchEnd",
    point?: { x: number; y: number },
) {
    return session.send("Input.dispatchTouchEvent", {
        type,
        touchPoints: point ? [{ x: point.x, y: point.y, id: 1 }] : [],
    });
}

async function centerOf(locator: Locator) {
    const box = (await locator.boundingBox())!;
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

async function openDockUser(
    harness: E2eHarness,
    username: string,
    options: BrowserContextOptions = DESKTOP_1280,
    password = "Dock-password-2026!",
) {
    const context = await harness.browser.newContext(options);
    const page = await context.newPage();
    const creds = await registerUser(page, harness.origin, {
        username,
        password,
        displayName: "Dock Tester",
    });
    return {
        context,
        page,
        creds,
        [Symbol.asyncDispose]: () => context.close(),
    };
}

async function patchDockPrefs(
    context: BrowserContext,
    origin: string,
    dock: {
        systemOrder?: readonly string[];
        hiddenSystemIds?: readonly string[];
        appIds?: readonly string[];
    },
) {
    const res = await context.request.patch(`${origin}/api/preferences`, {
        headers: { Origin: origin },
        data: { dock },
    });
    assert(res.ok(), await res.text());
}

async function pinFromAppsLibrary(page: Page, appId: string) {
    await dockItem(page, "apps").click();
    const appsView = page.locator("[data-library-apps]");
    await appsView.waitFor({ state: "visible" });
    const tile = appsView.locator(`[data-app-id="${appId}"]`);
    await tile.waitFor({ state: "visible" });
    await tile.click({ button: "right" });
    const pinItem = page.locator('[data-apps-action="pin-dock"]');
    await pinItem.waitFor({ state: "visible" });
    await pinItem.click();
    return appsView;
}

Deno.test("workspace dock contracts", async (t) => {
    await using harness = await openE2eHarness();
    const { app, origin } = harness;
    const isHomeUrl = (url: URL) =>
        url.pathname === "/" && !url.searchParams.has("view");
    const isViewUrl = (view: string) => (url: URL) =>
        url.searchParams.get("view") === view;

    await t.step(
        "workspace dock: guest has no dock, first login has six system items and no copied home apps",
        async (t) => {
            await t.step(
                "guest visiting home has no workspace dock",
                async () => {
                    await harness.withPage(DESKTOP_1280, async (guestPage) => {
                        await guestPage.goto(`${origin}/`);
                        await guestPage.locator("main.home").waitFor({
                            state: "visible",
                        });
                        await guestPage.locator("#search-query").waitFor({
                            state: "visible",
                        });
                        assertEquals(
                            await dockNav(guestPage).count(),
                            0,
                            "guest session must not display workspace dock",
                        );
                    });
                },
            );

            await t.step(
                "first login displays six system items, no pinned apps and independent from home apps",
                async () => {
                    await using s = await openDockUser(
                        harness,
                        "dock_fresh_user_1",
                    );
                    const { page, context } = s;
                    const libraryOnly = await createWebApp(context, origin, {
                        name: "应用库存在但不自动复制到任务栏",
                        url: "https://home-only.example.test/",
                    });
                    await page.reload();
                    assert(libraryOnly.id);

                    const dock = dockNav(page);
                    await dock.waitFor({ state: "visible" });
                    await assertSystemVisible(page, [
                        "home",
                        "apps",
                        "notes",
                        "ai",
                        "settings",
                        "trash",
                    ]);
                    assertEquals(
                        await dock.locator("button[data-dock-id]").count(),
                        6,
                    );
                    assertEquals(
                        await dock.locator("button[data-dock-app-id]").count(),
                        0,
                        "initial dock has no pinned apps",
                    );

                    const prefRes = await context.request.get(
                        `${origin}/api/preferences`,
                    );
                    assert(prefRes.ok());
                    assertEquals((await prefRes.json()).data.dock, {
                        systemOrder: [...DEFAULT_SYSTEM_ORDER],
                        hiddenSystemIds: [],
                        appIds: [],
                    });
                },
            );
        },
    );

    await t.step(
        "workspace dock: system navigation, nonmodal panels, and browser back/close behavior",
        async (t) => {
            await using s = await openDockUser(harness, "dock_nav_user");
            const { page } = s;
            await dockNav(page).waitFor({ state: "visible" });

            await t.step(
                "clicking 笔记 opens nonmodal notes panel while home remains interactive",
                async () => {
                    await dockItem(page, "notes").click();
                    await page.waitForURL(isViewUrl("notes"));
                    await page.locator('[data-library="notes"]').waitFor({
                        state: "visible",
                    });
                    const search = page.locator("#search-query");
                    await search.waitFor({ state: "visible" });
                    assertEquals(await search.getAttribute("inert"), null);
                    await search.fill("非模态主页验证");
                    assertEquals(await search.inputValue(), "非模态主页验证");
                    await search.fill("");
                },
            );

            await t.step(
                "switching to 应用 swaps to apps panel without full reload",
                async () => {
                    await dockItem(page, "apps").click();
                    await page.waitForURL(isViewUrl("apps"));
                    await page.locator('[data-library="apps"]').waitFor({
                        state: "visible",
                    });
                },
            );

            await t.step(
                "browser back restores notes window, then back to home minimizes windows",
                async () => {
                    await page.goBack();
                    await page.waitForURL(isViewUrl("notes"));
                    await libraryWindow(page, "notes").waitFor({
                        state: "visible",
                    });
                    await page.locator('[data-library="notes"]').waitFor({
                        state: "visible",
                    });

                    await page.goBack();
                    await page.waitForURL(isHomeUrl);
                    for (const view of ["notes", "apps"] as const) {
                        await libraryWindow(page, view).waitFor({
                            state: "hidden",
                        });
                        assertEquals(
                            await dockNav(page).locator(
                                `[data-dock-id="${view}"]`,
                            )
                                .getAttribute("data-window-status"),
                            "minimized",
                        );
                    }
                },
            );

            await t.step(
                "window close button closes the apps window, destroys its content and updates URL",
                async () => {
                    await dockItem(page, "apps").click();
                    await page.waitForURL(isViewUrl("apps"));
                    await page.locator('[data-library="apps"]').waitFor({
                        state: "visible",
                    });
                    const closeBtn = libraryWindow(page, "apps").locator(
                        '[data-window-action="close"]',
                    );
                    await closeBtn.waitFor({ state: "visible" });
                    await closeBtn.click();
                    await page.locator('[data-library="apps"]').waitFor({
                        state: "detached",
                    });
                    await page.waitForURL(isHomeUrl);
                    assertEquals(
                        await dockNav(page).locator('[data-dock-id="apps"]')
                            .getAttribute("data-window-status"),
                        null,
                    );
                },
            );

            await t.step(
                "clicking dock '首页' button when a window is open minimizes it",
                async () => {
                    await dockItem(page, "notes").click();
                    await page.waitForURL(isViewUrl("notes"));
                    await libraryWindow(page, "notes").waitFor({
                        state: "visible",
                    });
                    await dockItem(page, "home").click();
                    await page.waitForURL(isHomeUrl);
                    await libraryWindow(page, "notes").waitFor({
                        state: "hidden",
                    });
                    assertEquals(
                        await dockNav(page).locator('[data-dock-id="notes"]')
                            .getAttribute("data-window-status"),
                        "minimized",
                    );
                },
            );

            await t.step(
                "settings and trash keep the dock and desktop while opening windows",
                async () => {
                    for (
                        const [path, id] of [
                            ["/settings", "settings"],
                            ["/trash", "trash"],
                        ] as const
                    ) {
                        await dockItem(page, id).click();
                        await page.waitForURL(origin + path);
                        const frame = page.locator(`[data-window-id="${id}"]`);
                        await frame.waitFor({ state: "visible" });
                        await dockNav(page).waitFor({ state: "visible" });
                        assertEquals(
                            await page.locator("main.home").count(),
                            1,
                        );
                        await page.goBack();
                        await page.waitForURL(`${origin}/`);
                        await frame.waitFor({ state: "hidden" });
                    }
                },
            );

            await t.step(
                "mobile viewport: notes window does not obscure dock geometrically and dock switches to apps",
                async () => {
                    await page.setViewportSize({ width: 390, height: 844 });
                    await dockItem(page, "notes").click();
                    await page.waitForURL(isViewUrl("notes"));
                    const notesWindow = libraryWindow(page, "notes");
                    await notesWindow.waitFor({ state: "visible" });
                    const dock = dockNav(page);
                    await dock.waitFor({ state: "visible" });
                    await page.waitForFunction(
                        () => {
                            const frame = document.querySelector(
                                '[data-window-id="notes"]',
                            );
                            const bar = document.querySelector("nav.dock-bar");
                            if (!frame || !bar) return false;
                            const fr = frame.getBoundingClientRect();
                            const dr = bar.getBoundingClientRect();
                            return fr.height > 0 &&
                                !frame.hasAttribute("data-origin-motion") &&
                                fr.left >= 0 && fr.right <= 390 &&
                                fr.top >= 0 && fr.bottom <= dr.top + 1;
                        },
                        undefined,
                        { timeout: 5000 },
                    );
                    const windowBox = (await notesWindow.boundingBox())!;
                    const dockBox = (await dock.boundingBox())!;
                    assert(
                        windowBox.y + windowBox.height <= dockBox.y + 1,
                        `mobile window bottom (${
                            windowBox.y + windowBox.height
                        }) must be <= dock top (${dockBox.y})`,
                    );
                    assert(
                        windowBox.x >= 0 &&
                            windowBox.x + windowBox.width <= 390,
                        `mobile window horizontal bounds (${JSON.stringify(windowBox)}) must fit in 390px viewport`,
                    );
                    assert(windowBox.y >= 0);

                    await dockItem(page, "apps").click();
                    await page.waitForURL(isViewUrl("apps"));
                    await libraryWindow(page, "apps").waitFor({
                        state: "visible",
                    });
                    await page.locator('[data-library="apps"]').waitFor({
                        state: "visible",
                    });
                    await notesWindow.waitFor({ state: "hidden" });

                    await page.setViewportSize({ width: 1280, height: 800 });
                    await libraryWindow(page, "apps").locator(
                        '[data-window-action="close"]',
                    ).click();
                    await page.locator('[data-library="apps"]').waitFor({
                        state: "detached",
                    });
                    await dockItem(page, "home").click();
                    await page.waitForURL(isHomeUrl);
                },
            );
        },
    );

    await t.step(
        "workspace dock: user avatar menu contains strictly 5 permission-controlled items",
        async (t) => {
            await using s = await openDockUser(harness, "normal_dock_user");
            const { page, creds } = s;
            const legacyRemoved = ["资料库", "文档", "笔记", "AI"];

            await t.step(
                "normal user avatar menu has strictly 4 items (no admin, no library/notes/ai)",
                () =>
                    assertAvatarMenu(
                        page,
                        ["设置", "账户", "回收站", "退出"],
                        ["管理后台", ...legacyRemoved],
                    ),
            );
            await t.step(
                "admin user avatar menu has strictly 5 items (including 管理后台)",
                async () => {
                    const [updated] = await app.store.run((db) =>
                        db.update(users).set({ role: "admin" }).where(
                            eq(users.username, creds.username),
                        ).returning({ id: users.id }).all()
                    );
                    if (updated) {
                        app.auth.invalidateUserSessionsCache(updated.id);
                    }
                    await page.reload();
                    await page.locator("main.home").waitFor({
                        state: "visible",
                    });
                    await assertAvatarMenu(
                        page,
                        [
                            "设置",
                            "账户",
                            "回收站",
                            "管理后台",
                            "退出",
                        ],
                        legacyRemoved,
                    );
                },
            );
        },
    );

    await t.step(
        "workspace dock: app menu pinning, independence from home, and management modal / options menu",
        async (t) => {
            await using s = await openDockUser(harness, "dock_pinning_user");
            const { page, context } = s;
            const appA = await createWebApp(context, origin, {
                name: "Dock App Alpha",
                url: "https://alpha.dock.test/",
            });
            const appB = await createWebApp(context, origin, {
                name: "Dock App Beta",
                url: "https://beta.dock.test/",
            });
            await page.reload();
            await dockNav(page).waitFor({ state: "visible" });

            await t.step(
                "pinning app to dock from app library context menu adds to dock",
                async () => {
                    await pinFromAppsLibrary(page, appA.id);
                    await dockAppButton(page, "Dock App Alpha").waitFor({
                        state: "visible",
                    });
                    await closeLibrary(page);
                    await page.locator("main.home").waitFor({
                        state: "visible",
                    });
                },
            );

            await t.step(
                "pinning second app to dock displays both apps",
                async () => {
                    await pinFromAppsLibrary(page, appB.id);
                    await dockAppButton(page, "Dock App Beta").waitFor({
                        state: "visible",
                    });
                    for (const name of ["Dock App Alpha", "Dock App Beta"]) {
                        assertEquals(
                            await dockAppButton(page, name).isVisible(),
                            true,
                        );
                    }
                    await closeLibrary(page);
                },
            );

            await t.step(
                "interactive divider and item context menu open options without extra buttons, and 管理 opens inline Settings",
                async () => {
                    const nav = dockNav(page);
                    const divider = dockOptionsMenu(page);
                    assertEquals(
                        await page.locator(".dock-satellite").count(),
                        0,
                        "desktop dock must not render any detached satellite button",
                    );
                    assertEquals(
                        await nav.locator(".dock-divider").count(),
                        1,
                        "only the system/apps divider should render (no trailing more-button divider)",
                    );
                    assertEquals(
                        await divider.count(),
                        1,
                        "system/apps divider acts as desktop taskbar options trigger",
                    );

                    // Left-clicking the interactive divider opens dock options directly
                    await divider.click();
                    await page.locator(".dock-options-menu").waitFor({
                        state: "visible",
                    });
                    await page.keyboard.press("Escape");
                    await page.locator(".dock-options-menu").waitFor({
                        state: "hidden",
                    });

                    // Right-clicking the divider also opens dock options directly
                    await divider.click({ button: "right" });
                    await page.locator(".dock-options-menu").waitFor({
                        state: "visible",
                    });
                    await page.keyboard.press("Escape");
                    await page.locator(".dock-options-menu").waitFor({
                        state: "hidden",
                    });

                    await openDockOptions(page);
                    assertEquals(
                        await page.locator("[data-dock-overflow-app]").count(),
                        0,
                        "non-overflowing dock does not list apps in the options menu",
                    );
                    await page.locator('[data-dock-action="manage"]')
                        .click();
                    const section = dockSettingsSection(page);
                    await section.waitFor({ state: "visible" });
                    await section.locator("[data-dock-system-toggle]").first()
                        .waitFor({ state: "visible" });
                    assertEquals(
                        await dockManagementModal(page).count(),
                        0,
                        "management modal dialog must no longer exist",
                    );
                    assertEquals(
                        await page.locator(".dock-container").getAttribute(
                            "data-modal-active",
                        ),
                        null,
                        "inline settings window must not dim the live dock",
                    );
                    assertEquals(
                        await section.locator("[data-dock-system-toggle]")
                            .count(),
                        6,
                    );
                    assertEquals(
                        await section.locator("[data-dock-auto-hide-toggle]")
                            .count(),
                        1,
                    );
                    assertEquals(
                        // e2e-copy-ok: explicit a11y/label contract assertion
                        await section.getByRole("radiogroup", {
                            name: "任务栏位置",
                        }).count(),
                        1,
                    );
                    assertEquals(
                        // e2e-copy-ok: explicit a11y/label contract assertion
                        await section.getByRole("radiogroup", {
                            name: "任务栏展示模式",
                        }).count(),
                        0,
                    );
                    assertEquals(
                        // e2e-copy-ok: explicit a11y/label contract assertion
                        await section.getByRole("heading", {
                            name: /^固定应用/,
                        })
                            .count(),
                        0,
                    );
                    for (const id of ["ai", "settings", "trash"]) {
                        await section.locator(
                            `[data-dock-system-toggle="${id}"]`,
                        ).click();
                    }
                    await closeDockSettings(page);
                    for (const id of ["settings", "trash"]) {
                        assertEquals(
                            await dockNav(page).locator(
                                `[data-dock-id="${id}"]`,
                            ).count(),
                            0,
                        );
                    }
                    const restoreSection = await openDockManagement(page);
                    for (const id of ["settings", "trash"]) {
                        await restoreSection.locator(
                            `[data-dock-system-toggle="${id}"]`,
                        ).click();
                    }
                    await closeDockSettings(page);
                    assertEquals(
                        await dockNav(page).locator('[data-dock-id="ai"]')
                            .count(),
                        0,
                    );
                    await assertSystemVisible(page, ["home", "apps", "notes"]);
                },
            );

            await t.step(
                "taskbar context menu reorders and unpins without deleting the application or home pin",
                async () => {
                    await dockAppButton(page, appA.name).click({
                        button: "right",
                    });
                    assertEquals(
                        await page.locator('[data-dock-action="open-options"]')
                            .count(),
                        1,
                        "item context menu exposes unified options entry at bottom",
                    );
                    await page.locator('[data-dock-action="move-next"]')
                        .click();
                    await waitForDockOrder(page, "data-dock-app-id", [
                        appB.id,
                        appA.id,
                    ]);

                    await dockAppButton(page, appB.name).click({
                        button: "right",
                    });
                    await page.locator('[data-dock-action="unpin"]')
                        .click();
                    await dockAppButton(page, appB.name).waitFor({
                        state: "detached",
                    });
                    await waitForAppUnpinned(page, appB.id);

                    const appsRes = await context.request.get(
                        `${origin}/api/webapps`,
                    );
                    assert(appsRes.ok());
                    const appList = (await appsRes.json()).data as Array<
                        { id: string }
                    >;
                    assertEquals(
                        Boolean(appList.find((item) => item.id === appB.id)),
                        true,
                    );

                    const appsView = await pinFromAppsLibrary(page, appB.id);
                    await dockAppButton(page, appB.name).waitFor({
                        state: "visible",
                    });
                    await closeLibrary(page);
                    await appsView.waitFor({ state: "detached" });
                },
            );

            await t.step(
                "keyboard opens the taskbar item menu, sorts, and restores focus",
                async () => {
                    const notes = dockItem(page, "notes");
                    await notes.focus();
                    await page.keyboard.press("Shift+F10");
                    const menu = page.locator("[data-dock-item-menu]");
                    await menu.waitFor();
                    await menu.locator('[data-dock-action="move-prev"]')
                        .focus();
                    await page.keyboard.press("Enter");
                    await waitForDockOrder(page, "data-dock-id", [
                        "home",
                        "notes",
                        "apps",
                        "settings",
                        "trash",
                    ]);
                    assertEquals(new URL(page.url()).search, "");
                    const waitNotesFocus = () =>
                        page.waitForFunction(() =>
                            document.activeElement?.getAttribute(
                                "data-dock-id",
                            ) === "notes"
                        );
                    await waitNotesFocus();
                    await page.keyboard.press("Shift+F10");
                    await menu.waitFor();
                    await page.keyboard.press("Escape");
                    await menu.waitFor({ state: "hidden" });
                    await waitNotesFocus();
                },
            );

            await t.step("new system entries can be reordered", async () => {
                await dockItem(page, "trash").click({
                    button: "right",
                });
                await page.locator('[data-dock-action="move-prev"]').click();
                await waitForDockOrder(page, "data-dock-id", [
                    "home",
                    "notes",
                    "apps",
                    "trash",
                    "settings",
                ]);
            });

            await t.step(
                "settings general hosts canonical taskbar controls while appearance does not duplicate them",
                async () => {
                    await page.goto(`${origin}/settings/appearance`);
                    await page.locator('[data-nav="settings"]').waitFor({
                        state: "visible",
                    });
                    assertEquals(
                        // e2e-copy-ok: legacy UI control pending dedicated hook
                        await page.getByRole("heading", {
                            name: "任务栏",
                            exact: true,
                        }).count(),
                        0,
                    );

                    await page.goto(`${origin}/settings/general`);
                    const section = dockSettingsSection(page);
                    await section.waitFor({ state: "visible" });
                    assertEquals(
                        await section.locator("[data-dock-system-toggle]")
                            .count(),
                        0,
                        "system entries disclosure starts collapsed on direct general visit",
                    );
                    await section.getByTestId("dock-system-entries-toggle")
                        .click();
                    assertEquals(
                        await section.locator("[data-dock-system-toggle]")
                            .count(),
                        6,
                    );

                    await page.goto(`${origin}/`);
                    await dockNav(page).waitFor({ state: "visible" });
                    const managed = await openDockManagement(page);
                    for (const label of ["文档", "AI"]) {
                        // e2e-copy-ok: explicit a11y/label contract assertion
                        await managed.getByRole("switch", {
                            name: `显示 ${label}`,
                        }).click();
                    }
                    await closeDockSettings(page);
                    assertEquals(
                        await dockNav(page).locator('[data-dock-id="notes"]')
                            .count(),
                        0,
                    );
                    assertEquals(
                        await dockItem(page, "ai").isVisible(),
                        true,
                    );
                },
            );
        },
    );

    await t.step(
        "workspace dock: desktop four edges, collapsible floating ball with refresh recovery, and mobile bottom isolation",
        async (t) => {
            await using s = await openDockUser(harness, "dock_layout_user");
            const { page } = s;

            await t.step("desktop four edges placement switching", async () => {
                for (
                    const edge of [
                        "top",
                        "left",
                        "right",
                        "bottom",
                    ] as const
                ) {
                    await setDockEdgeViaManagement(page, edge);
                    await waitForDockEdge(page, edge);
                }
            });

            await t.step(
                "floating ball persists across page reload",
                async () => {
                    await collapseDockViaMenu(page);
                    const ball = expandBall(page);
                    await ball.waitFor({ state: "visible" });
                    assertEquals(
                        await dockNav(page).count(),
                        0,
                        "dock nav unmounted or hidden while collapsed",
                    );
                    const ballStyles = await page.evaluate(() => {
                        const root = document.documentElement;
                        const prevGlass = root.dataset.glass;
                        root.dataset.glass = "clear";
                        const cs = getComputedStyle(
                            document.querySelector<HTMLElement>(".dock-ball")!,
                        );
                        const out = {
                            bgImage: cs.backgroundImage,
                            backdropFilter: cs.backdropFilter,
                            borderRadius: cs.borderRadius,
                        };
                        if (prevGlass === undefined) delete root.dataset.glass;
                        else root.dataset.glass = prevGlass;
                        return out;
                    });
                    assert(
                        ballStyles.bgImage.includes("linear-gradient"),
                        `floating ball must include --material-regular-sheen gradient, got: ${ballStyles.bgImage}`,
                    );
                    assert(
                        ballStyles.backdropFilter.includes("blur(8px)") &&
                            ballStyles.backdropFilter.includes(
                                "saturate(1.75)",
                            ),
                        `floating ball in clear tier must keep Material regular filter, got: ${ballStyles.backdropFilter}`,
                    );
                    assertEquals(ballStyles.borderRadius, "999px");

                    const waitBottomInset = (positive: boolean) =>
                        page.waitForFunction((wantPositive) => {
                            const inset = Number.parseFloat(
                                getComputedStyle(document.documentElement)
                                    .getPropertyValue("--dock-inset-bottom"),
                            );
                            return wantPositive ? inset > 0 : inset === 0;
                        }, positive);
                    await waitBottomInset(false);

                    await page.reload();
                    await ball.waitFor({ state: "visible" });
                    assertEquals(
                        await dockNav(page).count(),
                        0,
                        "dock stays collapsed after reload",
                    );

                    await ball.click();
                    await dockNav(page).waitFor({ state: "visible" });
                    await waitBottomInset(true);
                    assertEquals(
                        await dockItem(page, "home").isVisible(),
                        true,
                    );

                    for (const key of ["Enter", " "] as const) {
                        await collapseDockViaMenu(page);
                        await ball.waitFor({ state: "visible" });
                        await ball.focus();
                        await page.keyboard.press(key);
                        await dockNav(page).waitFor({ state: "visible" });
                        await ball.waitFor({ state: "detached" });
                    }
                },
            );

            await t.step(
                "mobile viewport locks dock to bottom without overwriting desktop layout",
                async () => {
                    await setDockEdgeViaManagement(page, "left");
                    await waitForDockEdge(page, "left");
                    await page.setViewportSize({ width: 390, height: 844 });
                    await waitForDockEdge(page, "bottom");
                    await page.setViewportSize({ width: 1280, height: 800 });
                    await waitForDockEdge(page, "left");
                },
            );
        },
    );

    await t.step(
        "workspace dock: four saved edges survive the 767/768 boundary with reachable overflow and matching insets",
        async () => {
            await using s = await openDockUser(harness, "dock_boundary_user", {
                viewport: { width: 1440, height: 900 },
                reducedMotion: "reduce",
            });
            const { page, context } = s;
            const appIds: string[] = [];
            for (let i = 1; i <= 16; i++) {
                const pinned = await createWebApp(context, origin, {
                    name: `Boundary App ${i}`,
                    url: `https://boundary-${i}.example.test/`,
                });
                appIds.push(pinned.id);
            }
            await patchDockPrefs(context, origin, {
                systemOrder: [
                    "notes",
                    "home",
                    "apps",
                    "ai",
                    "settings",
                    "trash",
                ],
                hiddenSystemIds: ["ai"],
                appIds,
            });
            await page.reload();
            await dockNav(page).waitFor({ state: "visible" });

            for (
                const savedEdge of [
                    "top",
                    "bottom",
                    "left",
                    "right",
                ] as const
            ) {
                await page.setViewportSize({ width: 1440, height: 900 });
                await setDockEdgeViaManagement(page, savedEdge);

                for (const width of [1440, 767, 768, 1440]) {
                    await page.setViewportSize({ width, height: 900 });
                    if (width === 767) await page.reload();
                    const edge = width < 768 ? "bottom" : savedEdge;
                    await page.waitForFunction((expectedEdge) => {
                        const dock = document.querySelector<HTMLElement>(
                            ".dock-container",
                        );
                        const shell = document.querySelector<HTMLElement>(
                            ".app-shell",
                        );
                        if (
                            !dock || dock.dataset.edge !== expectedEdge ||
                            shell?.dataset.dockEdge !== expectedEdge
                        ) return false;
                        const r = dock.getBoundingClientRect();
                        const expectedInset = {
                            top: r.bottom,
                            right: innerWidth - r.left,
                            bottom: innerHeight - r.top,
                            left: r.right,
                        }[expectedEdge];
                        const actualInset = Number.parseFloat(
                            getComputedStyle(document.documentElement)
                                .getPropertyValue(
                                    `--dock-inset-${expectedEdge}`,
                                ),
                        );
                        return Math.abs(actualInset - expectedInset) < 1;
                    }, edge);

                    const geometry = await page.evaluate(() => {
                        const dock = document.querySelector<HTMLElement>(
                            ".dock-container",
                        )!;
                        const r = dock.getBoundingClientRect();
                        const root = getComputedStyle(document.documentElement);
                        return {
                            gaps: {
                                top: r.top,
                                right: innerWidth - r.right,
                                bottom: innerHeight - r.bottom,
                                left: r.left,
                            },
                            insets: Object.fromEntries(
                                ["top", "right", "bottom", "left"].map((e) => [
                                    e,
                                    Number.parseFloat(
                                        root.getPropertyValue(
                                            `--dock-inset-${e}`,
                                        ),
                                    ),
                                ]),
                            ),
                            systemIds: Array.from(
                                dock.querySelectorAll<HTMLElement>(
                                    "[data-dock-id]",
                                ),
                                (item) => item.dataset.dockId,
                            ),
                        };
                    });
                    assert(
                        geometry.gaps[edge] >= 0 && geometry.gaps[edge] <= 16,
                        `${width}px ${edge} dock must remain against its edge`,
                    );
                    for (
                        const other of [
                            "top",
                            "right",
                            "bottom",
                            "left",
                        ] as const
                    ) {
                        if (other !== edge) {
                            assertEquals(geometry.insets[other], 0);
                        }
                    }
                    assertEquals(geometry.systemIds, [
                        "notes",
                        "home",
                        "apps",
                        "settings",
                        "trash",
                    ]);

                    const apps = dockNav(page).locator(".dock-group--apps");
                    const vertical = edge === "left" || edge === "right";
                    const overflow = await apps.evaluate((group) => ({
                        width: group.scrollWidth - group.clientWidth,
                        height: group.scrollHeight - group.clientHeight,
                    }));
                    assert(
                        (vertical ? overflow.height : overflow.width) > 0,
                        `${width}px ${edge} pinned apps must overflow on the dock axis`,
                    );
                    await apps.evaluate((group) => {
                        group.scrollLeft = group.scrollWidth;
                        group.scrollTop = group.scrollHeight;
                    });
                    await page.waitForFunction(() => {
                        const group = document.querySelector(
                            ".dock-group--apps",
                        );
                        return group?.hasAttribute("data-overflow-start") &&
                            !group.hasAttribute("data-overflow-end");
                    });
                    const groupBox = (await apps.boundingBox())!;
                    const lastBox =
                        (await apps.locator("[data-dock-app-id]").last()
                            .boundingBox())!;
                    assert(
                        vertical
                            ? lastBox.y + lastBox.height <=
                                groupBox.y + groupBox.height + 1
                            : lastBox.x + lastBox.width <=
                                groupBox.x + groupBox.width + 1,
                        `${width}px ${edge} last pinned app must be reachable`,
                    );
                }
            }
        },
    );

    await t.step(
        "workspace dock: multi-context cloud sync and independent device layout",
        async (t) => {
            await using a = await openDockUser(
                harness,
                "dock_multicontext_user",
                DESKTOP_1280,
                "Password-multicontext-1!",
            );
            const cloudApp = await createWebApp(a.context, origin, {
                name: "Cloud Synced App",
                url: "https://synced.dock.test/",
            });
            await setDockEdgeViaManagement(a.page, "right");
            await waitForDockEdge(a.page, "right");
            await patchDockPrefs(a.context, origin, {
                systemOrder: DEFAULT_SYSTEM_ORDER,
                appIds: [cloudApp.id],
            });

            await harness.withPage(DESKTOP_1280, async (pageB) => {
                await loginAndVisit(pageB, origin, "/", a.creds);
                await dockNav(pageB).waitFor({ state: "visible" });

                await t.step(
                    "Context B syncs cloud-pinned apps from user preferences",
                    () =>
                        dockAppButton(pageB, "Cloud Synced App").waitFor({
                            state: "visible",
                        }),
                );
                await t.step(
                    "Context B maintains its own local device layout independent of Context A",
                    async () => {
                        await waitForDockEdge(pageB, "bottom");
                        await setDockEdgeViaManagement(pageB, "top");
                        await waitForDockEdge(pageB, "top");
                        await waitForDockEdge(a.page, "right");
                    },
                );
            });
        },
    );

    await t.step(
        "workspace dock: soft-deleted app is removed from dock and does not re-pin upon restore",
        async () => {
            await using s = await openDockUser(harness, "dock_trash_user");
            const { page, context } = s;
            const ephemeralApp = await createWebApp(context, origin, {
                name: "Ephemeral Dock App",
                url: "https://ephemeral.dock.test/",
            });
            await patchDockPrefs(context, origin, {
                systemOrder: DEFAULT_SYSTEM_ORDER,
                appIds: [ephemeralApp.id],
            });
            await page.reload();
            await dockNav(page).waitFor({ state: "visible" });
            await dockAppButton(page, "Ephemeral Dock App").waitFor({
                state: "visible",
            });

            const deleteRes = await context.request.delete(
                `${origin}/api/webapps/${ephemeralApp.id}`,
                { headers: { Origin: origin } },
            );
            assert(deleteRes.ok(), await deleteRes.text());
            await page.reload();
            await dockNav(page).waitFor({ state: "visible" });
            assertEquals(
                await dockNav(page).locator(
                    `[data-dock-app-id="${ephemeralApp.id}"]`,
                ).count(),
                0,
                "soft-deleted app must be removed from dock",
            );

            const restoreRes = await context.request.post(
                `${origin}/api/webapps/${ephemeralApp.id}/restore`,
                { headers: { Origin: origin } },
            );
            assert(restoreRes.ok(), await restoreRes.text());
            await page.reload();
            await dockNav(page).waitFor({ state: "visible" });
            assertEquals(
                await dockNav(page).locator(
                    `[data-dock-app-id="${ephemeralApp.id}"]`,
                ).count(),
                0,
                "restored app must not automatically re-pin to dock",
            );

            await dockItem(page, "apps").click();
            await page.locator(
                `[data-library-apps] [data-app-id="${ephemeralApp.id}"]`,
            )
                .waitFor({ state: "visible" });
        },
    );

    await t.step(
        "workspace dock: AI no-model entry point is explicitly reachable and informative",
        async () => {
            await using s = await openDockUser(harness, "dock_nomodel_user");
            const { page } = s;
            const aiButton = dockItem(page, "ai");
            await aiButton.waitFor({ state: "visible" });
            await aiButton.click();
            await page.waitForURL((url) => url.pathname.startsWith("/ask"));
            // e2e-copy-ok: localized feedback/confirm dialog contract assertion
            await page.getByText("暂无可用模型", { exact: true }).waitFor();
            assertEquals(
                // e2e-copy-ok: explicit a11y/label contract assertion
                await page.getByRole("region", {
                    name: "对话工作区",
                    exact: true,
                }).count(),
                0,
                "unconfigured AI must not expose an unusable composer",
            );
        },
    );

    await t.step(
        "workspace dock: Mod+. expands and focuses dock without opening any panels",
        async () => {
            await using s = await openDockUser(harness, "dock_shortcut_user");
            const { page } = s;
            await collapseDockViaMenu(page);
            await expandBall(page).waitFor({ state: "visible" });
            await page.locator("#search-query").focus();
            await page.keyboard.press("Control+.");
            await dockNav(page).waitFor({ state: "visible" });
            await page.waitForFunction(() => {
                const nav = document.querySelector("nav.dock-bar");
                return Boolean(nav && nav.contains(document.activeElement));
            });
            assertEquals(
                await page.locator("[data-library]").count(),
                0,
                "Mod+. must not open workspace panels",
            );
            assertEquals(new URL(page.url()).pathname, "/");
            assertEquals(new URL(page.url()).searchParams.has("view"), false);
        },
    );

    await t.step(
        "workspace dock: tapping the floating ball keeps its click on the ball",
        async () => {
            await using s = await openDockUser(
                harness,
                "dock_ball_tap_user",
                MOBILE_TOUCH,
            );
            const { page } = s;
            await collapseDockViaMenu(page);
            const ball = expandBall(page);
            await ball.waitFor({ state: "visible" });
            await page.evaluate(() => {
                const targets: boolean[] = [];
                Object.assign(globalThis, { __ballClickTargets: targets });
                document.addEventListener("click", (event) => {
                    targets.push(
                        event.target instanceof Element &&
                            event.target.closest(".dock-ball") !== null,
                    );
                }, { capture: true });
            });
            await ball.tap();
            await dockNav(page).waitFor({ state: "visible" });
            assertEquals(
                await page.evaluate(() =>
                    (globalThis as unknown as { __ballClickTargets: boolean[] })
                        .__ballClickTargets
                ),
                [true],
            );
        },
    );

    // 2.1.1 (#370 B5): the collapsed ball's drag has a keyboard path.
    await t.step(
        "workspace dock: arrow keys move the focused floating ball and the position persists",
        async () => {
            await using s = await openDockUser(harness, "dock_ball_keys_user", {
                viewport: { width: 1440, height: 900 },
            });
            const { page } = s;
            await collapseDockViaMenu(page);
            const ball = expandBall(page);
            await ball.waitFor({ state: "visible" });
            const place = () =>
                ball.evaluate(async (element) => {
                    await Promise.all(
                        element.getAnimations().map((a) => a.finished),
                    );
                    return {
                        side: element.getAttribute("data-ball-side"),
                        top: Math.round(element.getBoundingClientRect().top),
                    };
                });
            await ball.focus();
            const start = await place();

            await page.keyboard.press("ArrowUp");
            await page.keyboard.press("ArrowUp");
            await page.waitForFunction(
                (top) =>
                    document.querySelector(".dock-ball")!
                        .getBoundingClientRect().top < top,
                start.top,
            );
            const flipped = start.side === "left" ? "right" : "left";
            await page.keyboard.press(
                flipped === "left" ? "ArrowLeft" : "ArrowRight",
            );
            await page.waitForFunction(
                (side) =>
                    document.querySelector(".dock-ball")?.getAttribute(
                        "data-ball-side",
                    ) === side,
                flipped,
            );
            const moved = await place();
            assert(moved.top < start.top, JSON.stringify({ start, moved }));
            assert(await ball.isVisible());

            await waitForClientState(page, [`"ballSide":"${flipped}"`]);
            await page.reload();
            await ball.waitFor({ state: "visible" });
            assertEquals(await place(), moved);
        },
    );

    await t.step(
        "workspace dock: floating ball position menu changes side and height and persists",
        async () => {
            await using s = await openDockUser(harness, "dock_ball_menu_user", {
                viewport: { width: 1440, height: 900 },
                reducedMotion: "reduce",
            });
            const { page } = s;
            await collapseDockViaMenu(page);
            const ball = expandBall(page);
            await ball.waitFor({ state: "visible" });
            const menu = page.locator('[role="menu"]:has([data-ball-side])');
            const openMenu = async () => {
                await ball.click({ button: "right" });
                await menu.waitFor({ state: "visible" });
            };
            const sideRadio = (side: "left" | "right") =>
                menu.locator(`[data-ball-side="${side}"]`);
            const yRadio = (value: "0" | "0.5" | "1") =>
                menu.locator(`[data-ball-y="${value}"]`);
            const ballTop = () =>
                ball.evaluate((el) => el.getBoundingClientRect().top);

            await openMenu();
            assertEquals(
                await sideRadio("left").getAttribute("aria-checked"),
                "true",
            );
            await sideRadio("right").click();
            assertEquals(await ball.getAttribute("data-ball-side"), "right");

            await openMenu();
            assertEquals(
                await sideRadio("right").getAttribute("aria-checked"),
                "true",
            );
            await yRadio("0").click();
            const upper = await ballTop();

            await openMenu();
            assertEquals(
                await yRadio("0").getAttribute("aria-checked"),
                "true",
            );
            await yRadio("1").click();
            const lower = await ballTop();
            assert(lower > upper, JSON.stringify({ upper, lower }));

            await waitForClientState(page, ['"ballSide":"right"', '"ballY":1']);
            await page.reload();
            await ball.waitFor({ state: "visible" });
            assertEquals(await ball.getAttribute("data-ball-side"), "right");
            assertEquals(await ballTop(), lower);

            await openMenu();
            assertEquals(
                await yRadio("1").getAttribute("aria-checked"),
                "true",
            );
            await yRadio("0.5").click();
            const middle = await ballTop();
            assert(
                middle > upper && middle < lower,
                JSON.stringify({ upper, middle, lower }),
            );
        },
    );

    await t.step(
        "workspace dock: touch long press opens the floating ball position menu",
        async () => {
            await using s = await openDockUser(
                harness,
                "dock_ball_touch_menu_user",
                MOBILE_TOUCH,
            );
            const { page, context } = s;
            await collapseDockViaMenu(page);
            const ball = expandBall(page);
            await ball.waitFor({ state: "visible" });
            const session = await context.newCDPSession(page);
            await dispatchTouch(session, "touchStart", await centerOf(ball));
            await page.waitForTimeout(320);
            await dispatchTouch(session, "touchEnd");
            const menu = page.locator('[role="menu"]:has([data-ball-side])');
            await menu.waitFor({ state: "visible" });
            await menu.locator('[data-ball-side="right"]').tap();
            assertEquals(await ball.getAttribute("data-ball-side"), "right");
            assert(await ball.isVisible());
        },
    );

    await t.step(
        "workspace dock: touch drag, long-press actions, and overflow management",
        async () => {
            await using s = await openDockUser(
                harness,
                "dock_touch_drag_user",
                {
                    viewport: { width: 600, height: 844 },
                    hasTouch: true,
                    isMobile: true,
                },
            );
            const { page, context: touchContext } = s;
            let unexpectedPopups = 0;
            page.on("popup", () => unexpectedPopups++);

            const app1 = await createWebApp(touchContext, origin, {
                name: "Touch Alpha",
                url: "https://touch-alpha.test/",
            });
            const app2 = await createWebApp(touchContext, origin, {
                name: "Touch Beta",
                url: "https://touch-beta.test/",
            });
            await patchDockPrefs(touchContext, origin, {
                systemOrder: DEFAULT_SYSTEM_ORDER,
                appIds: [app1.id, app2.id],
            });
            await page.reload();
            await dockNav(page).waitFor({ state: "visible" });

            const btn1 = dockAppButton(page, "Touch Alpha");
            const btn2 = dockAppButton(page, "Touch Beta");
            await btn1.waitFor({ state: "visible" });
            await btn2.waitFor({ state: "visible" });
            // Wait for lazy WorkspaceDockDnd portal upgrade so the buttons do
            // not remount between boundingBox() and touchStart and drag
            // listeners are attached.
            await page.locator(
                `nav.dock-bar button[data-dock-app-id="${app1.id}"][aria-roledescription="sortable"]`,
            ).waitFor({ state: "visible" });
            await page.locator(
                `nav.dock-bar button[data-dock-app-id="${app2.id}"][aria-roledescription="sortable"]`,
            ).waitFor({ state: "visible" });

            const session = await touchContext.newCDPSession(page);
            const start = await centerOf(btn1);
            const end = await centerOf(btn2);
            await dispatchTouch(session, "touchStart", start);
            await page.waitForTimeout(320);
            for (let i = 1; i <= 6; i++) {
                await dispatchTouch(session, "touchMove", {
                    x: start.x + ((end.x - start.x) * i) / 6,
                    y: start.y + ((end.y - start.y) * i) / 6,
                });
                await page.waitForTimeout(25);
            }
            await dispatchTouch(session, "touchEnd");

            await waitForDockOrder(page, "data-dock-app-id", [
                app2.id,
                app1.id,
            ]);
            await page.waitForTimeout(300);
            assertEquals(
                await page.locator("[data-dock-item-menu]").count(),
                0,
            );
            assertEquals(unexpectedPopups, 0);

            const returned = await centerOf(btn2);
            await dispatchTouch(session, "touchStart", returned);
            await page.waitForTimeout(320);
            await dispatchTouch(session, "touchMove", {
                x: returned.x + 20,
                y: returned.y,
            });
            await page.waitForTimeout(25);
            await dispatchTouch(session, "touchMove", returned);
            await dispatchTouch(session, "touchEnd");
            await page.waitForTimeout(300);
            assertEquals(
                await page.locator("[data-dock-item-menu]").count(),
                0,
            );
            assertEquals(unexpectedPopups, 0);

            const longPress = async (target: Locator) => {
                await dispatchTouch(
                    session,
                    "touchStart",
                    await centerOf(target),
                );
                await page.waitForTimeout(320);
                await dispatchTouch(session, "touchEnd");
                await page.locator("[data-dock-item-menu]").waitFor({
                    state: "visible",
                });
            };

            await longPress(btn2);
            await page.locator('[data-dock-action="move-next"]').tap();
            await waitForDockOrder(page, "data-dock-app-id", [
                app1.id,
                app2.id,
            ]);

            await longPress(btn2);
            await page.locator('[data-dock-action="unpin"]').tap();
            await btn2.waitFor({ state: "detached" });
            await waitForAppUnpinned(page, app2.id);

            const appsRes = await touchContext.request.get(
                `${origin}/api/webapps`,
            );
            assert(appsRes.ok());
            const allApps = (await appsRes.json()).data as Array<
                { id: string }
            >;
            assert(
                allApps.some((item) => item.id === app2.id),
                "unpinning must not delete the app",
            );
            assertEquals(unexpectedPopups, 0);

            await longPress(dockItem(page, "notes"));
            assertEquals(
                await page.locator('[data-dock-action="unpin"]').count(),
                0,
            );
            await page.locator('[data-dock-action="move-prev"]').tap();
            await waitForDockOrder(page, "data-dock-id", [
                "home",
                "notes",
                "apps",
                "ai",
                "settings",
                "trash",
            ]);

            const extraApps = [];
            for (let i = 0; i < 3; i++) {
                extraApps.push(
                    await createWebApp(touchContext, origin, {
                        name: `Overflow ${i}`,
                        url: `https://overflow-${i}.example.test/`,
                    }),
                );
            }
            await patchDockPrefs(touchContext, origin, {
                appIds: [app1.id, ...extraApps.map((item) => item.id)],
            });
            await page.setViewportSize({ width: 390, height: 844 });
            await page.reload();
            await dockNav(page).waitFor({ state: "visible" });
            assertEquals(
                await dockOptionsMenu(page).count(),
                0,
                "mobile dock must not render persistent more button",
            );
            await page.waitForFunction(() =>
                document.querySelector(".dock-group--apps")?.hasAttribute(
                    "data-overflow-end",
                )
            );
            await page.locator(
                'nav.dock-bar button[data-dock-id="home"][aria-roledescription="sortable"]',
            ).waitFor({ state: "visible" });
            await longPress(dockItem(page, "home"));
            await page.locator('[data-dock-action="open-options"]').tap();
            await page.locator(`[data-dock-overflow-app="${extraApps[2].id}"]`)
                .tap();
            await page.locator('[data-dock-action="unpin"]').tap();
            await waitForAppUnpinned(page, extraApps[2].id);

            // 390x844 mobile overflow: 5 visible system items + 6 pinned apps must guarantee
            // at least 3 full system slots (3 * 44 + 2 * 4 = 140px) and reclaim space for 4 apps.
            const moreApps = [];
            for (let i = 0; i < 3; i++) {
                moreApps.push(
                    await createWebApp(touchContext, origin, {
                        name: `Overflow Extra ${i}`,
                        url: `https://overflow-extra-${i}.example.test/`,
                    }),
                );
            }
            await patchDockPrefs(touchContext, origin, {
                hiddenSystemIds: ["trash"],
                appIds: [
                    app1.id,
                    extraApps[0].id,
                    extraApps[1].id,
                    ...moreApps.map((item) => item.id),
                ],
            });
            await page.setViewportSize({ width: 390, height: 844 });
            await page.reload();
            await dockNav(page).waitFor({ state: "visible" });
            await page.waitForFunction(() =>
                document.querySelector(".dock-group--system")?.hasAttribute(
                    "data-overflow-end",
                )
            );
            const snapped = await page.evaluate(() => {
                const sys = document.querySelector<HTMLElement>(
                    ".dock-group--system",
                )!;
                const apps = document.querySelector<HTMLElement>(
                    ".dock-group--apps",
                )!;
                const firstSys = sys.querySelector<HTMLElement>(
                    ".dock-item--system",
                )!;
                const itemSize = firstSys.offsetWidth;
                const gap = parseFloat(getComputedStyle(sys).columnGap) ||
                    parseFloat(getComputedStyle(sys).gap) || 4;
                return {
                    sysWidth: Math.round(sys.getBoundingClientRect().width),
                    appsWidth: Math.round(apps.getBoundingClientRect().width),
                    itemSize,
                    gap,
                    sysOverflowEnd: sys.hasAttribute("data-overflow-end"),
                    appsOverflowEnd: apps.hasAttribute("data-overflow-end"),
                };
            });
            assertEquals(
                snapped.sysWidth,
                3 * snapped.itemSize + 2 * snapped.gap,
                `expected 3 whole-slot system width, got ${
                    JSON.stringify(snapped)
                }`,
            );
            assert(
                snapped.appsWidth >= 4 * snapped.itemSize + 3 * snapped.gap,
                `reclaimed space without more button should fit 4 pinned apps, got ${
                    JSON.stringify(snapped)
                }`,
            );
            assert(snapped.sysOverflowEnd);
            assert(snapped.appsOverflowEnd);

            // Activating an overflowed 5th system entry scrolls it into the visible system group.
            await page.goto(`${origin}/settings/general`);
            await dockNav(page).waitFor({ state: "visible" });
            await page.waitForFunction(() => {
                const sys = document.querySelector<HTMLElement>(
                    ".dock-group--system",
                );
                const settingsBtn = sys?.querySelector<HTMLElement>(
                    '[data-dock-id="settings"]',
                );
                if (!sys || !settingsBtn) return false;
                const sr = sys.getBoundingClientRect();
                const br = settingsBtn.getBoundingClientRect();
                return br.left >= sr.left - 1 && br.right <= sr.right + 1;
            });
        },
    );
});
