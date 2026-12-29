import { rm } from "node:fs/promises";
import { makeTempDir } from "@internal/fs/runtime.ts";
import { assert, assertEquals } from "@std/assert";
import type { Hono } from "hono";
import { DEFAULT_BOTANICAL_SCENE, type Envelope, type UserDto } from "@shared/contracts.ts";
import type { CreateAppOptions } from "../app.ts";
import type { DatabaseStore } from "../db/database.ts";
import { createMemoryTestStore, createMigratedStore } from "./database.ts";
import { preferences, users } from "../db/schema.ts";
import { AuthService, SESSION_COOKIE_NAME } from "../features/auth/service.ts";
import { DEFAULT_SYSTEM_SETTINGS, SystemSettingsStore } from "../features/system/settings-store.ts";
import { DocumentAssetStore } from "../features/documents/asset-store.ts";
import type { AppDeps, AppEnv } from "../serve/env.ts";

export const TEST_ORIGIN = "http://localhost:8000";
export const TEST_PASSWORD = "Password123456!";

export const PNG_HEADER = new Uint8Array([
    0x89,
    0x50,
    0x4e,
    0x47,
    0x0d,
    0x0a,
    0x1a,
    0x0a,
    0x00,
    0x00,
    0x00,
    0x0d,
]);

export const JPEG_HEADER = new Uint8Array([
    0xff,
    0xd8,
    0xff,
    0xe0,
    0x00,
    0x10,
    0x4a,
    0x46,
    0x49,
    0x46,
    0x00,
    0x01,
]);

export const WEBP_HEADER = new Uint8Array([
    0x52,
    0x49,
    0x46,
    0x46,
    0x24,
    0x00,
    0x00,
    0x00,
    0x57,
    0x45,
    0x42,
    0x50,
]);

export const AVIF_HEADER = new Uint8Array([
    0x00,
    0x00,
    0x00,
    0x1c,
    0x66,
    0x74,
    0x79,
    0x70,
    0x61,
    0x76,
    0x69,
    0x66,
]);

export const SVG_SAMPLE = new TextEncoder().encode(
    "<svg xmlns='http://www.w3.org/2000/svg'><circle r='10'/></svg>",
);

export interface ParsedSseEvent {
    event: string;
    data: unknown;
}

export function extractCookie(
    response: Response,
    name = SESSION_COOKIE_NAME,
): string | null {
    const setCookie = response.headers.get("set-cookie");
    if (!setCookie) return null;
    const match = setCookie.match(new RegExp(`${name}=([^;]+)`));
    return match ? match[1] : null;
}

export function cookieHeader(
    token: string,
    name = SESSION_COOKIE_NAME,
): string {
    return `${name}=${token}`;
}

export function jsonResponse(data: unknown, status = 200): Response {
    return new Response(JSON.stringify(data), {
        status,
        headers: { "Content-Type": "application/json" },
    });
}

export function parseSseEvents(sseText: string): ParsedSseEvent[] {
    const events: ParsedSseEvent[] = [];
    for (const block of sseText.split(/\n\n+/)) {
        const trimmed = block.trim();
        if (!trimmed) continue;
        let event = "message";
        const dataLines: string[] = [];
        for (const line of trimmed.split("\n")) {
            if (line.startsWith("event:")) {
                event = line.slice(6).trim();
            } else if (line.startsWith("data:")) {
                dataLines.push(line.slice(5).trim());
            }
        }
        const dataRaw = dataLines.join("\n");
        let data: unknown = dataRaw;
        try {
            data = JSON.parse(dataRaw);
        } catch {
            // retain raw string if not valid JSON
        }
        events.push({ event, data });
    }
    return events;
}

export async function expectOk<T>(res: Response): Promise<T> {
    if (res.status !== 200) assertEquals(res.status, 200, await res.text());
    const envelope = (await res.json()) as Envelope<T>;
    assert(envelope.data !== undefined && envelope.data !== null);
    return envelope.data;
}

export async function expectEnvelope<T = unknown>(
    res: Response,
    status?: number,
): Promise<Envelope<T>> {
    if (status !== undefined && res.status !== status) {
        assertEquals(res.status, status, await res.text());
    }
    return (await res.json()) as Envelope<T>;
}

export function createTestClock(start = 1_000_000) {
    let current = start;
    return {
        now: () => current,
        set: (t: number) => {
            current = t;
        },
        advance: (ms: number) => {
            current += ms;
        },
    };
}

export function createTestStore(path?: string): Promise<DatabaseStore> {
    // Explicit paths (including backup tests using ":memory:") exercise migration.
    return path === undefined ? createMemoryTestStore() : createMigratedStore(path);
}

export async function withTestStore<T>(
    fn: (store: DatabaseStore) => Promise<T>,
    path?: string,
): Promise<T> {
    const store = await createTestStore(path);
    try {
        return await fn(store);
    } finally {
        await store.close();
    }
}

export async function withTempDir<T>(
    prefix: string,
    fn: (dir: string) => Promise<T>,
): Promise<T> {
    const dir = await makeTempDir({ prefix });
    try {
        return await fn(dir);
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
}

export async function insertTestUser(
    store: DatabaseStore,
    overrides: Partial<typeof users.$inferInsert> = {},
): Promise<string> {
    const id = overrides.id ?? crypto.randomUUID();
    const now = overrides.createdAt ?? Date.now();
    const username = overrides.username ?? `user_${id.slice(0, 8)}`;
    await store.run(async (db) => {
        await db.insert(users).values({
            id,
            username,
            displayName: overrides.displayName ?? `${username} Display`,
            passwordHash: overrides.passwordHash ?? "dummyhash",
            role: overrides.role ?? "user",
            disabled: overrides.disabled ?? false,
            authVersion: overrides.authVersion ?? 1,
            createdAt: now,
            updatedAt: overrides.updatedAt ?? now,
            ...overrides,
        });
    });
    return id;
}

export interface TestUserSession {
    user: UserDto;
    token: string;
    cookie: string;
}

export function initialTestPreferences(userId: string, settings = DEFAULT_SYSTEM_SETTINGS) {
    return {
        userId,
        defaultEngine: settings.defaultEngine,
        theme: settings.defaultTheme,
        searchTarget: settings.defaultSearchTarget,
        botanicalScene: DEFAULT_BOTANICAL_SCENE,
    };
}

export async function seedTestSession(
    store: DatabaseStore,
    auth: AuthService,
    username: string,
    opts: { displayName?: string; createdAt?: number } = {},
    settings = DEFAULT_SYSTEM_SETTINGS,
): Promise<TestUserSession> {
    const id = await insertTestUser(store, { username, ...opts });
    await store.run((db) => db.insert(preferences).values(initialTestPreferences(id, settings)).run());
    const { token } = await auth.createSession(id, 1);
    const user = await auth.authenticateSessionToken(token);
    assert(user, "Seeded session did not authenticate");
    return { user, token, cookie: cookieHeader(token) };
}

export interface TestRequestOptions {
    method?: string;
    body?: unknown;
    token?: string;
    cookie?: string;
    headers?: Record<string, string>;
    origin?: string | null;
}

export interface CreateTestAppOptions
    extends Partial<Omit<AppDeps, "store" | "auth">> {
    store?: DatabaseStore;
    auth?: AuthService;
    appOptions?: CreateAppOptions;
}

export interface TestAppContext {
    store: DatabaseStore;
    auth: AuthService;
    app: Hono<AppEnv>;
    origin: string;
    seedUser: (
        username: string,
        opts?: { displayName?: string },
    ) => Promise<TestUserSession>;
    registerUser: (
        username: string,
        opts?: { displayName?: string; password?: string; email?: string },
    ) => Promise<TestUserSession>;
    request: (path: string, opts?: TestRequestOptions) => Promise<Response>;
    ok: <T>(path: string, opts?: TestRequestOptions) => Promise<T>;
    close: () => Promise<void>;
}

function isRawBody(value: unknown): value is BodyInit {
    return (
        typeof value === "string" ||
        value instanceof FormData ||
        value instanceof Uint8Array ||
        value instanceof ArrayBuffer ||
        value instanceof Blob ||
        value instanceof URLSearchParams ||
        value instanceof ReadableStream
    );
}

export async function createTestApp(
    options: CreateTestAppOptions = {},
): Promise<TestAppContext> {
    // Store-only fixtures should not load every HTTP route and its dependencies.
    const { createApp } = await import("../app.ts");
    const origin = options.origin ?? TEST_ORIGIN;
    const store = options.store ?? (await createTestStore());
    const auth = options.auth ??
        new AuthService({ store, origin, now: options.now });
    const settings = options.settings ?? new SystemSettingsStore(":memory:");
    const tempAssetsDir = options.documentAssets
        ? null
        : await makeTempDir({ prefix: "searcher-test-doc-assets-" });
    const documentAssets = options.documentAssets ??
        new DocumentAssetStore(tempAssetsDir!);
    const app = createApp(
        {
            store,
            auth,
            origin,
            wallpaper: options.wallpaper,
            icons: options.icons,
            documentAssets,
            documentLockGrants: options.documentLockGrants,
            settings,
            ai: options.ai,
            now: options.now,
        },
        options.appOptions,
    );

    const request = async (
        path: string,
        opts: TestRequestOptions = {},
    ): Promise<Response> => {
        const headers: Record<string, string> = {};
        if (opts.origin !== null) {
            headers.origin = opts.origin ?? origin;
        }
        if (opts.cookie) {
            headers.cookie = opts.cookie;
        } else if (opts.token) {
            headers.cookie = cookieHeader(opts.token);
        }
        let body: BodyInit | undefined;
        if (opts.body !== undefined) {
            if (isRawBody(opts.body)) {
                body = opts.body;
            } else {
                headers["content-type"] = "application/json";
                body = JSON.stringify(opts.body);
            }
        }
        if (opts.headers) {
            Object.assign(headers, opts.headers);
        }
        return await app.request(
            path,
            {
                method: opts.method ?? "GET",
                headers,
                body,
                ...(body instanceof ReadableStream ? { duplex: "half" } : {}),
            } as RequestInit,
        );
    };

    const registerUser: TestAppContext["registerUser"] = async (
        username,
        opts = {},
    ) => {
        const res = await request("/api/auth/register", {
            method: "POST",
            body: {
                username,
                displayName: opts.displayName ?? `${username} Display`,
                password: opts.password ?? TEST_PASSWORD,
                ...(opts.email !== undefined ? { email: opts.email } : {}),
            },
        });
        const data = await expectOk<{ user: UserDto }>(res);
        const token = extractCookie(res);
        assert(token, "Missing session cookie after register");
        return { user: data.user, token, cookie: cookieHeader(token) };
    };

    const ok = async <T>(
        path: string,
        opts?: TestRequestOptions,
    ): Promise<T> => expectOk<T>(await request(path, opts));

    return {
        store,
        auth,
        app,
        origin,
        seedUser: async (username, opts) =>
            seedTestSession(store, auth, username, {
                ...opts,
                createdAt: options.now?.() ?? Date.now(),
            }, await settings.get()),
        registerUser,
        request,
        ok,
        close: async () => {
            await store.close();
            if (tempAssetsDir) {
                await rm(tempAssetsDir, { recursive: true, force: true }).catch(
                    () => {},
                );
            }
        },
    };
}

export async function withTestApp<T>(
    fn: (ctx: TestAppContext) => Promise<T>,
    options?: CreateTestAppOptions,
): Promise<T> {
    const ctx = await createTestApp(options);
    try {
        return await fn(ctx);
    } finally {
        await ctx.close();
    }
}
