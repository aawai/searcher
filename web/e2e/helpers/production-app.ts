import { rm } from "node:fs/promises";
import { assert } from "@std/assert";
import { makeTempDir, startHttpServer } from "../../../src/internal/fs/runtime.ts";
import type {
    Browser,
    BrowserContext,
    BrowserContextOptions,
    LaunchOptions,
    Page,
} from "playwright";
import { createApp } from "../../../src/app.ts";
import { DatabaseStore, openDatabase } from "../../../src/db/database.ts";
import { migrateDatabase } from "../../../src/db/migrate.ts";
import {
    AuthService,
    SESSION_COOKIE_NAME,
} from "../../../src/features/auth/service.ts";
import { SystemSettingsStore } from "../../../src/features/system/settings-store.ts";
import { WallpaperService } from "../../../src/features/wallpaper/service.ts";
import { WebAppIconService } from "../../../src/features/webapp-icons/service.ts";
import { users } from "../../../src/db/schema.ts";
import {
    aiConversations,
    aiMessages,
    aiModels,
    aiProviders,
} from "../../../src/db/ai-schema.ts";
import { launchBrowser, type StorageState } from "./browser.ts";

export interface ProductionAppOptions {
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
    const store = openDatabase(":memory:");
    await migrateDatabase(store);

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

            const now = Date.now();
            const userId = crypto.randomUUID();
            const passwordHash = await auth.hashPassword(password);

            const providerId = `prov_${crypto.randomUUID()}`;
            const modelId = `model_${crypto.randomUUID()}`;
            const conversationId = `conv_${crypto.randomUUID()}`;
            const userMessageId = `msg_${crypto.randomUUID()}`;
            const assistantMessageId = `msg_${crypto.randomUUID()}`;

            await store.run(async (db) => {
                await db.insert(users).values({
                    id: userId,
                    username,
                    displayName,
                    passwordHash,
                    role: "user",
                    disabled: false,
                    mustChangePassword: false,
                    authVersion: 1,
                    createdAt: now,
                    updatedAt: now,
                });

                await db.insert(aiProviders).values({
                    id: providerId,
                    ownerUserId: userId,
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
                    userId,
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
                        createdAt: now + 10,
                    },
                ]);
            });

            return {
                userId,
                username,
                password,
                providerId,
                modelId,
                conversationId,
                userMessageId,
                assistantMessageId,
            };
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
            const response = await fetch(path, {
                method,
                headers: body === undefined
                    ? undefined
                    : { "Content-Type": "application/json" },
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
}

/**
 * Inserts a user directly for cookie-authenticated E2E tests, skipping PBKDF2
 * hashing and the `/login` or `/register` form roundtrips.
 */
export async function seedSessionUser(
    app: ProductionAppInstance,
    params: {
        username: string;
        displayName?: string;
        role?: "user" | "admin";
        withAiFixture?: boolean;
    },
): Promise<SeededSessionUser> {
    const id = crypto.randomUUID();
    const displayName = params.displayName ?? params.username;
    const role = params.role ?? "user";
    const now = Date.now();

    await app.store.run(async (db) => {
        await db.insert(users).values({
            id,
            username: params.username,
            displayName,
            passwordHash: "pbkdf2:v1:1:00:00",
            role,
            disabled: false,
            mustChangePassword: false,
            authVersion: 1,
            createdAt: now,
            updatedAt: now,
        });

        if (params.withAiFixture) {
            const providerId = `prov_${crypto.randomUUID()}`;
            const modelId = `model_${crypto.randomUUID()}`;
            const conversationId = `conv_${crypto.randomUUID()}`;
            const userMessageId = `msg_${crypto.randomUUID()}`;
            const assistantMessageId = `msg_${crypto.randomUUID()}`;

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
                    createdAt: now + 10,
                },
            ]);
        }
    });

    return { id, username: params.username, displayName, role };
}

/**
 * Seeds a user, mints a session cookie, runs optional API seeding before the
 * first navigation, and returns an `AsyncDisposable` isolated browser context.
 */
export async function openAuthenticatedPage(
    harness: E2eHarness,
    params: {
        username: string;
        path?: string;
        displayName?: string;
        role?: "user" | "admin";
        withAiFixture?: boolean;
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
    const user = await seedSessionUser(harness.app, {
        username: params.username,
        displayName: params.displayName,
        role: params.role,
        withAiFixture: params.withAiFixture,
    });
    const context = await harness.browser.newContext(params.contextOptions);
    try {
        await authenticateContext(context, harness.app, { id: user.id });
        await params.beforeGoto?.({ context, user });
        const page = await context.newPage();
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
    const { token } = await app.auth.createSession(
        user.id,
        user.authVersion ?? 1,
    );
    await context.addCookies([{
        name: SESSION_COOKIE_NAME,
        value: token,
        domain: "127.0.0.1",
        path: "/",
        httpOnly: true,
        sameSite: "Lax",
    }]);
    return token;
}

export interface E2eHarness extends AsyncDisposable {
    readonly app: ProductionAppInstance;
    readonly browser: Browser;
    readonly origin: string;
    readonly cleanup: AsyncDisposableStack;
    newContext(options?: BrowserContextOptions): Promise<BrowserContext>;
    newPage(
        options?: BrowserContextOptions,
    ): Promise<{ context: BrowserContext; page: Page }>;
    withPage<T>(
        options: BrowserContextOptions,
        fn: (page: Page, context: BrowserContext) => Promise<T>,
    ): Promise<T>;
    sessionOf(
        user: { username: string; password: string },
    ): Promise<StorageState>;
    close(): Promise<void>;
}

/**
 * Starts a production app and Chromium browser backed by an
 * `AsyncDisposableStack`, with helpers for tracked or scoped pages and
 * cached login `storageState`.
 */
export async function openE2eHarness(
    options: {
        app?: ProductionAppOptions;
        browser?: LaunchOptions;
    } = {},
): Promise<E2eHarness> {
    const cleanup = new AsyncDisposableStack();
    const app = await startProductionApp(options.app);
    cleanup.defer(() => app.close());
    const browser = await launchBrowser(options.browser);
    cleanup.defer(() => browser.close());
    const sessions = new Map<string, StorageState>();

    const newContext = async (
        contextOptions?: BrowserContextOptions,
    ): Promise<BrowserContext> => {
        const context = await browser.newContext(contextOptions);
        cleanup.defer(() => context.close());
        return context;
    };

    const newPage = async (contextOptions?: BrowserContextOptions) => {
        const context = await newContext(contextOptions);
        const page = await context.newPage();
        return { context, page };
    };

    const withPage = async <T>(
        contextOptions: BrowserContextOptions,
        fn: (page: Page, context: BrowserContext) => Promise<T>,
    ): Promise<T> => {
        const context = await browser.newContext(contextOptions);
        try {
            const page = await context.newPage();
            return await fn(page, context);
        } finally {
            await context.close();
        }
    };

    const sessionOf = async (
        user: { username: string; password: string },
    ): Promise<StorageState> => {
        const known = sessions.get(user.username);
        if (known) return known;
        return await withPage({}, async (page, context) => {
            await loginAndVisit(page, app.origin, "/", user);
            const state = await context.storageState();
            sessions.set(user.username, state);
            return state;
        });
    };

    const close = () => cleanup.disposeAsync();

    return {
        app,
        browser,
        origin: app.origin,
        cleanup,
        newContext,
        newPage,
        withPage,
        sessionOf,
        close,
        [Symbol.asyncDispose]: close,
    };
}
