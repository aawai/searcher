import {
    type ComponentType,
    lazy,
    type ReactNode,
    Suspense,
    useRef,
} from "react";
import { ChromeIcon } from "../../components/ui/retro-pixel-icons.tsx";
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
import { DropdownMenuSeparator } from "../../components/ui/dropdown-menu.tsx";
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
    })),
);
const LazyFolderDeleteDialog = lazy(() =>
    import("./FolderNameDialog.tsx").then((m) => ({
        default: m.FolderDeleteDialog,
    })),
);

/** What tiles can do; shared by the home grid and every popup. */
export interface LibraryTileActions extends AppMenuActions {
    showAppLabels: boolean;
    onOpenFolder: (group: LauncherGroup) => void;
    onRenameFolder: (group: LauncherGroup) => void;
    onDeleteFolder: (group: LauncherGroup) => void;
    onFolderSizeChange: (group: LauncherGroup, size: "small" | "large") => void;
}

type SimpleMenuItem = ComponentType<{
    disabled?: boolean;
    variant?: "default" | "destructive";
    onClick?: () => void;
    children?: ReactNode;
}>;

export function buildLibraryTileActions(params: {
    actions: LibraryActions;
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
                <ChromeIcon
                    name="folder-plus"
                    fallback={FolderPlus}
                    size="1em"
                    className="icon-sm"
                    aria-hidden="true"
                />
                <span>新建文件夹</span>
            </Item>
            <Item
                data-apps-action={managing ? "done" : "organize"}
                onClick={onToggleManaging}
            >
                <ChromeIcon
                    name={managing ? "check" : "apps"}
                    fallback={ManageIcon}
                    size="1em"
                    className="icon-sm"
                    aria-hidden="true"
                />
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
            <span className="sr-only">整理中</span>
            <Button
                size="sm"
                variant="ghost"
                disabled={iconBusy}
                onClick={onBackfillIcons}
            >
                补全图标
            </Button>
            <Button
                size="sm"
                variant="default"
                data-apps-action="done"
                onClick={onDone}
            >
                完成
            </Button>
        </div>
    );
}

export function FolderDialogs({
    creating,
    onCreatingChange,
    deleting,
    onCloseDelete,
    onCreate,
    onDelete,
}: {
    creating: boolean;
    onCreatingChange: (open: boolean) => void;
    deleting: LauncherGroup | null;
    onCloseDelete: () => void;
    onCreate: (name: string) => Promise<void>;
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
                className={`launcher-app min-w-0 min-h-0 size-full${
                    tileClassName ? ` ${tileClassName}` : ""
                }`}
            >
                <WebAppIcon
                    app={app}
                    onOpen={() =>
                        managing ? actions.onEdit(app) : actions.onOpen(app)
                    }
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

function MiniGlyph({
    app,
    variant = "mini",
}: {
    app: LauncherApp;
    variant?: "mini" | "micro";
}) {
    return (
        <WebAppGlyph
            app={app}
            variant={variant}
            className="launcher-folder-mini-glyph aspect-square"
        />
    );
}

export function FolderManageMenuItems({
    group,
    onRename,
    onSizeChange,
    onDelete,
    Item = ContextMenuItem,
    deleteSeparator = false,
    deleteLabel = "删除",
}: {
    group: LauncherGroup;
    onRename: (group: LauncherGroup) => void;
    onSizeChange: (group: LauncherGroup, size: "small" | "large") => void;
    onDelete: (group: LauncherGroup) => void;
    Item?: SimpleMenuItem;
    deleteSeparator?: boolean;
    deleteLabel?: string;
}) {
    const large = group.folderSize === "large";
    const SizeIcon = large ? Minimize2 : Maximize2;
    const Separator =
        Item === ContextMenuItem ? ContextMenuSeparator : DropdownMenuSeparator;
    return (
        <>
            <Item onClick={() => onRename(group)}>
                <ChromeIcon
                    name="pencil"
                    fallback={Pencil}
                    size="1em"
                    className="icon-sm"
                    aria-hidden="true"
                />
                <span>重命名</span>
            </Item>
            <Item
                onClick={() => onSizeChange(group, large ? "small" : "large")}
            >
                <ChromeIcon
                    name={large ? "shrink" : "expand"}
                    fallback={SizeIcon}
                    size="1em"
                    className="icon-sm"
                    aria-hidden="true"
                />
                <span>切换为{large ? "小" : "大"}尺寸</span>
            </Item>
            {deleteSeparator && <Separator />}
            <Item variant="destructive" onClick={() => onDelete(group)}>
                <ChromeIcon
                    name="trash"
                    fallback={Trash2}
                    size="1em"
                    className="icon-sm"
                    aria-hidden="true"
                />
                <span>{deleteLabel}</span>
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
    return (
        <ContextMenu>
            <ContextMenuTrigger
                render={tileRender}
                className={`launcher-folder-item min-w-0 min-h-0 size-full box-border flex flex-col items-center launcher-folder-item--${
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
                <div
                    className={`launcher-folder-surface relative grid place-items-center flex-none rounded-[var(--radius-launcher-icon)] box-border overflow-hidden${
                        !large
                            ? " aspect-square w-[var(--launcher-icon)] h-[var(--launcher-icon)]"
                            : ""
                    }`}
                >
                    <button
                        type="button"
                        className="launcher-folder-background absolute inset-0 size-full border-0 bg-transparent rounded-[inherit]"
                        aria-label={
                            isFolderDropTarget
                                ? `${preview.folderLabel}；松开以移入此文件夹`
                                : managing
                                  ? `${preview.folderLabel}；拖动或按方向键排序`
                                  : preview.folderLabel
                        }
                        {...dragAttributes}
                        {...dragListeners}
                    />
                    {isFolderDropTarget && (
                        <div
                            className="launcher-folder-drop-badge absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 z-[var(--elevation-local-5)] flex items-center gap-[var(--space-1)] px-[var(--space-2)] py-[var(--space-1)] rounded-[var(--radius-pill)] bg-[var(--accent)] text-[var(--accent-foreground)] text-[length:var(--font-metadata-size)] leading-[var(--font-metadata-line-height)] font-medium pointer-events-none whitespace-nowrap"
                            aria-hidden="true"
                        >
                            <FolderInput size="1em" className="icon-sm" />
                            <span>移入</span>
                        </div>
                    )}
                    <span
                        className={`launcher-folder-preview relative grid place-content-center box-border size-full pointer-events-none${
                            shape
                                ? ` launcher-folder-preview--${shape} text-[var(--muted)]`
                                : ""
                        }${
                            !large
                                ? shape === "empty"
                                    ? " grid-cols-1 grid-rows-1 place-items-center"
                                    : " grid-cols-[repeat(2,14px)] grid-rows-[repeat(2,14px)] gap-[var(--space-1)]"
                                : ""
                        }`}
                    >
                        {shape === "empty" && (
                            <ChromeIcon
                                name="folder"
                                fallback={Folder}
                                size="1em"
                                className={`launcher-folder-empty-icon${
                                    large
                                        ? " size-[38px] absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2"
                                        : " size-[22px]"
                                }`}
                                aria-hidden="true"
                            />
                        )}
                        {large &&
                            preview.clickable.map((app) => (
                                <button
                                    key={app.id}
                                    type="button"
                                    className="launcher-folder-mini relative grid place-items-center size-full min-w-0 min-h-0 border-0 p-0 bg-transparent text-[var(--foreground)] pointer-events-auto"
                                    title={
                                        managing
                                            ? `编辑 ${app.name}`
                                            : `打开 ${app.name}`
                                    }
                                    aria-label={
                                        managing
                                            ? `编辑 ${app.name}`
                                            : `打开 ${app.name}`
                                    }
                                    onPointerDown={(event) => {
                                        touchPress.current =
                                            event.pointerType === "touch";
                                    }}
                                    onClick={(event) => {
                                        // Keyboard activation has detail 0.
                                        if (
                                            event.detail !== 0 &&
                                            touchPress.current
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
                        {!large &&
                            preview.miniPreview.map((app) => (
                                <span
                                    key={app.id}
                                    className="launcher-folder-mini relative grid place-items-center size-full min-w-0 min-h-0 pointer-events-none"
                                    aria-hidden="true"
                                >
                                    <MiniGlyph app={app} variant="micro" />
                                </span>
                            ))}
                        {preview.remainderLabel && (
                            <button
                                type="button"
                                className="launcher-folder-mini launcher-folder-remainder relative grid place-items-center size-full min-w-0 min-h-0 border-0 p-0 bg-transparent text-[var(--foreground)] pointer-events-auto cursor-pointer"
                                title={preview.remainderLabel}
                                aria-label={preview.remainderLabel}
                                onClick={(event) => {
                                    event.stopPropagation();
                                    if (!managing) openFolder();
                                }}
                            >
                                <span
                                    className="launcher-folder-remainder-grid grid grid-cols-2 grid-rows-2 box-border size-full rounded-[var(--radius-launcher-mini)]"
                                    aria-hidden="true"
                                >
                                    {preview.remainderPreview.map((app) => (
                                        <MiniGlyph key={app.id} app={app} />
                                    ))}
                                </span>
                            </button>
                        )}
                    </span>
                </div>
                {managing && (
                    <span
                        className="launcher-drag-cue absolute top-0.5 right-0.5 grid place-items-center size-3.5 text-[var(--muted)] pointer-events-none"
                        aria-hidden="true"
                    >
                        <GripVertical size="1em" className="size-3" />
                    </span>
                )}
                {actions.showAppLabels && (
                    <span
                        className="launcher-folder-name block w-full flex-none truncate text-center text-[length:var(--font-metadata-size)] leading-[var(--font-metadata-line-height)] text-[var(--foreground)] [text-shadow:none]"
                        title={tile.group.name}
                    >
                        {tile.group.name}
                    </span>
                )}
            </ContextMenuTrigger>
            <ContextMenuContent aria-label={`${tile.group.name} 的操作`}>
                <ContextMenuItem onClick={openFolder}>
                    <ChromeIcon
                        name="folder"
                        fallback={FolderOpen}
                        size="1em"
                        className="icon-sm"
                        aria-hidden="true"
                    />
                    <span>打开</span>
                </ContextMenuItem>
                <ContextMenuSeparator />
                <FolderManageMenuItems
                    group={tile.group}
                    onRename={actions.onRenameFolder}
                    onSizeChange={actions.onFolderSizeChange}
                    onDelete={actions.onDeleteFolder}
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
            className="webapp-icon launcher-action-cell relative flex flex-col items-center border-0 rounded-[var(--radius)] bg-transparent text-[var(--foreground)]"
            data-library-cell={cellId}
            aria-label={accessibleLabel ?? label}
            title={accessibleLabel ?? label}
            onClick={(event) => onClick(event.currentTarget)}
        >
            <span
                className="webapp-glyph launcher-action-glyph relative grid place-items-center flex-none w-[var(--launcher-icon)] h-[var(--launcher-icon)] rounded-[var(--radius-launcher-icon)] text-[length:var(--font-title-size)] leading-[var(--font-title-line-height)] font-semibold overflow-visible text-[var(--muted)]"
                aria-hidden="true"
            >
                {icon}
            </span>
            {showLabel && (
                <span className="webapp-name block w-max max-w-none overflow-visible text-center text-[length:var(--font-metadata-size)] leading-[var(--font-metadata-line-height)] text-[var(--foreground)] [text-shadow:none]">
                    {label}
                </span>
            )}
        </button>
    );
}
