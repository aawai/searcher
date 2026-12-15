import { Fragment } from "react";
import {
    ArrowDown,
    ArrowDownLeft,
    ArrowDownRight,
    ArrowLeft,
    ArrowRight,
    ArrowUp,
    ArrowUpLeft,
    ArrowUpRight,
    LayoutTemplate,
    MoreHorizontal,
    Move,
} from "lucide-react";
import { Button } from "../../components/ui/button.tsx";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuGroup,
    DropdownMenuItem,
    DropdownMenuLabel,
    DropdownMenuSeparator,
    DropdownMenuSub,
    DropdownMenuSubContent,
    DropdownMenuSubTrigger,
    DropdownMenuTrigger,
} from "../../components/ui/dropdown-menu.tsx";
import {
    Tooltip,
    TooltipContent,
    TooltipTrigger,
} from "../../components/ui/tooltip.tsx";
import type { Direction, WindowPreset } from "./window-geometry.ts";

const PRESETS: readonly (readonly [WindowPreset, string, string])[] = [
    ["center", "居中", "窗口已居中"],
    ["left", "左半屏", "窗口已移到左半屏"],
    ["right", "右半屏", "窗口已移到右半屏"],
    ["default", "恢复默认大小", "窗口已恢复默认大小"],
];

type ResizeItem = readonly [Direction, string, typeof Move];
const RESIZE_GROUPS:
    readonly (readonly [string, boolean, readonly ResizeItem[]])[] = [
        ["移动与调整", true, [
            ["n", "上边", ArrowUp],
            ["s", "下边", ArrowDown],
            ["w", "左边", ArrowLeft],
            ["e", "右边", ArrowRight],
        ]],
        ["调整边角", false, [
            ["nw", "左上角", ArrowUpLeft],
            ["ne", "右上角", ArrowUpRight],
            ["sw", "左下角", ArrowDownLeft],
            ["se", "右下角", ArrowDownRight],
        ]],
    ];

export interface WindowFrameMenuProps {
    title: string;
    open: boolean;
    onOpenChange: (open: boolean) => void;
    resizeDisabled: boolean;
    onApplyPreset: (preset: WindowPreset, announcement: string) => void;
    onBeginOperation: (kind: "move" | "resize", direction?: Direction) => void;
}

export function WindowFrameMenu({
    title,
    open,
    onOpenChange,
    resizeDisabled,
    onApplyPreset,
    onBeginOperation,
}: WindowFrameMenuProps) {
    return (
        <DropdownMenu open={open} onOpenChange={onOpenChange}>
            <Tooltip disabled={open}>
                <TooltipTrigger
                    render={
                        <DropdownMenuTrigger
                            render={
                                <Button
                                    type="button"
                                    variant="ghost"
                                    size="icon"
                                    className="window-frame__button touch-target"
                                    aria-label={`${title}窗口菜单`}
                                />
                            }
                        />
                    }
                >
                    <MoreHorizontal size="1em" className="icon-md" />
                </TooltipTrigger>
                <TooltipContent>窗口菜单</TooltipContent>
            </Tooltip>
            <DropdownMenuContent>
                <DropdownMenuGroup>
                    <DropdownMenuLabel>布局预设</DropdownMenuLabel>
                    {PRESETS.map(([preset, label, msg]) => (
                        <DropdownMenuItem
                            key={preset}
                            onClick={() => onApplyPreset(preset, msg)}
                        >
                            <LayoutTemplate
                                size="1em"
                                className="icon-sm"
                                aria-hidden="true"
                            />
                            <span>{label}</span>
                        </DropdownMenuItem>
                    ))}
                </DropdownMenuGroup>
                <DropdownMenuSeparator />
                <DropdownMenuSub>
                    <DropdownMenuSubTrigger disabled={resizeDisabled}>
                        <Move
                            size="1em"
                            className="icon-sm"
                            aria-hidden="true"
                        />
                        <span>键盘移动与缩放</span>
                    </DropdownMenuSubTrigger>
                    <DropdownMenuSubContent aria-label="键盘移动与缩放">
                        {RESIZE_GROUPS.map(
                            ([groupLabel, includeMove, items], index) => (
                                <Fragment key={groupLabel}>
                                    {index > 0 && <DropdownMenuSeparator />}
                                    <DropdownMenuGroup>
                                        <DropdownMenuLabel>
                                            {groupLabel}
                                        </DropdownMenuLabel>
                                        {includeMove && (
                                            <DropdownMenuItem
                                                disabled={resizeDisabled}
                                                onClick={() =>
                                                    onBeginOperation("move")}
                                            >
                                                <Move
                                                    size="1em"
                                                    className="icon-sm"
                                                    aria-hidden="true"
                                                />
                                                <span>移动窗口</span>
                                            </DropdownMenuItem>
                                        )}
                                        {items.map(
                                            ([direction, label, DirIcon]) => (
                                                <DropdownMenuItem
                                                    key={direction}
                                                    disabled={resizeDisabled}
                                                    onClick={() =>
                                                        onBeginOperation(
                                                            "resize",
                                                            direction,
                                                        )}
                                                >
                                                    <DirIcon
                                                        size="1em"
                                                        className="icon-sm"
                                                        aria-hidden="true"
                                                    />
                                                    <span>调整{label}</span>
                                                </DropdownMenuItem>
                                            ),
                                        )}
                                    </DropdownMenuGroup>
                                </Fragment>
                            ),
                        )}
                    </DropdownMenuSubContent>
                </DropdownMenuSub>
            </DropdownMenuContent>
        </DropdownMenu>
    );
}
