import { assert } from "@std/assert";
import {
    type Browser,
    type BrowserContext,
    type BrowserContextOptions,
    chromium as playwrightChromium,
    type LaunchOptions,
    type Locator,
    type Page,
} from "playwright";

declare global {
    var e2eWorker: { browser?: Promise<Browser> } | undefined;
}

export type StorageState = Exclude<
    NonNullable<BrowserContextOptions["storageState"]>,
    string
>;

export interface RectBox {
    x: number;
    y: number;
    width: number;
    height: number;
}

/**
 * Implicit action and wait timeout for local triage, set by
 * `scripts/e2e/run.ts --timeout <ms>` (scripts/e2e/README.md). Unset keeps
 * Playwright's 30s default; waits that pass their own `timeout` keep it.
 */
function triageTimeout(): number | null {
    const value = process.env.E2E_TIMEOUT_MS;
    if (value === undefined) return null;
    const ms = Number(value);
    if (!/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(ms)) {
        throw new Error(`E2E_TIMEOUT_MS must be a positive integer: ${value}`);
    }
    return ms;
}

/**
 * Configures every context and page opened from a launched browser: blocks
 * service workers by default so Chromium 161 `clients.claim()` cannot bypass
 * `page.route()` mocks in non-PWA tests (callers may still pass
 * `serviceWorkers: "allow"`, and `launchPersistentContext` keeps real SWs for
 * `pwa.test.ts`), and applies the triage timeout when set.
 */
function configureBrowser(browser: Browser, ms: number | null): Browser {
    const newContext = browser.newContext.bind(browser);
    const newPage = browser.newPage.bind(browser);
    browser.newContext = async (options) => {
        const context = await newContext({
            serviceWorkers: "block",
            ...options,
        });
        if (ms !== null) context.setDefaultTimeout(ms);
        return context;
    };
    browser.newPage = async (options) => {
        const page = await newPage({
            serviceWorkers: "block",
            ...options,
        });
        if (ms !== null) page.context().setDefaultTimeout(ms);
        return page;
    };
    return browser;
}

/** The only Chromium entry for E2E files; `check:e2e` rejects direct imports. */
export const chromium = {
    async launch(options?: LaunchOptions): Promise<Browser> {
        const ms = triageTimeout();
        const browser = await playwrightChromium.launch(options);
        return configureBrowser(browser, ms);
    },
    async launchPersistentContext(
        userDataDir: string,
        options?: Parameters<
            typeof playwrightChromium.launchPersistentContext
        >[1],
    ): Promise<BrowserContext> {
        const ms = triageTimeout();
        const context = await playwrightChromium.launchPersistentContext(
            userDataDir,
            options,
        );
        if (ms !== null) context.setDefaultTimeout(ms);
        return context;
    },
};

export const DEFAULT_LAUNCH_OPTIONS: LaunchOptions = {
    handleSIGTERM: false,
    headless: true,
    // The contexts are short-lived. Keep Sparkplug, but don't compile hot
    // functions in the background for a page that's about to be discarded.
    args: ["--no-sandbox", "--js-flags=--max-opt=1"],
};

export async function launchBrowser(
    options: LaunchOptions = {},
): Promise<Browser> {
    return chromium.launch({
        ...DEFAULT_LAUNCH_OPTIONS,
        ...options,
    });
}

export async function harnessBrowser(
    cleanup: AsyncDisposableStack,
    options: LaunchOptions = {},
): Promise<Browser> {
    const worker = globalThis.e2eWorker;
    if (worker && Object.keys(options).length === 0) {
        return worker.browser ??= launchBrowser();
    }
    const browser = await launchBrowser(options);
    cleanup.defer(() => browser.close());
    return browser;
}

/** Functional checks only: play a 110ms fade in about one 60Hz frame.
 * Keep browser events, JS clocks and Playwright timeouts on real time. The
 * rate is local to this target and resets when the session is detached. */
export async function accelerateTransitions(page: Page) {
    const session = await page.context().newCDPSession(page);
    await session.send("Animation.setPlaybackRate", { playbackRate: 8 });
    return session;
}

/** Waits for running CSS/Web animations (optionally scoped to `selector`) to finish. */
export async function settleAnimations(
    page: Page,
    selector?: string,
    timeout = 5_000,
): Promise<void> {
    await page.waitForFunction(
        (sel) => {
            const target = sel ? document.querySelector(sel) : null;
            if (sel && !target) return false;
            const list = target
                ? target.getAnimations()
                : document.getAnimations();
            return list.every((animation) =>
                !Number.isFinite(
                    animation.effect?.getComputedTiming().endTime,
                ) || (animation.playState !== "running" && !animation.pending)
            );
        },
        selector ?? null,
        { timeout },
    );
}

/** Waits for fonts, finite animations, and two layout frames to settle. */
export async function settlePresentation(
    page: Page,
    target?: Locator,
): Promise<void> {
    await (target ?? page.locator("body")).evaluate(async (element) => {
        await document.fonts.ready;
        const moving = (animation: Animation) =>
            Number.isFinite(animation.effect?.getComputedTiming().endTime) &&
            (animation.pending || animation.playState === "running");
        const inMotion = () => {
            if (element.getAnimations({ subtree: true }).some(moving)) return true;
            for (let node = element.parentElement; node; node = node.parentElement) {
                if (node.getAnimations().some(moving)) return true;
            }
            return false;
        };
        const deadline = performance.now() + 5000;
        let previous = "";
        let focus: Element | null = null;
        for (;;) {
            await new Promise(requestAnimationFrame);
            const rect = element.getBoundingClientRect();
            const current = JSON.stringify(rect);
            const animating = inMotion();
            if (!animating && current === previous && focus === document.activeElement)
                return;
            if (performance.now() >= deadline) {
                const hit = document.elementFromPoint(
                    rect.x + rect.width / 2,
                    rect.y + rect.height / 2,
                );
                throw new Error(
                    `Unstable: ${previous} → ${current}; focus=${document.activeElement?.outerHTML.slice(0, 120)}; hit=${hit?.outerHTML.slice(0, 120)}`,
                );
            }
            previous = animating ? "" : current;
            focus = document.activeElement;
        }
    });
}

/** Asserts the document has no horizontal overflow beyond the viewport width. */
export async function assertNoHorizontalOverflow(
    page: Page,
    label = "page",
    tolerance = 0,
): Promise<void> {
    const metrics = await page.evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        clientWidth: document.documentElement.clientWidth,
        innerWidth: globalThis.innerWidth,
    }));
    assert(
        metrics.scrollWidth <= metrics.innerWidth + tolerance,
        `${label}: horizontal overflow (${metrics.scrollWidth} > ${metrics.innerWidth})`,
    );
}
