import { assertEquals } from "@std/assert";
import {
    type LauncherApp,
    type LauncherGroup,
    launcherTiles,
    mergeVisibleOrder,
    pinnedRootTiles,
} from "./launcherTiles.ts";

const makeApp = (
    id: string,
    extra: Partial<LauncherApp> = {},
): LauncherApp => ({
    id,
    name: id,
    url: `https://${id}.example/`,
    ...extra,
});

Deno.test("grouped apps form one folder with every current member in app order", () => {
    const apps = [
        makeApp("first", { groupId: "work" }),
        makeApp("solo", { groupId: null }),
        makeApp("second", { groupId: "work" }),
        makeApp("orphan", { groupId: "removed" }),
    ];
    const groups = [{ id: "work", name: "工作" }];

    const tiles = launcherTiles(apps, groups);
    assertEquals(tiles.map((t) => t.id), ["folder:work", "solo", "orphan"]);
    assertEquals(tiles[0].apps?.map((item) => item.id), ["first", "second"]);
    assertEquals(tiles[0].group?.name, "工作");
    assertEquals(
        launcherTiles([apps[2]], groups)[0].apps?.map((item) => item.id),
        ["second"],
    );
});

Deno.test("sorting a filtered desktop preserves hidden apps in canonical order", () => {
    assertEquals(
        mergeVisibleOrder(
            ["A", "hidden1", "B", "hidden2", "C"],
            ["C", "A", "B"],
        ),
        ["C", "hidden1", "A", "hidden2", "B"],
    );
});

Deno.test("empty folders participate in root mixed layout and explicit sortOrder", () => {
    const groups: LauncherGroup[] = [
        { id: "empty-tools", name: "Tools", sortOrder: 0 },
        { id: "empty-social", name: "Social", sortOrder: 2 },
    ];
    const apps = [
        makeApp("app-github", { sortOrder: 1 }),
        makeApp("app-linear", { sortOrder: 3 }),
    ];

    const tiles = launcherTiles(apps, groups);
    assertEquals(tiles.map((t) => t.id), [
        "folder:empty-tools",
        "app-github",
        "folder:empty-social",
        "app-linear",
    ]);
    assertEquals(tiles.map((t) => t.type), ["folder", "app", "folder", "app"]);
});

Deno.test("only pinned root apps and folders enter the home grid", () => {
    const groups: LauncherGroup[] = [
        { id: "pinned", name: "Pinned", isHomeFixed: true },
        { id: "hidden", name: "Hidden", isHomeFixed: false },
    ];
    const tiles = launcherTiles([
        makeApp("pinned-app", { isHomeFixed: true, groupId: null }),
        makeApp("library-app", { isHomeFixed: false, groupId: null }),
        makeApp("member", { isHomeFixed: false, groupId: "pinned" }),
    ], groups);
    assertEquals(pinnedRootTiles(tiles).map((t) => t.id), [
        "folder:pinned",
        "pinned-app",
    ]);
});
