import { assert } from "@std/assert";
import { Routes } from "@internal/hono/routes.ts";
import { Hono } from "hono";
import { responseMiddleware } from "@internal/hono/middleware/response.ts";
import type { UserDto } from "@shared/contracts.ts";
import { createSessionMiddleware } from "./middleware.ts";
import { createApiSecurityMiddleware } from "./security.ts";
import { registerAuthRoutes } from "./auth.route.ts";
import { AuthService } from "./service.ts";
import { registerUserRoutes } from "../users/users.route.ts";
import { registerAuditRoutes } from "../audit/audit.route.ts";
import { AuditService } from "../audit/service.ts";
import { SystemSettingsStore } from "../system/settings-store.ts";
import type { AppDeps, AppEnv } from "../../serve/env.ts";
import {
    cookieHeader,
    createTestStore,
    expectOk,
    extractCookie,
    insertTestUser,
    TEST_ORIGIN,
    TEST_PASSWORD,
    type TestRequestOptions,
    type TestUserSession,
} from "../../testing/helpers.ts";

export function createAuthTestApp(deps: AppDeps): Hono<AppEnv> {
    const app = new Hono<AppEnv>();
    app.use("*", responseMiddleware);
    app.use("/api/*", createApiSecurityMiddleware({ origin: deps.origin }));

    const audit = new AuditService({ store: deps.store, now: deps.now });
    const routes = new Routes<AppEnv>();
    registerAuthRoutes(routes, deps);
    registerUserRoutes(routes, deps, audit);
    registerAuditRoutes(routes, deps, audit);

    routes.mount(app, [createSessionMiddleware(deps.auth)]);
    return app;
}

export async function withAuthTestApp<T>(
    fn: (ctx: {
        store: AppDeps["store"];
        auth: AuthService;
        app: Hono<AppEnv>;
        settings: SystemSettingsStore;
        request: (path: string, opts?: TestRequestOptions) => Promise<Response>;
        ok: <R>(path: string, opts?: TestRequestOptions) => Promise<R>;
        registerUser: (
            username: string,
            opts?: { displayName?: string; password?: string; email?: string },
        ) => Promise<TestUserSession>;
        createAdmin: (
            username: string,
            displayName?: string,
        ) => Promise<{ id: string; token: string }>;
    }) => Promise<T>,
    options?: { origin?: string },
): Promise<T> {
    const origin = options?.origin ?? TEST_ORIGIN;
    const store = await createTestStore();
    try {
        const auth = new AuthService({ store, origin });
        const settings = new SystemSettingsStore(":memory:");
        const app = createAuthTestApp({
            store,
            auth,
            origin,
            settings,
            now: () => Date.now(),
        });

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
                if (typeof opts.body === "string") {
                    body = opts.body;
                } else {
                    headers["content-type"] = "application/json";
                    body = JSON.stringify(opts.body);
                }
            }
            if (opts.headers) Object.assign(headers, opts.headers);
            return await app.request(path, {
                method: opts.method ?? "GET",
                headers,
                body,
            });
        };

        const ok = async <R>(
            path: string,
            opts?: TestRequestOptions,
        ): Promise<R> => expectOk<R>(await request(path, opts));

        const registerUser = async (
            username: string,
            opts: { displayName?: string; password?: string; email?: string } =
                {},
        ): Promise<TestUserSession> => {
            const res = await request("/api/auth/register", {
                method: "POST",
                body: {
                    username,
                    displayName: opts.displayName ?? `Display ${username}`,
                    password: opts.password ?? TEST_PASSWORD,
                    ...(opts.email !== undefined ? { email: opts.email } : {}),
                },
            });
            const data = await expectOk<{ user: UserDto }>(res);
            const token = extractCookie(res);
            assert(token, "Missing session cookie after register");
            return { user: data.user, token, cookie: cookieHeader(token) };
        };

        const createAdmin = async (
            username: string,
            displayName = username,
        ): Promise<{ id: string; token: string }> => {
            const id = await insertTestUser(store, {
                username,
                displayName,
                role: "admin",
            });
            const { token } = await auth.createSession(id, 1);
            return { id, token };
        };

        return await fn({
            store,
            auth,
            app,
            settings,
            request,
            ok,
            registerUser,
            createAdmin,
        });
    } finally {
        await store.close();
    }
}
