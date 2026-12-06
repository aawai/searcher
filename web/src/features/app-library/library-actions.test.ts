import { assertEquals } from "@std/assert";
import type { SetStateAction } from "react";
import type { ExtendedWebApp, WebAppGroup } from "./library-types.ts";
import { launcherTiles } from "../../components/searcher/launcherTiles.ts";
import { createLibraryActions } from "./library-actions.ts";

const app = (
    id: string,
    groupId: string | null,
    sortOrder: number,
): ExtendedWebApp => ({
    id,
    name: id,
    url: `https://${id}.example/`,
    groupId,
    sortOrder,
    isHomeFixed: false,
});

const group = (id: string, sortOrder: number, name = id): WebAppGroup => ({
    id,
    userId: "u",
    name,
    folderSize: "small",
    sortOrder,
    isHomeFixed: false,
    createdAt: 0,
    updatedAt: 0,
});

function harness(
    initialApps: ExtendedWebApp[],
    initialGroups: WebAppGroup[],
    fail = false,
) {
    const state = { apps: initialApps, groups: initialGroups };
    const persisted: Array<{ path: string; body: unknown }> = [];
    const requests: Array<{ path: string; method?: string; body: unknown }> =
        [];
    const errors: unknown[] = [];
    const deleted: string[] = [];
    const apply = <T>(current: T, next: SetStateAction<T>) =>
        typeof next === "function" ? (next as (v: T) => T)(current) : next;
    const parse = (body?: BodyInit | null) =>
        body ? JSON.parse(String(body)) : undefined;

    const actions = createLibraryActions({
        getApps: () => state.apps,
        getGroups: () => state.groups,
        setApps: (next) => {
            state.apps = apply(state.apps, next);
        },
        setGroups: (next) => {
            state.groups = apply(state.groups, next);
        },
        persist: (path, init) => {
            persisted.push({ path, body: parse(init.body) });
            return Promise.resolve();
        },
        request: <T>(path: string, init: RequestInit = {}) => {
            const body = parse(init.body);
            requests.push({ path, method: init.method, body });
            if (fail) return Promise.reject(new Error("boom"));
            if (init.method === "POST") {
                return Promise.resolve({
                    ...group("new", body.sortOrder),
                    name: body.name,
                    isHomeFixed: body.isHomeFixed,
                } as T);
            }
            if (init.method === "PATCH") {
                return Promise.resolve({
                    ...state.groups.find((g) => path.endsWith(g.id))!,
                    ...body,
                } as T);
            }
            return Promise.resolve(undefined as T);
        },
        clearError: () => {},
        reportError: (cause) => errors.push(cause),
        onFolderDeleted: (id) => deleted.push(id),
    });
    return { state, actions, persisted, requests, errors, deleted };
}

Deno.test("moveApp, reorderRoot, and reorderFolder preserve order and atomic payloads", async () => {
    const into = harness(
        [app("a", null, 0), app("b", "dev", 4), app("c", "dev", 5)],
        [group("dev", 1)],
    );
    await into.actions.moveApp(into.state.apps[0], "dev");
    assertEquals(
        [into.state.apps[0].groupId, into.state.apps[0].sortOrder],
        ["dev", 6],
    );
    assertEquals(into.persisted, [{
        path: "/api/webapps/a",
        body: { groupId: "dev", sortOrder: 6 },
    }]);

    const outOf = harness(
        [app("a", null, 0), app("b", "dev", 0)],
        [group("dev", 7)],
    );
    await outOf.actions.moveApp(outOf.state.apps[1], null);
    assertEquals(
        [outOf.state.apps[1].groupId, outOf.state.apps[1].sortOrder],
        [null, 8],
    );

    const rootH = harness(
        [app("a", null, 0), app("b", null, 1)],
        [group("dev", 2)],
    );
    const tiles = launcherTiles(rootH.state.apps, rootH.state.groups);
    await rootH.actions.reorderRoot([tiles[2], tiles[0], tiles[1]]);
    assertEquals(rootH.persisted, [{
        path: "/api/webapps/reorder",
        body: {
            items: [{ id: "a", sortOrder: 1 }, { id: "b", sortOrder: 2 }],
            groups: [{ id: "dev", sortOrder: 0 }],
        },
    }]);
    assertEquals(rootH.state.groups[0].sortOrder, 0);

    const folderH = harness(
        [app("x", "dev", 3), app("y", "dev", 4)],
        [group("dev", 0)],
    );
    await folderH.actions.reorderFolder(["y", "x"]);
    assertEquals(folderH.persisted[0].body, {
        items: [{ id: "y", sortOrder: 0 }, { id: "x", sortOrder: 1 }],
    });
    assertEquals(folderH.state.apps.map((i) => i.sortOrder), [1, 0]);
});

Deno.test("folder create, delete, rename, resize, and pin mutations apply optimistically and roll back on failure", async () => {
    const delOk = harness(
        [app("a", null, 0), app("m2", "dev", 9), app("m1", "dev", 2)],
        [group("dev", 1)],
    );
    await delOk.actions.deleteGroup(delOk.state.groups[0]);
    assertEquals(delOk.state.groups, []);
    const byId = new Map(delOk.state.apps.map((i) => [i.id, i]));
    assertEquals(
        [
            byId.get("m1")?.groupId,
            byId.get("m1")?.sortOrder,
            byId.get("m2")?.sortOrder,
        ],
        [null, 10, 11],
    );
    assertEquals(delOk.deleted, ["dev"]);

    const delBad = harness([app("m1", "dev", 0)], [group("dev", 0)], true);
    await delBad.actions.deleteGroup(delBad.state.groups[0]);
    assertEquals(delBad.state.groups.map((i) => i.id), ["dev"]);
    assertEquals(delBad.state.apps[0].groupId, "dev");
    assertEquals(delBad.errors.length, 1);

    const editOk = harness([], [group("dev", 0, "旧名")]);
    await editOk.actions.renameGroup(editOk.state.groups[0], "新名");
    await editOk.actions.changeGroupSize(editOk.state.groups[0], "large");
    assertEquals(
        [editOk.state.groups[0].name, editOk.state.groups[0].folderSize],
        ["新名", "large"],
    );

    const editBad = harness([], [group("dev", 0, "旧名")], true);
    await editBad.actions.renameGroup(editBad.state.groups[0], "新名");
    await editBad.actions.changeGroupSize(editBad.state.groups[0], "large");
    assertEquals(
        [
            editBad.state.groups[0].name,
            editBad.state.groups[0].folderSize,
            editBad.errors.length,
        ],
        ["旧名", "small", 2],
    );

    const addFolder = harness(
        [app("a", null, 0), app("b", null, 4)],
        [group("g", 2)],
    );
    await addFolder.actions.createGroup("新文件夹");
    assertEquals(addFolder.requests[0].body, {
        name: "新文件夹",
        sortOrder: 5,
        isHomeFixed: false,
        appIds: [],
    });
    assertEquals(addFolder.state.groups.map((i) => i.id), ["g", "new"]);

    const homeFolder = harness([app("a", null, 0), app("b", null, 1)], []);
    await homeFolder.actions.createGroup("新建文件夹", {
        isHomeFixed: true,
        memberIds: ["b", "a"],
    });
    assertEquals(homeFolder.requests[0].body, {
        name: "新建文件夹",
        sortOrder: 2,
        isHomeFixed: true,
        appIds: ["b", "a"],
    });
    assertEquals(homeFolder.state.groups[0].isHomeFixed, true);
    assertEquals(
        homeFolder.state.apps.map((i) => [i.id, i.groupId, i.sortOrder]),
        [["a", "new", 1], ["b", "new", 0]],
    );

    const pinOk = harness([app("a", null, 0)], [group("dev", 1)]);
    await pinOk.actions.setAppHomeFixed(pinOk.state.apps[0], true);
    assertEquals(pinOk.state.apps[0].isHomeFixed, true);
    assertEquals(pinOk.persisted, [{
        path: "/api/webapps/a",
        body: { isHomeFixed: true },
    }]);
    await pinOk.actions.setGroupHomeFixed(pinOk.state.groups[0], true);
    assertEquals(pinOk.state.groups[0].isHomeFixed, true);
    assertEquals(pinOk.requests[0].body, { isHomeFixed: true });

    const pinBad = harness([app("a", null, 0)], [group("dev", 1)], true);
    await pinBad.actions.setGroupHomeFixed(pinBad.state.groups[0], true);
    assertEquals(pinBad.state.groups[0].isHomeFixed, false);
    assertEquals(pinBad.errors.length, 1);
});
