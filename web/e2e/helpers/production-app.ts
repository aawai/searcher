import { rm } from "node:fs/promises";
import { assert } from "@std/assert";
import { makeTempDir, startHttpServer } from "../../../src/internal/fs/runtime.ts";
import type {
    BrowserContext,
    BrowserContextOptions,
    LaunchOptions,
    Page,
} from "playwright";
import { createApp } from "../../../src/app.ts";
import type { DatabaseStore } from "../../../src/db/database.ts";
import { createMemoryTestStore } from "../../../src/testing/database.ts";
import {
    AuthService,
    SESSION_COOKIE_NAME,
} from "../../../src/features/auth/service.ts";
import { SystemSettingsStore } from "../../../src/features/system/settings-store.ts";
import { WallpaperService } from "../../../src/features/wallpaper/service.ts";
import { WebAppIconService } from "../../../src/features/webapp-icons/service.ts";
import { preferences, users } from "../../../src/db/schema.ts";
import { initialTestPreferences } from "../../../src/testing/helpers.ts";
import {
    aiConversations,
    aiMessages,
    aiModels,
    aiProviders,
} from "../../../src/db/ai-schema.ts";
import { accelerateTransitions, harnessBrowser, type StorageState } from "./browser.ts";

import type { AiBlobStore } from "../../../src/internal/storage/binary-asset-store.ts";

export interface ProductionAppOptions {
    aiBlobs?: AiBlobStore;
    frontendPath?: string;
    tempPrefix?: string;
    wallpaperHistoryLimit?: number;
}

export interface ProductionAppInstance extends AsyncDisposable {
    readonly origin: string;
    readonly store: DatabaseStore;
    readonly auth: AuthService;
    readonly settings: SystemSettingsStore;
    readonly tempDir: string;
    readonly close: () => Promise<void>;
    seedAskFixtureUser(params?: {
        username?: string;
        password?: string;
        displayName?: string;
    }): Promise<{
        userId: string;
        username: string;
        password: string;
        providerId: string;
        modelId: string;
        conversationId: string;
        userMessageId: string;
        assistantMessageId: string;
    }>;
}

export const FIXTURE_MARKDOWN_CONTENT = `# 架构规范与布局系统

这是关于 Ask 工作区在大屏幕与宽屏设备下响应式排版的规范描述。本文正文段落旨在测试大屏下的正文阅读列宽、文本行高与容器居中约束。

## 布局特性列表

- 弹性响应式断点：自适应 1440px 至 2048px 宽屏视口
- 独立的消息列与输入框列几何尺寸
- 严格遵循设计系统的 token 与无负边距约束

> 设计系统的重要原则之一是保持组件层级清晰，防止不同生命周期的 CSS chunk 产生优先级竞争。

在代码实现中，我们可以通过 \`clamp(1280px, 82vw, 1760px)\` 动态计算工作区宽度。

\`\`\`typescript
interface WorkbenchLayoutConfig {
    readonly minWidth: number;
    readonly maxWidth: number;
    readonly responsiveVw: number;
}

export function computeWorkbenchWidth(viewportWidth: number): number {
    const raw = viewportWidth * 0.82;
    return Math.min(1760, Math.max(1280, raw));
}
\`\`\`

以下是各个视口下的宽度规范对照表：

| 视口宽度 | 工作区宽度 | 阅读列宽度 | 输入框宽度 |
| :--- | :--- | :--- | :--- |
| 1440px | 1280px | 900px | 760px |
| 1920px | 1574px | 1040px | 920px |
| 2048px | 1679px | 1040px | 920px |
`;

/** `frontendPath` serves another build directory, e.g. a simulated deploy. */
export async function startProductionApp(
    options: ProductionAppOptions = {},
): Promise<ProductionAppInstance> {
    const tempDir = await makeTempDir({
        prefix: options.tempPrefix ?? "searcher_prod_app_",
    });
    const store = await createMemoryTestStore();

    const server = await startHttpServer(
        (request) => app.fetch(request),
        { hostname: "127.0.0.1", port: 0 },
    );
    const origin = `http://127.0.0.1:${server.port}`;
    const auth = new AuthService({ store, origin });
    // A fixture is ready only once AuthService's background initialization ends.
    // Otherwise an immediately closed fixture leaves PBKDF2 ops in flight.
    await auth.getDummyHash();
    const settings = new SystemSettingsStore(":memory:");
    const wallpaper = options.wallpaperHistoryLimit === undefined
        ? new WallpaperService(`${tempDir}/wallpapers`)
        : new WallpaperService(
            `${tempDir}/wallpapers`,
            options.wallpaperHistoryLimit,
            Date.now,
            store,
        );
    const app = createApp({
        store,
        auth,
        origin,
        settings,
        wallpaper,
        aiBlobs: options.aiBlobs,
        icons: new WebAppIconService(`${tempDir}/icons`),
    }, { frontendPath: options.frontendPath });

    const close = async () => {
        await server.shutdown();
        await store.close();
        await rm(tempDir, { recursive: true, force: true }).catch(() => {});
    };

    return {
        origin,
        store,
        auth,
        settings,
        tempDir,
        close,
        [Symbol.asyncDispose]: close,
        async seedAskFixtureUser(params = {}) {
            const username = params.username ?? "stability_tester";
            const password = params.password ?? "Stability-pass-120!";
            const displayName = params.displayName ?? "Stability Tester";

            const ai = newAiFixture();
            const user = await insertFixtureUser(store, settings, {
                username,
                displayName,
                passwordHash: await auth.hashPassword(password),
            }, ai);
            return { ...ai, username, userId: user.id, password };
        },
    };
}

export async function loginAndVisit(
    page: Page,
    origin: string,
    path: string,
    credentials: { username: string; password: string },
) {
    await page.goto(origin + "/login");
    await page.locator("#auth-username").fill(credentials.username);
    await page.locator("#auth-password").fill(credentials.password);
    await page.locator('form button[type="submit"]').click();
    await page.waitForURL(origin + "/");
    await page.locator("main.home").waitFor({ state: "visible" });
    if (path !== "/") await page.goto(origin + path);
}

export interface RegisterUserOptions {
    username: string;
    password?: string;
    displayName?: string;
    theme?: "light" | "dark" | "system";
    waitForSelector?: string;
}

/** Registers a fresh account through `/register`, leaving the page on `/`. */
export async function registerUser(
    page: Page,
    origin: string,
    options: RegisterUserOptions,
): Promise<{ username: string; password: string; displayName: string }> {
    const password = options.password ?? "Searcher-e2e-2026!";
    const displayName = options.displayName ?? options.username;
    await page.goto(origin + "/register");
    await page.locator("#auth-username").fill(options.username);
    await page.locator("#auth-display-name").fill(displayName);
    await page.locator("#auth-password").fill(password);
    await page.locator('form button[type="submit"]').click();
    await page.waitForURL(origin + "/");
    await page.locator(options.waitForSelector ?? "main.home").first().waitFor({
        state: "visible",
    });
    const prefs: Record<string, unknown> = {};
    if (options.theme !== undefined) prefs.theme = options.theme;
    if (Object.keys(prefs).length > 0) {
        await apiRequest(page, "/api/preferences", "PATCH", prefs);
    }
    return { username: options.username, password, displayName };
}

/** Browser-side JSON fetch returning `{ status, ok, data }` without throwing. */
export async function apiJson<T = unknown>(
    page: Page,
    path: string,
    method = "GET",
    body?: unknown,
): Promise<{ status: number; ok: boolean; data: T }> {
    return await page.evaluate(
        async ({ path, method, body }) => {
            const headers = new Headers();
            if (body !== undefined) headers.set("Content-Type", "application/json");
            if (
                path.startsWith("/api/document") ||
                path.startsWith("/api/portability/documents") ||
                path.startsWith("/api/ai/artifacts")
            ) {
                const me = await fetch("/api/auth/me", { cache: "no-store" });
                if (me.ok) headers.set("X-Expected-User-Id", (await me.json()).data.user.id);
            }
            const response = await fetch(path, {
                method,
                headers,
                body: body === undefined ? undefined : JSON.stringify(body),
            });
            const text = await response.text();
            let parsed: unknown = text;
            try {
                parsed = JSON.parse(text);
            } catch { /* keep raw text for error reporting */ }
            return {
                status: response.status,
                ok: response.ok,
                data: (parsed && typeof parsed === "object" && "data" in parsed)
                    ? (parsed as { data: unknown }).data
                    : parsed,
            };
        },
        { path, method, body },
    ) as { status: number; ok: boolean; data: T };
}

/** Browser-side JSON fetch returning `envelope.data`; throws on non-2xx. */
export async function apiRequest<T>(
    page: Page,
    path: string,
    method = "GET",
    body?: unknown,
): Promise<T> {
    const res = await apiJson<T>(page, path, method, body);
    if (!res.ok) {
        throw new Error(
            `${method} ${path} ${res.status}: ${JSON.stringify(res.data)}`,
        );
    }
    return res.data;
}

/** Creates a web app through `context.request.post` or `page.request.post`. */
export async function createWebApp(
    target: BrowserContext | Page,
    origin: string,
    data: {
        name: string;
        url: string;
        openMode?: string;
        groupId?: string | null;
    },
): Promise<{ id: string; name: string }> {
    const response = await target.request.post(`${origin}/api/webapps`, {
        headers: { Origin: origin },
        data: {
            openMode: "new_tab",
            ...data,
        },
    });
    assert(response.ok(), await response.text());
    return (await response.json()).data as { id: string; name: string };
}

export interface SeededSessionUser {
    id: string;
    username: string;
    displayName: string;
    role: "user" | "admin";
    authVersion: number;
}

function newAiFixture() {
    return {
        providerId: `prov_${crypto.randomUUID()}`,
        modelId: `model_${crypto.randomUUID()}`,
        conversationId: `conv_${crypto.randomUUID()}`,
        userMessageId: `msg_${crypto.randomUUID()}`,
        assistantMessageId: `msg_${crypto.randomUUID()}`,
    };
}

export async function seedAiSessionUser(
    app: ProductionAppInstance,
    username: string,
    options?: { plainAppearance?: boolean },
) {
    const ai = newAiFixture();
    const user = await insertFixtureUser(app.store, app.settings, {
        username,
        displayName: "Stability Tester",
        plainAppearance: options?.plainAppearance,
    }, ai);
    return { ...user, ...ai };
}

interface SessionUserOptions {
    username: string;
    displayName?: string;
    role?: "user" | "admin";
    withAiFixture?: boolean;
    /** Use supported low-effects preferences for non-visual workflows only. */
    plainAppearance?: boolean;
}

/**
 * Inserts a user directly for cookie-authenticated E2E tests, skipping PBKDF2
 * hashing and the `/login` or `/register` form roundtrips.
 */
export async function seedSessionUser(
    app: ProductionAppInstance,
    params: SessionUserOptions,
): Promise<SeededSessionUser> {
    return await insertFixtureUser(
        app.store,
        app.settings,
        params,
        params.withAiFixture ? newAiFixture() : undefined,
    );
}

async function insertFixtureUser(
    store: DatabaseStore,
    settings: SystemSettingsStore,
    params: SessionUserOptions & { passwordHash?: string },
    ai?: ReturnType<typeof newAiFixture>,
): Promise<SeededSessionUser> {
    const id = crypto.randomUUID();
    const displayName = params.displayName ?? params.username;
    const role = params.role ?? "user";
    // Finish the seeded turn before callers append messages, even in the same millisecond.
    const now = Date.now() - (ai ? 2 : 0);

    const authVersion = 1;
    const defaults = initialTestPreferences(id, await settings.get());
    await store.run(async (db) => {
        await db.insert(users).values({
            id,
            username: params.username,
            displayName,
            passwordHash: params.passwordHash ?? "pbkdf2:v1:1:00:00",
            role,
            disabled: false,
            mustChangePassword: false,
            authVersion,
            createdAt: now,
            updatedAt: now,
        });

        await db.insert(preferences).values(params.plainAppearance
            ? { ...defaults, botanicalScene: null, glassIntensity: "off" }
            : defaults);

        if (ai) {
            const {
                providerId,
                modelId,
                conversationId,
                userMessageId,
                assistantMessageId,
            } = ai;

            await db.insert(aiProviders).values({
                id: providerId,
                ownerUserId: id,
                scope: "user",
                name: "Mock Stable Provider",
                baseUrl: "https://example.com/v1",
                encryptedApiKey: "test_encrypted_key",
                createdAt: now,
                updatedAt: now,
            });

            await db.insert(aiModels).values({
                id: modelId,
                providerId,
                modelId: "mock-model-standard",
                displayName: "标准稳定模型",
                metadataJson: JSON.stringify({ fields: { chat: { value: true, source: "provider", version: "1", updatedAt: now } } }),
                enabled: true,
                visibleToUsers: true,
                supportsText: true,
                supportsVision: false,
                supportsTools: true,
                supportsStreaming: true,
                isDefault: true,
                updatedAt: now,
            });

            await db.insert(aiConversations).values({
                id: conversationId,
                userId: id,
                title: "排版与代码块几何测试",
                historyEnabled: true,
                activeLeafMessageId: assistantMessageId,
                systemInstruction: null,
                createdAt: now,
                updatedAt: now,
            });

            await db.insert(aiMessages).values([
                {
                    id: userMessageId,
                    conversationId,
                    parentMessageId: null,
                    role: "user",
                    content:
                        "请输出包含标题、正文、列表、引用、行内代码、代码块和表格的完整排版测试。",
                    providerId,
                    modelId: "mock-model-standard",
                    status: "complete",
                    createdAt: now,
                },
                {
                    id: assistantMessageId,
                    conversationId,
                    parentMessageId: userMessageId,
                    role: "assistant",
                    content: FIXTURE_MARKDOWN_CONTENT,
                    providerId,
                    modelId: "mock-model-standard",
                    status: "complete",
                    createdAt: now + 1,
                },
            ]);
        }
    });

    return { id, username: params.username, displayName, role, authVersion };
}

/** Use an existing page when routes or CDP must be installed before navigation. */
export async function visitWithSession(
    page: Page,
    app: ProductionAppInstance,
    user: { id: string; authVersion?: number },
    path = "/",
) {
    await authenticateContext(page.context(), app, user);
    await page.goto(app.origin + path);
    if (path === "/") await page.locator("main.home").waitFor();
}

/**
 * Seeds a user, mints a session cookie, runs optional API seeding before the
 * first navigation, and returns an `AsyncDisposable` isolated browser context.
 */
export async function openAuthenticatedPage(
    harness: E2eHarness,
    params: SessionUserOptions & {
        path?: string;
        contextOptions?: BrowserContextOptions;
        waitFor?: string | null;
        beforeGoto?: (ctx: {
            context: BrowserContext;
            user: SeededSessionUser;
        }) => Promise<void>;
    },
): Promise<{
    context: BrowserContext;
    page: Page;
    user: SeededSessionUser;
    [Symbol.asyncDispose]: () => Promise<void>;
}> {
    const user = await seedSessionUser(harness.app, params);
    const context = await harness.newContext(params.plainAppearance
        ? { reducedMotion: "reduce", ...params.contextOptions }
        : params.contextOptions);
    try {
        await authenticateContext(context, harness.app, { id: user.id });
        await params.beforeGoto?.({ context, user });
        const page = await harness.pageIn(context);
        if (params.plainAppearance && params.contextOptions?.reducedMotion !== "no-preference") {
            await accelerateTransitions(page);
        }
        const targetPath = params.path ?? "/";
        await page.goto(harness.origin + targetPath);
        if (typeof params.waitFor === "string") {
            await page.locator(params.waitFor).first().waitFor({
                state: "visible",
            });
        } else if (params.waitFor === undefined && targetPath === "/") {
            await page.locator("main.home").waitFor({ state: "visible" });
        }
        return {
            context,
            page,
            user,
            [Symbol.asyncDispose]: () => context.close(),
        };
    } catch (error) {
        await context.close();
        throw error;
    }
}

/** Mints a session cookie for `user` directly on `context`. */
export async function authenticateContext(
    context: BrowserContext,
    app: ProductionAppInstance,
    user: { id: string; authVersion?: number },
): Promise<string> {
    const cookie = await sessionCookie(app, user);
    await context.addCookies([cookie]);
    return cookie.value;
}

async function sessionCookie(
    app: ProductionAppInstance,
    user: { id: string; authVersion?: number },
): Promise<StorageState["cookies"][number]> {
    const { token } = await app.auth.createSession(user.id, user.authVersion ?? 1);
    return {
        name: SESSION_COOKIE_NAME,
        value: token,
        domain: new URL(app.origin).hostname,
        path: "/",
        expires: -1,
        httpOnly: true,
        secure: false,
        sameSite: "Lax",
    };
}

export interface E2eHarness extends AsyncDisposable {
    readonly app: ProductionAppInstance;
    readonly origin: string;
    readonly cleanup: AsyncDisposableStack;
    newContext(options?: BrowserContextOptions): Promise<BrowserContext>;
    pageIn(context: BrowserContext): Promise<Page>;
    newPage(
        options?: BrowserContextOptions,
    ): Promise<{ context: BrowserContext; page: Page }>;
    withPage<T>(
        options: BrowserContextOptions,
        fn: (page: Page, context: BrowserContext) => Promise<T>,
    ): Promise<T>;
    sessionOf(user: SeededSessionUser): Promise<StorageState>;
    close(): Promise<void>;
}

/**
 * Starts a production app and Chromium browser backed by an
 * `AsyncDisposableStack`, with helpers for tracked or scoped pages and
 * cached cookie `storageState`.
 */
export async function openE2eHarness(
    options: {
        app?: ProductionAppOptions;
        browser?: LaunchOptions;
        /** DOM/input checks only. Never use for screenshots, print or pixel assertions. */
        domOnly?: boolean;
    } = {},
): Promise<E2eHarness> {
    await using pending = new AsyncDisposableStack();
    const browser = await harnessBrowser(pending, options.browser);
    const app = await startProductionApp(options.app);
    pending.defer(() => app.close());
    const sessions = new Map<string, StorageState>();
    const domOnly = options.domOnly && !process.env.E2E_EVIDENCE_DIR && !process.env.PWDEBUG;
    const contexts = new Map<BrowserContext, boolean>();
    pending.defer(async () => {
        await Promise.all(Array.from(contexts.keys(), (context) => context.close()));
    });
    const cleanup = pending.move();

    const newContext = async (
        contextOptions?: BrowserContextOptions,
    ): Promise<BrowserContext> => {
        const context = await browser.newContext(contextOptions);
        // Native touch scrolling requires the compositor's full hit-test surface.
        const clipOutput = !!domOnly && !contextOptions?.hasTouch && !contextOptions?.isMobile &&
            (contextOptions?.deviceScaleFactor ?? 1) === 1;
        contexts.set(context, clipOutput);
        context.once("close", () => contexts.delete(context));
        return context;
    };

    const pageIn = async (context: BrowserContext) => {
        const page = await context.newPage();
        if (contexts.get(context)) {
            // Blink keeps its real CSS viewport. Resizing restores the output.
            const cdp = await context.newCDPSession(page);
            await cdp.send("Emulation.setVisibleSize", { width: 1, height: 1 });
        }
        return page;
    };

    const newPage = async (contextOptions?: BrowserContextOptions) => {
        const context = await newContext(contextOptions);
        const page = await pageIn(context);
        return { context, page };
    };

    const withPage = async <T>(
        contextOptions: BrowserContextOptions,
        fn: (page: Page, context: BrowserContext) => Promise<T>,
    ): Promise<T> => {
        const context = await newContext(contextOptions);
        try {
            const page = await pageIn(context);
            return await fn(page, context);
        } finally {
            await context.close();
        }
    };

    const sessionOf = async (user: SeededSessionUser): Promise<StorageState> => {
        const known = sessions.get(user.id);
        if (known) return known;
        const state = { cookies: [await sessionCookie(app, user)], origins: [] };
        sessions.set(user.id, state);
        return state;
    };

    const close = () => cleanup.disposeAsync();

    return {
        app,
        origin: app.origin,
        cleanup,
        newContext,
        pageIn,
        newPage,
        withPage,
        sessionOf,
        close,
        [Symbol.asyncDispose]: close,
    };
}
