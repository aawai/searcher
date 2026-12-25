import { assert, assertEquals, assertNotEquals } from "@std/assert";
import { copy } from "@std/fs/copy";
import type { BrowserContext, Page } from "playwright";
import { chromium, DEFAULT_LAUNCH_OPTIONS } from "./helpers/browser.ts";
import { startProductionApp } from "./helpers/production-app.ts";

const dist = new URL("../dist/", import.meta.url);

type Build = { version: string; shellAssets: string[] };

/** A writable copy of the production build, so a test can "deploy" over it. */
async function openInstalledApp() {
    const cleanup = new AsyncDisposableStack();
    const buildDir = await Deno.makeTempDir({ prefix: "searcher_pwa_build_" });
    cleanup.defer(() => Deno.remove(buildDir, { recursive: true }));
    const profile = await Deno.makeTempDir({ prefix: "searcher_pwa_profile_" });
    cleanup.defer(() => Deno.remove(profile, { recursive: true }));
    await copy(dist, buildDir, { overwrite: true });
    const app = await startProductionApp({ frontendPath: buildDir });
    cleanup.defer(() => app.close());
    // A persistent profile: installability is never offered in incognito.
    const context = await chromium.launchPersistentContext(profile, {
        ...DEFAULT_LAUNCH_OPTIONS,
        colorScheme: "light",
    });
    cleanup.defer(() => context.close());
    return {
        origin: app.origin,
        context,
        buildDir,
        [Symbol.asyncDispose]: () => cleanup.disposeAsync(),
    };
}

async function openControlled(context: BrowserContext, url: string) {
    const page = await context.newPage();
    await page.goto(url);
    await page.waitForFunction(() => navigator.serviceWorker.controller);
    await page.locator(".topbar").waitFor();
    return page;
}

function controllerBuild(page: Page): Promise<Build> {
    return page.evaluate(() =>
        new Promise<Build>((resolve) => {
            const channel = new MessageChannel();
            channel.port1.onmessage = (event) => resolve(event.data);
            navigator.serviceWorker.controller!.postMessage(
                { type: "build" },
                [channel.port2],
            );
        })
    );
}

const stylesheet = (page: Page) =>
    page.locator('link[rel="stylesheet"][href^="/assets/"]')
        .getAttribute("href");

const updateBanner = (page: Page) =>
    page.locator('.connection-banner[data-banner-kind="update"]');

async function refreshViaBanner(page: Page, expectedHref: string) {
    await updateBanner(page).locator('[data-banner-action="refresh"]').click();
    await page.waitForFunction(
        (href) =>
            document.querySelector(`link[rel="stylesheet"][href="${href}"]`),
        expectedHref,
    );
}

/**
 * Publishes a new build in place: a new fingerprinted stylesheet referenced by
 * index.html, and an sw.js that precaches it under a new version.
 */
async function deploy(buildDir: string, from: Build, version: string) {
    const css = from.shellAssets.find((path) => path.endsWith(".css"))!;
    const next = css.replace(/-[A-Za-z0-9_-]{8,}\.css$/, `-${version}.css`);
    await Deno.writeTextFile(
        buildDir + next,
        await Deno.readTextFile(buildDir + css) + `\n/* ${version} */\n`,
    );
    const html = await Deno.readTextFile(`${buildDir}/index.html`);
    await Deno.writeTextFile(
        `${buildDir}/index.html`,
        html.replaceAll(css, next),
    );
    const worker = await Deno.readTextFile(`${buildDir}/sw.js`);
    assert(worker.includes(from.version) && worker.includes(css));
    await Deno.writeTextFile(
        `${buildDir}/sw.js`,
        worker.replaceAll(from.version, version).replaceAll(css, next),
    );
    return next;
}

Deno.test("pwa: installs without errors and opens the cached shell offline", async () => {
    await using fx = await openInstalledApp();
    const { origin, context } = fx;
    const errors: string[] = [];
    const page = await openControlled(context, origin + "/");
    page.on("pageerror", (error) => errors.push(error.message));

    const cdp = await context.newCDPSession(page);
    try {
        assertEquals((await cdp.send("Page.getAppManifest")).errors, []);
        assertEquals(
            (await cdp.send("Page.getInstallabilityErrors"))
                .installabilityErrors,
            [],
        );
    } finally {
        // Detach before offline reload: keeping an extra CDP session attached in
        // Chromium 161 resets navigator.onLine to true after SW-served reload.
        await cdp.detach();
    }
    const cached = await page.evaluate(async () => {
        const urls: string[] = [];
        for (const name of await caches.keys()) {
            const cache = await caches.open(name);
            for (const request of await cache.keys()) {
                urls.push(new URL(request.url).pathname);
            }
        }
        return urls;
    });
    const build = await controllerBuild(page);
    for (const path of ["/", ...build.shellAssets]) {
        assert(cached.includes(path), `${path} is precached`);
    }
    for (const path of cached) {
        assert(
            path === "/" || path.startsWith("/assets/"),
            `only the shell and build assets are cached, not ${path}`,
        );
    }

    await context.setOffline(true);
    await page.reload();
    await page.locator(".topbar").waitFor();
    const offline = page.locator(
        '.connection-banner[data-banner-kind="offline"]',
    );
    await offline.waitFor();
    assertEquals(await offline.getByRole("button").count(), 0);
    assertEquals(
        await page.evaluate(() =>
            fetch("/api/auth/me").then(() => "response", () => "failed")
        ),
        "failed",
        "API requests are never answered from a cache",
    );

    await context.setOffline(false);
    await offline.waitFor({ state: "detached" });
    // The worker does not turn server-owned URLs into the shell.
    const api = await page.evaluate(async () => {
        const response = await fetch("/api/not-a-route");
        return {
            status: response.status,
            type: response.headers.get("content-type"),
        };
    });
    assertEquals(api.status, 404);
    assert(api.type?.includes("application/json"));
    const post = await page.evaluate(() =>
        fetch("/settings", { method: "POST" }).then((r) =>
            r.headers.get("content-type")
        )
    );
    assert(!post?.includes("text/html"), String(post));
    const apiPage = await context.newPage();
    const navigation = await apiPage.goto(origin + "/api/not-a-route");
    assertEquals(navigation?.status(), 404);
    assert(
        (await navigation?.headerValue("content-type"))?.includes(
            "application/json",
        ),
    );
    assertEquals(errors, []);
});

Deno.test("pwa: a deploy reaches new loads at once and prompts pages left open", async () => {
    await using fx = await openInstalledApp();
    const { origin, context, buildDir } = fx;
    const open = await openControlled(context, origin + "/");
    const first = await controllerBuild(open);

    // Pages are network first: a new load runs the deployed build even
    // while the previous worker still controls it.
    const second = await deploy(buildDir, first, "deploy2a");
    const fresh = await openControlled(context, origin + "/");
    assertEquals(await stylesheet(fresh), second);
    // It already runs that build, so the new worker takes over silently.
    await fresh.waitForFunction(
        (version) =>
            new Promise((resolve) => {
                const channel = new MessageChannel();
                channel.port1.onmessage = (event) =>
                    resolve(event.data.version === version);
                navigator.serviceWorker.controller!.postMessage(
                    { type: "build" },
                    [channel.port2],
                );
            }),
        "deploy2a",
    );
    assertEquals(await updateBanner(fresh).count(), 0);

    // The page opened before the deploy still runs the old build.
    await updateBanner(open).waitFor();
    assertNotEquals(await stylesheet(open), second);
    await refreshViaBanner(open, second);
    await fresh.close();

    // Alone, the open page asks the waiting worker to take over and reloads.
    const third = await deploy(
        buildDir,
        await controllerBuild(open),
        "deploy3b",
    );
    await open.evaluate(async () => {
        const registration = await navigator.serviceWorker.ready;
        await registration.update();
    });
    await updateBanner(open).waitFor();
    assertEquals((await controllerBuild(open)).version, "deploy2a");
    await refreshViaBanner(open, third);
    assertEquals((await controllerBuild(open)).version, "deploy3b");
    assertEquals(await updateBanner(open).count(), 0);
    assertEquals(
        await open.evaluate(() => caches.keys()),
        ["searcher-shell-deploy3b"],
    );
});
