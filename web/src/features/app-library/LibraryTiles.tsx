import {
    type ComponentType,
    lazy,
    type ReactNode,
    Suspense,
    useRef,
} from "react";
import {
    Check,
    Folder,
    FolderInput,
    FolderOpen,
    FolderPlus,
    GripVertical,
    LayoutGrid,
    Maximize2,
    Minimize2,
    Pencil,
    Pin,
    PinOff,
    Trash2,
} from "lucide-react";
import { Button } from "../../components/ui/button.tsx";
import {
    ContextMenu,
    ContextMenuContent,
    ContextMenuItem,
    ContextMenuSeparator,
    ContextMenuTrigger,
} from "../../components/ui/context-menu.tsx";
import {
    AppMenuActions,
    AppMenuItems,
} from "../../components/searcher/AppMenuItems.tsx";
import { folderPreview } from "../../components/searcher/folderPreview.ts";
import type {
    LauncherApp,
    LauncherGroup,
    LauncherTile,
} from "../../components/searcher/launcherTiles.ts";
import {
    WebAppGlyph,
    WebAppIcon,
} from "../../components/searcher/WebAppIcon.tsx";
import type { LibraryActions } from "./library-actions.ts";

const LazyFolderNameDialog = lazy(() =>
    import("./FolderNameDialog.tsx").then((m) => ({
        default: m.FolderNameDialog,
    }))
);
const LazyFolderDeleteDialog = lazy(() =>
    import("./FolderNameDialog.tsx").then((m) => ({
        default: m.FolderDeleteDialog,
    }))
);

/** What tiles can do; shared by the home grid and every popup. */
export interface LibraryTileActions extends AppMenuActions {
    showAppLabels: boolean;
    onOpenFolder: (group: LauncherGroup) => void;
    onRenameFolder: (group: LauncherGroup) => void;
    onDeleteFolder: (group: LauncherGroup) => void;
    onFolderSizeChange: (
        group: LauncherGroup,
        size: "small" | "large",
    ) => void;
}

type SimpleMenuItem = ComponentType<{
    disabled?: boolean;
    variant?: "default" | "destructive";
    onClick?: () => void;
    children?: ReactNode;
}>;

export function buildLibraryTileActions(params: {
    actions: LibraryActions;
    homeSurface: "home" | "library";
    showAppLabels: boolean;
    onOpen: (app: LauncherApp) => void;
    onEditApp: (app: LauncherApp, expandIcon?: boolean) => void;
    onDelete: (app: LauncherApp) => void;
    onToggleManaging: () => void;
    onOpenFolder: (group: LauncherGroup) => void;
    onRenameFolder: (group: LauncherGroup) => void;
    onDeleteFolder: (group: LauncherGroup) => void;
}): LibraryTileActions {
    const { actions } = params;
    return {
        onOpen: params.onOpen,
        onEdit: (app) => params.onEditApp(app),
        onChangeIcon: (app) => params.onEditApp(app, true),
        onMove: (app, groupId) => void actions.moveApp(app, groupId),
        onDelete: params.onDelete,
        onToggleManaging: params.onToggleManaging,
        onSetHomeFixed: (app, isHomeFixed) =>
            void actions.setAppHomeFixed(app, isHomeFixed),
        onSetGroupHomeFixed: (group, isHomeFixed) =>
            void actions.setGroupHomeFixed(group, isHomeFixed),
        homeSurface: params.homeSurface,
        showAppLabels: params.showAppLabels,
        onOpenFolder: params.onOpenFolder,
        onRenameFolder: params.onRenameFolder,
        onDeleteFolder: params.onDeleteFolder,
        onFolderSizeChange: (group, size) =>
            void actions.changeGroupSize(group, size),
    };
}

export function LibraryBlankMenuItems({
    managing,
    onCreateFolder,
    onToggleManaging,
    Item = ContextMenuItem,
}: {
    managing: boolean;
    onCreateFolder: () => void;
    onToggleManaging: () => void;
    Item?: SimpleMenuItem;
}) {
    const ManageIcon = managing ? Check : LayoutGrid;
    return (
        <>
            <Item disabled={managing} onClick={onCreateFolder}>
                <FolderPlus size="1em" className="icon-sm" aria-hidden="true" />
                <span>新建文件夹</span>
            </Item>
            <Item onClick={onToggleManaging}>
                <ManageIcon size="1em" className="icon-sm" aria-hidden="true" />
                <span>{managing ? "完成整理" : "整理布局"}</span>
            </Item>
        </>
    );
}

export function LibraryManagingBar({
    classPrefix,
    iconBusy,
    onBackfillIcons,
    onDone,
}: {
    classPrefix: "home" | "library-apps";
    iconBusy: boolean;
    onBackfillIcons: () => void;
    onDone: () => void;
}) {
    return (
        <div
            className={`${classPrefix}-managing-bar`}
            role="status"
            aria-live="polite"
        >
            <span className={`${classPrefix}-managing-text`}>整理中</span>
            <Button
                size="sm"
                variant="ghost"
                disabled={iconBusy}
                onClick={onBackfillIcons}
            >
                补全图标
            </Button>
            <Button size="sm" variant="default" onClick={onDone}>
                完成
            </Button>
        </div>
    );
}

export function FolderDialogs({
    creating,
    onCreatingChange,
    renaming,
    onCloseRename,
    deleting,
    onCloseDelete,
    onCreate,
    onRename,
    onDelete,
}: {
    creating: boolean;
    onCreatingChange: (open: boolean) => void;
    renaming: LauncherGroup | null;
    onCloseRename: () => void;
    deleting: LauncherGroup | null;
    onCloseDelete: () => void;
    onCreate: (name: string) => Promise<void>;
    onRename: (group: LauncherGroup, name: string) => Promise<void>;
    onDelete: (group: LauncherGroup) => Promise<void>;
}) {
    return (
        <>
            {creating && (
                <Suspense fallback={null}>
                    <LazyFolderNameDialog
                        open={creating}
                        onOpenChange={onCreatingChange}
                        mode="create"
                        onSubmit={onCreate}
                    />
                </Suspense>
            )}
            {renaming && (
                <Suspense fallback={null}>
                    <LazyFolderNameDialog
                        open
                        onOpenChange={(open) => {
                            if (!open) onCloseRename();
                        }}
                        mode="rename"
                        initialName={renaming.name}
                        onSubmit={(name) => onRename(renaming, name)}
                    />
                </Suspense>
            )}
            {deleting && (
                <Suspense fallback={null}>
                    <LazyFolderDeleteDialog
                        group={deleting}
                        open
                        onOpenChange={(open) => {
                            if (!open) onCloseDelete();
                        }}
                        onConfirm={onDelete}
                    />
                </Suspense>
            )}
        </>
    );
}

export function AppTile({
    app,
    groups,
    managing,
    actions,
    dragAttributes,
    dragListeners,
    isDragging,
    tileRender,
    tileClassName,
    reorder,
}: {
    app: LauncherApp;
    groups: LauncherGroup[];
    managing: boolean;
    actions: LibraryTileActions;
    dragAttributes?: object;
    dragListeners?: object;
    isDragging?: boolean;
    tileRender?: React.ReactElement;
    tileClassName?: string;
    reorder?: {
        canMoveUp: boolean;
        canMoveDown: boolean;
        move: (direction: -1 | 1) => void;
    };
}) {
    return (
        <ContextMenu>
            <ContextMenuTrigger
                render={tileRender}
                className={`launcher-app${
                    tileClassName ? ` ${tileClassName}` : ""
                }`}
            >
                <WebAppIcon
                    app={app}
                    onOpen={() =>
                        managing ? actions.onEdit(app) : actions.onOpen(app)}
                    dragAttributes={dragAttributes}
                    dragListeners={dragListeners}
                    movable={managing && Boolean(dragListeners)}
                    showLabel={actions.showAppLabels}
                    isDragging={isDragging}
                />
            </ContextMenuTrigger>
            <ContextMenuContent aria-label={`${app.name} 的操作`}>
                <AppMenuItems
                    app={app}
                    groups={groups}
                    managing={managing}
                    actions={actions}
                    reorder={reorder}
                    Item={ContextMenuItem}
                />
            </ContextMenuContent>
        </ContextMenu>
    );
}

function MiniGlyph({ app }: { app: LauncherApp }) {
    return <WebAppGlyph app={app} className="launcher-folder-mini-glyph" />;
}

export function FolderManageMenuItems({
    group,
    onRename,
    onSizeChange,
    onDelete,
    Item = ContextMenuItem,
    sizeFirst = false,
    deleteSeparator = false,
}: {
    group: LauncherGroup;
    onRename: (group: LauncherGroup) => void;
    onSizeChange: (group: LauncherGroup, size: "small" | "large") => void;
    onDelete: (group: LauncherGroup) => void;
    Item?: SimpleMenuItem;
    sizeFirst?: boolean;
    deleteSeparator?: boolean;
}) {
    const large = group.folderSize === "large";
    const SizeIcon = large ? Minimize2 : Maximize2;
    const sizeItem = (
        <Item onClick={() => onSizeChange(group, large ? "small" : "large")}>
            <SizeIcon size="1em" className="icon-sm" aria-hidden="true" />
            <span>切换为{large ? "小" : "大"}文件夹</span>
        </Item>
    );
    const renameItem = (
        <Item onClick={() => onRename(group)}>
            <Pencil size="1em" className="icon-sm" aria-hidden="true" />
            <span>重命名</span>
        </Item>
    );
    return (
        <>
            {sizeFirst ? sizeItem : renameItem}
            {sizeFirst ? renameItem : sizeItem}
            {deleteSeparator && <ContextMenuSeparator />}
            <Item variant="destructive" onClick={() => onDelete(group)}>
                <Trash2 size="1em" className="icon-sm" aria-hidden="true" />
                <span>删除文件夹</span>
            </Item>
        </>
    );
}

export function FolderTile({
    tile,
    managing,
    actions,
    dragAttributes,
    dragListeners,
    isFolderDropTarget = false,
    tileRender,
    tileClassName,
}: {
    tile: Extract<LauncherTile, { type: "folder" }>;
    managing: boolean;
    actions: LibraryTileActions;
    dragAttributes?: object;
    dragListeners?: object;
    isFolderDropTarget?: boolean;
    tileRender?: React.ReactElement;
    tileClassName?: string;
}) {
    // Taps fall through to the folder: miniatures are under the 44px touch
    // target. Decided per press, so a mouse on a touchscreen still opens apps.
    const touchPress = useRef(false);
    const large = tile.group.folderSize === "large";
    const preview = folderPreview(tile.apps, {
        large,
        folderName: tile.group.name,
    });
    const shape = tile.apps.length === 0 ? "empty" : "";
    const openFolder = () => actions.onOpenFolder(tile.group);
    const PinIcon = tile.group.isHomeFixed ? PinOff : Pin;
    return (
        <ContextMenu>
            <ContextMenuTrigger
                render={tileRender}
                className={`launcher-folder-item launcher-folder-item--${
                    large ? "large" : "small"
                }${isFolderDropTarget ? " is-folder-drop-target" : ""}${
                    tileClassName ? ` ${tileClassName}` : ""
                }`}
                onClick={() => {
                    if (!managing) openFolder();
                }}
                data-tile-id={tile.id}
                data-folder-id={tile.group.id}
                title={tile.group.name}
                tabIndex={managing ? -1 : 0}
            >
                <div className="launcher-folder-surface">
                    <button
                        type="button"
                        className="launcher-folder-background"
                        aria-label={isFolderDropTarget
                            ? `${preview.folderLabel}；松开以移入此文件夹`
                            : managing
                            ? `${preview.folderLabel}；拖动或按方向键排序`
                            : preview.folderLabel}
                        {...dragAttributes}
                        {...dragListeners}
                    />
                    {isFolderDropTarget && (
                        <div
                            className="launcher-folder-drop-badge"
                            aria-hidden="true"
                        >
                            <FolderInput size="1em" className="icon-sm" />
                            <span>移入文件夹</span>
                        </div>
                    )}
                    <span
                        className={`launcher-folder-preview${
                            shape ? ` launcher-folder-preview--${shape}` : ""
                        }`}
                    >
                        {shape === "empty" && (
                            <Folder
                                size="1em"
                                className="launcher-folder-empty-icon"
                                aria-hidden="true"
                            />
                        )}
                        {large && preview.clickable.map((app) => (
                            <button
                                key={app.id}
                                type="button"
                                className="launcher-folder-mini"
                                title={managing
                                    ? `编辑 ${app.name}`
                                    : `打开 ${app.name}`}
                                aria-label={managing
                                    ? `编辑 ${app.name}`
                                    : `打开 ${app.name}`}
                                onPointerDown={(event) => {
                                    touchPress.current =
                                        event.pointerType === "touch";
                                }}
                                onClick={(event) => {
                                    // Keyboard activation has detail 0.
                                    if (
                                        event.detail !== 0 && touchPress.current
                                    ) {
                                        return;
                                    }
                                    event.stopPropagation();
                                    if (managing) actions.onEdit(app);
                                    else actions.onOpen(app);
                                }}
                            >
                                <MiniGlyph app={app} />
                            </button>
                        ))}
                        {!large && preview.miniPreview.map((app) => (
                            <span
                                key={app.id}
                                className="launcher-folder-mini"
                                aria-hidden="true"
                            >
                                <MiniGlyph app={app} />
                            </span>
                        ))}
                        {preview.remainderLabel && (
                            <button
                                type="button"
                                className="launcher-folder-mini launcher-folder-remainder"
                                title={preview.remainderLabel}
                                aria-label={preview.remainderLabel}
                                onClick={(event) => {
                                    event.stopPropagation();
                                    if (!managing) openFolder();
                                }}
                            >
                                <span
                                    className="launcher-folder-remainder-grid"
                                    aria-hidden="true"
                                >
                                    {preview.remainderPreview.map((app) => (
                                        <MiniGlyph key={app.id} app={app} />
                                    ))}
                                </span>
                            </button>
                        )}
                    </span>
                    {managing && (
                        <span className="launcher-drag-cue" aria-hidden="true">
                            <GripVertical size="1em" className="icon-sm" />
                        </span>
                    )}
                </div>
                {actions.showAppLabels && (
                    <span
                        className="launcher-folder-name"
                        title={tile.group.name}
                    >
                        {tile.group.name}
                    </span>
                )}
            </ContextMenuTrigger>
            <ContextMenuContent aria-label={`${tile.group.name} 的操作`}>
                <ContextMenuItem onClick={openFolder}>
                    <FolderOpen
                        size="1em"
                        className="icon-sm"
                        aria-hidden="true"
                    />
                    <span>打开</span>
                </ContextMenuItem>
                {actions.onSetGroupHomeFixed &&
                    (actions.homeSurface !== "home" ||
                        tile.group.isHomeFixed) &&
                    (
                        <ContextMenuItem
                            onClick={() =>
                                actions.onSetGroupHomeFixed!(
                                    tile.group,
                                    !tile.group.isHomeFixed,
                                )}
                        >
                            <PinIcon
                                size="1em"
                                className="icon-sm"
                                aria-hidden="true"
                            />
                            <span>
                                {tile.group.isHomeFixed
                                    ? "取消固定"
                                    : "固定到首页"}
                            </span>
                        </ContextMenuItem>
                    )}
                <FolderManageMenuItems
                    group={tile.group}
                    onRename={actions.onRenameFolder}
                    onSizeChange={actions.onFolderSizeChange}
                    onDelete={actions.onDeleteFolder}
                    sizeFirst
                    deleteSeparator
                />
            </ContextMenuContent>
        </ContextMenu>
    );
}

/** A glyph cell that is not an app: 更多（N） and + share the app icon geometry. */
export function ActionCell({
    icon,
    label,
    accessibleLabel,
    showLabel,
    onClick,
    cellId,
}: {
    icon: React.ReactNode;
    label: string;
    accessibleLabel?: string;
    showLabel: boolean;
    onClick: (trigger: HTMLElement) => void;
    cellId: "more" | "add";
}) {
    return (
        <button
            type="button"
            className="webapp-icon launcher-action-cell"
            data-library-cell={cellId}
            aria-label={accessibleLabel ?? label}
            title={accessibleLabel ?? label}
            onClick={(event) => onClick(event.currentTarget)}
        >
            <span
                className="webapp-glyph launcher-action-glyph"
                aria-hidden="true"
            >
                {icon}
            </span>
            {showLabel && <span className="webapp-name">{label}</span>}
        </button>
    );
}
