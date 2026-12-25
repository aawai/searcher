import { test } from "vitest";
import { assertEquals } from "@std/assert";
import { eq, sql } from "drizzle-orm";
import type { PreferencesDto } from "@shared/contracts.ts";
import { DEFAULT_DOCK_PREFERENCES } from "@shared/dock.ts";
import { preferences, webapps } from "../../db/schema.ts";
import {
    expectEnvelope,
    type TestAppContext,
    withTestApp,
} from "../../testing/helpers.ts";
import type { WebAppDto } from "../bookmarks/service.ts";

const getPrefs = (ctx: TestAppContext, token?: string) =>
    ctx.ok<PreferencesDto>("/api/preferences", token ? { token } : undefined);

const patchPrefs = (
    ctx: TestAppContext,
    token: string,
    body: Record<string, unknown>,
) => ctx.ok<PreferencesDto>("/api/preferences", {
    method: "PATCH",
    token,
    body,
});

const createWebApp = (
    ctx: TestAppContext,
    token: string,
    name: string,
    url: string,
) => ctx.ok<WebAppDto>("/api/webapps", {
    method: "POST",
    token,
    body: { name, url },
});

test("dock preferences: default preferences for guest and new user", async () => {
    await withTestApp(async (ctx) => {
        assertEquals((await getPrefs(ctx)).dock, DEFAULT_DOCK_PREFERENCES);
        const { token } = await ctx.registerUser("dock_user_1");
        assertEquals(
            (await getPrefs(ctx, token)).dock,
            DEFAULT_DOCK_PREFERENCES,
        );
    });
});

test("dock preferences: systemOrder reordering and validation guards", async () => {
    await withTestApp(async (ctx) => {
        const { token } = await ctx.registerUser("dock_order_user");

        const reordered = [
            "ai",
            "notes",
            "apps",
            "home",
            "trash",
            "settings",
        ] as const;
        assertEquals(
            (await patchPrefs(ctx, token, {
                dock: { systemOrder: reordered },
            })).dock.systemOrder,
            [...reordered],
        );

        const hidePartial = await patchPrefs(ctx, token, {
            dock: { hiddenSystemIds: ["notes", "ai"] },
        });
        assertEquals(hidePartial.dock.systemOrder, [...reordered]);
        assertEquals(hidePartial.dock.hiddenSystemIds, ["notes", "ai"]);

        const allHidden = ["home", "apps", "notes", "ai", "settings", "trash"];
        assertEquals(
            (await patchPrefs(ctx, token, {
                dock: { hiddenSystemIds: allHidden },
            })).dock.hiddenSystemIds,
            allHidden,
        );

        const invalidDocks = [
            { systemOrder: ["ai", "notes", "apps"] },
            { systemOrder: ["ai", "ai", "notes", "apps", "settings", "trash"] },
            {
                systemOrder: [
                    "ai",
                    "notes",
                    "apps",
                    "home",
                    "settings",
                    "invalid",
                ],
            },
            { hiddenSystemIds: ["home", "home"] },
            { hiddenSystemIds: ["home", "invalid"] },
        ];
        for (const dock of invalidDocks) {
            const res = await ctx.request("/api/preferences", {
                method: "PATCH",
                token,
                body: { dock },
            });
            assertEquals(res.status, 400, JSON.stringify(dock));
        }
    });
});

test("dock preferences: legacy data is read lazily, rejects old snapshots, and resets", async () => {
    await withTestApp(async (ctx) => {
        const { token } = await ctx.registerUser("dock_legacy_user");
        const pinned = await createWebApp(
            ctx,
            token,
            "Pinned",
            "https://example.com",
        );
        await patchPrefs(ctx, token, { dock: { appIds: [pinned.id] } });

        const legacy = JSON.stringify({
            systemOrder: ["ai", "notes", "apps", "home"],
            hiddenSystemIds: ["home", "apps", "notes", "ai"],
            appIds: [pinned.id],
        });
        await ctx.store.run(async (db) => {
            await db.update(preferences).set({ dock: legacy });
        });
        const readStored = () =>
            ctx.store.run(async (db) =>
                (await db.select().from(preferences).all())[0]
            );
        const migrated = {
            systemOrder: ["ai", "notes", "apps", "home", "settings", "trash"],
            hiddenSystemIds: ["home", "apps", "notes", "ai"],
            appIds: [pinned.id],
        };

        assertEquals((await getPrefs(ctx, token)).dock, migrated);
        assertEquals((await readStored()).dock, legacy);

        const before = await readStored();
        const oldPatch = await expectEnvelope(
            await ctx.request("/api/preferences", {
                method: "PATCH",
                token,
                body: { theme: "dark", dock: JSON.parse(legacy) },
            }),
            400,
        );
        assertEquals(
            oldPatch.message,
            "任务栏入口配置已变更，请刷新页面后重试",
        );
        assertEquals(await readStored(), before);

        await patchPrefs(ctx, token, { theme: "dark" });
        assertEquals((await readStored()).dock, legacy);

        await patchPrefs(ctx, token, { dock: { hiddenSystemIds: ["trash"] } });
        assertEquals(JSON.parse((await readStored()).dock!), {
            ...migrated,
            hiddenSystemIds: ["trash"],
        });

        const reset = await patchPrefs(ctx, token, { dock: null });
        assertEquals(reset.dock, DEFAULT_DOCK_PREFERENCES);
        assertEquals(
            JSON.parse((await readStored()).dock!),
            DEFAULT_DOCK_PREFERENCES,
        );

        for (const stored of [null, "", "{invalid", "{}"]) {
            await ctx.store.run(async (db) => {
                await db.update(preferences).set({ dock: stored });
            });
            assertEquals(
                (await getPrefs(ctx, token)).dock,
                DEFAULT_DOCK_PREFERENCES,
            );
            assertEquals((await readStored()).dock, stored);
        }
    });
});

test("dock preferences: appIds pinning validation, isolation and privacy", async () => {
    await withTestApp(async (ctx) => {
        const userA = await ctx.registerUser("user_a");
        const userB = await ctx.registerUser("user_b");
        const app1 = await createWebApp(
            ctx,
            userA.token,
            "App 1",
            "https://app1.example.com",
        );
        const app2 = await createWebApp(
            ctx,
            userA.token,
            "App 2",
            "https://app2.example.com",
        );
        const appB = await createWebApp(
            ctx,
            userB.token,
            "App B",
            "https://appb.example.com",
        );

        const pinned = await patchPrefs(ctx, userA.token, {
            dock: { appIds: [app1.id, app2.id] },
        });
        assertEquals(pinned.dock.appIds, [app1.id, app2.id]);

        assertEquals(
            (await ctx.request("/api/preferences", {
                method: "PATCH",
                token: userA.token,
                body: { dock: { appIds: [app1.id, app1.id] } },
            })).status,
            400,
        );

        const foreign = await expectEnvelope(
            await ctx.request("/api/preferences", {
                method: "PATCH",
                token: userA.token,
                body: { dock: { appIds: [appB.id] } },
            }),
            400,
        );
        assertEquals(foreign.message, "应用不存在或已被删除");

        assertEquals((await getPrefs(ctx, userB.token)).dock.appIds, []);
    });
});

test("dock preferences: bookmark deletion clears pinned app; restore does not re-pin", async () => {
    await withTestApp(async (ctx) => {
        const { token } = await ctx.registerUser("trash_dock_user");
        const webapp = await createWebApp(
            ctx,
            token,
            "Trash Me",
            "https://trash.example.com",
        );

        assertEquals(
            (await patchPrefs(ctx, token, { dock: { appIds: [webapp.id] } }))
                .dock.appIds,
            [webapp.id],
        );

        assertEquals(
            (await ctx.request(`/api/webapps/${webapp.id}`, {
                method: "DELETE",
                token,
            })).status,
            200,
        );
        assertEquals((await getPrefs(ctx, token)).dock.appIds, []);

        assertEquals(
            (await ctx.request(`/api/webapps/${webapp.id}/restore`, {
                method: "POST",
                token,
            })).status,
            200,
        );
        assertEquals((await getPrefs(ctx, token)).dock.appIds, []);

        await patchPrefs(ctx, token, { dock: { appIds: [webapp.id] } });
        assertEquals(
            (await ctx.request(`/api/webapps/${webapp.id}/permanent`, {
                method: "DELETE",
                token,
            })).status,
            200,
        );
        assertEquals((await getPrefs(ctx, token)).dock.appIds, []);
    });
});

test("dock preferences: atomic rollback fault injection ensures webapp deletion rolls back if preferences unpin fails", async () => {
    await withTestApp(async (ctx) => {
        const { token } = await ctx.registerUser("rollback_test_user");
        const webapp = await createWebApp(
            ctx,
            token,
            "Rollback App",
            "https://rollback.example.com",
        );
        await patchPrefs(ctx, token, { dock: { appIds: [webapp.id] } });

        await ctx.store.run(async (db) => {
            await db.run(sql`
                CREATE TRIGGER fail_pref_dock_unpin
                BEFORE UPDATE ON preferences
                BEGIN
                    SELECT RAISE(ABORT, 'forced failure on preferences update');
                END;
            `);
        });

        assertEquals(
            (await ctx.request(`/api/webapps/${webapp.id}`, {
                method: "DELETE",
                token,
            })).status,
            500,
        );
        const afterSoftFail = await ctx.store.run((db) =>
            db.select({ id: webapps.id, deletedAt: webapps.deletedAt })
                .from(webapps)
                .where(eq(webapps.id, webapp.id))
                .all()
        );
        assertEquals(afterSoftFail.length, 1);
        assertEquals(afterSoftFail[0].deletedAt, null);

        assertEquals(
            (await ctx.request(`/api/webapps/${webapp.id}/permanent`, {
                method: "DELETE",
                token,
            })).status,
            500,
        );
        const afterPermFail = await ctx.store.run((db) =>
            db.select({ id: webapps.id })
                .from(webapps)
                .where(eq(webapps.id, webapp.id))
                .all()
        );
        assertEquals(afterPermFail.length, 1);

        await ctx.store.run(async (db) => {
            await db.run(sql`DROP TRIGGER fail_pref_dock_unpin;`);
        });

        assertEquals(
            (await ctx.request(`/api/webapps/${webapp.id}`, {
                method: "DELETE",
                token,
            })).status,
            200,
        );
        assertEquals((await getPrefs(ctx, token)).dock.appIds, []);
    });
});
