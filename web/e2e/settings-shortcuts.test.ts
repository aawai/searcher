import { runE2eStep } from "./helpers/step.ts";
import { test } from "vitest";
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import type { Page } from "playwright";
import { assertNoHorizontalOverflow } from "./helpers/browser.ts";
import { openE2eHarness } from "./helpers/production-app.ts";

const PLATFORM_CASES = [
    {
        platform: "mac",
        userAgent:
            "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
        keycaps: ["⌘ K", "⌘ ⇧ X", "⌘ Enter", "/g"],
        exactKeycap: "⌘ .",
        srIncludes: ["Command K", "Command Shift X", "快捷命令：/g"],
        exactSr: "快捷键：Command .",
        sections: [] as readonly {
            heading: string;
            texts: readonly string[];
        }[],
    },
    {
        platform: "other",
        userAgent:
            "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
        keycaps: ["Ctrl + K", "Ctrl + Shift + X", "Ctrl + Enter"],
        exactKeycap: "Ctrl + .",
        srIncludes: ["Ctrl + K", "Ctrl + Shift + X"],
        exactSr: "快捷键：Ctrl + .",
        sections: [
            {
                heading: "全局",
                texts: [
                    "首页 · 输入文字时不触发",
                    "文档正文中用于插入链接",
                ],
            },
            {
                heading: "文档编辑",
                texts: ["插入链接"],
            },
        ],
    },
] as const;

test("production settings shortcuts contracts", async () => {
    await using harness = await openE2eHarness({
        domOnly: true,
        app: { tempPrefix: "searcher_shortcuts_test_" },
    });
    const { page } = await harness.newPage({ colorScheme: "light", reducedMotion: "reduce" });

    async function visit(path: string, target: Page = page) {
        const response = await target.goto(harness.origin + path);
        assertEquals(response?.status(), 200, path);
        await target.locator("main").waitFor();
    }

    await runE2eStep(
        "guest direct access, active tab state, and refresh persistence",
        async () => {
            await visit("/settings/shortcuts");
            // e2e-copy-ok: verifies shortcuts page h1 heading contract
            const heading = page.getByRole("heading", {
                level: 1,
                name: "快捷键",
                exact: true,
            });
            await heading.waitFor({ state: "visible" });
            assertEquals(
                await page.getByRole("heading", { level: 1 }).allTextContents(),
                ["快捷键"],
            );
            assertEquals(
                await page.getByRole("heading", { level: 2 }).allTextContents(),
                [
                    "全局",
                    "搜索",
                    "AI",
                    "文档编辑",
                    "快捷命令",
                ],
            );
            assertEquals(
                await page.getByRole("heading", { level: 3 }).count(),
                0,
            );

            const navLink = page.locator(
                '[data-nav="settings"] a[href="/settings/shortcuts"]',
            );
            assertEquals(await navLink.getAttribute("aria-current"), "page");

            const reloadResponse = await page.reload();
            assertEquals(reloadResponse?.status(), 200);
            await heading.waitFor({ state: "visible" });
            assertEquals(
                await page.getByRole("heading", { level: 1 }).allTextContents(),
                ["快捷键"],
            );
        },
    );

    await runE2eStep(
        "settings 404 for unknown shortcut routes and recovery",
        async () => {
            for (
                const badPath of [
                    "/settings/shortcuts/extra",
                    "/settings/shortcuts-fake",
                ]
            ) {
                await visit(badPath);
                await page.locator('[data-page="not-found"]').waitFor({
                    state: "visible",
                });
                await page.locator('[data-page="not-found"] a[href="/"]')
                    .click();
                await page.waitForURL(harness.origin + "/");
            }
        },
    );

    await runE2eStep(
        "macOS and other platform keycaps and screen reader accessibility",
        async () => {
            for (const spec of PLATFORM_CASES) {
                await harness.withPage(
                    { userAgent: spec.userAgent, reducedMotion: "reduce" },
                    async (target) => {
                        await visit("/settings/shortcuts", target);
                        await target.locator(
                            `.settings-shortcuts[data-platform="${spec.platform}"]`,
                        ).waitFor();

                        const keycaps = await target.locator(
                            ".settings-shortcut-keycap",
                        ).allTextContents();
                        for (const text of spec.keycaps) {
                            assert(keycaps.some((item) => item.includes(text)));
                        }
                        assert(keycaps.includes(spec.exactKeycap));

                        const srTexts = await target.locator(
                            ".settings-shortcuts .sr-only",
                        ).allTextContents();
                        for (const text of spec.srIncludes) {
                            assert(srTexts.some((item) => item.includes(text)));
                        }
                        assert(srTexts.includes(spec.exactSr));

                        for (const section of spec.sections) {
                            const group = target.locator(".settings-group")
                                .filter({
                                    has: target.getByRole("heading", {
                                        name: section.heading,
                                        exact: true,
                                    }),
                                });
                            const body = await group.innerText();
                            for (const text of section.texts) {
                                assertStringIncludes(body, text);
                            }
                        }
                    },
                );
            }
        },
    );

    await runE2eStep(
        "responsive geometry across 390 / 768 / 1440 widths and light/dark themes without horizontal overflow",
        async () => {
            await visit("/settings/shortcuts");
            for (const width of [390, 768, 1440]) {
                for (const theme of ["light", "dark"] as const) {
                    await page.setViewportSize({ width, height: 900 });
                    await page.evaluate((nextTheme) => {
                        if (nextTheme === "dark") {
                            document.documentElement.setAttribute(
                                "data-theme",
                                "dark",
                            );
                        } else {
                            document.documentElement.removeAttribute(
                                "data-theme",
                            );
                        }
                        const { promise, resolve } = Promise.withResolvers<
                            void
                        >();
                        requestAnimationFrame(() => resolve());
                        return promise;
                    }, theme);

                    await assertNoHorizontalOverflow(
                        page,
                        `width ${width}px (${theme})`,
                    );
                    const panelOverflow = await page.locator(".settings-panel")
                        .evaluate((el) => el.scrollWidth > el.clientWidth + 1);
                    assertEquals(
                        panelOverflow,
                        false,
                        `Settings panel horizontal overflow detected at width ${width}px in ${theme} theme`,
                    );
                }
            }
        },
    );
});
