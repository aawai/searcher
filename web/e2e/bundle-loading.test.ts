import { runE2eStep } from "./helpers/step.ts";
import { test } from "vitest";
import { assert, assertEquals } from "@std/assert";
import type { Page } from "playwright";
import {
    collectStaticClosure,
    type ManifestChunk,
    readProductionManifest,
} from "./helpers/manifest.ts";
import { ensureSidebarOpen, libraryWindow } from "./helpers/library.ts";
import { choosePreset, DESKTOP } from "./helpers/window-geometry.ts";
import {
    type E2eHarness,
    openAuthenticatedPage,
    openE2eHarness,
} from "./helpers/production-app.ts";

function navigateClientSide(page: Page, path: string): Promise<void> {
    // Guests have no AI link: navigate client-side like a router link would.
    return page.evaluate((target) => {
        globalThis.history.pushState({}, "", target);
        globalThis.dispatchEvent(new PopStateEvent("popstate"));
    }, path);
}

/** Uncached, SW-blocked isolated page that tracks `/assets/*.js` requests. */
async function openIsolatedPage(harness: E2eHarness) {
    const context = await harness.newContext({
        serviceWorkers: "block",
    });
    const page = await context.newPage();
    const client = await context.newCDPSession(page);
    await client.send("Network.setCacheDisabled", { cacheDisabled: true });
    const jsRequests: string[] = [];
    page.on("request", (req) => {
        const url = req.url();
        if (
            url.startsWith(harness.origin + "/assets/") && url.endsWith(".js")
        ) {
            jsRequests.push(url.replace(harness.origin + "/", ""));
        }
    });
    return {
        page,
        jsRequests,
        async [Symbol.asyncDispose]() {
            await client.detach();
            await context.close();
        },
    };
}

test("production bundle loading and route isolation contracts", async () => {
    const manifest = await readProductionManifest();
    const entryKey = Object.keys(manifest).find((k) => manifest[k].isEntry);
    assert(entryKey, "Manifest must contain an entry chunk");

    // Guests enable the botanical illustration by default ("auto"), so its lazy
    // canvas chunk, static imports, and at most one dynamically imported species
    // chunk may load on the initial home visit; other species must remain lazy.
    const botanicalKey = Object.keys(manifest).find((k) =>
        manifest[k].src?.includes("BotanicalSceneCanvas")
    );
    const closureRoots = botanicalKey ? [entryKey, botanicalKey] : [entryKey];
    const initialFiles = new Set(
        [...collectStaticClosure(manifest, closureRoots).files].filter((f) =>
            f.endsWith(".js")
        ),
    );

    const botanicalSpeciesFiles = new Set<string>();
    if (botanicalKey) {
        const { keys } = collectStaticClosure(manifest, [botanicalKey]);
        for (const k of keys) {
            for (const dyn of manifest[k]?.dynamicImports ?? []) {
                const dynChunk = manifest[dyn];
                if (
                    dynChunk?.src?.includes("botanical/species/") &&
                    dynChunk.file.endsWith(".js")
                ) botanicalSpeciesFiles.add(dynChunk.file);
            }
        }
    }
    assert(
        botanicalSpeciesFiles.size >= 2,
        "Botanical species must be code-split into separate dynamic chunks",
    );

    await using harness = await openE2eHarness({
        app: { tempPrefix: "searcher_bundle_e2e_" },
    });
    const { origin } = harness;

    await runE2eStep(
        "Scenario 1: Home page initial load only requests initial static graph",
        async () => {
            await using isolated = await openIsolatedPage(harness);
            const { page, jsRequests } = isolated;
            const res = await page.goto(origin + "/");
            assertEquals(res?.status(), 200);
            await page.locator("main").waitFor();
            await page.locator(".topbar").waitFor();

            const requestedSpeciesFiles = new Set<string>();
            for (const reqFile of jsRequests) {
                if (botanicalSpeciesFiles.has(reqFile)) {
                    requestedSpeciesFiles.add(reqFile);
                    continue;
                }
                assert(
                    initialFiles.has(reqFile),
                    `Initial home visit requested unexpected JS file: ${reqFile}`,
                );
            }
            assert(
                requestedSpeciesFiles.size <= 1,
                `Initial home visit must load at most one botanical species chunk, got: ${
                    [...requestedSpeciesFiles].join(", ")
                }`,
            );

            const forbidden: Array<[string, (c: ManifestChunk) => boolean]> = [
                ["AskPage chunk", (c) => Boolean(c.src?.includes("AskPage"))],
                ["assistant-vendor", (c) => c.name === "assistant-vendor"],
                ["markdown-vendor", (c) => c.name === "markdown-vendor"],
                [
                    "DesignLab chunk",
                    (c) => Boolean(c.src?.includes("DesignLab")),
                ],
                [
                    "AdminPage chunk",
                    (c) => Boolean(c.src?.includes("AdminPage")),
                ],
            ];
            for (const [label, match] of forbidden) {
                const file = Object.values(manifest).find(match)?.file;
                if (file) {
                    assert(
                        !jsRequests.includes(file),
                        `${label} must not load on /`,
                    );
                }
            }
        },
    );

    await runE2eStep(
        "Scenario 2: Suspense observable fallback & SPA navigation to Ask without full reload",
        async () => {
            await using isolated = await openIsolatedPage(harness);
            const { page } = isolated;
            let documentRequests = 0;
            page.on("request", (req) => {
                if (req.resourceType() === "document") documentRequests++;
            });

            await page.goto(origin + "/");
            await page.locator(".topbar").waitFor();
            assertEquals(documentRequests, 1, "Initial document request count");

            const { promise: delayPromise, resolve: releaseDelay } = Promise
                .withResolvers<void>();
            await page.route("**/assets/AskPage-*.js", async (route) => {
                await delayPromise;
                await route.continue();
            });

            await navigateClientSide(page, "/ask");
            assert(
                await page.locator(".topbar").isVisible(),
                "Topbar must remain visible during route chunk loading",
            );
            assert(
                await page.locator(
                    '.wordmark-small[data-topbar-action="home"]',
                ).isVisible(),
                "Wordmark must remain visible during route chunk loading",
            );
            await page.waitForURL(origin + "/ask");

            releaseDelay();
            await page.locator(".ask-workspace, main, [data-archetype]")
                .first().waitFor();
            await page.locator('[data-testid="route-loading-fallback"]')
                .waitFor({ state: "hidden" });
            assertEquals(
                documentRequests,
                1,
                "SPA navigation must not perform a full document reload",
            );
        },
    );

    await runE2eStep(
        "Scenario 3: Direct visit to async routes resolves Suspense",
        async () => {
            for (const path of ["/ask", "/settings", "/design-lab", "/login"]) {
                await using isolated = await openIsolatedPage(harness);
                const { page } = isolated;
                const response = await page.goto(origin + path);
                assertEquals(
                    response?.status(),
                    200,
                    `Direct visit to ${path} status`,
                );
                await page.locator(".topbar").waitFor();
                await page.locator("main, [data-archetype], .narrow-form")
                    .first().waitFor();
                assertEquals(
                    await page.locator('[data-testid="route-error-boundary"]')
                        .count(),
                    0,
                    `Direct visit to ${path} must not trigger error boundary`,
                );
            }
        },
    );

    await runE2eStep(
        "Scenario 4: Lazy route chunk failure caught by RouteErrorBoundary with recovery",
        async () => {
            await using isolated = await openIsolatedPage(harness);
            const { page } = isolated;
            await page.goto(origin + "/");
            await page.locator(".topbar").waitFor();

            await page.route("**/assets/AskPage-*.js", (route) => {
                route.fulfill({ status: 404, body: "Not found" });
            });
            await navigateClientSide(page, "/ask");

            const boundary = page.locator(
                '[data-testid="route-error-boundary"]',
            );
            await boundary.waitFor({ timeout: 4000 });
            const errorAlert = await page.locator('[role="alert"]').first()
                .innerText();
            assert(
                errorAlert.includes("页面资源加载失败") ||
                    errorAlert.includes("加载失败"),
                "Error boundary must show page loading failure message",
            );
            assert(
                await page.locator(".topbar").isVisible(),
                "Topbar must remain visible during route chunk failure",
            );

            await page.locator('.wordmark-small[data-topbar-action="home"]')
                .click();
            await boundary.waitFor({ state: "detached" });
            await page.locator(".hero, form.search-form").first().waitFor();
            assertEquals(
                await boundary.count(),
                0,
                "Error boundary must clear when navigating to Home",
            );
        },
    );

    await runE2eStep(
        "A failed shell chunk outside the outlet shows a recoverable root error",
        async () => {
            assert(botanicalKey, "guest wallpaper is part of the shell");
            await using isolated = await openIsolatedPage(harness);
            const { page } = isolated;
            const url = origin + "/" + manifest[botanicalKey].file;
            const illustration = Object.values(manifest).find((chunk) =>
                chunk.src?.endsWith("illustrations/botanical.tsx")
            );
            assert(illustration, "the recovery illustration is a lazy asset");
            const illustrationUrl = origin + "/" + illustration.file;
            for (const asset of [url, illustrationUrl]) {
                await page.route(asset, (route) => route.fulfill({ status: 404 }), { times: 1 });
            }
            const failedDecoration = page.waitForResponse(illustrationUrl);
            await page.goto(origin + "/");
            assertEquals((await failedDecoration).status(), 404);
            const boundary = page.locator('[data-testid="route-error-boundary"]');
            await boundary.waitFor();
            await boundary.locator('[data-illustration="load-error"]').waitFor({ state: "detached" });
            assert((await boundary.innerText()).includes("页面加载失败"));
            assertEquals(await page.locator(".topbar").count(), 0);
            await Promise.all([
                page.waitForEvent("load"),
                boundary.locator('[data-testid="route-retry-button"]').click(),
            ]);
            await page.locator('[data-testid="home-wallpaper-surface-scene"]').waitFor();
            await page.locator(".topbar").waitFor();
            assertEquals(await boundary.count(), 0);
        },
    );

    await runE2eStep(
        "A failed tasks chunk leaves the workspace usable and can be retried",
        async () => {
            await using session = await openAuthenticatedPage(harness, {
                username: "tasks_chunk_retry",
                path: "/?view=notes",
                contextOptions: { ...DESKTOP, serviceWorkers: "block" },
            });
            const { page } = session;
            await ensureSidebarOpen(page);
            const frame = libraryWindow(page);
            await choosePreset(page, frame, "resize-s");
            for (let i = 0; i < 60; i++) await page.keyboard.press("ArrowUp");
            await page.keyboard.press("Enter");
            await page.waitForFunction(() =>
                document.querySelector('[data-window-id="notes"]')
                    ?.getBoundingClientRect().height === 240
            );
            await page.route(
                "**/assets/DocumentTasksView-*.js",
                (route) => route.fulfill({ status: 404, body: "Not found" }),
                { times: 1 },
            );
            const trigger = page.locator('[data-notes-view="tasks"]');
            await trigger.click();
            const boundary = page.locator('[data-testid="route-error-boundary"]');
            await boundary.waitFor();
            assert(await trigger.isVisible());
            await boundary.locator('[data-illustration="load-error"] > *').first()
                .waitFor({ state: "attached" });
            // A Playwright click can scroll overflow:hidden programmatically.
            // Require wheel input to reveal both actions before clicking.
            await boundary.hover();
            await page.mouse.wheel(0, 800);
            await page.waitForFunction(() => {
                const shell = document.querySelector('[data-testid="route-error-boundary"]');
                if (!shell || !shell.scrollTop) return false;
                const bounds = shell.getBoundingClientRect();
                const actions = shell.querySelectorAll("button");
                return actions.length === 2 && Array.from(actions).every((button) => {
                    const rect = button.getBoundingClientRect();
                    return rect.top >= bounds.top && rect.bottom <= bounds.bottom &&
                        button.contains(document.elementFromPoint(
                            rect.left + rect.width / 2,
                            rect.top + rect.height / 2,
                        ));
                });
            });
            await Promise.all([
                page.waitForEvent("load"),
                boundary.locator('[data-testid="route-retry-button"]').click(),
            ]);
            await ensureSidebarOpen(page);
            await trigger.click();
            await page.locator('[data-documents-overview="tasks"] input').waitFor();
            assertEquals(await boundary.count(), 0);
        },
    );
});
