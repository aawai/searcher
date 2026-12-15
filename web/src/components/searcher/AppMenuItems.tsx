import {
    ArrowDown,
    ArrowUp,
    Check,
    ExternalLink,
    FolderInput,
    FolderOutput,
    Image,
    LayoutGrid,
    Pencil,
    Pin,
    PinOff,
    Trash2,
} from "lucide-react";
import {
    ContextMenuItem,
    ContextMenuLabel,
    ContextMenuSeparator,
    ContextMenuSub,
    ContextMenuSubContent,
    ContextMenuSubTrigger,
} from "../ui/context-menu.tsx";
import {
    DropdownMenuItem,
    DropdownMenuLabel,
    DropdownMenuSeparator,
    DropdownMenuSub,
    DropdownMenuSubContent,
    DropdownMenuSubTrigger,
} from "../ui/dropdown-menu.tsx";
import type { LauncherApp, LauncherGroup } from "./launcherTiles.ts";
import { useDock } from "../../features/dock/DockProvider.tsx";

export interface AppMenuActions {
    onOpen: (app: LauncherApp) => void;
    onEdit: (app: LauncherApp) => void;
    onChangeIcon?: (app: LauncherApp) => void;
    onMove: (app: LauncherApp, groupId: string | null) => void;
    onDelete: (app: LauncherApp) => void;
    onToggleManaging?: () => void;
    onSetHomeFixed?: (app: LauncherApp, isHomeFixed: boolean) => void;
    onSetGroupHomeFixed?: (
        group: LauncherGroup,
        isHomeFixed: boolean,
    ) => void;
    /** Home only lists pinned tiles; the library offers both directions. */
    homeSurface?: "home" | "library";
}

export function AppMenuItems(
    { app, groups, managing = false, actions, Item, reorder }: {
        app: LauncherApp;
        groups: LauncherGroup[];
        managing?: boolean;
        actions: AppMenuActions;
        Item: typeof ContextMenuItem | typeof DropdownMenuItem;
        reorder?: {
            canMoveUp: boolean;
            canMoveDown: boolean;
            move: (direction: -1 | 1) => void;
        };
    },
) {
    const dock = useDock();
    const dockPinned = dock.preferences.appIds.includes(app.id);
    const isContext = Item === ContextMenuItem;
    const Separator = isContext ? ContextMenuSeparator : DropdownMenuSeparator;
    const Label = isContext ? ContextMenuLabel : DropdownMenuLabel;
    const Sub = isContext ? ContextMenuSub : DropdownMenuSub;
    const SubTrigger = isContext
        ? ContextMenuSubTrigger
        : DropdownMenuSubTrigger;
    const SubContent = isContext
        ? ContextMenuSubContent
        : DropdownMenuSubContent;
    const DockPinIcon = dockPinned ? PinOff : Pin;
    const HomePinIcon = app.isHomeFixed ? PinOff : Pin;
    const ManageIcon = managing ? Check : LayoutGrid;
    const targetGroups = groups.filter((group) => group.id !== app.groupId);
    return (
        <>
            <Label className="launcher-menu-title">{app.name}</Label>
            <Item onClick={() => actions.onOpen(app)}>
                <ExternalLink
                    size="1em"
                    className="icon-sm"
                    aria-hidden="true"
                />
                <span>打开</span>
            </Item>
            <Separator />
            <Item onClick={() => void dock.setPinned(app.id, !dockPinned)}>
                <DockPinIcon
                    size="1em"
                    className="icon-sm"
                    aria-hidden="true"
                />
                <span>{dockPinned ? "从任务栏移除" : "固定到任务栏"}</span>
            </Item>
            {actions.onSetHomeFixed && !app.groupId &&
                (actions.homeSurface !== "home" || app.isHomeFixed) && (
                <Item
                    onClick={() =>
                        actions.onSetHomeFixed!(app, !app.isHomeFixed)}
                >
                    <HomePinIcon
                        size="1em"
                        className="icon-sm"
                        aria-hidden="true"
                    />
                    <span>
                        {app.isHomeFixed ? "从首页移除" : "固定到首页"}
                    </span>
                </Item>
            )}
            <Separator />
            {actions.onToggleManaging && (
                <Item onClick={actions.onToggleManaging}>
                    <ManageIcon
                        size="1em"
                        className="icon-sm"
                        aria-hidden="true"
                    />
                    <span>{managing ? "完成整理" : "整理布局"}</span>
                </Item>
            )}
            {reorder && (
                <>
                    <Item
                        disabled={!reorder.canMoveUp}
                        onClick={() => reorder.move(-1)}
                    >
                        <ArrowUp
                            size="1em"
                            className="icon-sm"
                            aria-hidden="true"
                        />
                        <span>上移</span>
                    </Item>
                    <Item
                        disabled={!reorder.canMoveDown}
                        onClick={() => reorder.move(1)}
                    >
                        <ArrowDown
                            size="1em"
                            className="icon-sm"
                            aria-hidden="true"
                        />
                        <span>下移</span>
                    </Item>
                </>
            )}
            <Item onClick={() => actions.onEdit(app)}>
                <Pencil size="1em" className="icon-sm" aria-hidden="true" />
                <span>编辑</span>
            </Item>
            {app.groupId && (
                <Item onClick={() => actions.onMove(app, null)}>
                    <FolderOutput
                        size="1em"
                        className="icon-sm"
                        aria-hidden="true"
                    />
                    <span>移出文件夹</span>
                </Item>
            )}
            {targetGroups.length > 0 && (
                <Sub>
                    <SubTrigger>
                        <FolderInput
                            size="1em"
                            className="icon-sm"
                            aria-hidden="true"
                        />
                        <span>移至文件夹</span>
                    </SubTrigger>
                    <SubContent aria-label="移至文件夹">
                        {targetGroups.map((group) => (
                            <Item
                                key={group.id}
                                onClick={() => actions.onMove(app, group.id)}
                            >
                                <FolderInput
                                    size="1em"
                                    className="icon-sm"
                                    aria-hidden="true"
                                />
                                <span>{group.name}</span>
                            </Item>
                        ))}
                    </SubContent>
                </Sub>
            )}
            <Item onClick={() => (actions.onChangeIcon ?? actions.onEdit)(app)}>
                <Image size="1em" className="icon-sm" aria-hidden="true" />
                <span>更换图标</span>
            </Item>
            <Separator />
            <Item variant="destructive" onClick={() => actions.onDelete(app)}>
                <Trash2 size="1em" className="icon-sm" aria-hidden="true" />
                <span>移至回收站</span>
            </Item>
        </>
    );
}
