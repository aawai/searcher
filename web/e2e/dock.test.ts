import { runE2eStep } from "./helpers/step.ts";
import { settlePresentation } from "./helpers/browser.ts";
import { test } from "vitest";
import { assert, assertEquals } from "@std/assert";
import { eq } from "drizzle-orm";
import type { BrowserContext, BrowserContextOptions, Page } from "playwright";
import { users } from "../../src/db/schema.ts";
import {
    closeDockSettings,
    dockAppButton,
    dockItem,
    dockManagementModal,
    dockNav,
    dockOptionsMenu,
    dockSettingsSection,
    openDockManagement,
    openDockOptions,
    setDockEdgeViaManagement,
    userMenuTrigger,
} from "./helpers/dock.ts";
import { closeLibrary, libraryWindow } from "./helpers/library.ts";
import {
    authenticateContext,
    createWebApp,
    openAuthenticatedPage,
    openE2eHarness,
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

async function assertSystemVisible(page: Page, ids: readonly string[]) {
    const visible = await Promise.all(ids.map((id) => dockItem(page, id).isVisible()));
    visible.forEach((shown, index) => assertEquals(shown, true, ids[index]));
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

test("workspace dock contracts", async () => {
    await using harness = await openE2eHarness({ domOnly: true });
    const { app, origin } = harness;
    const isHomeUrl = (url: URL) =>
        url.pathname === "/" && !url.searchParams.has("view");
    const isViewUrl = (view: string) => (url: URL) =>
        url.searchParams.get("view") === view;

    await runE2eStep(
        "workspace dock: guest has no dock, first login has six system items and no copied home apps",
        async () => {
            await runE2eStep(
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

            await runE2eStep(
                "first login displays six system items, no pinned apps, independent from home apps, and informative AI no-model entry",
                async () => {
                    const chunk = "**/assets/WorkspaceDockDnd-*.js";
                    const releaseDnd = Promise.withResolvers<void>();
                    let libraryOnlyId = "";
                    await using s = await openAuthenticatedPage(harness, {
                        username: "dock_fresh_user_1",
                        contextOptions: DESKTOP_1280,
                        beforeGoto: async ({ context }) => {
                            const libraryOnly = await createWebApp(
                                context,
                                origin,
                                {
                                    name: "应用库存在但不自动复制到任务栏",
                                    url: "https://home-only.example.test/",
                                },
                            );
                            libraryOnlyId = libraryOnly.id;
                            await context.route(chunk, async (route) => {
                                await releaseDnd.promise;
                                await route.continue();
                            });
                        },
                    });
                    const { page, context } = s;
                    assert(libraryOnlyId);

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

                    // Same fresh unconfigured user verifies AI no-model entry reachability.
                    const aiButton = dockItem(page, "ai");
                    // The first click must survive the lazy DnD upgrade mid-press.
                    await aiButton.hover();
                    await page.mouse.down();
                    try {
                        const loaded = page.waitForResponse(chunk);
                        releaseDnd.resolve();
                        await (await loaded).finished();
                        await settlePresentation(page, dock);
                    } finally {
                        await page.mouse.up();
                    }
                    await page.waitForURL((url) =>
                        url.pathname.startsWith("/ask")
                    );
                    await aiButton.and(
                        page.locator('[aria-roledescription="sortable"]'),
                    ).waitFor();
                    // e2e-copy-ok: localized feedback/confirm dialog contract assertion
                    await page.getByRole("heading", { level: 2, name: "暂无可用对话模型" })
                        .waitFor();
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
        },
    );

    await runE2eStep(
        "workspace dock: system navigation, nonmodal panels, and browser back/close behavior",
        async () => {
            await using s = await openAuthenticatedPage(harness, {
                username: "dock_nav_user",
                plainAppearance: true,
                contextOptions: DESKTOP_1280,
            });
            const { page } = s;
            await dockNav(page).waitFor({ state: "visible" });

            await runE2eStep(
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

            await runE2eStep(
                "switching to 应用 swaps to apps panel without full reload",
                async () => {
                    await dockItem(page, "apps").click();
                    await page.waitForURL(isViewUrl("apps"));
                    await page.locator('[data-library="apps"]').waitFor({
                        state: "visible",
                    });
                },
            );

            await runE2eStep(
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

            await runE2eStep(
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

            await runE2eStep(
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

            await runE2eStep(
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

            await runE2eStep(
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

    await runE2eStep(
        "workspace dock: user avatar menu contains strictly 5 permission-controlled items",
        async () => {
            await using s = await openAuthenticatedPage(harness, {
                username: "normal_dock_user",
                plainAppearance: true,
                contextOptions: DESKTOP_1280,
            });
            const { page, user } = s;
            const legacyRemoved = ["资料库", "文档", "笔记", "AI"];

            await runE2eStep(
                "normal user avatar menu has strictly 4 items (no admin, no library/notes/ai)",
                () =>
                    assertAvatarMenu(
                        page,
                        ["设置", "账户", "回收站", "退出"],
                        ["管理后台", ...legacyRemoved],
                    ),
            );
            await runE2eStep(
                "admin user avatar menu has strictly 5 items (including 管理后台)",
                async () => {
                    const [updated] = await app.store.run((db) =>
                        db.update(users).set({ role: "admin" }).where(
                            eq(users.username, user.username),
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

    await runE2eStep(
        "workspace dock: app menu pinning, independence from home, and management modal / options menu",
        async () => {
            let appA!: { id: string; name: string };
            let appB!: { id: string; name: string };
            await using s = await openAuthenticatedPage(harness, {
                username: "dock_pinning_user",
                plainAppearance: true,
                contextOptions: DESKTOP_1280,
                beforeGoto: async ({ context }) => {
                    appA = await createWebApp(context, origin, {
                        name: "Dock App Alpha",
                        url: "https://alpha.dock.test/",
                    });
                    appB = await createWebApp(context, origin, {
                        name: "Dock App Beta",
                        url: "https://beta.dock.test/",
                    });
                },
            });
            const { page, context } = s;
            await dockNav(page).waitFor({ state: "visible" });

            await runE2eStep(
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

            await runE2eStep(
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

            await runE2eStep(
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
                    assertEquals(
                        await dockNav(page).locator(
                            '[data-dock-id="settings"], [data-dock-id="trash"]',
                        ).count(),
                        0,
                    );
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

            await runE2eStep(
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

            await runE2eStep(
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

            await runE2eStep("new system entries can be reordered", async () => {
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

            await runE2eStep(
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

    await runE2eStep(
        "workspace dock: multi-context cloud sync and independent device layout",
        async () => {
            await using a = await openAuthenticatedPage(harness, {
                username: "dock_multicontext_user",
                plainAppearance: true,
                contextOptions: DESKTOP_1280,
                beforeGoto: async ({ context }) => {
                    const cloudApp = await createWebApp(context, origin, {
                        name: "Cloud Synced App",
                        url: "https://synced.dock.test/",
                    });
                    await patchDockPrefs(context, origin, {
                        systemOrder: DEFAULT_SYSTEM_ORDER,
                        appIds: [cloudApp.id],
                    });
                },
            });
            await setDockEdgeViaManagement(a.page, "right");
            await waitForDockEdge(a.page, "right");

            await harness.withPage(DESKTOP_1280, async (pageB, contextB) => {
                await authenticateContext(contextB, app, { id: a.user.id });
                await pageB.goto(`${origin}/`);
                await pageB.locator("main.home").waitFor({ state: "visible" });
                await dockNav(pageB).waitFor({ state: "visible" });

                await runE2eStep(
                    "Context B syncs cloud-pinned apps from user preferences",
                    () =>
                        dockAppButton(pageB, "Cloud Synced App").waitFor({
                            state: "visible",
                        }),
                );
                await runE2eStep(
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

    await runE2eStep(
        "workspace dock: soft-deleted app is removed from dock and does not re-pin upon restore",
        async () => {
            let ephemeralApp!: { id: string; name: string };
            await using s = await openAuthenticatedPage(harness, {
                username: "dock_trash_user",
                plainAppearance: true,
                contextOptions: DESKTOP_1280,
                beforeGoto: async ({ context }) => {
                    ephemeralApp = await createWebApp(context, origin, {
                        name: "Ephemeral Dock App",
                        url: "https://ephemeral.dock.test/",
                    });
                    await patchDockPrefs(context, origin, {
                        systemOrder: DEFAULT_SYSTEM_ORDER,
                        appIds: [ephemeralApp.id],
                    });
                },
            });
            const { page, context } = s;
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
});
