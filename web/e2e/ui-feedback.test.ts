import { runE2eStep } from "./helpers/step.ts";
import { test } from "vitest";
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import type { Locator, Page, Route } from "playwright";
import { aiConversations, aiProviders } from "../../src/db/ai-schema.ts";
import { documents, users, webapps } from "../../src/db/schema.ts";
import { libraryWindow, openNoteRows } from "./helpers/library.ts";
import {
    authenticateContext,
    openE2eHarness,
    registerUser,
} from "./helpers/production-app.ts";
import { hitSize } from "./helpers/touch-target.ts";

const isFocused = (locator: Locator) =>
    locator.evaluate((el) => el === document.activeElement);

function fulfillJson(route: Route, status: number, body: unknown) {
    return route.fulfill({
        status,
        contentType: "application/json",
        body: JSON.stringify(body),
    });
}

async function verifyDialogDismissal(
    page: Page,
    open: () => Promise<void>,
    dialog: Locator,
    getRequests: () => number,
    restoreFocusTo?: Locator,
) {
    // Escape closes dialog with 0 mutations
    await open();
    await dialog.waitFor({ state: "visible" });
    const owningFrame = page.locator('.window-frame[data-active="true"]:visible')
        .first();
    if (await owningFrame.count() > 0) {
        const frameBox = await owningFrame.boundingBox();
        const dialogBox = await dialog.boundingBox();
        assert(
            frameBox !== null && dialogBox !== null &&
                dialogBox.x >= frameBox.x - 1 &&
                dialogBox.y >= frameBox.y - 1 &&
                dialogBox.x + dialogBox.width <=
                    frameBox.x + frameBox.width + 1 &&
                dialogBox.y + dialogBox.height <=
                    frameBox.y + frameBox.height + 1,
            `Dialog must stay inside active window frame: dialog=${
                JSON.stringify(dialogBox)
            } frame=${JSON.stringify(frameBox)}`,
        );
    }
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    assertEquals(getRequests(), 0);
    if (restoreFocusTo) assertEquals(await isFocused(restoreFocusTo), true);

    // Cancel closes dialog with 0 mutations
    await open();
    await dialog.waitFor({ state: "visible" });
    // e2e-copy-ok: legacy UI control pending dedicated hook
    await dialog.getByRole("button", { name: "取消" }).click();
    await dialog.waitFor({ state: "hidden" });
    assertEquals(getRequests(), 0);
    if (restoreFocusTo) assertEquals(await isFocused(restoreFocusTo), true);
}

interface ConfirmDialogSpec {
    open: () => Promise<void>;
    dialog: Locator;
    routePattern: string | RegExp;
    method?: string;
    confirmName: string;
    confirmExact?: boolean;
    pendingName: string;
    restoreFocusTo?: Locator;
    expectDialogHidden?: boolean;
}

async function verifyConfirmDialog(page: Page, spec: ConfirmDialogSpec) {
    let requests = 0;
    const gate = Promise.withResolvers<void>();
    await page.route(spec.routePattern, async (route) => {
        if (!spec.method || route.request().method() === spec.method) {
            requests++;
            await gate.promise;
        }
        await route.continue();
    });

    await verifyDialogDismissal(
        page,
        spec.open,
        spec.dialog,
        () => requests,
        spec.restoreFocusTo,
    );

    // Confirm sends 1 mutation with pending disabled
    await spec.open();
    await spec.dialog.waitFor({ state: "visible" });
    // e2e-copy-ok: legacy UI control pending dedicated hook
    const cancelBtn = spec.dialog.getByRole("button", { name: "取消" });
    await spec.dialog.getByRole("button", {
        name: spec.confirmName,
        exact: spec.confirmExact,
    }).click();

    const pendingBtn = spec.dialog.getByRole("button", {
        name: spec.pendingName,
    });
    try {
        await pendingBtn.waitFor({ state: "visible" });
        assertEquals(await pendingBtn.isDisabled(), true);
        assertEquals(await cancelBtn.isDisabled(), true);
    } finally {
        gate.resolve();
    }

    if (spec.expectDialogHidden !== false) {
        await spec.dialog.waitFor({ state: "hidden" });
    }
    return () => requests;
}

async function trashTile(page: Page, tile: Locator) {
    await tile.click({ button: "right" });
    const item = page.locator('[data-apps-action="trash"]');
    await item.waitFor({ state: "visible" });
    await item.click();
    await tile.waitFor({ state: "hidden" });
}

async function deleteAskConversation(page: Page, title: string) {
    const item = page.locator(".ask-sidebar__item").filter({ hasText: title });
    await item.waitFor({ state: "visible" });
    await item.hover();
    // e2e-copy-ok: conversation row menu trigger pending dedicated hook
    await item.locator('button[aria-label*="操作"]').click();
    // e2e-copy-ok: legacy UI control pending dedicated hook
    const deleteItem = page.getByRole("menuitem", {
        name: "删除",
        exact: true,
    });
    await deleteItem.waitFor({ state: "visible" });
    await deleteItem.click();
    return item;
}

async function gateGetRoute(
    page: Page,
    matcher: string | ((url: URL) => boolean),
) {
    const gate = Promise.withResolvers<void>();
    await page.route(matcher, async (route) => {
        if (route.request().method() === "GET") await gate.promise;
        await route.continue();
    });
    return () => gate.resolve();
}

async function failGetRoute(
    page: Page,
    matcher: string | ((url: URL) => boolean),
    message: string,
) {
    await page.route(
        matcher,
        (route) =>
            route.request().method() === "GET"
                ? fulfillJson(route, 500, { message })
                : route.continue(),
    );
}

// Focused regression test suite for UI Feedback, Confirmation Dialogs, UndoToasts, and Loading/Error/Empty States
// Run with: NODE_ENV=test deno test -A web/e2e/ui-feedback.test.ts
test("UI feedback, confirmation dialogs, and undo contracts", async () => {
    await using harness = await openE2eHarness({
        app: { tempPrefix: "searcher_feedback_e2e_" },
    });
    const { app, origin } = harness;
    const { store, auth } = app;

    async function visit(path: string, page: Page) {
        const response = await page.goto(origin + path);
        assertEquals(response?.status(), 200, path);
        const selector = path === "/register"
            ? "main:has(#auth-username)"
            : path === "/trash"
            ? ".trash-page"
            : path === "/account" || path.startsWith("/settings")
            ? ".settings-layout"
            : path === "/ask"
            ? '[data-window-id="ai"] .ask-page-shell'
            : "main.home";
        await page.locator(selector).waitFor({ state: "visible" });
    }

    async function registerAndLoadUser(
        username: string,
        displayName: string,
        password: string,
    ) {
        const { page } = await harness.newPage({
            colorScheme: "light",
            viewport: { width: 1280, height: 800 },
        });
        await registerUser(page, origin, {
            username,
            displayName,
            password,
        });
        const record = (await store.run((db) => db.select().from(users).all()))
            .find((u) => u.username === username);
        assertEquals(Boolean(record), true);
        return record!;
    }

    const user = await registerAndLoadUser(
        "feedback_tester_79",
        "Feedback Tester",
        "Feedback-Password-79!",
    );

    async function openAuthedPage(
        account: { id: string; authVersion: number } = user,
        viewport = { width: 1280, height: 800 },
    ) {
        const { page, context } = await harness.newPage({
            colorScheme: "light",
            viewport,
        });
        await authenticateContext(context, app, account);
        return page;
    }

    await runE2eStep(
        "Global status: loading announcement, distinct connection/sync errors and accessible theme cycle",
        async () => {
            const page = await openAuthedPage(user, {
                width: 390,
                height: 844,
            });
            const authGate = Promise.withResolvers<void>();
            await page.route("**/api/auth/session", async (route) => {
                await authGate.promise;
                await fulfillJson(route, 503, {
                    success: false,
                    error: "private server diagnostic",
                });
            });
            await page.goto(origin + "/");
            await page.locator("#search-query").waitFor({ state: "visible" });
            assertEquals(
                await page.locator('[data-slot="loading-state"]').count(),
                0,
            );
            authGate.resolve();
            const banner = page.locator(
                '.connection-banner[data-banner-kind="connection"]',
            );
            await banner.waitFor({ state: "visible" });
            const networkMessage = await banner.innerText();
            assert(
                networkMessage.trim().length > 0,
                "connection banner must show a non-empty fallback message",
            );
            assertEquals(
                networkMessage.includes("private server diagnostic"),
                false,
            );
            assertEquals(await page.locator(".sync-failed-badge").count(), 0);
            await page.unroute("**/api/auth/session");
            await banner.locator('[data-banner-action="retry"]').click();
            await banner.waitFor({ state: "hidden" });
            await page.locator(".user-avatar-trigger").waitFor({
                state: "visible",
            });
            await page.waitForFunction(() =>
                document.querySelector(".appearance-picker-trigger")
                    ?.getAttribute("aria-label")?.startsWith("外观：跟随系统")
            );
            // ThemeToggle displays resolved light/dark icon (never system split circle)
            assertEquals(
                await page.locator(".appearance-toggle svg").evaluate((svg) =>
                    svg.innerHTML.includes(
                        "M14.95 5.05A7 7 0 0 1 5.05 14.95Z",
                    )
                ),
                false,
            );
            await page.route("**/api/preferences", async (route) => {
                if (route.request().method() !== "PATCH") {
                    await route.continue();
                    return;
                }
                await fulfillJson(route, 503, {
                    success: false,
                    error: "private sync diagnostic",
                });
            });
            // e2e-copy-ok: explicit a11y/label contract assertion
            await page.getByRole("button", { name: "切换到深色", exact: true })
                .click();
            const syncBanner = page.locator(
                '.connection-banner[data-banner-kind="sync"]',
            );
            await syncBanner.waitFor({ state: "visible" });
            assertEquals(await syncBanner.getAttribute("role"), "status");
            const syncMessage = await syncBanner.innerText();
            assert(
                syncMessage.trim().length > 0,
                "sync banner must show a non-empty fallback message",
            );
            assertEquals(
                syncMessage.includes("private sync diagnostic"),
                false,
            );
            // e2e-copy-ok: explicit a11y/label contract assertion
            await page.getByRole("button", { name: "切换到浅色", exact: true })
                .click();
            // e2e-copy-ok: explicit a11y/label contract assertion
            await page.getByRole("button", { name: "切换到深色", exact: true })
                .waitFor({ state: "visible" });
            assertEquals(
                await page.locator(".topbar").evaluate((header) =>
                    Array.from(header.querySelectorAll("a, button")).every(
                        (control) => {
                            const box = control.getBoundingClientRect();
                            return box.left >= 0 && box.right <= innerWidth;
                        },
                    )
                ),
                true,
            );
            await page.unroute("**/api/preferences");
            await syncBanner.locator('[data-banner-action="retry"]').click();
            await syncBanner.waitFor({ state: "hidden" });
            await page.goto(origin + "/account");
            await page.locator(".account-device-list").waitFor({
                state: "visible",
            });
            const savedPreferences: unknown = await (await page.request.get(
                origin + "/api/preferences",
            )).json();
            await page.emulateMedia({ reducedMotion: "reduce" });
            const releaseDevices = await gateGetRoute(
                page,
                "**/api/auth/devices",
            );
            try {
                // e2e-copy-ok: legacy UI control pending dedicated hook
                const refresh = page.getByRole("button", { name: /^刷新/ });
                await refresh.click();
                // e2e-copy-ok: localized feedback/confirm dialog contract assertion
                await refresh.getByText("刷新中…").waitFor({
                    state: "visible",
                });
                // The loading spinner is essential motion: reduced motion keeps it rotating.
                const animation = await refresh.locator(".animate-spin")
                    .evaluate((spinner) => {
                        const style = getComputedStyle(spinner);
                        return {
                            iterations: style.animationIterationCount,
                            duration: parseFloat(style.animationDuration),
                            running: spinner.getAnimations().some((a) =>
                                a.playState === "running"
                            ),
                        };
                    });
                assertEquals(animation.iterations, "infinite");
                assertEquals(animation.duration > 0.1, true);
                assertEquals(animation.running, true);
                assertEquals(
                    await (await page.request.get(origin + "/api/preferences"))
                        .json(),
                    savedPreferences,
                );
            } finally {
                releaseDevices();
            }
            // e2e-copy-ok: legacy UI control pending dedicated hook
            await page.getByRole("button", { name: "刷新", exact: true })
                .waitFor({ state: "visible" });
            await page.close();
        },
    );

    await runE2eStep(
        "Account: 单个 / 其他所有 / 当前设备退出 dialog contracts (Cancel/Escape no mutation, Confirm 1 mutation, pending disabled, focus recovery)",
        async () => {
            await auth.createSession(user.id, user.authVersion, {
                userAgent:
                    "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)",
                ip: "192.168.1.100",
            });
            await auth.createSession(user.id, user.authVersion, {
                userAgent: "Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X)",
                ip: "192.168.1.101",
            });

            const page = await openAuthedPage();
            await visit("/account", page);
            const deviceList = page.locator(".account-device-list");
            await deviceList.waitFor({ state: "visible" });

            const deviceRows = await deviceList.locator(".account-device-item")
                .count();
            assertEquals(deviceRows >= 3, true);
            assertEquals(
                // e2e-copy-ok: legacy UI control pending dedicated hook
                await deviceList.getByRole("button", {
                    name: "退出",
                    exact: true,
                }).count(),
                deviceRows,
            );

            // 1. Single other device sign-out
            const otherRow = deviceList.locator(".account-device-item", {
                hasText: "192.168.1.100",
            });
            const revokeSingleCount = await verifyConfirmDialog(page, {
                open: () =>
                    // e2e-copy-ok: legacy UI control pending dedicated hook
                    otherRow.getByRole("button", { name: "退出", exact: true })
                        .click(),
                dialog: page.locator(
                    // e2e-copy-ok: localized feedback/confirm dialog contract assertion
                    '[role="alertdialog"]:has-text("退出该设备")',
                ),
                routePattern: /\/api\/auth\/devices\/[0-9a-f]{16}$/,
                confirmName: "退出",
                pendingName: "退出中…",
                expectDialogHidden: false,
            });
            // e2e-copy-ok: localized feedback/confirm dialog contract assertion
            await page.locator(".status-banner:has-text('已退出该设备')")
                .waitFor({ state: "visible" });
            await otherRow.waitFor({ state: "detached" });
            assertEquals(revokeSingleCount(), 1);

            // 2. All other devices logout
            // e2e-copy-ok: localized feedback/confirm dialog contract assertion
            const revokeOthersBtn = page.getByRole("button", {
                name: "退出其他设备",
            });
            await revokeOthersBtn.waitFor({ state: "visible" });
            await verifyConfirmDialog(page, {
                open: () => revokeOthersBtn.click(),
                dialog: page.locator(
                    // e2e-copy-ok: localized feedback/confirm dialog contract assertion
                    '[role="alertdialog"]:has-text("退出其他设备")',
                ),
                routePattern: "**/api/auth/devices/revoke-others",
                confirmName: "退出",
                pendingName: "退出中…",
                expectDialogHidden: false,
            });
            // e2e-copy-ok: localized feedback/confirm dialog contract assertion
            await page.locator(".status-banner:has-text('已退出其他设备')")
                .waitFor({ state: "visible" });

            // 3. Current device logout
            const currentDeviceRow = page.locator(
                // e2e-copy-ok: legacy UI control pending dedicated hook
                ".account-device-item:has-text('当前设备')",
            );
            await currentDeviceRow.waitFor({ state: "visible" });
            const logoutCount = await verifyConfirmDialog(page, {
                open: () =>
                    // e2e-copy-ok: legacy UI control pending dedicated hook
                    currentDeviceRow.getByRole("button", {
                        name: "退出",
                        exact: true,
                    }).click(),
                dialog: page.locator(
                    // e2e-copy-ok: localized feedback/confirm dialog contract assertion
                    '[role="alertdialog"]:has-text("退出当前设备")',
                ),
                routePattern: "**/api/auth/logout",
                confirmName: "退出",
                pendingName: "退出中…",
                expectDialogHidden: false,
            });
            await page.waitForURL(origin + "/login");
            assertEquals(logoutCount(), 1);
        },
    );

    await runE2eStep(
        "Trash: 永久删除 dialog contracts on Desktop & Mobile (Escape/Cancel no mutation, Confirm 1 mutation, pending disabled, EmptyState after delete)",
        async () => {
            const now = Date.now();
            await store.run(async (db) => {
                await db.insert(webapps).values({
                    id: "trash-app-1",
                    userId: user.id,
                    name: "Trash Test App",
                    url: "https://example.com/trash-app",
                    deletedAt: now,
                    createdAt: now,
                    updatedAt: now,
                });
                await db.insert(documents).values({
                    id: "trash-note-1",
                    userId: user.id,
                    title: "Trash Test Note",
                    currentBody: "Content to be permanently deleted",
                    deletedAt: now,
                    createdAt: now,
                    updatedAt: now,
                });
            });

            const trashCases = [
                {
                    viewport: { width: 1280, height: 800 },
                    tab: null,
                    itemSelector:
                        ".trash-page table tr:has-text('Trash Test App')",
                    routePattern: "**/api/webapps/trash-app-1/permanent",
                    banner: "应用已彻底删除",
                    empty: "暂无应用",
                },
                {
                    viewport: { width: 390, height: 844 },
                    tab: /^文档/,
                    itemSelector:
                        ".trash-mobile-card:has-text('Trash Test Note')",
                    routePattern: "**/api/documents/trash-note-1/permanent",
                    banner: "文档已彻底删除",
                    empty: "暂无文档",
                },
            ] as const;

            for (const spec of trashCases) {
                const page = await openAuthedPage(user, spec.viewport);
                await visit("/trash", page);
                if (spec.tab) {
                    await page.getByRole("tab", { name: spec.tab }).click();
                }
                const item = page.locator(spec.itemSelector);
                await item.waitFor({ state: "visible" });
                const count = await verifyConfirmDialog(page, {
                    open: () =>
                        // e2e-copy-ok: localized feedback/confirm dialog contract assertion
                        item.getByRole("button", { name: "彻底删除" }).click(),
                    dialog: page.locator(
                        // e2e-copy-ok: localized feedback/confirm dialog contract assertion
                        '[role="alertdialog"]:has-text("彻底删除")',
                    ),
                    routePattern: spec.routePattern,
                    confirmName: "彻底删除",
                    pendingName: "删除中…",
                });
                assertEquals(count(), 1);
                await page.locator(`.status-banner:has-text('${spec.banner}')`)
                    .waitFor({ state: "visible" });
                await page.locator('[data-slot="empty-state"]')
                    .waitFor({ state: "visible" });
            }
        },
    );

    await runE2eStep(
        "Provider: 删除 Provider dialog contracts (Cancel/Escape no mutation, focus restoration, Confirm 1 mutation, pending disabled)",
        async () => {
            const provId = "prov-feedback-1";
            const now = Date.now();
            await store.run((db) =>
                db.insert(aiProviders).values({
                    id: provId,
                    ownerUserId: user.id,
                    scope: "user",
                    name: "Test AI Provider",
                    baseUrl: "https://api.openai.com/v1",
                    encryptedApiKey: "dummy-key",
                    discoveryMode: "openai-compatible",
                    enabled: true,
                    createdAt: now,
                    updatedAt: now,
                })
            );

            const aiPage = await openAuthedPage();
            await visit("/settings/ai", aiPage);
            const provGroup = aiPage.locator(
                ".ai-provider-section:has-text('Test AI Provider')",
            );
            await provGroup.waitFor({ state: "visible" });
            // e2e-copy-ok: dynamic fixture entity text
            const provMenuBtn = provGroup.getByRole("button", {
                name: "服务商操作：Test AI Provider",
            });

            const provCount = await verifyConfirmDialog(aiPage, {
                open: async () => {
                    await provMenuBtn.click();
                    // e2e-copy-ok: legacy UI control pending dedicated hook
                    await aiPage.getByRole("menuitem", {
                        name: "删除",
                        exact: true,
                    }).click();
                },
                dialog: aiPage.locator(
                    // e2e-copy-ok: localized feedback/confirm dialog contract assertion
                    '[role="alertdialog"]:has-text("删除服务商")',
                ),
                routePattern: `**/api/ai/providers/${provId}`,
                confirmName: "删除",
                confirmExact: true,
                pendingName: "删除中…",
                restoreFocusTo: provMenuBtn,
            });
            assertEquals(provCount(), 1);
            await aiPage.locator(".status-banner").waitFor({
                state: "visible",
            });
            assertEquals(await provGroup.count(), 0);
        },
    );

    await runE2eStep(
        "AppForm: 重复应用添加确认与图标覆盖确认 (Escape/Cancel no mutation, focus recovery, Confirm 1 mutation, pending disabled)",
        async () => {
            const baseAppId = "app-dup-base-1";
            const now = Date.now();
            await store.run((db) =>
                db.insert(webapps).values({
                    id: baseAppId,
                    userId: user.id,
                    name: "Base App",
                    url: "https://example.com/base-url",
                    iconAssetId: "asset-123",
                    sortOrder: 0,
                    createdAt: now,
                    updatedAt: now,
                })
            );

            const page = await openAuthedPage();
            await visit("/?view=apps", page);
            // e2e-copy-ok: legacy UI control pending dedicated hook
            const addAppBtn = page.locator("[data-library-apps]").getByRole(
                "button",
                { name: "添加" },
            ).first();
            await addAppBtn.waitFor({ state: "visible" });
            await addAppBtn.click();

            const urlInput = page.locator("#app-url-input");
            await urlInput.waitFor({ state: "visible" });
            await urlInput.fill("https://example.com/base-url");
            await page.locator("#app-name-input").fill("Base App Copy");
            const submitBtn = page.locator(
                'form.app-dialog-form button[type="submit"]',
            );

            const addCount = await verifyConfirmDialog(page, {
                open: () => submitBtn.click(),
                dialog: page.getByRole("alertdialog"),
                routePattern: "**/api/webapps",
                method: "POST",
                confirmName: "继续添加",
                pendingName: "添加中…",
                restoreFocusTo: submitBtn,
            });
            assertEquals(addCount(), 1);
            await page.locator(".launcher-tile:has-text('Base App Copy')")
                .waitFor({ state: "visible" });

            // 2. Icon overwrite confirmation dialog on URL change
            const baseTile = page.locator(".launcher-tile:has-text('Base App')")
                .first();
            await baseTile.click({ button: "right" });
            const editMenuItem = page.locator(
                // e2e-copy-ok: localized feedback/confirm dialog contract assertion
                '[role="menuitem"]:has-text("更换图标")',
            );
            await editMenuItem.waitFor({ state: "visible" });
            await editMenuItem.click();

            await urlInput.waitFor({ state: "visible" });
            await urlInput.fill("https://example.com/changed-url");

            let updateRequests = 0;
            await page.route("**/api/webapps/**", async (route) => {
                const method = route.request().method();
                if (method === "PATCH" || method === "POST") updateRequests++;
                await route.continue();
            });

            const iconDialog = page.locator(
                // e2e-copy-ok: localized feedback/confirm dialog contract assertion
                '[role="alertdialog"]:has-text("网址已变更，重新获取图标？")',
            );
            await verifyDialogDismissal(
                page,
                () => submitBtn.click(),
                iconDialog,
                () => updateRequests,
                submitBtn,
            );

            // Confirm a real server-side fetch rejection without external network IO.
            await urlInput.fill("https://127.0.0.1/icon-confirm");
            await Promise.all([
                page.waitForResponse((response) =>
                    response.url().endsWith("/api/webapp-icons/fetch")
                ),
                urlInput.press("Tab"),
            ]);
            const iconGate = Promise.withResolvers<void>();
            let iconFetchRequests = 0;
            await page.route("**/api/webapp-icons/fetch", async (route) => {
                iconFetchRequests++;
                await iconGate.promise;
                await route.continue();
            });
            await submitBtn.click();
            await iconDialog.waitFor({ state: "visible" });
            try {
                // e2e-copy-ok: localized feedback/confirm dialog contract assertion
                await iconDialog.getByRole("button", { name: "获取并保存" })
                    .click();
                await page.waitForFunction(() =>
                    document.querySelector<HTMLButtonElement>(
                        '[role="alertdialog"] [data-slot="alert-dialog-action"]',
                    )?.disabled
                );
                assertEquals(
                    await iconDialog.locator(
                        '[data-slot="alert-dialog-action"]',
                    ).isDisabled(),
                    true,
                );
                assertEquals(
                    // e2e-copy-ok: legacy UI control pending dedicated hook
                    await iconDialog.getByRole("button", { name: "取消" })
                        .isDisabled(),
                    true,
                );
            } finally {
                iconGate.resolve();
            }
            await iconDialog.waitFor({ state: "hidden" });
            // e2e-copy-ok: localized feedback/confirm dialog contract assertion
            await page.getByText(/保存失败/).waitFor({ state: "visible" });
            assertEquals(iconFetchRequests, 1);
            assertEquals(updateRequests, 0);
            const unchanged = await store.run(async (db) =>
                (await db.select().from(webapps).all()).find((row) =>
                    row.id === baseAppId
                )
            );
            assertEquals(unchanged?.url, "https://example.com/base-url");
            assertEquals(unchanged?.iconAssetId, "asset-123");
        },
    );

    await runE2eStep(
        "UndoToast: Home app 删除撤销恢复与 Ask conversation 删除撤销恢复无需真实模型",
        async () => {
            const undoBatchApps = [
                {
                    id: "app-undo-batch-a",
                    name: "Undo Batch App A",
                    url: "https://example.com/undo-batch-a",
                },
                {
                    id: "app-undo-batch-b",
                    name: "Undo Batch App B",
                    url: "https://example.com/undo-batch-b",
                },
                {
                    id: "app-undo-batch-c",
                    name: "Undo Batch App C",
                    url: "https://example.com/undo-batch-c",
                },
            ] as const;
            const now = Date.now();
            await store.run(async (db) => {
                await db.insert(webapps).values([
                    {
                        id: "app-undo-test-1",
                        userId: user.id,
                        name: "Undo Target WebApp",
                        url: "https://example.com/undo-target-app",
                        sortOrder: 20,
                        createdAt: now,
                        updatedAt: now,
                    },
                    ...undoBatchApps.map((item, index) => ({
                        ...item,
                        userId: user.id,
                        sortOrder: 21 + index,
                        createdAt: now,
                        updatedAt: now,
                    })),
                ]);
                await db.insert(aiConversations).values({
                    id: "conv-undo-test-1",
                    userId: user.id,
                    title: "Undo Target Conversation",
                    historyEnabled: true,
                    createdAt: now,
                    updatedAt: now,
                });
            });

            const page = await openAuthedPage();
            await visit("/?view=apps", page);

            // 1. Apps library: App delete and UndoToast restoration
            const appTile = page.locator(
                "[data-library-apps-grid] .launcher-tile:has-text('Undo Target WebApp')",
            );
            await appTile.waitFor({ state: "visible" });
            let appRestored = false;
            await page.route("**/api/webapps/*/restore", async (route) => {
                appRestored = true;
                await route.continue();
            });
            await trashTile(page, appTile);
            const appUndoToast = page.locator(
                '[data-toast-kind="undo"]:has-text("Undo Target WebApp")',
            );
            await appUndoToast.waitFor({ state: "visible" });
            await appUndoToast.locator('[data-toast-action="undo"]').click();
            assertEquals(appRestored, true);
            await page.unroute("**/api/webapps/*/restore");
            await appUndoToast.waitFor({ state: "hidden" });
            await appTile.waitFor({ state: "visible" });

            const clockStart = new Date("2030-01-01T00:00:00Z");
            await page.clock.install({ time: clockStart });
            await page.clock.pauseAt(new Date(clockStart.getTime() + 1000));
            const batchTiles = undoBatchApps.map((item) =>
                page.locator(`.launcher-tile:has-text('${item.name}')`)
            );
            for (const tile of batchTiles) await trashTile(page, tile);

            const toast = page.locator('[data-toast-kind="undo"]');
            await toast.waitFor({ state: "visible" });
            assertEquals(await toast.getAttribute("role"), "status");
            assertEquals(await toast.getAttribute("aria-live"), "polite");
            assertEquals(
                await toast.locator('a[href="/trash"]').count(),
                1,
            );
            for (const item of undoBatchApps) {
                assertStringIncludes(
                    await toast.textContent() ?? "",
                    item.name,
                );
            }
            await toast.hover();
            await page.clock.runFor(10_500);
            await toast.waitFor({ state: "visible" });
            // e2e-copy-ok: dynamic fixture entity text
            await toast.getByRole("button", {
                name: "撤销 Undo Batch App B",
                exact: true,
            }).click();
            await batchTiles[1].waitFor({ state: "visible" });
            await toast.waitFor({ state: "visible" });
            assertEquals(
                (await toast.textContent() ?? "").includes(
                    undoBatchApps[1].name,
                ),
                false,
            );
            // e2e-copy-ok: legacy UI control pending dedicated hook
            await toast.getByRole("button", { name: "全部撤销", exact: true })
                .click();
            await toast.waitFor({ state: "hidden" });
            await batchTiles[0].waitFor({ state: "visible" });
            await batchTiles[2].waitFor({ state: "visible" });

            let retryRestoreRequests = 0;
            const retryRestorePattern = `**/api/webapps/${
                undoBatchApps[0].id
            }/restore`;
            await page.route(retryRestorePattern, async (route) => {
                retryRestoreRequests++;
                if (retryRestoreRequests === 1) {
                    await fulfillJson(route, 503, {
                        success: false,
                        error: "restore unavailable",
                    });
                    return;
                }
                await route.continue();
            });
            await trashTile(page, batchTiles[0]);
            await toast.waitFor({ state: "visible" });
            const undoBtn = toast.locator('[data-toast-action="undo"]');
            await undoBtn.focus();
            await page.mouse.move(1, 1);
            await page.clock.runFor(10_500);
            await toast.waitFor({ state: "visible" });
            await undoBtn.click();
            // e2e-copy-ok: localized feedback/confirm dialog contract assertion
            await toast.getByText(/恢复.*失败/).waitFor({ state: "visible" });
            await batchTiles[0].waitFor({ state: "hidden" });
            assertEquals(retryRestoreRequests, 1);
            // e2e-copy-ok: legacy UI control pending dedicated hook
            await toast.getByRole("button", { name: "重试撤销", exact: true })
                .click();
            await batchTiles[0].waitFor({ state: "visible" });
            await toast.waitFor({ state: "hidden" });
            assertEquals(retryRestoreRequests, 2);
            await page.unroute(retryRestorePattern);

            await trashTile(page, batchTiles[0]);
            await toast.waitFor({ state: "visible" });
            await page.mouse.move(1, 1);
            await page.clock.runFor(9_999);
            await toast.waitFor({ state: "visible" });
            await page.clock.runFor(1);
            await toast.waitFor({ state: "hidden" });
            await page.clock.resume();

            // 2. Ask workspace: Conversation delete and UndoToast restoration (no real AI model needed)
            const askPage = await openAuthedPage();
            await visit("/ask", askPage);
            let convRestored = false;
            await askPage.route(
                "**/api/ai/conversations/*/restore",
                async (route) => {
                    convRestored = true;
                    await route.continue();
                },
            );
            const convItem = await deleteAskConversation(
                askPage,
                "Undo Target Conversation",
            );
            const convUndoToast = askPage.locator(
                '[data-toast-kind="undo"]:has-text("Undo Target Conversation")',
            );
            await convUndoToast.waitFor({ state: "visible" });
            await convItem.waitFor({ state: "hidden" });
            await convUndoToast.locator('[data-toast-action="undo"]').click();
            assertEquals(convRestored, true);
            await convUndoToast.waitFor({ state: "hidden" });
            await convItem.waitFor({ state: "visible" });
        },
    );

    await runE2eStep(
        "UndoToast: exit retains inert visible content, reopening survives stale completion, and closing detaches",
        async () => {
            const conversations = [
                { id: "presence-exit-a", title: "Presence Exit A" },
                { id: "presence-exit-b", title: "Presence Exit B" },
            ];
            const now = Date.now();
            await store.run((db) =>
                db.insert(aiConversations).values(
                    conversations.map((conversation) => ({
                        ...conversation,
                        userId: user.id,
                        historyEnabled: true,
                        createdAt: now,
                        updatedAt: now,
                    })),
                )
            );
            const page = await openAuthedPage();
            await page.emulateMedia({ reducedMotion: "no-preference" });
            await visit("/ask", page);
            const toast = page.locator('[data-toast-kind="undo"]');

            const finishToastAnimations = () =>
                toast.evaluate((el) => {
                    for (const a of el.getAnimations()) a.finish();
                });

            async function deleteAndAwaitToast(title: string) {
                const item = await deleteAskConversation(page, title);
                await item.waitFor({ state: "detached" });
                await page.getByRole("menu").waitFor({ state: "detached" });
                await toast.filter({ hasText: title }).waitFor({
                    state: "visible",
                });
            }

            async function holdNextExit() {
                return await toast.evaluateHandle((element) => {
                    const observed = Promise.withResolvers<void>();
                    const animations: Animation[] = [];
                    const finished: Promise<Animation>[] = [];
                    const observer = new MutationObserver(() => {
                        if (!element.hasAttribute("data-ending-style")) return;
                        observer.disconnect();
                        for (const animation of element.getAnimations()) {
                            const endTime = Number(
                                animation.effect?.getComputedTiming().endTime,
                            );
                            if (!Number.isFinite(endTime)) continue;
                            finished.push(animation.finished);
                            animation.pause();
                            animation.currentTime = endTime / 2;
                            animations.push(animation);
                        }
                        observed.resolve();
                    });
                    observer.observe(element, {
                        attributes: true,
                        attributeFilter: ["data-ending-style"],
                    });
                    return {
                        element,
                        animations,
                        finished,
                        observed: observed.promise,
                    };
                });
            }

            await deleteAndAwaitToast(conversations[0].title);
            await finishToastAnimations();
            const closing = await holdNextExit();
            await toast.locator('[data-toast-action="close"]').click();
            await closing.evaluate((state) => state.observed);
            assertEquals(
                await closing.evaluate((state) => {
                    const opacity = Number(
                        getComputedStyle(state.element).opacity,
                    );
                    return {
                        mounted: state.element.isConnected,
                        inert: state.element.hasAttribute("inert"),
                        fading: opacity > 0 && opacity < 1,
                        messageRetained: state.element.textContent?.includes(
                            "Presence Exit A",
                        ),
                    };
                }),
                {
                    mounted: true,
                    inert: true,
                    fading: true,
                    messageRetained: true,
                },
            );

            await deleteAndAwaitToast(conversations[1].title);
            await closing.evaluate(async (state) => {
                for (const animation of state.animations) {
                    if (animation.playState !== "idle") animation.finish();
                }
                await Promise.allSettled(state.finished);
                const frame = Promise.withResolvers<void>();
                requestAnimationFrame(() =>
                    requestAnimationFrame(() => frame.resolve())
                );
                await frame.promise;
            });
            assertEquals(
                await closing.evaluate((state) => ({
                    sameToast:
                        state.element === document.querySelector(".undo-toast"),
                    mounted: state.element.isConnected,
                    inert: state.element.hasAttribute("inert"),
                    ending: state.element.hasAttribute("data-ending-style"),
                })),
                { sameToast: true, mounted: true, inert: false, ending: false },
            );
            await finishToastAnimations();
            const ending = await holdNextExit();
            await toast.locator('[data-toast-action="close"]').click();
            await ending.evaluate((state) => state.observed);
            assertEquals(
                await ending.evaluate((state) => {
                    const opacity = Number(
                        getComputedStyle(state.element).opacity,
                    );
                    return state.element.isConnected &&
                        state.element.hasAttribute("inert") &&
                        opacity > 0 && opacity < 1;
                }),
                true,
            );
            await ending.evaluate(async (state) => {
                for (const animation of state.animations) animation.finish();
                await Promise.allSettled(state.finished);
            });
            await toast.waitFor({ state: "detached" });
            await closing.dispose();
            await ending.dispose();
            await page.close();
        },
    );

    await runE2eStep(
        "Workspace/Home: Apps/Documents initial loading, error, empty (首次空结果不闪空态) 及可读 warning",
        async () => {
            const emptyUser = await registerAndLoadUser(
                "empty_state_user_79",
                "Empty State Tester",
                "Empty-Password-79!",
            );

            // 1. Documents: initial loading gate -> ensure empty state does NOT flicker during load
            const documentsPage = await openAuthedPage(emptyUser);
            const isDocumentsUrl = (url: URL) =>
                url.pathname === "/api/documents";
            const releaseDocs = await gateGetRoute(
                documentsPage,
                isDocumentsUrl,
            );
            await visit("/", documentsPage);
            await openNoteRows(documentsPage);
            const documentsAside = libraryWindow(documentsPage, "notes");
            await documentsAside.waitFor({ state: "visible" });
            const documentsLoading = documentsAside.locator(
                '[data-slot="loading-state"]',
            );
            await documentsLoading.waitFor({ state: "visible" });
            const documentsEmpty = documentsAside.locator(
                '#notes-sidebar [data-slot="empty-state"]',
            );
            assertEquals(await documentsEmpty.isVisible(), false);
            releaseDocs();
            await documentsLoading.waitFor({ state: "hidden" });
            await documentsEmpty.waitFor({ state: "visible" });

            await failGetRoute(
                documentsPage,
                isDocumentsUrl,
                "笔记服务发生内部异常",
            );
            await documentsPage.reload();
            await openNoteRows(documentsPage);
            const documentsError = documentsAside.locator(
                // e2e-copy-ok: mocked API error message injected by this test
                ".status-banner:has-text('笔记服务发生内部异常')",
            );
            await documentsError.waitFor({ state: "visible" });
            assertEquals(
                // e2e-copy-ok: legacy UI control pending dedicated hook
                await documentsError.getByRole("button", { name: "重试" })
                    .isVisible(),
                true,
            );

            // 2. Narrow guest home masthead: day numeral fits inside scroll/sheet without bottom clipping
            const { page: narrowGuest } = await harness.newPage({
                colorScheme: "light",
                viewport: { width: 390, height: 844 },
            });
            await narrowGuest.goto(origin + "/");
            const dayEl = narrowGuest.locator(".home-masthead__day");
            await dayEl.waitFor({ state: "visible" });
            const geometry = await narrowGuest.evaluate(() => {
                const day = document.querySelector(".home-masthead__day");
                const scroll = document.querySelector(".home-masthead__scroll");
                const sheet = document.querySelector(".home-masthead__sheet");
                if (!day || !scroll || !sheet) return null;
                const d = day.getBoundingClientRect();
                const sc = scroll.getBoundingClientRect();
                const sh = sheet.getBoundingClientRect();
                const cs = getComputedStyle(day);
                return {
                    paddingBottom: parseFloat(cs.paddingBottom),
                    dayBottom: d.bottom,
                    scrollBottom: sc.bottom,
                    sheetBottom: sh.bottom,
                };
            });
            assertEquals(geometry !== null, true);
            assertEquals(geometry!.paddingBottom >= 10, true);
            assertEquals(geometry!.dayBottom <= geometry!.scrollBottom + 1, true);
            assertEquals(geometry!.dayBottom <= geometry!.sheetBottom + 1, true);
        },
    );

    await runE2eStep(
        "mobile density and accessibility invariants across settings and apps",
        async () => {
            const { page: touchPage, context: touchContext } = await harness
                .newPage({
                    colorScheme: "light",
                    hasTouch: true,
                    viewport: { width: 390, height: 844 },
                });
            await authenticateContext(touchContext, app, user);
            await visit("/settings/general", touchPage);
            const selectTrigger = touchPage.locator(
                '[data-slot="select-trigger"]',
            ).first();
            await selectTrigger.waitFor({ state: "visible" });
            const segmented = touchPage.locator(
                '[data-slot="radio-group"][data-variant="segmented"]',
            ).first();
            const detailsToggle = touchPage.locator(
                '[data-testid="home-masthead-details-toggle"]',
            );

            const selectBox = await selectTrigger.boundingBox();
            const selectFont = await selectTrigger.evaluate((el) =>
                getComputedStyle(el).fontSize
            );
            const segmentedBox = await segmented.boundingBox();
            const detailsBox = await detailsToggle.boundingBox();
            const detailsHit = await hitSize(detailsToggle);

            assert(
                selectBox && selectBox.height <= 38,
                `SelectTrigger height ${selectBox?.height}`,
            );
            assertEquals(selectFont, "14px");
            assert(
                segmentedBox && selectBox &&
                    Math.abs(selectBox.height - segmentedBox.height) <= 4,
                `SelectTrigger=${selectBox?.height} vs Segmented=${segmentedBox?.height}`,
            );
            assert(
                detailsBox && selectBox &&
                    detailsBox.height < selectBox.height &&
                    detailsHit.height >= 44,
                `button--sm box=${JSON.stringify(detailsBox)} hit=${
                    JSON.stringify(detailsHit)
                } select=${selectBox?.height}`,
            );

            // Check positioning context for touch-target controls
            const nonStatic = await detailsToggle.evaluate((el) =>
                getComputedStyle(el).position !== "static"
            );
            assertEquals(nonStatic, true);

            // WCAG 1.4.4: 150% root font-size does not clip SelectTrigger or Input
            await touchPage.evaluate(() => {
                document.documentElement.style.fontSize = "150%";
            });
            const selectScaled = await selectTrigger.evaluate((el) => ({
                height: el.getBoundingClientRect().height,
                scrollHeight: el.scrollHeight,
                clientHeight: el.clientHeight,
            }));
            assert(
                selectScaled.height > (selectBox?.height ?? 0) &&
                    selectScaled.scrollHeight <= selectScaled.clientHeight + 1,
                `SelectTrigger clipped at 150%: ${
                    JSON.stringify(selectScaled)
                }`,
            );
            await touchPage.evaluate(() => {
                document.documentElement.style.fontSize = "";
            });

            // Open Select menu and verify vertical menu item height >= 38px
            await selectTrigger.click();
            const menuItem = touchPage.locator('[data-slot="select-item"]')
                .first();
            await menuItem.waitFor({ state: "visible" });
            const menuItemBox = await menuItem.boundingBox();
            assert(
                menuItemBox && menuItemBox.height >= 38,
                `menu item height ${menuItemBox?.height}`,
            );
            await touchPage.keyboard.press("Escape");

            // Apps window: search input and more button align in height and stay compact
            await touchPage.goto(origin + "/?view=apps");
            await touchPage.locator('[data-library-view="apps"]').waitFor({
                state: "visible",
            });
            const appsSearch = touchPage.locator(
                '.library-apps-controls .cn-input[data-variant="search"]',
            );
            const appsMore = touchPage.locator('[data-apps-action="more"]');
            await appsSearch.waitFor({ state: "visible" });
            const searchBox = await appsSearch.boundingBox();
            const moreBox = await appsMore.boundingBox();
            assert(
                searchBox && moreBox &&
                    searchBox.height <= 38 &&
                    Math.abs(searchBox.height - moreBox.height) <= 1,
                `apps search=${searchBox?.height} vs more=${moreBox?.height}`,
            );
            const appsOverflow = await touchPage.evaluate(() =>
                document.documentElement.scrollWidth >
                    document.documentElement.clientWidth
            );
            assertEquals(appsOverflow, false);

            // WCAG 1.4.4 on Input at 150%
            await touchPage.evaluate(() => {
                document.documentElement.style.fontSize = "150%";
            });
            const inputScaled = await appsSearch.evaluate((el) => ({
                height: el.getBoundingClientRect().height,
                scrollHeight: el.scrollHeight,
                clientHeight: el.clientHeight,
            }));
            assert(
                inputScaled.height > (searchBox?.height ?? 0) &&
                    inputScaled.scrollHeight <= inputScaled.clientHeight + 1,
                `apps search input clipped at 150%: ${
                    JSON.stringify(inputScaled)
                }`,
            );
        },
    );
});
