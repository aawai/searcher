import { assertEquals, assertNotEquals } from "@std/assert";
import { STATUS_CODE } from "@std/http";
import { eq, sql } from "drizzle-orm";
import type { UserDto } from "@shared/contracts.ts";
import { users } from "../../db/schema.ts";
import {
    cookieHeader,
    expectEnvelope,
    extractCookie,
    TEST_ORIGIN,
    TEST_PASSWORD,
} from "../../testing/helpers.ts";
import { SECURE_SESSION_COOKIE_NAME, SESSION_COOKIE_NAME } from "./service.ts";
import { withAuthTestApp } from "./test-app.ts";

Deno.test("auth security: multiple configured origins accept same-site requests with protocol-appropriate cookies", async () => {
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

Deno.test("auth contract: register, me, logout lifecycle with session cookie", async () => {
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

Deno.test("auth contract: registration enforces password length boundaries", async () => {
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

Deno.test("auth contract: unauthenticated requests to protected endpoints return 401 envelope", async () => {
    await withAuthTestApp(async ({ request }) => {
        const body = await expectEnvelope<never>(
            await request("/api/auth/me"),
            STATUS_CODE.Unauthorized,
        );
        assertEquals(body.status, false);
        assertEquals(body.code, STATUS_CODE.Unauthorized);
    });
});

Deno.test("auth contract: account password change increments authVersion and revokes old sessions", async () => {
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

Deno.test("auth security: Origin and Content-Type checks on mutating endpoints", async () => {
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

Deno.test("auth security: login returns 429 after 10 attempts on one account without affecting others", async () => {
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

Deno.test("auth security: optimistic authVersion check prevents stale password overwrite", async () => {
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

Deno.test("auth spec §14: register/login with optional unique email, login by username or email", async () => {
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

Deno.test("auth spec §14: remember-me session duration (7 vs 30 days) and device listing/revocation", async () => {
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

Deno.test("Auth Session Probe: returns 200 with null for guests and user when signed in", async () => {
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

Deno.test("auth contract: PATCH /api/account preserves omitted email, clears email with null or empty string, and rejects invalid email", async () => {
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

Deno.test("auth contract: register rejects invalid initialPreferences values", async () => {
    await withAuthTestApp(async ({ request }) => {
        for (
            const initialPreferences of [
                { theme: "invalid-theme" },
                { accent: "neon" },
                { botanicalScene: "cactus" },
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

Deno.test("auth security: concurrent password change or disable during login returns uniform 400 with no cookie or session", async () => {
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

Deno.test("auth security: listUserSessions excludes sessions with stale authVersion", async () => {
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
