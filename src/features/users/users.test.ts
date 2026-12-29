import { test } from "vitest";
import { assertEquals, assertNotEquals } from "@std/assert";
import { STATUS_CODE } from "@std/http/status";
import { eq } from "drizzle-orm";
import type { AdminUserDto, AuditLogDto } from "@shared/contracts.ts";
import { preferences, users } from "../../db/schema.ts";
import {
    expectEnvelope,
    extractCookie,
    seedTestSession,
    TEST_PASSWORD,
} from "../../testing/helpers.ts";
import { withAuthTestApp } from "../auth/test-app.ts";

test("users admin contract: role-based access control and user management", async () => {
    await withAuthTestApp(
        async ({ request, ok, store, auth, createAdmin }) => {
            const normal = await seedTestSession(store, auth, "normal_user");

            const forbidden = await expectEnvelope<never>(
                await request("/api/admin/users", { token: normal.token }),
                STATUS_CODE.Forbidden,
            );
            assertEquals(forbidden.status, false);

            const admin = await createAdmin("admin_tester", "Admin Tester");
            const list = await ok<{
                items: AdminUserDto[];
                page: number;
                total: number;
            }>("/api/admin/users", { token: admin.token });
            assertEquals(list.items.length, 2);

            const targetUser = list.items.find((u) =>
                u.username === "normal_user"
            );
            assertNotEquals(targetUser, undefined);

            assertEquals(
                (await request(`/api/admin/users/${targetUser!.id}`, {
                    method: "PATCH",
                    token: admin.token,
                    body: { disabled: true },
                })).status,
                STATUS_CODE.OK,
            );
            assertEquals(
                (await request("/api/auth/me", { token: normal.token })).status,
                STATUS_CODE.Unauthorized,
            );

            // Disabling the admin themselves is forbidden (403)
            assertEquals(
                (await request(`/api/admin/users/${admin.id}`, {
                    method: "PATCH",
                    token: admin.token,
                    body: { disabled: true },
                })).status,
                STATUS_CODE.Forbidden,
            );
        },
    );
});

test("admin spec §15/§16: create, reset password forcing change, two-stage soft delete, and audit logging", async () => {
    await withAuthTestApp(
        async ({ store, settings, request, ok, createAdmin }) => {
            const admin = await createAdmin("super_admin", "Super Admin");
            await settings.update({ defaultTheme: "high-contrast-dark" });

            const created = await ok<
                { user: AdminUserDto & { email?: string } }
            >(
                "/api/admin/users",
                {
                    method: "POST",
                    token: admin.token,
                    body: {
                        username: "target_user",
                        email: "target@example.com",
                        displayName: "Target User",
                        password: TEST_PASSWORD,
                    },
                },
            );
            const targetUserId = created.user.id;
            assertEquals(created.user.username, "target_user");
            assertEquals(created.user.email, "target@example.com");

            const [targetPreferences] = await store.run((db) =>
                db.select({ theme: preferences.theme }).from(preferences)
                    .where(eq(preferences.userId, targetUserId)).limit(1)
            );
            assertEquals(targetPreferences?.theme, "high-contrast-dark");

            // User logs in
            const loginRes = await request("/api/auth/login", {
                method: "POST",
                body: {
                    account: "target@example.com",
                    password: TEST_PASSWORD,
                },
            });
            assertEquals(loginRes.status, STATUS_CODE.OK);
            const userToken = extractCookie(loginRes)!;
            assertNotEquals(userToken, null);
            assertEquals(
                (await ok<{ user: { mustChangePassword: boolean } }>(
                    "/api/auth/me",
                    { token: userToken },
                )).user.mustChangePassword,
                false,
            );

            // Admin resets password -> forces change & revokes old sessions
            assertEquals(
                (await request(`/api/admin/users/${targetUserId}/password`, {
                    method: "PUT",
                    token: admin.token,
                    body: { password: "NewTempPassword123!" },
                })).status,
                STATUS_CODE.OK,
            );
            assertEquals(
                (await request("/api/auth/me", { token: userToken })).status,
                STATUS_CODE.Unauthorized,
            );

            const loginNewRes = await request("/api/auth/login", {
                method: "POST",
                body: {
                    account: "target_user",
                    password: "NewTempPassword123!",
                },
            });
            const loginNewBody = await expectEnvelope<
                { user: { mustChangePassword: boolean } }
            >(loginNewRes, STATUS_CODE.OK);
            assertEquals(loginNewBody.data?.user.mustChangePassword, true);
            const newUserToken = extractCookie(loginNewRes)!;

            // Two-stage delete
            const stage1 = await expectEnvelope<
                { requiresConfirmation: boolean }
            >(
                await request(`/api/admin/users/${targetUserId}`, {
                    method: "DELETE",
                    token: admin.token,
                }),
                STATUS_CODE.BadRequest,
            );
            assertEquals(stage1.data?.requiresConfirmation, true);

            assertEquals(
                (await request(
                    `/api/admin/users/${targetUserId}?confirm=true`,
                    {
                        method: "DELETE",
                        token: admin.token,
                    },
                )).status,
                STATUS_CODE.OK,
            );
            assertEquals(
                (await request("/api/auth/me", { token: newUserToken })).status,
                STATUS_CODE.Unauthorized,
            );
            assertEquals(
                (await request("/api/auth/login", {
                    method: "POST",
                    body: {
                        username: "target_user",
                        password: "NewTempPassword123!",
                    },
                })).status,
                STATUS_CODE.BadRequest,
            );

            // Audit logs (Spec §16)
            const { items } = await ok<{ items: AuditLogDto[] }>(
                "/api/admin/audit-logs",
                { token: admin.token },
            );
            const actions = items.map((i) => i.action);
            for (
                const expected of [
                    "admin.user.create",
                    "admin.user.reset_password",
                    "admin.user.delete",
                ]
            ) {
                assertEquals(actions.includes(expected), true);
            }
            for (const item of items) {
                const metadata = JSON.stringify(item.metadata ?? {});
                assertEquals(metadata.includes("Password"), false);
                assertEquals(metadata.includes("password"), false);
            }
        },
    );
});

test("users admin search: LIKE wildcards in the keyword match literally", async () => {
    await withAuthTestApp(async ({ ok, store, auth, createAdmin }) => {
        await seedTestSession(store, auth, "review_admin");
        await seedTestSession(store, auth, "reviewxadmin");
        const admin = await createAdmin("search_admin", "Search Admin");
        const search = async (q: string) =>
            (await ok<{ items: AdminUserDto[]; total: number }>(
                `/api/admin/users?q=${encodeURIComponent(q)}`,
                { token: admin.token },
            )).items.map((u) => u.username).sort();

        assertEquals(await search("review_admin"), ["review_admin"]);
        assertEquals(await search("w_a"), ["review_admin"]);
        assertEquals(await search("review%admin"), []);
        assertEquals(await search("review"), ["review_admin", "reviewxadmin"]);
    });
});

test("admin user list paginates and filters before counting", async () => {
    await withAuthTestApp(async ({ store, auth, ok }) => {
        const now = Date.now();
        const adminId = crypto.randomUUID();
        await store.run(async (db) => {
            await db.insert(users).values(
                Array.from({ length: 26 }, (_, i) => ({
                    id: i === 0 ? adminId : crypto.randomUUID(),
                    username: `pageuser${i}`,
                    displayName: `User ${i}`,
                    passwordHash: "dummyhash",
                    role: i === 0 ? "admin" as const : "user" as const,
                    disabled: i === 1,
                    authVersion: 1,
                    createdAt: now + i,
                    updatedAt: now + i,
                })),
            );
        });
        const { token } = await auth.createSession(adminId, 1);
        const list = (query: string) =>
            ok<{ items: AdminUserDto[]; total: number }>(
                `/api/admin/users${query}`,
                { token },
            );

        const first = await list("");
        assertEquals(first.total, 26);
        assertEquals(first.items.length, 20);
        assertEquals((await list("?page=2")).items.length, 6);
        assertEquals((await list("?limit=50")).items.length, 26);
        assertEquals(
            (await list("?filter=admin")).items.map((u) => u.username),
            ["pageuser0"],
        );
        assertEquals(
            (await list("?filter=disabled")).items.map((u) => u.username),
            ["pageuser1"],
        );
        assertEquals((await list("?filter=disabled&q=pageuser2")).total, 0);
    });
});
