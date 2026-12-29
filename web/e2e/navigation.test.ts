import { runE2eStep } from "./helpers/step.ts";
import { test } from "vitest";
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { eq } from "drizzle-orm";
import type { BrowserContext, Locator, Page } from "playwright";
import { users } from "../../src/db/schema.ts";
import { accelerateTransitions } from "./helpers/browser.ts";
import { userMenuTrigger } from "./helpers/dock.ts";
import {
    authenticateContext,
    openE2eHarness,
} from "./helpers/production-app.ts";
import { openSettings } from "./helpers/settings.ts";

// React Router starts a view transition for each `viewTransition` navigation.
function trackViewTransitions(context: BrowserContext) {
    return context.addInitScript(() => {
        const start = document.startViewTransition.bind(document);
        let count = 0;
        let finished: Promise<void> = Promise.resolve();
        Object.defineProperty(globalThis, "viewTransitionCount", {
            get: () => count,
        });
        Object.defineProperty(globalThis, "viewTransitionFinished", {
            get: () => finished,
        });
        document.startViewTransition = (
            ...args: Parameters<Document["startViewTransition"]>
        ) => {
            count += 1;
            const transition = start(...args);
            finished = transition.finished;
            return transition;
        };
    });
}

async function viewTransitions(page: Page, expected: number): Promise<number> {
    await page.waitForFunction(
        (count) => Reflect.get(globalThis, "viewTransitionCount") >= count,
        expected,
    );
    return page.evaluate(async () => {
        await Reflect.get(globalThis, "viewTransitionFinished");
        return Reflect.get(globalThis, "viewTransitionCount") as number;
    });
}

const waitForTheme = (page: Page, theme: "light" | "dark") =>
    page.waitForFunction(
        (expected) => document.documentElement.dataset.theme === expected,
        theme,
    );

const settingsNav = (page: Page) => page.locator('[data-nav="settings"]');
const adminNav = (page: Page) => page.locator('[data-nav="admin"]');
const link = (scope: Page | Locator, name: string | RegExp) =>
    scope.getByRole(
        "link",
        typeof name === "string" ? { name, exact: true } : { name },
    );
const heading1 = (page: Page, name: string) =>
    page.getByRole("heading", { level: 1, name, exact: true });
const headingsAt = (scope: Page | Locator, level: number) =>
    scope.getByRole("heading", { level }).allTextContents();

async function clickUserMenuItem(
    page: Page,
    item: "settings" | "account" | "trash" | "admin" | "logout",
) {
    await userMenuTrigger(page).click();
    await page.locator(`[data-user-menu-item="${item}"]`).click();
}

async function assertWithinWidth(
    locator: Locator,
    maxWidth: number,
    label: string,
) {
    const box = await locator.boundingBox();
    assertEquals(
        !!box && box.x >= 0 && box.x + box.width <= maxWidth,
        true,
        label,
    );
}

async function assertNotFoundPage(
    page: Page,
    origin: string,
    path: string,
    back?: { label: string; to: string },
) {
    await page.locator('[data-page="not-found"]').waitFor();
    assertEquals(
        (await page.locator("main:visible").last().getByRole("link")
            .allTextContents()).map((l) => l.trim()),
        back ? ["返回首页", back.label] : ["返回首页"],
        `${path} actions`,
    );
    if (back) {
        assertEquals(
            await page.locator(`[data-page="not-found"] a[href="${back.to}"]`)
                .count(),
            1,
            `${path} back target`,
        );
    }
    const column = await page.locator(".narrow-form").evaluate((el) => {
        const rect = el.getBoundingClientRect();
        return {
            width: rect.width,
            max: parseFloat(
                getComputedStyle(el).getPropertyValue("--layout-auth-max"),
            ),
            offCenter: Math.abs(
                rect.left + rect.width / 2 -
                    document.documentElement.clientWidth / 2,
            ),
        };
    });
    assert(column.width <= column.max, `${path} narrow column`);
    assert(column.offCenter < 1, `${path} centered column`);
    await page.locator('[data-page="not-found"] a[href="/"]').click();
    await page.waitForURL(origin + "/");
}

// Run with deno task test:routing; the task builds the real production frontend.
test("production navigation contracts", async () => {
    await using harness = await openE2eHarness({
        domOnly: true,
        app: { tempPrefix: "searcher_navigation_" },
    });
    const { origin, app } = harness;
    const { context, page } = await harness.newPage({
        colorScheme: "light",
        reducedMotion: "reduce",
    });
    const initialTransitions = await accelerateTransitions(page);
    const username = "navigation_user";
    const password = "Navigation-test-password-28";

    const at = (path: string, target: Page = page) =>
        target.waitForURL(origin + path);

    async function visit(path: string, target: Page = page) {
        const res = await target.goto(origin + path, {
            waitUntil: "domcontentloaded",
        });
        assertEquals(res?.status(), 200, path);
        await target.locator("main:visible").last().waitFor();
    }

    async function assertHomeHeading(identity: "guest" | "user" | "admin") {
        const main = page.locator("main.home");
        await main.waitFor();
        assertEquals(await headingsAt(main, 1), ["Searcher"], identity);
    }

    async function submitAuth(
        target: Page,
        user: string,
        displayName?: string,
    ) {
        await target.locator("#auth-username").fill(user);
        if (displayName !== undefined) {
            await target.locator("#auth-display-name").fill(displayName);
        }
        await target.locator("#auth-password").fill(password);
        await target.locator('form button[type="submit"]').click();
    }

    async function signOut(target: Page = page) {
        await clickUserMenuItem(target, "logout");
        await target.locator('a[href^="/login"]').waitFor();
    }

    const entries = async (target: Page) =>
        await settingsNav(target).getByRole("link").evaluateAll((els) =>
            els.map((el) =>
                (el.getAttribute("aria-label") ?? el.textContent ?? "")
                    .trim()
            )
        );
    const withAccount = [
        "账户",
        "通用",
        "外观",
        "AI",
        "数据",
        "快捷键",
    ];

    async function verifyAdminTabs(tabs: ReadonlyArray<[string, string]>) {
        for (const [path, label] of tabs) {
            await visit(path);
            const active = link(adminNav(page), label);
            await active.waitFor();
            assertEquals(await active.getAttribute("aria-current"), "page");
            assertEquals((await page.reload())?.status(), 200);
        }
    }

    await runE2eStep(
        "settings direct-entry, refresh, canonicalization and one-step Back",
        async () => {
            const sections: ReadonlyArray<[string, string]> = [
                ["/settings", "通用"],
                ["/settings/general", "通用"],
                ["/settings/appearance", "外观"],
                ["/settings/ai", "AI"],
                ["/settings/data", "数据"],
                ["/settings/shortcuts", "快捷键"],
            ];
            for (const [path, heading] of sections) {
                await visit(path);
                await page.getByRole("heading", { name: heading, exact: true })
                    .first().waitFor();
                assertEquals(await headingsAt(page, 1), [heading]);
                assertEquals(
                    await link(settingsNav(page), heading).getAttribute(
                        "aria-current",
                    ),
                    "page",
                );
                assertEquals((await page.reload())?.status(), 200);
                await page.getByRole("heading", { name: heading, exact: true })
                    .first().waitFor();
                if (path === "/settings") {
                    await settingsNav(page).waitFor();
                    assertEquals(await entries(page), withAccount.slice(1));
                }
                if (path === "/settings/data") {
                    await page.locator('[data-settings-status="guest"]')
                        .waitFor();
                    assertEquals(
                        await page.locator('[data-settings-status="synced"]')
                            .count(),
                        0,
                    );
                    assertEquals(
                        await page.locator('a[href="/design-lab"]').count(),
                        0,
                    );
                    assertEquals(
                        await page.locator("[data-portability-section]").count(),
                        0,
                    );
                }
            }

            await visit("/");
            const search = page.locator("#search-query");
            await search.fill("/快捷键");
            await page.locator('[data-omnibox-kind="command"]').first()
                .waitFor();
            await search.press("ArrowDown");
            await search.press("Enter");
            await at("/settings/shortcuts");
            await page.goBack();
            await at("/");

            await search.click();
            await search.fill("/settings");
            await page.locator('[data-omnibox-kind="command"]').first().click();
            await at("/settings");
            for (const label of ["外观", "AI", "数据", "快捷键"]) {
                await link(settingsNav(page), label).click();
            }
            await at("/settings/shortcuts");
            await page.goBack();
            await at("/");

            await visit("/settings/search");
            await heading1(page, "通用").waitFor();
            assertEquals(page.url(), origin + "/settings/search");
            assertEquals(
                await link(page, "设置").count(),
                1,
                "pages other than home keep the settings link",
            );
        },
    );

    await runE2eStep(
        "anonymous device appearance survives reload without an account",
        async () => {
            await visit("/settings/appearance");
            await page.locator('[data-theme-option="light"]').click();
            await waitForTheme(page, "light");

            await page.locator('[data-topbar-action="home"]').click();
            await at("/");
            await page.locator("main.home").waitFor();

            await page.reload();
            await assertHomeHeading("guest");
            await waitForTheme(page, "light");
        },
    );

    await runE2eStep(
        "unknown pages and workspace children render the same recoverable 404 in a narrow column",
        async () => {
            const settingsBack = { label: "返回设置", to: "/settings" };
            const adminBack = { label: "返回管理后台", to: "/admin" };
            const cases: Array<
                [path: string, back?: { label: string; to: string }]
            > = [
                ["/missing"],
                ["/settings/nope", settingsBack],
                ["/settings/ai/extra", settingsBack],
                ["/settings/shortcuts/extra", settingsBack],
                ["/admin/nope", adminBack],
                ["/admin/users/extra", adminBack],
            ];
            for (const [path, back] of cases) {
                await visit(path);
                await assertNotFoundPage(page, origin, path, back);
            }
        },
    );

    await runE2eStep(
        "register after a guest CTA retains destination through auth mode switching",
        async () => {
            await visit("/trash?filter=documents");
            await link(page.locator("main"), "登录").click();
            for (const label of ["注册", "登录", "注册"]) {
                await link(page, label).click();
            }
            assertStringIncludes(
                page.url(),
                "next=%2Ftrash%3Ffilter%3Ddocuments",
            );
            await submitAuth(page, username, "Navigation Test");
            await at("/trash?filter=documents");
        },
    );

    await runE2eStep(
        "account appearance survives reload and syncs without leaking on logout or expiry",
        async () => {
            await visit("/settings/appearance");
            await page.locator(".user-avatar-badge").waitFor();

            await Promise.all([
                page.waitForResponse((r) =>
                    r.url().endsWith("/api/preferences") &&
                    r.request().method() === "PATCH" && r.ok()
                ),
                page.locator('[data-theme-option="dark"]').click(),
            ]);
            await page.reload();
            await waitForTheme(page, "dark");

            await harness.withPage({ colorScheme: "light" }, async (remote) => {
                await visit("/login", remote);
                await submitAuth(remote, username);
                await at("/", remote);
                await waitForTheme(remote, "dark");
                await remote.locator("main.home").waitFor();
            });

            await signOut();
            await waitForTheme(page, "light");

            await visit("/register");
            await submitAuth(page, username + "_other", "Other account");
            await at("/");
            await signOut();

            await visit("/login");
            await submitAuth(page, username);
            await at("/");
            await page.locator("main.home").waitFor();

            await context.clearCookies();
            const nav = await openSettings(page);
            await link(nav, "AI").click();
            await link(page, "登录").first().waitFor();
            await waitForTheme(page, "light");

            await visit("/");
            await page.locator("main.home").waitFor();
        },
    );

    await runE2eStep(
        "login restores ask, trash and account queries; direct and external next return home",
        async () => {
            const guarded: ReadonlyArray<string> = [
                "/ask?q=foo",
                "/trash?filter=documents",
                "/account?section=password",
            ];
            for (const path of guarded) {
                await context.clearCookies();
                await visit(path);
                await link(page.locator("main"), "登录").click();
                await submitAuth(page, username);
                await at(path);
            }
            for (
                const path of [
                    "/login",
                    "/login?next=https%3A%2F%2Fevil.example",
                    "/login?next=%2F%2Fevil.example",
                    "/login?next=%2Fsafe%2F..%2F%2Fevil.example",
                ]
            ) {
                await context.clearCookies();
                await visit(path);
                await submitAuth(page, username);
                await at("/");
            }
        },
    );

    await runE2eStep(
        "settings data tab hides the Design Lab entry from regular users",
        async () => {
            await visit("/settings/data");
            await page.locator("[data-portability-section]").waitFor();
            await page.locator('a[href="/trash"]').first().waitFor();
            assertEquals(
                await page.locator('[data-settings-status="synced"]').count(),
                1,
            );
            assertEquals(
                await page.locator('a[href="/design-lab"]').count(),
                0,
            );
        },
    );

    await runE2eStep(
        "account page joins the settings shell for signed-in users and stays out of the guest list",
        async () => {
            const nav = settingsNav(page);
            const accountLink = link(nav, "账户");
            const accountHeading = heading1(page, "账户");
            await visit("/account");
            await accountLink.waitFor();
            assertEquals(await entries(page), withAccount);
            assertEquals(
                await accountLink.getAttribute("aria-current"),
                "page",
            );
            assertEquals(await headingsAt(page, 1), ["账户"]);
            assertEquals(
                await page.locator(".settings-back").isVisible(),
                false,
            );
            assertEquals(
                await page.locator(
                    '.top-actions [data-topbar-action="settings"]',
                )
                    .count(),
                0,
                "signed-in desktops keep only theme and identity in the top bar",
            );
            await nav.locator('a[href="/settings/appearance"]').click();
            await at("/settings/appearance");
            await heading1(page, "外观").waitFor();
            assertEquals(await accountLink.getAttribute("aria-current"), null);
            await accountLink.click();
            await at("/account");
            await accountHeading.waitFor();
            assertEquals(
                await accountLink.getAttribute("aria-current"),
                "page",
            );

            await visit("/");
            await assertHomeHeading("user");
            await clickUserMenuItem(page, "account");
            await at("/account");
            await accountHeading.waitFor();
            await nav.locator('a[href="/settings/shortcuts"]').click();
            await at("/settings/shortcuts");
            await page.goBack();
            await at("/");

            await page.setViewportSize({ width: 390, height: 844 });
            try {
                await visit("/settings");
                await accountLink.waitFor();
                assertEquals(await entries(page), withAccount);
                await accountLink.click();
                await at("/account");
                await accountHeading.waitFor();
                assertEquals(await nav.isVisible(), false);
                const back = page.locator(".settings-back");
                await back.waitFor();
                await back.click();
                await at("/settings");
                await nav.waitFor();
            } finally {
                await page.setViewportSize({ width: 1280, height: 720 });
            }

            await harness.withPage({}, async (guest) => {
                await visit("/account", guest);
                await heading1(guest, "账户").waitFor();
                await link(guest.locator("main"), "登录").waitFor();
                assertEquals(await entries(guest), withAccount.slice(1));
            });
        },
    );

    await runE2eStep(
        "top-level navigations start a view transition; settings navigation stays in its shell",
        async () => {
            // Only this step inspects view-transition counts and completion.
            await initialTransitions.detach();
            await page.emulateMedia({ reducedMotion: "no-preference" });
            await trackViewTransitions(context);
            const nav = settingsNav(page);

            await visit("/trash");
            await openSettings(page);
            assertEquals(
                await viewTransitions(page, 0),
                0,
                "desktop window switch",
            );
            for (const label of ["外观", "账户"]) {
                await link(nav, label).click();
                await heading1(page, label).waitFor();
            }
            assertEquals(
                await viewTransitions(page, 0),
                0,
                "settings navigation",
            );
            await visit("/admin");
            assertEquals(await headingsAt(page, 1), ["管理后台"]);
            assertEquals(await headingsAt(page, 2), ["无权访问"]);
            assertEquals(
                await page.getByRole("heading", { level: 3 }).count(),
                0,
            );
            await openSettings(page);
            assertEquals(
                await viewTransitions(page, 0),
                0,
                "window route from full page",
            );
            await page.locator('[data-topbar-action="home"]').click();
            await at("/");
            await page.locator("main.home").waitFor();
            assertEquals(await viewTransitions(page, 1), 1, "home wordmark");

            await harness.withPage({}, async (guest, guestContext) => {
                await trackViewTransitions(guestContext);
                await visit("/", guest);
                await link(guest, "设置").click();
                await at("/settings", guest);
                await settingsNav(guest).waitFor();
                assertEquals(
                    await viewTransitions(guest, 0),
                    0,
                    "desktop guest settings window",
                );
                const cases: ReadonlyArray<
                    [string, string, string, () => Promise<void>, string]
                > = [
                    [
                        "/missing",
                        "返回首页",
                        "/",
                        () => guest.locator("main.home").waitFor(),
                        "404 home link",
                    ],
                    [
                        "/login",
                        "注册",
                        "/register",
                        () => guest.locator("#auth-display-name").waitFor(),
                        "auth mode link",
                    ],
                ];
                for (const [from, label, to, ready, desc] of cases) {
                    await visit(from, guest);
                    await link(guest, label).click();
                    await at(to, guest);
                    await ready();
                    assertEquals(await viewTransitions(guest, 1), 1, desc);
                }
            });
        },
    );

    await runE2eStep(
        "admin exact children, tab Back and AI Provider workspace entry",
        async () => {
            await page.emulateMedia({ reducedMotion: "reduce" });
            await accelerateTransitions(page);
            await app.store.run((db) =>
                db.update(users).set({ role: "admin" }).where(
                    eq(users.username, username),
                ).run()
            );
            const [user] = await app.store.run((db) =>
                db.select().from(users).where(eq(users.username, username))
                    .limit(1).all()
            );
            await authenticateContext(context, app, user);

            await visit("/admin/overview");
            await at("/admin");

            const nonUserTabUserRequests: string[] = [];
            page.on("request", (req) => {
                if (req.url().includes("/api/admin/users")) {
                    nonUserTabUserRequests.push(req.url());
                }
            });
            await verifyAdminTabs([
                ["/admin", "概览"],
                ["/admin/settings", "设置"],
                ["/admin/audit", "审计"],
                ["/admin/backup", "备份"],
            ]);
            assertEquals(
                nonUserTabUserRequests,
                [],
                "non-users admin tabs should not fetch /api/admin/users",
            );
            await verifyAdminTabs([["/admin/users", "用户"]]);
            await runE2eStep(
                "admin dialog keyboard close restores focus to its opener",
                async () => {
                    const opener = page.locator('[data-admin-user-action="reset"]')
                        .first();
                    const handle = await opener.elementHandle();
                    assertEquals(handle !== null, true);
                    await opener.click();
                    const dialog = page.getByRole("dialog");
                    await dialog.waitFor();
                    try {
                        await page.keyboard.press("Escape");
                        await dialog.waitFor({ state: "hidden" });
                        await page.waitForFunction(
                            (el) => document.activeElement === el,
                            handle,
                        );
                        assertEquals(
                            await opener.evaluate((el) =>
                                document.activeElement === el
                            ),
                            true,
                        );
                    } finally {
                        await handle?.dispose();
                    }
                },
            );

            await visit("/");
            await assertHomeHeading("admin");
            await clickUserMenuItem(page, "admin");
            for (const label of ["用户", "设置", "审计", "备份"]) {
                await link(adminNav(page), label).click();
            }
            await at("/admin/backup");
            await page.goBack();
            await at("/");

            await visit("/admin");
            await link(page, /^配置 AI 服务商/).click();
            await at("/settings/ai");
            await page.goBack();
            await at("/admin");
        },
    );

    await runE2eStep(
        "settings data tab shows the Design Lab entry to admins",
        async () => {
            await visit("/settings/data");
            await page.locator('a[href="/design-lab"]').click();
            await at("/design-lab");
        },
    );

    await runE2eStep(
        "mobile settings back link and admin navigation remain within viewport",
        async () => {
            await page.setViewportSize({ width: 320, height: 800 });
            await visit("/settings/data");
            const back = page.locator(".settings-back");
            await back.waitFor();
            await assertWithinWidth(back, 320, "Settings back link");
            await back.click();
            await at("/settings");
            await settingsNav(page).waitFor();

            await visit("/admin/backup");
            const nav = adminNav(page);
            await nav.waitFor();
            await assertWithinWidth(nav, 320, "/admin/backup");
            await assertWithinWidth(
                nav.locator('a[href="/admin/backup"]'),
                320,
                "last admin tab within viewport",
            );
            assertEquals(
                await nav.evaluate((el) => ({
                    start: el.hasAttribute("data-overflow-start"),
                    end: el.hasAttribute("data-overflow-end"),
                })),
                { start: false, end: false },
            );
            await nav.locator('a[href="/admin"]').click();
            await at("/admin");
        },
    );
});
