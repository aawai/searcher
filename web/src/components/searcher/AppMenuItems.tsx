import {
    ArrowDown,
    ArrowUp,
    ExternalLink,
    FolderInput,
    FolderOutput,
    Image,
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
import { ChromeIcon } from "../ui/retro-pixel-icons.tsx";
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
    showAppLabels?: boolean;
}

export function AppMenuItems(
    { app, groups, actions, Item, reorder }: {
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
    const targetGroups = groups.filter((group) => group.id !== app.groupId);
    return (
        <>
            {actions.showAppLabels === false && (
                <Label className="max-w-[var(--workspace-width)] [overflow-wrap:anywhere] whitespace-normal">
                    {app.name}
                </Label>
            )}
            <Item onClick={() => actions.onOpen(app)}>
                <ChromeIcon
                    name="external-link"
                    fallback={ExternalLink}
                    size="1em"
                    className="icon-sm"
                    aria-hidden="true"
                />
                <span>打开</span>
            </Item>
            <Item
                data-apps-action={dockPinned ? "unpin-dock" : "pin-dock"}
                onClick={() => void dock.setPinned(app.id, !dockPinned)}
            >
                {dockPinned
                    ? (
                        <DockPinIcon
                            size="1em"
                            className="icon-sm"
                            aria-hidden="true"
                        />
                    )
                    : (
                        <ChromeIcon
                            name="pin"
                            fallback={Pin}
                            size="1em"
                            className="icon-sm"
                            aria-hidden="true"
                        />
                    )}
                <span>{dockPinned ? "取消固定" : "固定到任务栏"}</span>
            </Item>
            <Separator />
            <Item onClick={() => actions.onEdit(app)}>
                <ChromeIcon
                    name="pencil"
                    fallback={Pencil}
                    size="1em"
                    className="icon-sm"
                    aria-hidden="true"
                />
                <span>编辑</span>
            </Item>
            <Item onClick={() => (actions.onChangeIcon ?? actions.onEdit)(app)}>
                <Image size="1em" className="icon-sm" aria-hidden="true" />
                <span>更换图标</span>
            </Item>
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
            {reorder && (
                <>
                    <Item
                        data-apps-action="move-up"
                        disabled={!reorder.canMoveUp}
                        onClick={() => reorder.move(-1)}
                    >
                        <ChromeIcon
                            name="arrow-up"
                            fallback={ArrowUp}
                            size="1em"
                            className="icon-sm"
                            aria-hidden="true"
                        />
                        <span>上移</span>
                    </Item>
                    <Item
                        data-apps-action="move-down"
                        disabled={!reorder.canMoveDown}
                        onClick={() => reorder.move(1)}
                    >
                        <ChromeIcon
                            name="arrow-down"
                            fallback={ArrowDown}
                            size="1em"
                            className="icon-sm"
                            aria-hidden="true"
                        />
                        <span>下移</span>
                    </Item>
                </>
            )}
            <Separator />
            <Item
                data-apps-action="trash"
                variant="destructive"
                onClick={() => actions.onDelete(app)}
            >
                <Trash2 size="1em" className="icon-sm" aria-hidden="true" />
                <span>移至回收站</span>
            </Item>
        </>
    );
}
