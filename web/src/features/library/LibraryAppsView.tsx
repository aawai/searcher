import {
    useContext,
    useEffect,
    useLayoutEffect,
    useMemo,
    useRef,
    useState,
} from "react";
import { ArrowLeft, MoreHorizontal } from "lucide-react";
import { arrayMove } from "@dnd-kit/sortable";
import type {
    ExtendedWebApp,
    WebAppGroup,
} from "../app-library/library-types.ts";
import type { AppLibraryController } from "../app-library/useAppLibraryActions.ts";
import {
    buildLibraryTileActions,
    FolderDialogs,
    FolderManageMenuItems,
    LibraryBlankMenuItems,
    LibraryManagingBar,
} from "../app-library/LibraryTiles.tsx";
import { LibraryLauncherGrid } from "../app-library/WebAppLauncher.tsx";
import {
    type LauncherGroup,
    launcherTiles,
} from "../../components/searcher/launcherTiles.ts";
import { AppMenuItems } from "../../components/searcher/AppMenuItems.tsx";
import { WebAppGlyph } from "../../components/searcher/WebAppIcon.tsx";
import {
    EmptyState,
    StatusBanner,
} from "../../components/searcher/semantic.tsx";
import { Button } from "../../components/ui/button.tsx";
import { ChromeIcon } from "../../components/ui/retro-pixel-icons.tsx";
import {
    ContextMenu,
    ContextMenuContent,
    ContextMenuTrigger,
} from "../../components/ui/context-menu.tsx";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
} from "../../components/ui/dropdown-menu.tsx";
import { InlineRenameInput } from "../../components/searcher/InlineRenameInput.tsx";
import { WindowPopover } from "../../components/ui/window-popover.tsx";
import { WorkspaceSearch } from "../workspace/WorkspaceSearch.tsx";
import { useEscapeLayer } from "../../components/ui/escape-layer-stack.tsx";
import { WorkspaceActivity } from "../workspace/WorkspaceActivity.ts";
import "../../components/searcher/launcher.css";
import "./library-apps.css";

export interface LibraryAppsViewProps {
    apps: ExtendedWebApp[];
    groups: WebAppGroup[];
    library: AppLibraryController;
    onOpenApp: (app: ExtendedWebApp) => void;
    onEditApp: (app: ExtendedWebApp, expandIcon?: boolean) => void;
    onDeleteApp: (app: ExtendedWebApp) => void;
    /** Opens the create form, in `groupId` when given. */
    onAddApp: (groupId?: string) => void;
    showAppLabels: boolean;
    /** Optional folder navigation request (e.g. from home search suggestions). */
    openFolderRequest?: { id: string; seq: number } | null;
}

export function LibraryAppsView({
    apps,
    groups,
    library,
    onOpenApp,
    onEditApp,
    onDeleteApp,
    onAddApp,
    showAppLabels,
    openFolderRequest,
}: LibraryAppsViewProps) {
    const [query, setQuery] = useState("");
    // Hover feedback waits for real pointer movement so a tile that lands
    // under a still pointer when the view swaps does not look selected.
    const [pointerActive, setPointerActive] = useState(false);
    const [folderId, setFolderId] = useState<string | null>(null);
    const lastFolderSeq = useRef<number | null>(null);
    useEffect(() => {
        if (!openFolderRequest) return;
        if (lastFolderSeq.current === openFolderRequest.seq) return;
        if (!groups.some((group) => group.id === openFolderRequest.id)) return;
        lastFolderSeq.current = openFolderRequest.seq;
        folderReturn.current = {
            id: openFolderRequest.id,
            scroll: surface.current?.scrollTop ?? 0,
        };
        setQuery("");
        setManaging(false);
        setFolderId(openFolderRequest.id);
    }, [openFolderRequest, groups]);
    const [managing, setManaging] = useState(false);
    const [creating, setCreating] = useState(false);
    const [renaming, setRenaming] = useState<LauncherGroup | null>(null);
    const renameTileAnchorRef = useRef<HTMLElement | null>(null);
    const renameRestoreFocusRef = useRef<HTMLElement | null>(null);
    const [deleting, setDeleting] = useState<LauncherGroup | null>(null);
    const startRenameFolder = (group: LauncherGroup) => {
        if (activeFolder?.group.id === group.id) {
            renameTileAnchorRef.current = null;
            renameRestoreFocusRef.current = null;
        } else {
            const tile = surface.current?.querySelector<HTMLElement>(
                `[data-folder-id="${CSS.escape(group.id)}"]`,
            ) ?? null;
            renameTileAnchorRef.current = tile;
            renameRestoreFocusRef.current = tile?.querySelector<HTMLElement>(
                ".launcher-folder-background",
            ) ??
                tile ??
                null;
        }
        setRenaming(group);
    };
    const surface = useRef<HTMLDivElement>(null);
    const back = useRef<HTMLButtonElement>(null);
    const lastInputModalityRef = useRef<"keyboard" | "pointer" | null>(null);
    const [restoredBackFocus, setRestoredBackFocus] = useState(false);
    const folderReturn = useRef<{ id: string; scroll: number } | null>(null);
    const restore = useRef(false);
    const rootTiles = useMemo(() => launcherTiles(apps, groups), [
        apps,
        groups,
    ]);
    const rootIds = useMemo(
        () => rootTiles.map((tile) => tile.id),
        [rootTiles],
    );
    const activeTile = rootTiles.find((tile) =>
        tile.type === "folder" && tile.group.id === folderId
    );
    const activeFolder = activeTile?.type === "folder" ? activeTile : null;
    const hasActiveFolder = Boolean(activeFolder);
    const folderTiles = useMemo(
        () =>
            activeFolder
                ? activeFolder.apps.map((app) => ({
                    type: "app" as const,
                    id: app.id,
                    app,
                }))
                : [],
        [activeFolder],
    );
    const folderAppIds = useMemo(
        () => folderTiles.map((tile) => tile.id),
        [folderTiles],
    );
    const normalizedQuery = query.trim().toLowerCase();
    const searching = Boolean(normalizedQuery);
    const matchedFolders = useMemo(() => {
        if (!normalizedQuery) return [];
        return rootTiles.filter((tile) =>
            tile.type === "folder" &&
            tile.group.name.toLowerCase().includes(normalizedQuery)
        );
    }, [rootTiles, normalizedQuery]);
    const matchedApps = useMemo(() => {
        if (!normalizedQuery) return [];
        const seen = new Set<string>();
        return apps.filter((app) => {
            if (
                seen.has(app.id) ||
                !(app.name.toLowerCase().includes(normalizedQuery) ||
                    app.url.toLowerCase().includes(normalizedQuery))
            ) return false;
            seen.add(app.id);
            return true;
        }).sort((a, b) =>
            (a.sortOrder ?? 0) - (b.sortOrder ?? 0) || a.id.localeCompare(b.id)
        );
    }, [apps, normalizedQuery]);

    function openFolder(group: LauncherGroup) {
        folderReturn.current = {
            id: group.id,
            scroll: surface.current?.scrollTop ?? 0,
        };
        setQuery("");
        setFolderId(group.id);
    }
    function closeFolder() {
        restore.current = true;
        setQuery("");
        setFolderId(null);
    }
    function toggleManaging() {
        setManaging((current) => {
            const next = !current;
            if (next) setQuery("");
            return next;
        });
    }
    const workspaceActive = useContext(WorkspaceActivity);
    useEscapeLayer(
        workspaceActive && (managing || hasActiveFolder) && !creating &&
            !renaming && !deleting,
        () => {
            if (managing) setManaging(false);
            else closeFolder();
        },
        "overlay",
    );
    useLayoutEffect(() => {
        if (folderId && hasActiveFolder) {
            if (surface.current) surface.current.scrollTop = 0;
            const wantsVisibleFocus =
                lastInputModalityRef.current === "keyboard";
            setRestoredBackFocus(!wantsVisibleFocus);
            const focusOptions = (wantsVisibleFocus
                ? { preventScroll: true }
                : { preventScroll: true, focusVisible: false }) as FocusOptions;
            back.current?.focus(focusOptions);
            return;
        }
        setRestoredBackFocus(false);
        if (folderId) {
            setFolderId(null);
            restore.current = true;
            return;
        }
        if (!restore.current) return;
        restore.current = false;
        const saved = folderReturn.current;
        if (!saved || !surface.current) return;
        surface.current.scrollTop = saved.scroll;
        const tile = surface.current.querySelector<HTMLElement>(
            `[data-folder-id="${CSS.escape(saved.id)}"]`,
        );
        const target =
            tile?.querySelector<HTMLElement>(".launcher-folder-background") ??
                surface.current;
        target.focus({ preventScroll: true });
    }, [folderId, hasActiveFolder]);

    function reorderItems<T>(
        items: T[],
        ids: string[],
        activeId: string,
        overId: string,
        commit: (next: T[]) => Promise<void>,
    ) {
        const from = ids.indexOf(activeId);
        const to = ids.indexOf(overId);
        if (from >= 0 && to >= 0 && from !== to) {
            void commit(arrayMove(items, from, to));
        }
    }
    function moveByKey<T>(
        items: T[],
        ids: string[],
        id: string,
        direction: -1 | 1,
        commit: (next: T[]) => Promise<void>,
    ) {
        const from = ids.indexOf(id);
        const to = from + direction;
        if (from >= 0 && to >= 0 && to < items.length) {
            void commit(arrayMove(items, from, to));
        }
    }

    const actions = buildLibraryTileActions({
        actions: library.actions,
        showAppLabels,
        onOpen: onOpenApp,
        onEditApp,
        onDelete: onDeleteApp,
        onToggleManaging: toggleManaging,
        onOpenFolder: openFolder,
        onRenameFolder: startRenameFolder,
        onDeleteFolder: setDeleting,
    });
    const activeGroup = activeFolder?.group ?? null;
    const renderEmptyApps = (groupId?: string) => (
        <EmptyState
            illustration="empty-apps"
            illustrationSize="md"
            title="暂无应用"
            density="compact"
            action={
                <Button variant="default" onClick={() => onAddApp(groupId)}>
                    添加应用
                </Button>
            }
        />
    );
    const errors = [
        { text: library.actionError, dismiss: library.dismissActionError },
        { text: library.layoutError, dismiss: library.dismissLayoutError },
    ];

    return (
        <div
            className="library-apps flex flex-1 flex-col min-w-0 min-h-0 h-full gap-[var(--space-3)]"
            data-library-view="apps"
            data-library-apps
            onPointerMove={() => {
                if (!pointerActive) setPointerActive(true);
            }}
            onPointerDownCapture={() => {
                lastInputModalityRef.current = "pointer";
            }}
            onKeyDownCapture={() => {
                lastInputModalityRef.current = "keyboard";
            }}
            onKeyDown={(event) => {
                if (
                    event.defaultPrevented || managing || creating ||
                    renaming || deleting
                ) return;
                const target = event.target;
                if (
                    (event.key === "Enter" || event.key === " ") &&
                    target instanceof HTMLElement &&
                    target.matches(".launcher-folder-item")
                ) {
                    const group = groups.find((item) =>
                        item.id === target.dataset.folderId
                    );
                    if (group) {
                        event.preventDefault();
                        openFolder(group);
                    }
                }
            }}
        >
            {errors.filter((error) => error.text).map((error, index) => (
                <StatusBanner key={index} tone="error" density="compact">
                    <span>操作失败：{error.text}</span>
                    <Button variant="ghost" size="sm" onClick={error.dismiss}>
                        关闭
                    </Button>
                </StatusBanner>
            ))}
            <div
                className="library-apps-controls flex items-center min-h-[var(--control-height)] gap-[var(--space-2)]"
                data-managing={managing ? "true" : undefined}
            >
                {managing
                    ? (
                        <>
                            <div className="library-apps-managing-hint flex items-center gap-[var(--space-1-5)] min-w-0 text-[var(--muted)] text-[length:var(--font-metadata-size)] leading-[var(--font-metadata-line-height)]">
                                <span
                                    className="size-[6px] shrink-0 rounded-full bg-[var(--accent)]"
                                    aria-hidden="true"
                                />
                                <span
                                    role={library.iconProgress
                                        ? "status"
                                        : undefined}
                                    className="truncate"
                                    title={library.iconProgress || undefined}
                                >
                                    {library.iconProgress ||
                                        "拖动排序 · 点击编辑"}
                                </span>
                            </div>
                            <LibraryManagingBar
                                classPrefix="library-apps"
                                iconBusy={library.iconBusy}
                                onBackfillIcons={library.backfillIcons}
                                onDone={() => setManaging(false)}
                            />
                        </>
                    )
                    : (
                        <>
                            <WorkspaceSearch
                                value={query}
                                onChange={(value) => {
                                    if (value.trim()) setManaging(false);
                                    setQuery(value);
                                }}
                                placeholder="搜索"
                                ariaLabel="搜索应用"
                            />
                            <DropdownMenu>
                                <DropdownMenuTrigger
                                    render={
                                        <Button
                                            variant="ghost"
                                            size="icon"
                                            data-apps-action="more"
                                            aria-label="更多应用操作"
                                        >
                                            <ChromeIcon
                                                name="more-horizontal"
                                                fallback={MoreHorizontal}
                                                size="1em"
                                                className="icon-md"
                                            />
                                        </Button>
                                    }
                                />
                                <DropdownMenuContent aria-label="更多应用操作">
                                    <LibraryBlankMenuItems
                                        managing={managing}
                                        onCreateFolder={() => setCreating(true)}
                                        onToggleManaging={toggleManaging}
                                        Item={DropdownMenuItem}
                                    />
                                    {activeGroup && (
                                        <>
                                            <DropdownMenuSeparator />
                                            <FolderManageMenuItems
                                                group={activeGroup}
                                                onRename={startRenameFolder}
                                                onSizeChange={(group, size) =>
                                                    void library.actions
                                                        .changeGroupSize(
                                                            group,
                                                            size,
                                                        )}
                                                onDelete={setDeleting}
                                                Item={DropdownMenuItem}
                                                deleteSeparator
                                                deleteLabel="删除文件夹"
                                            />
                                        </>
                                    )}
                                </DropdownMenuContent>
                            </DropdownMenu>
                        </>
                    )}
            </div>
            {activeFolder && !searching && (
                <div className="library-apps-section-heading flex flex-none flex-wrap items-center min-h-[var(--control-height)] gap-[var(--space-2)]">
                    <Button
                        ref={back}
                        variant="ghost"
                        size="icon"
                        className="library-apps-back touch-target"
                        data-focus-origin={restoredBackFocus
                            ? "restore"
                            : undefined}
                        aria-label="返回全部应用"
                        onBlur={() => setRestoredBackFocus(false)}
                        onKeyDown={() => setRestoredBackFocus(false)}
                        onClick={closeFolder}
                    >
                        <ChromeIcon
                            name="arrow-left"
                            fallback={ArrowLeft}
                            size="1em"
                            className="icon-md"
                        />
                    </Button>
                    {renaming &&
                            renaming.id ===
                                activeFolder.group.id
                        ? (
                            <div className="min-w-0 max-w-[260px] flex-1">
                                <InlineRenameInput
                                    initialValue={activeFolder
                                        .group.name}
                                    ariaLabel="文件夹名称"
                                    maxLength={50}
                                    variant="heading"
                                    onCommit={async (
                                        nextName,
                                    ) => {
                                        await library.actions
                                            .renameGroup(
                                                activeFolder
                                                    .group,
                                                nextName,
                                            );
                                        setRenaming(null);
                                    }}
                                    onCancel={() => setRenaming(null)}
                                />
                            </div>
                        )
                        : (
                            <h2
                                className="m-0 cursor-pointer text-[var(--foreground)] text-[length:var(--font-body-size)] leading-[var(--font-body-line-height)] font-medium"
                                title="点击重命名"
                                onClick={() =>
                                    startRenameFolder(
                                        activeFolder.group,
                                    )}
                            >
                                {showAppLabels
                                    ? activeFolder.group.name
                                    : "文件夹"}
                            </h2>
                        )}
                </div>
            )}
            <ContextMenu>
                <ContextMenuTrigger
                    render={
                        <div
                            ref={surface}
                            className="library-apps-scroll flex flex-1 flex-col min-h-0 overflow-y-auto overscroll-contain pb-[var(--space-5)]"
                            data-library-apps-scroll
                            tabIndex={0}
                            aria-label="应用库空白区域"
                        />
                    }
                >
                    {searching
                        ? (
                            <>
                                {matchedFolders.length > 0 && (
                                    <section aria-label="文件夹">
                                        <h3 className="library-apps-group-heading m-0 mt-[var(--space-4)] mb-[var(--space-2)] text-[var(--muted)] text-[length:var(--font-body-size)] leading-[var(--font-body-line-height)] font-medium">
                                            文件夹
                                        </h3>
                                        <LibraryLauncherGrid
                                            tiles={matchedFolders}
                                            groups={groups}
                                            managing={false}
                                            actions={actions}
                                            pointerActive={pointerActive}
                                        />
                                    </section>
                                )}
                                {matchedApps.length > 0 && (
                                    <section aria-label="应用">
                                        <h3 className="library-apps-group-heading m-0 mt-[var(--space-4)] mb-[var(--space-2)] text-[var(--muted)] text-[length:var(--font-body-size)] leading-[var(--font-body-line-height)] font-medium">
                                            应用
                                        </h3>
                                        <div className="library-apps-results flex flex-col gap-[var(--space-1)]">
                                            {matchedApps.map((app) => {
                                                const hostname =
                                                    new URL(app.url).hostname;
                                                const folderName =
                                                    groups.find((group) =>
                                                        group.id === app.groupId
                                                    )?.name ?? null;
                                                return (
                                                    <div
                                                        className="library-apps-result flex items-center min-w-0 gap-[var(--space-1)]"
                                                        key={app.id}
                                                        data-app-id={app.id}
                                                    >
                                                        <Button
                                                            variant="ghost"
                                                            className="library-apps-result-open"
                                                            aria-label={folderName
                                                                ? `打开 ${app.name}，${hostname}，${folderName}`
                                                                : `打开 ${app.name}，${hostname}`}
                                                            onClick={() =>
                                                                onOpenApp(app)}
                                                        >
                                                            <WebAppGlyph
                                                                app={app}
                                                                className="library-apps-result-glyph"
                                                            />
                                                            <span className="library-apps-result-text flex flex-1 flex-col min-w-0 gap-[var(--space-1)]">
                                                                {showAppLabels &&
                                                                    (
                                                                        <span className="truncate">
                                                                            {app.name}
                                                                        </span>
                                                                    )}
                                                                <span className="library-apps-result-context truncate text-[var(--muted)] text-[length:var(--font-metadata-size)] leading-[var(--font-metadata-line-height)] font-normal">
                                                                    {hostname}
                                                                    {showAppLabels &&
                                                                        folderName &&
                                                                        ` · ${folderName}`}
                                                                </span>
                                                            </span>
                                                        </Button>
                                                        <DropdownMenu>
                                                            <DropdownMenuTrigger
                                                                render={
                                                                    <Button
                                                                        variant="ghost"
                                                                        size="icon"
                                                                        aria-label={`${app.name} 的更多操作`}
                                                                    >
                                                                        <ChromeIcon
                                                                            name="more-horizontal"
                                                                            fallback={MoreHorizontal}
                                                                            size="1em"
                                                                            className="icon-md"
                                                                        />
                                                                    </Button>
                                                                }
                                                            />
                                                            <DropdownMenuContent
                                                                aria-label={`${app.name} 的操作`}
                                                            >
                                                                <AppMenuItems
                                                                    app={app}
                                                                    groups={groups}
                                                                    managing={managing}
                                                                    actions={actions}
                                                                    Item={DropdownMenuItem}
                                                                />
                                                            </DropdownMenuContent>
                                                        </DropdownMenu>
                                                    </div>
                                                );
                                            })}
                                        </div>
                                    </section>
                                )}
                                {!matchedFolders.length &&
                                    !matchedApps.length && (
                                    <EmptyState
                                        illustration="no-results"
                                        illustrationSize="md"
                                        headingLevel={3}
                                        density="compact"
                                        title="无匹配结果"
                                        action={
                                            <Button
                                                variant="outline"
                                                size="sm"
                                                onClick={() => setQuery("")}
                                            >
                                                清空搜索
                                            </Button>
                                        }
                                    />
                                )}
                            </>
                        )
                        : activeFolder
                        ? folderTiles.length
                            ? (
                                <LibraryLauncherGrid
                                    tiles={folderTiles}
                                    groups={groups}
                                    managing={managing}
                                    actions={actions}
                                    pointerActive={pointerActive}
                                    onAdd={managing
                                        ? undefined
                                        : () => onAddApp(activeFolder.group.id)}
                                    onReorder={(activeId, overId) =>
                                        reorderItems(
                                            folderAppIds,
                                            folderAppIds,
                                            activeId,
                                            overId,
                                            library.actions.reorderFolder,
                                        )}
                                    onMoveByKey={(id, direction) =>
                                        moveByKey(
                                            folderAppIds,
                                            folderAppIds,
                                            id,
                                            direction,
                                            library.actions.reorderFolder,
                                        )}
                                />
                            )
                            : renderEmptyApps(activeFolder.group.id)
                        : rootTiles.length
                        ? (
                            <LibraryLauncherGrid
                                tiles={rootTiles}
                                groups={groups}
                                managing={managing}
                                actions={actions}
                                pointerActive={pointerActive}
                                onAdd={managing ? undefined : () => onAddApp()}
                                onDropOnFolder={(app, groupId) =>
                                    void library.actions.moveApp(app, groupId)}
                                onReorder={(activeId, overId) =>
                                    reorderItems(
                                        rootTiles,
                                        rootIds,
                                        activeId,
                                        overId,
                                        library.actions.reorderRoot,
                                    )}
                                onMoveByKey={(id, direction) =>
                                    moveByKey(
                                        rootTiles,
                                        rootIds,
                                        id,
                                        direction,
                                        library.actions.reorderRoot,
                                    )}
                            />
                        )
                        : renderEmptyApps()}
                </ContextMenuTrigger>
                <ContextMenuContent aria-label="应用库空白区域操作">
                    <LibraryBlankMenuItems
                        managing={managing}
                        onCreateFolder={() => setCreating(true)}
                        onToggleManaging={toggleManaging}
                    />
                </ContextMenuContent>
            </ContextMenu>
            {!searching &&
                (activeFolder
                    ? activeFolder.apps.length > 0
                    : (apps.length > 0 || groups.length > 0)) &&
                (
                    <footer
                        className="library-apps-footer flex-none"
                        data-library-apps-footer
                    >
                        <span>
                            {activeFolder
                                ? `${activeFolder.apps.length} 个应用`
                                : `${apps.length} 个应用${
                                    groups.length > 0
                                        ? ` · ${groups.length} 个文件夹`
                                        : ""
                                }`}
                        </span>
                    </footer>
                )}
            <FolderDialogs
                creating={creating}
                onCreatingChange={setCreating}
                deleting={deleting}
                onCloseDelete={() => setDeleting(null)}
                onCreate={library.actions.createGroup}
                onDelete={library.actions.deleteGroup}
            />
            {renaming &&
                activeFolder?.group.id !== renaming.id && (
                <WindowPopover
                    open
                    onOpenChange={(open) => {
                        if (!open) setRenaming(null);
                    }}
                    anchorRef={renameTileAnchorRef}
                    restoreFocusRef={renameRestoreFocusRef}
                    closeOnOutsidePress={false}
                    side="bottom"
                    align="center"
                    width={220}
                    label="重命名文件夹"
                    dataAttributes={{ "data-apps-popover": "rename-folder" }}
                >
                    <InlineRenameInput
                        initialValue={renaming.name}
                        ariaLabel="文件夹名称"
                        placeholder="例如：常用工具"
                        maxLength={50}
                        variant="tile"
                        onCommit={async (nextName) => {
                            await library.actions.renameGroup(
                                renaming,
                                nextName,
                            );
                            setRenaming(null);
                        }}
                        onCancel={() => setRenaming(null)}
                    />
                </WindowPopover>
            )}
        </div>
    );
}
