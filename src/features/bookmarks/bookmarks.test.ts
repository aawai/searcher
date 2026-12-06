import { assertEquals } from "@std/assert";
import { STATUS_CODE } from "@std/http";
import { type TestAppContext, withTestApp } from "../../testing/helpers.ts";
import type { WebAppDto, WebAppGroupDto } from "./service.ts";

function client(ctx: TestAppContext, token: string) {
    return {
        createApp: (body: Record<string, unknown>) =>
            ctx.ok<WebAppDto>("/api/webapps", { method: "POST", token, body }),
        createGroup: (body: Record<string, unknown>) =>
            ctx.ok<WebAppGroupDto>("/api/webapp-groups", {
                method: "POST",
                token,
                body,
            }),
        patchApp: (id: string, body: Record<string, unknown>) =>
            ctx.ok<WebAppDto>(`/api/webapps/${id}`, {
                method: "PATCH",
                token,
                body,
            }),
        patchGroup: (id: string, body: Record<string, unknown>) =>
            ctx.ok<WebAppGroupDto>(`/api/webapp-groups/${id}`, {
                method: "PATCH",
                token,
                body,
            }),
        listApps: (query = "") =>
            ctx.ok<WebAppDto[]>(`/api/webapps${query}`, { token }),
        listTrash: () => ctx.ok<WebAppDto[]>("/api/webapps/trash", { token }),
        listGroups: () =>
            ctx.ok<WebAppGroupDto[]>("/api/webapp-groups", { token }),
        req: (
            path: string,
            method = "GET",
            body?: Record<string, unknown>,
        ) => ctx.request(path, { method, token, body }),
    };
}

Deno.test("webapps contract: strict user isolation and duplicate url allowed", async () => {
    await withTestApp(async (ctx) => {
        const a = client(ctx, (await ctx.registerUser("user_w_a")).token);
        const b = client(ctx, (await ctx.registerUser("user_w_b")).token);

        const wA1 = await a.createApp({
            name: "GitHub",
            url: "https://github.com",
        });
        // Spec 9.5: duplicate URL is allowed
        const wA2 = await a.createApp({
            name: "GitHub Second",
            url: "https://github.com/",
        });
        assertEquals(wA1.url, wA2.url);
        await b.createApp({ name: "GitHub for B", url: "https://github.com" });

        // User B cannot get, patch or delete User A's webapp -> 404
        const checks: Array<[string, Record<string, unknown>?]> = [
            ["GET"],
            ["PATCH", { name: "Hacked" }],
            ["DELETE"],
        ];
        for (const [method, body] of checks) {
            assertEquals(
                (await b.req(`/api/webapps/${wA1.id}`, method, body)).status,
                STATUS_CODE.NotFound,
            );
        }
    });
});

Deno.test("webapps & webapp-groups: CRUD, groups, soft-delete, trash and restore", async () => {
    await withTestApp(async (ctx) => {
        const api = client(
            ctx,
            (await ctx.registerUser("user_webapps_full")).token,
        );

        const devGroup = await api.createGroup({
            name: "Development",
            sortOrder: 1,
        });
        assertEquals(devGroup.name, "Development");
        assertEquals(devGroup.folderSize, "small");

        const w1 = await api.createApp({
            name: "GitHub",
            url: "https://github.com",
            groupId: devGroup.id,
            sortOrder: 1,
            openMode: "new_tab",
        });
        assertEquals(w1.name, "GitHub");
        assertEquals(w1.groupId, devGroup.id);
        assertEquals(w1.openMode, "new_tab");

        assertEquals(
            (await api.patchGroup(devGroup.id, { folderSize: "large" }))
                .folderSize,
            "large",
        );
        await api.createApp({
            name: "Figma",
            url: "https://figma.com",
            sortOrder: 2,
        });

        const groupApps = await api.listApps(`?groupId=${devGroup.id}`);
        assertEquals(groupApps.map((w) => w.id), [w1.id]);

        // Soft-delete -> moves to trash
        assertEquals(
            (await api.req(`/api/webapps/${w1.id}`, "DELETE")).status,
            STATUS_CODE.OK,
        );
        assertEquals(
            (await api.listApps()).some((w) => w.id === w1.id),
            false,
        );
        assertEquals(
            (await api.listTrash()).some((w) => w.id === w1.id),
            true,
        );

        // Restore from trash
        assertEquals(
            (await api.req(`/api/webapps/${w1.id}/restore`, "POST")).status,
            STATUS_CODE.OK,
        );
        assertEquals((await api.listApps()).some((w) => w.id === w1.id), true);

        // Permanent delete
        assertEquals(
            (await api.req(`/api/webapps/${w1.id}/permanent`, "DELETE")).status,
            STATUS_CODE.OK,
        );
        assertEquals(
            (await api.listTrash()).some((w) => w.id === w1.id),
            false,
        );
    });
});

Deno.test({
    name:
        "webapps contract: moving webapp out of folder defaults sortOrder to max + 1 (placed at the end)",
    sanitizeOps: false,
    sanitizeResources: false,
    async fn() {
        await withTestApp(async (ctx) => {
            const api = client(
                ctx,
                (await ctx.registerUser("reorderuser")).token,
            );
            const group = await api.createGroup({
                name: "Folder A",
                sortOrder: 0,
            });
            const target = await api.createGroup({
                name: "Folder B",
                sortOrder: 1,
            });
            const a1 = await api.createApp({
                name: "App 1",
                url: "https://example1.com",
                sortOrder: 0,
            });
            const a2 = await api.createApp({
                name: "App 2",
                url: "https://example2.com",
                sortOrder: 5,
            });
            const a3 = await api.createApp({
                name: "App 3",
                url: "https://example3.com",
                groupId: group.id,
                sortOrder: 0,
            });

            // Moving between folders appends after existing websites
            const movedToTarget = await api.patchApp(a3.id, {
                groupId: target.id,
            });
            assertEquals(movedToTarget.groupId, target.id);
            assertEquals(movedToTarget.sortOrder, 6);

            // Moving out of folder without sortOrder places at max + 1
            const movedApp = await api.patchApp(a3.id, { groupId: null });
            assertEquals(movedApp.groupId, null);
            assertEquals(movedApp.sortOrder, 7);
            assertEquals(movedApp.sortOrder > a1.sortOrder, true);
            assertEquals(movedApp.sortOrder > a2.sortOrder, true);
        });
    },
});

Deno.test({
    name:
        "webapps contract: deleting folder migrates members to ungrouped and appends them to end preserving relative order",
    sanitizeOps: false,
    sanitizeResources: false,
    async fn() {
        await withTestApp(async (ctx) => {
            const api = client(
                ctx,
                (await ctx.registerUser("groupdeleteuser")).token,
            );
            const group = await api.createGroup({
                name: "Folder B",
                sortOrder: 0,
            });
            const standalone = await api.createApp({
                name: "Standalone",
                url: "https://standalone.com",
                sortOrder: 10,
            });
            const m1 = await api.createApp({
                name: "Member 1",
                url: "https://m1.com",
                groupId: group.id,
                sortOrder: 1,
            });
            const m2 = await api.createApp({
                name: "Member 2",
                url: "https://m2.com",
                groupId: group.id,
                sortOrder: 2,
            });

            assertEquals(
                (await api.req(`/api/webapp-groups/${group.id}`, "DELETE"))
                    .status,
                STATUS_CODE.OK,
            );

            const allApps = await api.listApps();
            const updatedM1 = allApps.find((a) => a.id === m1.id)!;
            const updatedM2 = allApps.find((a) => a.id === m2.id)!;
            assertEquals(updatedM1.groupId, null);
            assertEquals(updatedM2.groupId, null);
            assertEquals(updatedM1.sortOrder, 11);
            assertEquals(updatedM2.sortOrder, 12);
            assertEquals(updatedM1.sortOrder > standalone.sortOrder, true);
            assertEquals(updatedM2.sortOrder > updatedM1.sortOrder, true);
        });
    },
});

Deno.test("WebApps mixed root reorder is atomic and owner isolated", async () => {
    await withTestApp(async (ctx) => {
        const owner = client(
            ctx,
            (await ctx.registerUser("mixed_owner")).token,
        );
        const foreign = client(
            ctx,
            (await ctx.registerUser("mixed_foreign")).token,
        );

        const webapp = await owner.createApp({
            name: "Loose",
            url: "https://example.org/loose",
            sortOrder: 9,
        });
        const folder = await owner.createGroup({
            name: "Folder",
            sortOrder: 8,
        });
        const foreignFolder = await foreign.createGroup({
            name: "Foreign",
            sortOrder: 7,
        });

        assertEquals(
            (await owner.req("/api/webapps/reorder", "PUT", {
                items: [{ id: webapp.id, sortOrder: 1 }],
                groups: [{ id: folder.id, sortOrder: 0 }],
            })).status,
            STATUS_CODE.OK,
        );
        assertEquals(
            (await owner.listApps()).find((i) => i.id === webapp.id)?.sortOrder,
            1,
        );
        assertEquals(
            (await owner.listGroups()).find((i) => i.id === folder.id)
                ?.sortOrder,
            0,
        );

        for (const groupId of [foreignFolder.id, "missing-folder"]) {
            assertEquals(
                (await owner.req("/api/webapps/reorder", "PUT", {
                    items: [{ id: webapp.id, sortOrder: 99 }],
                    groups: [{ id: groupId, sortOrder: 100 }],
                })).status,
                STATUS_CODE.NotFound,
            );
            assertEquals(
                (await owner.listApps()).find((i) => i.id === webapp.id)
                    ?.sortOrder,
                1,
            );
        }

        assertEquals(
            (await owner.req("/api/webapps/reorder", "PUT", {
                items: [],
                groups: [{ id: folder.id, sortOrder: 3 }],
            })).status,
            STATUS_CODE.OK,
        );
        assertEquals(
            (await owner.listGroups()).find((i) => i.id === folder.id)
                ?.sortOrder,
            3,
        );
    });
});

Deno.test("webapps contract: home pin defaults follow the entry surface and PATCH validates isHomeFixed", async () => {
    await withTestApp(async (ctx) => {
        const api = client(
            ctx,
            (await ctx.registerUser("home_pin_defaults")).token,
        );

        const unpinned = await api.createApp({
            name: "Library entry",
            url: "https://library.example",
        });
        assertEquals(unpinned.isHomeFixed, false);
        assertEquals(
            (await api.patchApp(unpinned.id, { isHomeFixed: true }))
                .isHomeFixed,
            true,
        );
        assertEquals(
            (await api.createApp({
                name: "Home entry",
                url: "https://home.example",
                isHomeFixed: true,
            })).isHomeFixed,
            true,
        );

        const libraryFolder = await api.createGroup({
            name: "Library folder",
            sortOrder: 0,
        });
        assertEquals(libraryFolder.isHomeFixed, false);
        const homeFolder = await api.createGroup({
            name: "Home folder",
            sortOrder: 1,
            isHomeFixed: true,
        });
        assertEquals(homeFolder.isHomeFixed, true);
        assertEquals(
            (await api.patchGroup(homeFolder.id, { isHomeFixed: false }))
                .isHomeFixed,
            false,
        );

        assertEquals(
            (await api.req("/api/webapps", "POST", {
                name: "Bad pin",
                url: "https://bad.example",
                isHomeFixed: "yes",
            })).status,
            STATUS_CODE.BadRequest,
        );
        assertEquals(
            (await api.req("/api/webapp-groups", "POST", {
                name: "Bad folder",
                isHomeFixed: "yes",
            })).status,
            STATUS_CODE.BadRequest,
        );
    });
});

Deno.test("webapps contract: an app released from a folder inherits the folder's home pin", async () => {
    await withTestApp(async (ctx) => {
        const api = client(
            ctx,
            (await ctx.registerUser("home_pin_release")).token,
        );
        const pinnedFolder = await api.createGroup({
            name: "Pinned folder",
            sortOrder: 0,
            isHomeFixed: true,
        });
        const unpinnedFolder = await api.createGroup({
            name: "Unpinned folder",
            sortOrder: 1,
        });
        const member = await api.createApp({
            name: "Member",
            url: "https://member-a.example",
            groupId: pinnedFolder.id,
        });
        const other = await api.createApp({
            name: "Other member",
            url: "https://member-b.example",
            groupId: unpinnedFolder.id,
            isHomeFixed: true,
        });

        assertEquals(
            (await api.patchApp(member.id, { groupId: null })).isHomeFixed,
            true,
        );
        assertEquals(
            (await api.patchApp(other.id, { groupId: null })).isHomeFixed,
            false,
        );

        const pinnedMember = await api.createApp({
            name: "Pinned member",
            url: "https://member-c.example",
            groupId: pinnedFolder.id,
            isHomeFixed: false,
        });
        const unpinnedMember = await api.createApp({
            name: "Unpinned member",
            url: "https://member-d.example",
            groupId: unpinnedFolder.id,
            isHomeFixed: true,
        });
        for (const id of [pinnedFolder.id, unpinnedFolder.id]) {
            assertEquals(
                (await api.req(`/api/webapp-groups/${id}`, "DELETE")).status,
                STATUS_CODE.OK,
            );
        }

        const apps = await api.listApps();
        assertEquals(
            apps.find((i) => i.id === pinnedMember.id)?.isHomeFixed,
            true,
        );
        assertEquals(
            apps.find((i) => i.id === unpinnedMember.id)?.isHomeFixed,
            false,
        );
    });
});
