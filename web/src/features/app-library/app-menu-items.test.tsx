import { assertEquals } from "@std/assert";
import type {
    LauncherApp,
    LauncherGroup,
} from "../../components/searcher/launcherTiles.ts";
import { contextMenuAt, withUi } from "../../components/ui/test-helpers.ts";
import { okEnvelopeResponse, withMockFetch } from "../../testing/helpers.ts";
import { DEFAULT_DOCK_PREFERENCES } from "@shared/dock.ts";
import { DockProviderSession } from "../dock/DockProvider.tsx";

const SAMPLE_GROUPS: LauncherGroup[] = [
    { id: "g-1", name: "Dev Tools", sortOrder: 0, isHomeFixed: false },
    { id: "g-2", name: "Design", sortOrder: 1, isHomeFixed: false },
];

const SAMPLE_APP: LauncherApp = {
    id: "app-1",
    name: "GitHub",
    url: "https://github.com",
    groupId: null,
    sortOrder: 0,
    isHomeFixed: true,
    iconSource: "default",
    iconAssetId: null,
    openMode: "new_tab",
};

function mockDockFetch(pinnedIds: string[]): typeof fetch {
    return (input) =>
        Promise.resolve(
            String(input).includes("/api/webapps")
                ? okEnvelopeResponse([])
                : okEnvelopeResponse({
                    dock: {
                        ...DEFAULT_DOCK_PREFERENCES,
                        appIds: pinnedIds,
                    },
                }),
        );
}

Deno.test("AppMenuItems (DropdownMenu): distinguishes dock/home removal, groups with 3 separators, and nests move-to-folder submenu", () =>
    withMockFetch(mockDockFetch(["app-1"]), () =>
        withUi(
            async (
                { document, host, render, actFlush, keyDown, mustQuery },
                ui,
            ) => {
                const { AppMenuItems } = await import(
                    "../../components/searcher/AppMenuItems.tsx"
                );
                const moves: Array<[string, string | null]> = [];

                await render(
                    <ui.EscapeLayerProvider>
                        <DockProviderSession userId="u-menu-1">
                            <ui.DropdownMenu>
                                <ui.DropdownMenuTrigger
                                    render={
                                        <ui.Button
                                            type="button"
                                            className="app-menu-trigger"
                                        />
                                    }
                                >
                                    More
                                </ui.DropdownMenuTrigger>
                                <ui.DropdownMenuContent aria-label="GitHub 的操作">
                                    <AppMenuItems
                                        app={SAMPLE_APP}
                                        groups={SAMPLE_GROUPS}
                                        actions={{
                                            onOpen: () => {},
                                            onEdit: () => {},
                                            onMove: (app, groupId) =>
                                                moves.push([app.id, groupId]),
                                            onDelete: () => {},
                                            onToggleManaging: () => {},
                                            onSetHomeFixed: () => {},
                                            homeSurface: "library",
                                        }}
                                        Item={ui.DropdownMenuItem}
                                    />
                                </ui.DropdownMenuContent>
                            </ui.DropdownMenu>
                        </DockProviderSession>
                    </ui.EscapeLayerProvider>,
                );

                const trigger = mustQuery<HTMLButtonElement>(
                    ".app-menu-trigger",
                    host,
                );
                await actFlush(() => trigger.click(), 30);

                const menu = mustQuery<HTMLElement>(
                    '[role="menu"][aria-label="GitHub 的操作"]',
                );
                const topItems = Array.from(
                    menu.querySelectorAll<HTMLElement>('[role="menuitem"]'),
                );
                const labels = topItems.map((el) => el.textContent?.trim());

                assertEquals(labels, [
                    "打开",
                    "从任务栏移除",
                    "从首页移除",
                    "整理布局",
                    "编辑",
                    "移至文件夹",
                    "更换图标",
                    "移至回收站",
                ]);
                assertEquals(
                    menu.querySelectorAll('[role="separator"]').length,
                    3,
                );

                // Open "移至文件夹" submenu and choose "Design"
                const moveSubTrigger = topItems[5];
                assertEquals(
                    moveSubTrigger.getAttribute("aria-haspopup"),
                    "menu",
                );
                await actFlush(() => {
                    moveSubTrigger.focus();
                    keyDown(moveSubTrigger, "ArrowRight");
                }, 30);

                const subMenu = mustQuery<HTMLElement>(
                    '[role="menu"][aria-label="移至文件夹"]',
                );
                const folderItems = Array.from(
                    subMenu.querySelectorAll<HTMLElement>('[role="menuitem"]'),
                );
                assertEquals(
                    folderItems.map((el) => el.textContent?.trim()),
                    ["Dev Tools", "Design"],
                );
                await actFlush(() => folderItems[1].click(), 30);
                assertEquals(moves, [["app-1", "g-2"]]);
                assertEquals(document.querySelector('[role="menu"]'), null);
            },
        )));

Deno.test("AppMenuItems (ContextMenu): supports move-to-folder submenu and excludes current folder", () =>
    withMockFetch(mockDockFetch([]), () =>
        withUi(
            async ({ host, render, actFlush, keyDown, mustQuery }, ui) => {
                const { AppMenuItems } = await import(
                    "../../components/searcher/AppMenuItems.tsx"
                );
                const moves: Array<[string, string | null]> = [];
                const appInFolder: LauncherApp = {
                    ...SAMPLE_APP,
                    groupId: "g-1",
                    isHomeFixed: false,
                };

                await render(
                    <ui.EscapeLayerProvider>
                        <DockProviderSession userId="u-menu-2">
                            <ui.ContextMenu>
                                <ui.ContextMenuTrigger
                                    render={<div className="tile-ctx-target" />}
                                >
                                    Tile
                                </ui.ContextMenuTrigger>
                                <ui.ContextMenuContent aria-label="GitHub 的操作">
                                    <AppMenuItems
                                        app={appInFolder}
                                        groups={SAMPLE_GROUPS}
                                        actions={{
                                            onOpen: () => {},
                                            onEdit: () => {},
                                            onMove: (app, groupId) =>
                                                moves.push([app.id, groupId]),
                                            onDelete: () => {},
                                        }}
                                        Item={ui.ContextMenuItem}
                                    />
                                </ui.ContextMenuContent>
                            </ui.ContextMenu>
                        </DockProviderSession>
                    </ui.EscapeLayerProvider>,
                );

                const target = mustQuery<HTMLElement>(".tile-ctx-target", host);
                await actFlush(() => contextMenuAt(target, 20, 20), 30);

                const menu = mustQuery<HTMLElement>(
                    '[data-slot="context-menu-content"]',
                );
                const topItems = Array.from(
                    menu.querySelectorAll<HTMLElement>('[role="menuitem"]'),
                );
                assertEquals(
                    topItems.map((el) => el.textContent?.trim()),
                    [
                        "打开",
                        "固定到任务栏",
                        "编辑",
                        "移出文件夹",
                        "移至文件夹",
                        "更换图标",
                        "移至回收站",
                    ],
                );
                assertEquals(
                    menu.querySelectorAll('[role="separator"]').length,
                    3,
                );

                const moveSubTrigger = topItems[4];
                await actFlush(() => {
                    moveSubTrigger.focus();
                    keyDown(moveSubTrigger, "ArrowRight");
                }, 30);
                const subMenu = mustQuery<HTMLElement>(
                    '[role="menu"][aria-label="移至文件夹"]',
                );
                const folderItems = Array.from(
                    subMenu.querySelectorAll<HTMLElement>('[role="menuitem"]'),
                );
                assertEquals(
                    folderItems.map((el) => el.textContent?.trim()),
                    ["Design"],
                );
                await actFlush(() => folderItems[0].click(), 30);
                assertEquals(moves, [["app-1", "g-2"]]);
            },
        )));
