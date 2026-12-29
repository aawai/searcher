import { test } from "vitest";
import { assert, assertEquals, assertNotEquals } from "@std/assert";
import { STATUS_CODE } from "@std/http/status";
import { eq, sql } from "drizzle-orm";
import { Hono } from "hono";
import sharp from "sharp";
import { Routes } from "@internal/hono/routes.ts";
import { responseMiddleware } from "@internal/hono/middleware/response.ts";
import type { UserDto } from "@shared/contracts.ts";
import type { DatabaseStore, SearchDatabase } from "../../db/database.ts";
import { preferences, sessions, users } from "../../db/schema.ts";
import type { AppEnv } from "../../serve/env.ts";
import {
    cookieHeader,
    createTestStore,
    expectEnvelope,
    expectOk,
    extractCookie,
    insertTestUser,
    TEST_ORIGIN,
    TEST_PASSWORD,
} from "../../testing/helpers.ts";
import { AuditService } from "../audit/service.ts";
import { registerAvatarRoutes } from "../avatar/avatar.route.ts";
import { SystemSettingsStore } from "../system/settings-store.ts";
import { registerUserRoutes } from "../users/users.route.ts";
import { registerAuthRoutes } from "./auth.route.ts";
import { createSessionMiddleware } from "./middleware.ts";
import { createApiSecurityMiddleware } from "./security.ts";
import {
    AuthService,
    SECURE_SESSION_COOKIE_NAME,
    SESSION_ACTIVITY_THROTTLE_MS,
    SESSION_CACHE_MAX_ENTRIES,
    SESSION_CACHE_TTL_MS,
    SESSION_COOKIE_NAME,
} from "./service.ts";
import { withAuthTestApp } from "./test-app.ts";

test("auth security: multiple configured origins accept same-site requests with protocol-appropriate cookies", async () => {
    const httpsOrigin = "https://search.example.com";
    await withAuthTestApp(
        async ({ app }) => {
            for (
                const [origin, username, secure] of [
                    [TEST_ORIGIN, "local_user", false],
                    [httpsOrigin, "remote_user", true],
                ] as const
            ) {
                const cookieName = secure
                    ? SECURE_SESSION_COOKIE_NAME
                    : SESSION_COOKIE_NAME;
                const response = await app.request(
                    `${origin}/api/auth/register`,
                    {
                        method: "POST",
                        headers: { origin, "content-type": "application/json" },
                        body: JSON.stringify({
                            username,
                            displayName: username,
                            password: "Password123!",
                        }),
                    },
                );
                assertEquals(response.status, STATUS_CODE.OK);
                const setCookie = response.headers.get("set-cookie") ?? "";
                assertEquals(setCookie.startsWith(`${cookieName}=`), true);
                assertEquals(setCookie.includes("; Secure"), secure);
                const token = extractCookie(response, cookieName);
                assertNotEquals(token, null);

                const cookie = cookieHeader(token!, cookieName);
                const host = new URL(origin).host;
                assertEquals(
                    (await app.request(`${origin}/api/auth/me`, {
                        headers: { host, cookie },
                    })).status,
                    STATUS_CODE.OK,
                );

                const logout = await app.request(`${origin}/api/auth/logout`, {
                    method: "POST",
                    headers: { origin, cookie },
                });
                assertEquals(logout.status, STATUS_CODE.OK);
                const logoutSetCookie = logout.headers.get("set-cookie") ?? "";
                assertEquals(
                    logoutSetCookie.startsWith(`${cookieName}=`),
                    true,
                );
                assertEquals(logoutSetCookie.includes("; Secure"), secure);
                assertEquals(
                    logout.headers.get("clear-site-data"),
                    '"cookies", "cache"',
                );

                const unauthorized = await app.request(
                    `${origin}/api/auth/me`,
                    {
                        headers: { host },
                    },
                );
                assertEquals(unauthorized.status, STATUS_CODE.Unauthorized);
                const unauthCookie = unauthorized.headers.get("set-cookie") ??
                    "";
                assertEquals(unauthCookie.startsWith(`${cookieName}=`), true);
                assertEquals(unauthCookie.includes("; Secure"), secure);
            }
            for (
                const badOrigin of [
                    "https://untrusted.example.com",
                    TEST_ORIGIN,
                ]
            ) {
                assertEquals(
                    (await app.request(`${httpsOrigin}/api/auth/logout`, {
                        method: "POST",
                        headers: { origin: badOrigin },
                    })).status,
                    STATUS_CODE.Forbidden,
                );
            }
        },
        { origin: `${TEST_ORIGIN},${httpsOrigin}` },
    );
});

test("stale tabs cannot use or log out a different cookie account", async () => {
    await withAuthTestApp(async ({ app, registerUser }) => {
        const alice = await registerUser("tab_alice");
        const bob = await registerUser("tab_bob");
        const headers = {
            origin: TEST_ORIGIN,
            cookie: cookieHeader(bob.token),
            "X-Expected-User-Id": alice.user.id,
        };
        for (const path of ["me", "logout"]) {
            const response = await app.request(`/api/auth/${path}`, {
                method: path === "logout" ? "POST" : "GET",
                headers,
            });
            assertEquals(response.status, 401);
            assertEquals(response.headers.get("set-cookie"), null);
        }
        const response = await app.request("/api/auth/me", {
            headers: { ...headers, "X-Expected-User-Id": bob.user.id },
        });
        assertEquals(
            (await expectOk<{ user: UserDto }>(response)).user.id,
            bob.user.id,
        );
    });
});

test("auth contract: register, me, logout lifecycle with session cookie", async () => {
    await withAuthTestApp(async ({ request, ok, registerUser }) => {
        const alice = await registerUser("alice_contract", {
            displayName: "Alice Contract",
        });
        assertEquals(alice.user.username, "alice_contract");
        assertEquals(alice.user.role, "user");

        const me = await ok<{ user: UserDto }>("/api/auth/me", {
            token: alice.token,
        });
        assertEquals(me.user.id, alice.user.id);

        assertEquals(
            (await request("/api/auth/logout", {
                method: "POST",
                token: alice.token,
            })).status,
            STATUS_CODE.OK,
        );

        const meAfterLogout = await expectEnvelope<never>(
            await request("/api/auth/me", { token: alice.token }),
            STATUS_CODE.Unauthorized,
        );
        assertEquals(meAfterLogout.status, false);
    });
});

test("auth contract: registration enforces password length boundaries", async () => {
    await withAuthTestApp(async ({ request }) => {
        for (
            const [length, expected] of [
                [7, STATUS_CODE.BadRequest],
                [8, STATUS_CODE.OK],
                [128, STATUS_CODE.OK],
                [129, STATUS_CODE.BadRequest],
            ]
        ) {
            const response = await request("/api/auth/register", {
                method: "POST",
                body: {
                    username: `boundary_${length}`,
                    displayName: "Boundary",
                    password: "a".repeat(length),
                },
            });
            assertEquals(
                response.status,
                expected,
                `password length ${length}`,
            );
        }
    });
});

test("auth contract: unauthenticated requests to protected endpoints return 401 envelope", async () => {
    await withAuthTestApp(async ({ request }) => {
        const body = await expectEnvelope<never>(
            await request("/api/auth/me"),
            STATUS_CODE.Unauthorized,
        );
        assertEquals(body.status, false);
        assertEquals(body.code, STATUS_CODE.Unauthorized);
    });
});

test("auth contract: account password change increments authVersion and revokes old sessions", async () => {
    await withAuthTestApp(async ({ request, registerUser }) => {
        const bob = await registerUser("bob_contract", {
            displayName: "Bob Contract",
        });

        assertEquals(
            (await request("/api/account/password", {
                method: "PUT",
                token: bob.token,
                body: {
                    currentPassword: TEST_PASSWORD,
                    newPassword: "NewStrongPassword789!",
                },
            })).status,
            STATUS_CODE.OK,
        );

        assertEquals(
            (await request("/api/auth/me", { token: bob.token })).status,
            STATUS_CODE.Unauthorized,
        );

        const loginRes = await request("/api/auth/login", {
            method: "POST",
            body: {
                username: "bob_contract",
                password: "NewStrongPassword789!",
            },
        });
        assertEquals(loginRes.status, STATUS_CODE.OK);
        const newToken = extractCookie(loginRes);
        assertNotEquals(newToken, null);
        assertEquals(
            (await request("/api/auth/me", { token: newToken! })).status,
            STATUS_CODE.OK,
        );
    });
});

test("auth security: Origin and Content-Type checks on mutating endpoints", async () => {
    await withAuthTestApp(async ({ request }) => {
        const payload = {
            username: "evil_csrf",
            displayName: "Evil",
            password: TEST_PASSWORD,
        };
        assertEquals(
            (await request("/api/auth/register", {
                method: "POST",
                origin: null,
                body: payload,
            })).status,
            STATUS_CODE.Forbidden,
        );
        assertEquals(
            (await request("/api/auth/register", {
                method: "POST",
                origin: "https://attacker.com",
                body: payload,
            })).status,
            STATUS_CODE.Forbidden,
        );
        assertEquals(
            (await request("/api/auth/register", {
                method: "POST",
                headers: { "content-type": "text/plain" },
                body: "hello world",
            })).status,
            STATUS_CODE.UnsupportedMediaType,
        );
    });
});

test("auth security: login returns 429 after 10 attempts on one account without affecting others", async () => {
    await withAuthTestApp(async ({ request }) => {
        const login = (username: string) =>
            request("/api/auth/login", {
                method: "POST",
                body: { username, password: "WrongPassword123!" },
            });
        for (let attempt = 0; attempt < 10; attempt++) {
            assertEquals(
                (await login("ratelimited_user")).status,
                STATUS_CODE.BadRequest,
            );
        }
        const limited = await login("ratelimited_user");
        assertEquals(limited.status, STATUS_CODE.TooManyRequests);
        assertNotEquals(limited.headers.get("Retry-After"), null);

        assertEquals(
            (await login("other_user")).status,
            STATUS_CODE.BadRequest,
        );
    });
});

test("auth security: optimistic authVersion check prevents stale password overwrite", async () => {
    await withAuthTestApp(async ({ store, auth, request, registerUser }) => {
        const carol = await registerUser("carol_race", {
            displayName: "Carol Race",
        });

        const origVerify = auth.verifyPassword.bind(auth);
        auth.verifyPassword = async (candidate: string, hash: string) => {
            const result = await origVerify(candidate, hash);
            await store.run(async (db) => {
                await db.update(users)
                    .set({ authVersion: sql`auth_version + 1` })
                    .where(eq(users.username, "carol_race"));
            });
            return result;
        };

        assertEquals(
            (await request("/api/account/password", {
                method: "PUT",
                token: carol.token,
                body: {
                    currentPassword: TEST_PASSWORD,
                    newPassword: "NewStrongPassword789!",
                },
            })).status,
            STATUS_CODE.Conflict,
        );
    });
});

test("auth spec §14: register/login with optional unique email, login by username or email", async () => {
    await withAuthTestApp(async ({ request, ok, registerUser }) => {
        await registerUser("david_spec14", {
            email: "david@example.com",
            displayName: "David Spec14",
        });

        // Duplicate email registration rejected with 409
        assertEquals(
            (await request("/api/auth/register", {
                method: "POST",
                body: {
                    username: "david_other",
                    email: "david@example.com",
                    displayName: "David Dup",
                    password: TEST_PASSWORD,
                },
            })).status,
            STATUS_CODE.Conflict,
        );

        // Login by email and by username
        const emailLogin = await ok<{ user: UserDto }>("/api/auth/login", {
            method: "POST",
            body: { account: "david@example.com", password: TEST_PASSWORD },
        });
        assertEquals(emailLogin.user.username, "david_spec14");

        assertEquals(
            (await request("/api/auth/login", {
                method: "POST",
                body: { username: "david_spec14", password: TEST_PASSWORD },
            })).status,
            STATUS_CODE.OK,
        );

        const failures = [];
        for (const username of ["david@example.com", "missing@example.com"]) {
            failures.push(
                await expectEnvelope(
                    await request("/api/auth/login", {
                        method: "POST",
                        body: { username, password: "wrong" },
                    }),
                    STATUS_CODE.BadRequest,
                ),
            );
        }
        assertEquals(failures[0], failures[1]);
    });
});

test("auth spec §14: remember-me session duration (7 vs 30 days) and device listing/revocation", async () => {
    await withAuthTestApp(async ({ request, ok, registerUser }) => {
        await registerUser("eve_devices", { displayName: "Eve Devices" });

        const login = async (rememberMe: boolean, expectedMaxAge: string) => {
            const res = await request("/api/auth/login", {
                method: "POST",
                body: {
                    username: "eve_devices",
                    password: TEST_PASSWORD,
                    rememberMe,
                },
            });
            assertEquals(
                res.headers.get("set-cookie")!.includes(
                    `Max-Age=${expectedMaxAge}`,
                ),
                true,
            );
            return extractCookie(res)!;
        };

        const sessionToken2 = await login(false, "604800");
        const sessionToken3 = await login(true, "2592000");

        const { devices } = await ok<{
            devices: Array<{ id: string; isCurrent: boolean }>;
        }>("/api/auth/devices", { token: sessionToken3 });
        assertEquals(devices.length, 3);
        const currentDevice = devices.find((d) => d.isCurrent);
        assertNotEquals(currentDevice, undefined);

        assertEquals(
            (await request("/api/auth/devices/revoke-others", {
                method: "POST",
                token: sessionToken3,
            })).status,
            STATUS_CODE.OK,
        );
        assertEquals(
            (await request("/api/auth/me", { token: sessionToken2 })).status,
            STATUS_CODE.Unauthorized,
        );
        assertEquals(
            (await request("/api/auth/me", { token: sessionToken3 })).status,
            STATUS_CODE.OK,
        );

        const logoutCurrent = await request(
            `/api/auth/devices/${currentDevice!.id}`,
            { method: "DELETE", token: sessionToken3 },
        );
        assertEquals(logoutCurrent.status, STATUS_CODE.OK);
        assertEquals(
            logoutCurrent.headers.get("set-cookie")?.includes("Max-Age=0"),
            true,
        );
        assertEquals(
            (await request("/api/auth/me", { token: sessionToken3 })).status,
            STATUS_CODE.Unauthorized,
        );
    });
});

test("Auth Session Probe: returns 200 with null for guests and user when signed in", async () => {
    await withAuthTestApp(async ({ request, registerUser }) => {
        const guest = await expectEnvelope<{ user: UserDto | null }>(
            await request("/api/auth/session"),
            STATUS_CODE.OK,
        );
        assertEquals(guest.status, true);
        assertEquals(guest.data?.user, null);

        const { token } = await registerUser("session_probe_user", {
            displayName: "Session Probe",
        });
        const signedIn = await expectEnvelope<{ user: UserDto | null }>(
            await request("/api/auth/session", { token }),
            STATUS_CODE.OK,
        );
        assertEquals(signedIn.status, true);
        assertEquals(signedIn.data?.user?.username, "session_probe_user");

        await request("/api/auth/logout", { method: "POST", token });
        const afterLogout = await expectEnvelope<{ user: UserDto | null }>(
            await request("/api/auth/session", { token }),
            STATUS_CODE.OK,
        );
        assertEquals(afterLogout.data?.user, null);
    });
});

test("auth contract: PATCH /api/account preserves omitted email, clears email with null or empty string, and rejects invalid email", async () => {
    await withAuthTestApp(async ({ request, ok, registerUser }) => {
        const { token } = await registerUser("email_clear_user", {
            email: "initial@example.com",
            displayName: "Initial Name",
        });

        const patch = (body: Record<string, unknown>) =>
            ok<{ user: UserDto }>("/api/account", {
                method: "PATCH",
                token,
                body,
            });

        // 1. Omitting email preserves existing email
        const preserved = await patch({ displayName: "Updated Name" });
        assertEquals(preserved.user.displayName, "Updated Name");
        assertEquals(preserved.user.email, "initial@example.com");

        // 2. Sending null clears email
        assertEquals(
            (await patch({ displayName: "Updated Name", email: null })).user
                .email,
            undefined,
        );
        assertEquals(
            (await ok<{ user: UserDto }>("/api/auth/me", { token })).user.email,
            undefined,
        );
        assertEquals(
            (await request("/api/auth/login", {
                method: "POST",
                body: {
                    account: "initial@example.com",
                    password: TEST_PASSWORD,
                },
            })).status,
            STATUS_CODE.BadRequest,
        );

        // 3. Re-add email, then clear with empty/whitespace string
        assertEquals(
            (await patch({ email: "  ReAdded@Example.COM " })).user.email,
            "readded@example.com",
        );
        assertEquals((await patch({ email: "   " })).user.email, undefined);

        // 4. Invalid email rejected with 400
        assertEquals(
            (await request("/api/account", {
                method: "PATCH",
                token,
                body: { email: "not-an-email" },
            })).status,
            STATUS_CODE.BadRequest,
        );
    });
});

test("auth contract: register rejects invalid initialPreferences values", async () => {
    await withAuthTestApp(async ({ request }) => {
        for (
            const initialPreferences of [
                { theme: "invalid-theme" },
                { accent: "neon" },
                { botanicalScene: "cactus" },
                { visualStyle: "neon" },
                { tabIcon: "invalid" },
            ]
        ) {
            const res = await request("/api/auth/register", {
                method: "POST",
                body: {
                    username: "invalid_prefs_user",
                    displayName: "Invalid Prefs",
                    password: TEST_PASSWORD,
                    initialPreferences,
                },
            });
            assertEquals(res.status, STATUS_CODE.BadRequest);
        }
    });
});

test("auth contract: register accepts pebble and retro initialPreferences.visualStyle", async () => {
    await withAuthTestApp(async ({ store, request }) => {
        for (const [idx, visualStyle] of (["pebble", "retro"] as const).entries()) {
            const regRes = await request("/api/auth/register", {
                method: "POST",
                body: {
                    username: `quadrant_style_${idx}`,
                    displayName: `Quadrant ${visualStyle}`,
                    password: TEST_PASSWORD,
                    initialPreferences: { visualStyle },
                },
            });
            const data = await expectOk<{ user: UserDto }>(regRes);
            const [row] = await store.run((db) =>
                db.select({ visualStyle: preferences.visualStyle })
                    .from(preferences)
                    .where(eq(preferences.userId, data.user.id))
            );
            assertEquals(row?.visualStyle, visualStyle);
        }
    });
});

test("auth security: concurrent password change or disable during login returns uniform 400 with no cookie or session", async () => {
    await withAuthTestApp(async ({ store, auth, request, registerUser }) => {
        const reg = await registerUser("login_race_user");
        const origVerify = auth.verifyPassword.bind(auth);
        let mode: "bump" | "disable" = "bump";
        auth.verifyPassword = async (candidate: string, hash: string) => {
            const ok = await origVerify(candidate, hash);
            await store.run(async (db) => {
                if (mode === "bump") {
                    await db.update(users)
                        .set({ authVersion: sql`auth_version + 1` })
                        .where(eq(users.id, reg.user.id));
                } else {
                    await db.update(users)
                        .set({ disabled: true })
                        .where(eq(users.id, reg.user.id));
                }
            });
            return ok;
        };

        // 1. Concurrent authVersion bump during PBKDF2 verify
        const bumpRes = await request("/api/auth/login", {
            method: "POST",
            body: { username: "login_race_user", password: TEST_PASSWORD },
        });
        assertEquals(bumpRes.status, STATUS_CODE.BadRequest);
        assertEquals(bumpRes.headers.get("set-cookie"), null);
        const bumpBody = await bumpRes.json();
        assertEquals(
            bumpBody.message,
            "用户名、邮箱或密码错误。忘记密码请联系管理员重置。",
        );

        // 2. Concurrent disable during PBKDF2 verify
        mode = "disable";
        const disableRes = await request("/api/auth/login", {
            method: "POST",
            body: { username: "login_race_user", password: TEST_PASSWORD },
        });
        assertEquals(disableRes.status, STATUS_CODE.BadRequest);
        assertEquals(disableRes.headers.get("set-cookie"), null);
    });
});

test("auth security: listUserSessions excludes sessions with stale authVersion", async () => {
    await withAuthTestApp(async ({ store, auth, registerUser }) => {
        const reg = await registerUser("stale_session_list");
        // Insert a stale authVersion=1 session, then bump user.authVersion to 2 and insert a fresh session.
        await auth.createSession(reg.user.id, 1);
        await store.run(async (db) => {
            await db.update(users)
                .set({ authVersion: 2 })
                .where(eq(users.id, reg.user.id));
        });
        const fresh = await auth.createSession(reg.user.id, 2);

        const listed = await auth.listUserSessions(reg.user.id, fresh.token);
        assertEquals(listed.length, 1);
        assertEquals(listed[0].isCurrent, true);
    });
});

function spyStoreRead(store: DatabaseStore) {
    const original = store.read.bind(store);
    const state = { calls: 0, lastSelectKeys: [] as string[] };
    store.read = <T>(
        fn: (db: SearchDatabase) => Promise<T> | T,
    ): Promise<T> => {
        state.calls += 1;
        return original((db) => {
            const proxy = new Proxy(db, {
                get(target, prop) {
                    if (prop === "select") {
                        return (fields?: Record<string, unknown>) => {
                            state.lastSelectKeys = fields
                                ? Object.keys(fields)
                                : [];
                            return (target.select as (
                                f?: Record<string, unknown>,
                            ) => unknown)(fields);
                        };
                    }
                    const value = Reflect.get(target, prop, target);
                    return typeof value === "function"
                        ? value.bind(target)
                        : value;
                },
            });
            return fn(proxy);
        });
    };
    return state;
}

test("auth session cache: slim SELECT, 10s TTL hit/expiry, shallow copy isolation, and expiresAt cap", async () => {
    const store = await createTestStore();
    try {
        let clock = 1_000_000;
        const auth = new AuthService({
            store,
            origin: TEST_ORIGIN,
            now: () => clock,
        });
        const readSpy = spyStoreRead(store);
        const userId = await insertTestUser(store, {
            username: "cache_ttl_user",
            displayName: "Initial Display",
            role: "user",
        });
        const { token } = await auth.createSession(userId, 1);

        // 1. Cache miss uses slim SELECT (no passwordHash or whole-table select)
        const first = await auth.authenticateSessionToken(token);
        assertNotEquals(first, null);
        assertEquals(first!.displayName, "Initial Display");
        assertEquals(first!.role, "user");
        assertEquals(readSpy.calls, 1);
        assertEquals(readSpy.lastSelectKeys.includes("passwordHash"), false);
        assertEquals(readSpy.lastSelectKeys.includes("user"), false);
        assertEquals(readSpy.lastSelectKeys.includes("session"), false);
        assertEquals(readSpy.lastSelectKeys.includes("userId"), true);
        assertEquals(readSpy.lastSelectKeys.includes("avatarId"), true);

        // Mutating returned DTO must not poison cached entry
        first!.displayName = "Tampered Name";

        // Update DB directly behind cache's back
        await store.run(async (db) => {
            await db.update(users)
                .set({ displayName: "Updated Display", role: "admin" })
                .where(eq(users.id, userId));
        });

        // 2. Cache hit within TTL (< 10_000 ms): zero DB read, original cached DTO
        clock += SESSION_CACHE_TTL_MS - 1;
        const hit = await auth.authenticateSessionToken(token);
        assertEquals(readSpy.calls, 1);
        assertEquals(hit!.displayName, "Initial Display");
        assertEquals(hit!.role, "user");

        // 3. Cache expiry at TTL boundary: re-queries DB and observes updates
        clock += 1;
        const refreshed = await auth.authenticateSessionToken(token);
        assertEquals(readSpy.calls, 2);
        assertEquals(refreshed!.displayName, "Updated Display");
        assertEquals(refreshed!.role, "admin");

        // 4. Short-lived session caps cachedUntil at expiresAt and deletes on expiry
        const shortToken = auth.generateSessionToken();
        const shortHash = await auth.hashToken(shortToken);
        await store.run(async (db) => {
            await db.insert(sessions).values({
                tokenHash: shortHash,
                userId,
                authVersion: 1,
                lastActiveAt: clock,
                expiresAt: clock + 3_000,
                createdAt: clock,
            });
        });
        assertNotEquals(await auth.authenticateSessionToken(shortToken), null);
        clock += 2_999;
        assertNotEquals(await auth.authenticateSessionToken(shortToken), null);
        clock += 1;
        assertEquals(await auth.authenticateSessionToken(shortToken), null);
        const remaining = await store.run((db) =>
            db.select({ tokenHash: sessions.tokenHash })
                .from(sessions)
                .where(eq(sessions.tokenHash, shortHash))
                .all()
        );
        assertEquals(remaining.length, 0);
    } finally {
        await store.close();
    }
});

test("auth session cache: cache hit throttles async lastActiveAt updates cleanly", async () => {
    const store = await createTestStore();
    try {
        let clock = 0;
        const auth = new AuthService({
            store,
            origin: TEST_ORIGIN,
            now: () => clock,
        });
        const readSpy = spyStoreRead(store);
        const userId = await insertTestUser(store, {
            username: "cache_activity_user",
        });
        const { token, tokenHash } = await auth.createSession(userId, 1);

        // Cache miss at t=55s (< 60s throttle): populates cache with lastActiveAt=0
        clock = SESSION_ACTIVITY_THROTTLE_MS - 5_000;
        assertNotEquals(
            await auth.authenticateSessionToken(token, {
                updateActivity: true,
            }),
            null,
        );
        assertEquals(readSpy.calls, 1);

        let runCalls = 0;
        const originalRun = store.run.bind(store);
        store.run = <T>(fn: Parameters<typeof originalRun>[0]): Promise<T> => {
            runCalls += 1;
            return originalRun(fn) as Promise<T>;
        };

        // Cache hit at t=61s (>= 60s throttle): triggers single async write
        clock = SESSION_ACTIVITY_THROTTLE_MS + 1_000;
        assertNotEquals(
            await auth.authenticateSessionToken(token, {
                updateActivity: true,
            }),
            null,
        );
        assertEquals(readSpy.calls, 1);
        assertEquals(runCalls, 1);

        // Second cache hit at t=62s: throttled, no duplicate write
        clock = SESSION_ACTIVITY_THROTTLE_MS + 2_000;
        assertNotEquals(
            await auth.authenticateSessionToken(token, {
                updateActivity: true,
            }),
            null,
        );
        assertEquals(readSpy.calls, 1);
        assertEquals(runCalls, 1);

        await auth.flushPendingActivity();
        store.run = originalRun;

        const [sessionRow] = await store.run((db) =>
            db.select({ lastActiveAt: sessions.lastActiveAt })
                .from(sessions)
                .where(eq(sessions.tokenHash, tokenHash))
                .limit(1)
                .all()
        );
        assertEquals(
            sessionRow?.lastActiveAt,
            SESSION_ACTIVITY_THROTTLE_MS + 1_000,
        );
    } finally {
        await store.close();
    }
});

test("auth session cache: bounded LRU evicts least-recently-used entry at SESSION_CACHE_MAX_ENTRIES", async () => {
    const store = await createTestStore();
    try {
        const clock = 10_000;
        const auth = new AuthService({
            store,
            origin: TEST_ORIGIN,
            now: () => clock,
        });
        const userId = await insertTestUser(store, {
            username: "cache_lru_user",
        });

        const total = SESSION_CACHE_MAX_ENTRIES + 1;
        const tokens = Array.from(
            { length: total },
            (_, idx) => `lru-token-${idx}`,
        );
        const hashes = await Promise.all(
            tokens.map((token) => auth.hashToken(token)),
        );
        await store.run(async (db) => {
            await db.insert(sessions).values(
                hashes.map((tokenHash) => ({
                    tokenHash,
                    userId,
                    authVersion: 1,
                    lastActiveAt: clock,
                    expiresAt: clock + 60_000,
                    createdAt: clock,
                })),
            );
        });

        const readSpy = spyStoreRead(store);
        // Fill cache to exact max capacity [0 .. MAX-1]
        for (let i = 0; i < SESSION_CACHE_MAX_ENTRIES; i++) {
            assertNotEquals(
                await auth.authenticateSessionToken(tokens[i]),
                null,
            );
        }
        assertEquals(readSpy.calls, SESSION_CACHE_MAX_ENTRIES);

        // Promote token[0] to MRU so token[1] becomes LRU
        readSpy.calls = 0;
        assertNotEquals(await auth.authenticateSessionToken(tokens[0]), null);
        assertEquals(readSpy.calls, 0);

        // Insert MAX+1 entry -> must evict token[1], keeping token[0]
        assertNotEquals(
            await auth.authenticateSessionToken(tokens[total - 1]),
            null,
        );
        assertEquals(readSpy.calls, 1);

        readSpy.calls = 0;
        assertNotEquals(await auth.authenticateSessionToken(tokens[0]), null);
        assertEquals(readSpy.calls, 0);
        assertNotEquals(await auth.authenticateSessionToken(tokens[1]), null);
        assertEquals(readSpy.calls, 1);
    } finally {
        await store.close();
    }
});

test("auth session cache: revocation methods, clear/role invalidation, and in-flight epoch guard", async () => {
    const store = await createTestStore();
    try {
        const clock = 50_000;
        const auth = new AuthService({
            store,
            origin: TEST_ORIGIN,
            now: () => clock,
        });
        const readSpy = spyStoreRead(store);
        const userA = await insertTestUser(store, {
            username: "cache_revoke_a",
            role: "user",
        });
        const userB = await insertTestUser(store, {
            username: "cache_revoke_b",
            role: "user",
        });

        // 1. revokeSession
        const s1 = await auth.createSession(userA, 1);
        assertNotEquals(await auth.authenticateSessionToken(s1.token), null);
        await auth.revokeSession(s1.token);
        assertEquals(await auth.authenticateSessionToken(s1.token), null);

        // 2. revokeOtherUserSessions keeps current cached, evicts others
        const sKeep = await auth.createSession(userA, 1);
        const sOther = await auth.createSession(userA, 1);
        assertNotEquals(await auth.authenticateSessionToken(sKeep.token), null);
        assertNotEquals(
            await auth.authenticateSessionToken(sOther.token),
            null,
        );
        await auth.revokeOtherUserSessions(userA, sKeep.token);
        readSpy.calls = 0;
        assertNotEquals(await auth.authenticateSessionToken(sKeep.token), null);
        assertEquals(readSpy.calls, 0);
        assertEquals(await auth.authenticateSessionToken(sOther.token), null);

        // 3. revokeUserSessionById
        const sById = await auth.createSession(userA, 1);
        assertNotEquals(await auth.authenticateSessionToken(sById.token), null);
        assertEquals(
            await auth.revokeUserSessionById(
                userA,
                sById.tokenHash.slice(0, 16),
            ),
            true,
        );
        assertEquals(await auth.authenticateSessionToken(sById.token), null);

        // 4. revokeAllUserSessions leaves other users cached
        const sB = await auth.createSession(userB, 1);
        assertNotEquals(await auth.authenticateSessionToken(sKeep.token), null);
        assertNotEquals(await auth.authenticateSessionToken(sB.token), null);
        await auth.revokeAllUserSessions(userA);
        assertEquals(await auth.authenticateSessionToken(sKeep.token), null);
        readSpy.calls = 0;
        assertNotEquals(await auth.authenticateSessionToken(sB.token), null);
        assertEquals(readSpy.calls, 0);

        // 5. invalidateUserSessionsCache immediately reflects direct DB role change
        await store.run(async (db) => {
            await db.update(users).set({ role: "admin" }).where(
                eq(users.id, userB),
            );
        });
        assertEquals(
            (await auth.authenticateSessionToken(sB.token))!.role,
            "user",
        );
        auth.invalidateUserSessionsCache(userB);
        assertEquals(
            (await auth.authenticateSessionToken(sB.token))!.role,
            "admin",
        );

        // 6. clearSessionCache drops cached entries
        readSpy.calls = 0;
        assertNotEquals(await auth.authenticateSessionToken(sB.token), null);
        assertEquals(readSpy.calls, 0);
        auth.clearSessionCache();
        assertNotEquals(await auth.authenticateSessionToken(sB.token), null);
        assertEquals(readSpy.calls, 1);

        // 7. In-flight store.read() epoch guard prevents stale repopulation
        const sRace = await auth.createSession(userB, 1);
        const origRead = store.read.bind(store);
        let releaseRead!: () => void;
        let readEntered!: () => void;
        const enteredPromise = new Promise<void>((resolve) => {
            readEntered = resolve;
        });
        const gatePromise = new Promise<void>((resolve) => {
            releaseRead = resolve;
        });
        store.read = async <T>(
            fn: Parameters<typeof origRead>[0],
        ): Promise<T> => {
            const result = await origRead(fn);
            readEntered();
            await gatePromise;
            return result as T;
        };

        const inflightAuth = auth.authenticateSessionToken(sRace.token);
        await enteredPromise;
        await store.run(async (db) => {
            await db.update(users)
                .set({ displayName: "Post-Invalidation" })
                .where(eq(users.id, userB));
        });
        auth.invalidateUserSessionsCache(userB);
        releaseRead();
        await inflightAuth;
        store.read = origRead;

        const afterRace = await auth.authenticateSessionToken(sRace.token);
        assertEquals(afterRace!.displayName, "Post-Invalidation");
    } finally {
        await store.close();
    }
});

test("auth session cache: HTTP mutations invalidate cached sessions immediately (profile, avatar, password, admin actions)", async () => {
    const store = await createTestStore();
    try {
        // Freeze clock so cache never expires via TTL during this test.
        const fixedClock = 100_000;
        const auth = new AuthService({
            store,
            origin: TEST_ORIGIN,
            now: () => fixedClock,
        });
        const settings = new SystemSettingsStore(":memory:");
        const audit = new AuditService({ store, now: () => fixedClock });
        const deps = {
            store,
            auth,
            origin: TEST_ORIGIN,
            settings,
            now: () => fixedClock,
        };
        const app = new Hono<AppEnv>();
        app.use("*", responseMiddleware);
        app.use("/api/*", createApiSecurityMiddleware({ origin: TEST_ORIGIN }));
        const routes = new Routes<AppEnv>();
        registerAuthRoutes(routes, deps);
        registerUserRoutes(routes, deps, audit);
        registerAvatarRoutes(routes, deps);
        routes.mount(app, [createSessionMiddleware(auth)]);

        const request = (
            path: string,
            opts: {
                method?: string;
                token?: string;
                body?: unknown;
                form?: FormData;
            } = {},
        ) => {
            const headers: Record<string, string> = { origin: TEST_ORIGIN };
            if (opts.token) headers.cookie = cookieHeader(opts.token);
            let body: BodyInit | undefined;
            if (opts.form) {
                body = opts.form;
            } else if (opts.body !== undefined) {
                headers["content-type"] = "application/json";
                body = JSON.stringify(opts.body);
            }
            return app.request(path, {
                method: opts.method ?? "GET",
                headers,
                body,
            });
        };

        const adminId = await insertTestUser(store, {
            username: "cache_http_admin",
            role: "admin",
        });
        const adminSession = await auth.createSession(adminId, 1);

        const regRes = await request("/api/auth/register", {
            method: "POST",
            body: {
                username: "cache_http_user",
                displayName: "Before Patch",
                password: TEST_PASSWORD,
            },
        });
        const regData = await expectOk<{ user: UserDto }>(regRes);
        const userId = regData.user.id;
        let userToken = extractCookie(regRes)!;
        assert(userToken);

        const getMe = async (token: string) =>
            (await expectOk<{ user: UserDto }>(
                await request("/api/auth/me", { token }),
            )).user;

        // Prime session cache
        assertEquals((await getMe(userToken)).displayName, "Before Patch");

        // 1. Profile update invalidates immediately
        await expectOk(
            await request("/api/account", {
                method: "PATCH",
                token: userToken,
                body: { displayName: "After Patch" },
            }),
        );
        assertEquals((await getMe(userToken)).displayName, "After Patch");

        // 2. Avatar upload / recrop / delete invalidate immediately
        const pngBytes = new Uint8Array(
            await sharp({
                create: {
                    width: 16,
                    height: 16,
                    channels: 4,
                    background: { r: 100, g: 120, b: 200, alpha: 1 },
                },
            }).png().toBuffer(),
        );
        const form = new FormData();
        form.append(
            "avatar",
            new File([pngBytes as BlobPart], "a.png", { type: "image/png" }),
        );
        const uploaded = await expectOk<{ avatarUrl: string }>(
            await request("/api/account/avatar", {
                method: "POST",
                token: userToken,
                form,
            }),
        );
        assertEquals((await getMe(userToken)).avatarUrl, uploaded.avatarUrl);

        const recropped = await expectOk<{ avatarUrl: string }>(
            await request("/api/account/avatar/crop", {
                method: "PATCH",
                token: userToken,
                body: { x: 0, y: 0, size: 0.5 },
            }),
        );
        assertNotEquals(recropped.avatarUrl, uploaded.avatarUrl);
        assertEquals((await getMe(userToken)).avatarUrl, recropped.avatarUrl);

        await expectOk(
            await request("/api/account/avatar", {
                method: "DELETE",
                token: userToken,
            }),
        );
        assertEquals((await getMe(userToken)).avatarUrl, null);

        // 3. Admin disable immediately invalidates cached session
        await expectEnvelope(
            await request(`/api/admin/users/${userId}`, {
                method: "PATCH",
                token: adminSession.token,
                body: { disabled: true },
            }),
            STATUS_CODE.OK,
        );
        assertEquals(
            (await request("/api/auth/me", { token: userToken })).status,
            STATUS_CODE.Unauthorized,
        );

        // Re-enable user and log in again
        await expectEnvelope(
            await request(`/api/admin/users/${userId}`, {
                method: "PATCH",
                token: adminSession.token,
                body: { disabled: false },
            }),
            STATUS_CODE.OK,
        );
        const loginAfterEnable = await request("/api/auth/login", {
            method: "POST",
            body: { username: "cache_http_user", password: TEST_PASSWORD },
        });
        assertEquals(loginAfterEnable.status, STATUS_CODE.OK);
        userToken = extractCookie(loginAfterEnable)!;
        await getMe(userToken); // warm cache

        // 4. Admin password reset immediately invalidates cached session
        await expectEnvelope(
            await request(`/api/admin/users/${userId}/password`, {
                method: "PUT",
                token: adminSession.token,
                body: { password: "TempPassword123!" },
            }),
            STATUS_CODE.OK,
        );
        assertEquals(
            (await request("/api/auth/me", { token: userToken })).status,
            STATUS_CODE.Unauthorized,
        );

        const loginAfterReset = await request("/api/auth/login", {
            method: "POST",
            body: { username: "cache_http_user", password: "TempPassword123!" },
        });
        assertEquals(loginAfterReset.status, STATUS_CODE.OK);
        userToken = extractCookie(loginAfterReset)!;
        await getMe(userToken); // warm cache

        // 5. Self password change immediately invalidates cached session
        await expectEnvelope(
            await request("/api/account/password", {
                method: "PUT",
                token: userToken,
                body: {
                    currentPassword: "TempPassword123!",
                    newPassword: "FinalPassword123!",
                },
            }),
            STATUS_CODE.OK,
        );
        assertEquals(
            (await request("/api/auth/me", { token: userToken })).status,
            STATUS_CODE.Unauthorized,
        );

        const loginAfterSelfChange = await request("/api/auth/login", {
            method: "POST",
            body: {
                username: "cache_http_user",
                password: "FinalPassword123!",
            },
        });
        assertEquals(loginAfterSelfChange.status, STATUS_CODE.OK);
        userToken = extractCookie(loginAfterSelfChange)!;
        await getMe(userToken); // warm cache

        // 6. Admin soft-delete immediately invalidates cached session
        await expectEnvelope(
            await request(`/api/admin/users/${userId}?confirm=true`, {
                method: "DELETE",
                token: adminSession.token,
            }),
            STATUS_CODE.OK,
        );
        assertEquals(
            (await request("/api/auth/me", { token: userToken })).status,
            STATUS_CODE.Unauthorized,
        );
    } finally {
        await store.close();
    }
});
