import {
    type KeyboardEvent,
    type PointerEvent,
    type RefObject,
    useLayoutEffect,
    useRef,
    useState,
} from "react";
import { createPortal } from "react-dom";
import { Toolbar, ToolbarButton } from "@ui-sdk/react/toolbar";
import {
    AlignCenter,
    AlignLeft,
    AlignRight,
    ArrowDown,
    ArrowLeft,
    ArrowLeftRight,
    ArrowRight,
    ArrowUp,
    Check,
    Eraser,
    Minus,
    MoreHorizontal,
    RotateCcw,
    TableCellsMerge,
    TableCellsSplit,
    Trash2,
} from "lucide-react";

import { Button } from "../../components/ui/button.tsx";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuRadioGroup,
    DropdownMenuRadioItem,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
} from "../../components/ui/dropdown-menu.tsx";
import type { ActiveTableInfo } from "../markdown-editor/commands.ts";
import type { TableCommand } from "../markdown-editor/types.ts";
import {
    resolveFloatingBarPosition,
    type ViewportAnchorRect,
} from "./editor-overlay-position.ts";

export interface EditorTableToolbarProps {
    anchorRect: ViewportAnchorRect;
    portalContainer?: HTMLElement | null;
    clipContainer?: HTMLElement | null;
    editorOwner?: string;
    tableInfo: ActiveTableInfo;
    toolbarRef?: RefObject<HTMLDivElement | null>;
    onCommand: (command: TableCommand) => boolean | void;
    onDismissToEditor?: () => void;
}

const preventFocusLoss = (event: PointerEvent<HTMLElement>) => {
    if (event.pointerType === "mouse" && event.button === 0) {
        event.preventDefault();
    }
};

const COMMAND_ANNOUNCEMENTS: Partial<Record<TableCommand, string>> = {
    mergeCells: "已合并单元格",
    splitCell: "已拆分单元格",
    clearSelectedCells: "已清空选中单元格",
    widenCol: "已加宽当前列",
    narrowCol: "已收窄当前列",
    resetColWidths: "已重置列宽",
    toggleHeaderRow: "已切换表头行",
    toggleHeaderCol: "已切换表头列",
    deleteRow: "已删除当前行",
    deleteCol: "已删除当前列",
    deleteTable: "已删除表格",
};

export function EditorTableToolbar({
    anchorRect,
    portalContainer,
    clipContainer,
    editorOwner,
    tableInfo,
    toolbarRef: externalRef,
    onCommand,
    onDismissToEditor,
}: EditorTableToolbarProps) {
    const internalRef = useRef<HTMLDivElement>(null);
    const barRef = externalRef ?? internalRef;
    const [menuOpen, setMenuOpen] = useState(false);
    const [measuredSize, setMeasuredSize] = useState({
        width: 0,
        height: 0,
    });
    const [hostWidth, setHostWidth] = useState(() =>
        portalContainer
            ? portalContainer.getBoundingClientRect().width
            : (globalThis.innerWidth || 1200)
    );
    const [announcement, setAnnouncement] = useState("");

    const target = portalContainer ??
        (typeof document !== "undefined" ? document.body : null);

    useLayoutEffect(() => {
        const readHostWidth = () => {
            const next = portalContainer
                ? portalContainer.getBoundingClientRect().width
                : (globalThis.innerWidth || 1200);
            setHostWidth((prev) => (Math.abs(prev - next) > 1 ? next : prev));
        };
        readHostWidth();

        if (portalContainer && typeof ResizeObserver === "function") {
            const observer = new ResizeObserver(readHostWidth);
            observer.observe(portalContainer);
            return () => observer.disconnect();
        }
        if (typeof globalThis.addEventListener === "function") {
            globalThis.addEventListener("resize", readHostWidth);
            return () =>
                globalThis.removeEventListener("resize", readHostWidth);
        }
    }, [portalContainer]);

    const availableWidth = Math.max(0, hostWidth - 16);
    const isCompact = availableWidth > 0 && availableWidth < 460;

    useLayoutEffect(() => {
        const el = barRef.current;
        if (!el) return;
        const nextWidth = el.offsetWidth;
        const nextHeight = el.offsetHeight;
        setMeasuredSize((prev) => {
            const widthChanged = nextWidth > 0 &&
                Math.abs(prev.width - nextWidth) > 4;
            const heightChanged = nextHeight > 0 &&
                Math.abs(prev.height - nextHeight) > 2;
            if (!widthChanged && !heightChanged) return prev;
            return {
                width: nextWidth > 0 ? nextWidth : prev.width,
                height: nextHeight > 0 ? nextHeight : prev.height,
            };
        });
    }, [
        isCompact,
        tableInfo.canMergeCells,
        tableInfo.canSplitCell,
        hostWidth,
        target,
    ]);

    if (!target) return null;

    const fallbackWidth = isCompact
        ? (tableInfo.canMergeCells || tableInfo.canSplitCell ? 380 : 320)
        : (tableInfo.canMergeCells || tableInfo.canSplitCell ? 500 : 436);
    const rawEstimatedWidth = measuredSize.width > 0
        ? measuredSize.width
        : fallbackWidth;
    const effectiveWidth = availableWidth > 0
        ? Math.min(rawEstimatedWidth, Math.max(120, availableWidth))
        : rawEstimatedWidth;

    const localPos = resolveFloatingBarPosition({
        anchorRect,
        host: portalContainer,
        clipRect: clipContainer?.getBoundingClientRect() ?? null,
        overlaySize: {
            width: effectiveWidth,
            height: measuredSize.height || 38,
        },
        gap: 6,
        padding: 8,
        horizontalAlign: "left",
    });

    const runCommand = (command: TableCommand) => {
        const result = onCommand(command);
        if (result !== false) {
            const msg = COMMAND_ANNOUNCEMENTS[command];
            if (msg) {
                setAnnouncement("");
                queueMicrotask(() => setAnnouncement(msg));
            }
        }
    };

    const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
        if (event.key === "Escape" && !menuOpen) {
            event.preventDefault();
            event.stopPropagation();
            onDismissToEditor?.();
        }
    };

    const { align } = tableInfo;

    return createPortal(
        <Toolbar
            ref={barRef}
            orientation="horizontal"
            className="editor-floating-bar editor-table-toolbar flex items-center gap-[2px] rounded bg-[var(--surface-l3)] p-1 text-[var(--foreground)]"
            aria-label="表格操作"
            style={{ top: `${localPos.top}px`, left: `${localPos.left}px` }}
            onPointerDown={preventFocusLoss}
            onKeyDown={handleKeyDown}
        >
            <ToolbarButton
                render={
                    <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="editor-floating-bar__label-btn"
                        aria-label="上方插入行"
                        title="上方插入行"
                        onClick={() => runCommand("addRowBefore")}
                    />
                }
            >
                <ArrowUp size="1em" className="icon-xs" aria-hidden="true" />
                <span>行</span>
            </ToolbarButton>
            <ToolbarButton
                render={
                    <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="editor-floating-bar__label-btn"
                        aria-label="下方插入行"
                        title="下方插入行"
                        onClick={() => runCommand("addRowAfter")}
                    />
                }
            >
                <ArrowDown size="1em" className="icon-xs" aria-hidden="true" />
                <span>行</span>
            </ToolbarButton>
            <ToolbarButton
                disabled={!tableInfo.canDeleteRow}
                focusableWhenDisabled={false}
                render={
                    <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="editor-floating-bar__label-btn"
                        aria-label="删除当前行"
                        title="删除当前行"
                        disabled={!tableInfo.canDeleteRow}
                        onClick={() => runCommand("deleteRow")}
                    />
                }
            >
                <Minus size="1em" className="icon-xs" aria-hidden="true" />
                <span>行</span>
            </ToolbarButton>

            <span
                className="editor-floating-bar__divider mx-[2px] h-[18px] w-px shrink-0 bg-[var(--border)]"
                aria-hidden="true"
            />

            <ToolbarButton
                render={
                    <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="editor-floating-bar__label-btn"
                        aria-label="左侧插入列"
                        title="左侧插入列"
                        onClick={() => runCommand("addColBefore")}
                    />
                }
            >
                <ArrowLeft size="1em" className="icon-xs" aria-hidden="true" />
                <span>列</span>
            </ToolbarButton>
            <ToolbarButton
                render={
                    <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="editor-floating-bar__label-btn"
                        aria-label="右侧插入列"
                        title="右侧插入列"
                        onClick={() => runCommand("addColAfter")}
                    />
                }
            >
                <ArrowRight size="1em" className="icon-xs" aria-hidden="true" />
                <span>列</span>
            </ToolbarButton>
            <ToolbarButton
                disabled={!tableInfo.canDeleteCol}
                focusableWhenDisabled={false}
                render={
                    <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="editor-floating-bar__label-btn"
                        aria-label="删除当前列"
                        title="删除当前列"
                        disabled={!tableInfo.canDeleteCol}
                        onClick={() => runCommand("deleteCol")}
                    />
                }
            >
                <Minus size="1em" className="icon-xs" aria-hidden="true" />
                <span>列</span>
            </ToolbarButton>

            {(tableInfo.canMergeCells || tableInfo.canSplitCell) && (
                <>
                    <span
                        className="editor-floating-bar__divider mx-[2px] h-[18px] w-px shrink-0 bg-[var(--border)]"
                        aria-hidden="true"
                    />
                    {tableInfo.canMergeCells && (
                        <ToolbarButton
                            render={
                                <Button
                                    type="button"
                                    variant="ghost"
                                    size="sm"
                                    className="editor-floating-bar__label-btn editor-table-toolbar__accent-btn"
                                    aria-label="合并单元格"
                                    title="合并单元格"
                                    onClick={() => runCommand("mergeCells")}
                                />
                            }
                        >
                            <TableCellsMerge
                                size="1em"
                                className="icon-xs"
                                aria-hidden="true"
                            />
                            <span>合并</span>
                        </ToolbarButton>
                    )}
                    {tableInfo.canSplitCell && (
                        <ToolbarButton
                            render={
                                <Button
                                    type="button"
                                    variant="ghost"
                                    size="sm"
                                    className="editor-floating-bar__label-btn editor-table-toolbar__accent-btn"
                                    aria-label="拆分单元格"
                                    title="拆分单元格"
                                    onClick={() => runCommand("splitCell")}
                                />
                            }
                        >
                            <TableCellsSplit
                                size="1em"
                                className="icon-xs"
                                aria-hidden="true"
                            />
                            <span>拆分</span>
                        </ToolbarButton>
                    )}
                </>
            )}

            {!isCompact && (
                <>
                    <span
                        className="editor-floating-bar__divider mx-[2px] h-[18px] w-px shrink-0 bg-[var(--border)]"
                        aria-hidden="true"
                    />

                    <ToolbarButton
                        render={
                            <Button
                                type="button"
                                variant="ghost"
                                size="icon"
                                className="editor-floating-bar__btn"
                                aria-label="左对齐"
                                aria-pressed={align === "left"}
                                title="左对齐"
                                onClick={() => runCommand("alignLeft")}
                            />
                        }
                    >
                        <AlignLeft
                            size="1em"
                            className="icon-sm"
                            aria-hidden="true"
                        />
                    </ToolbarButton>
                    <ToolbarButton
                        render={
                            <Button
                                type="button"
                                variant="ghost"
                                size="icon"
                                className="editor-floating-bar__btn"
                                aria-label="居中对齐"
                                aria-pressed={align === "center"}
                                title="居中对齐"
                                onClick={() => runCommand("alignCenter")}
                            />
                        }
                    >
                        <AlignCenter
                            size="1em"
                            className="icon-sm"
                            aria-hidden="true"
                        />
                    </ToolbarButton>
                    <ToolbarButton
                        render={
                            <Button
                                type="button"
                                variant="ghost"
                                size="icon"
                                className="editor-floating-bar__btn"
                                aria-label="右对齐"
                                aria-pressed={align === "right"}
                                title="右对齐"
                                onClick={() => runCommand("alignRight")}
                            />
                        }
                    >
                        <AlignRight
                            size="1em"
                            className="icon-sm"
                            aria-hidden="true"
                        />
                    </ToolbarButton>
                </>
            )}

            <span
                className="editor-floating-bar__divider mx-[2px] h-[18px] w-px shrink-0 bg-[var(--border)]"
                aria-hidden="true"
            />

            <DropdownMenu
                modal={false}
                open={menuOpen}
                onOpenChange={setMenuOpen}
            >
                <DropdownMenuTrigger
                    render={
                        <ToolbarButton
                            render={
                                <Button
                                    type="button"
                                    variant="ghost"
                                    size="icon"
                                    className="editor-floating-bar__btn"
                                    aria-label="更多表格操作"
                                    title="更多表格操作"
                                />
                            }
                        />
                    }
                >
                    <MoreHorizontal
                        size="1em"
                        className="icon-sm"
                        aria-hidden="true"
                    />
                </DropdownMenuTrigger>
                <DropdownMenuContent
                    side="bottom"
                    align="end"
                    sideOffset={6}
                    aria-label="更多表格操作"
                    data-document-editor-owner={editorOwner}
                    onPointerDown={preventFocusLoss}
                >
                    {isCompact && (
                        <>
                            <DropdownMenuRadioGroup
                                value={align ?? ""}
                                aria-label="对齐方式"
                                onValueChange={(value) => {
                                    if (value === "left") {
                                        runCommand("alignLeft");
                                    } else if (value === "center") {
                                        runCommand("alignCenter");
                                    } else if (value === "right") {
                                        runCommand("alignRight");
                                    }
                                }}
                            >
                                <DropdownMenuRadioItem value="left">
                                    <span>左对齐</span>
                                </DropdownMenuRadioItem>
                                <DropdownMenuRadioItem value="center">
                                    <span>居中对齐</span>
                                </DropdownMenuRadioItem>
                                <DropdownMenuRadioItem value="right">
                                    <span>右对齐</span>
                                </DropdownMenuRadioItem>
                            </DropdownMenuRadioGroup>
                            <DropdownMenuSeparator />
                        </>
                    )}
                    <DropdownMenuItem
                        disabled={!tableInfo.canMoveRowUp}
                        onClick={() => runCommand("moveRowUp")}
                    >
                        <ArrowUp className="icon-sm" aria-hidden="true" />
                        <span>上移当前行</span>
                    </DropdownMenuItem>
                    <DropdownMenuItem
                        disabled={!tableInfo.canMoveRowDown}
                        onClick={() => runCommand("moveRowDown")}
                    >
                        <ArrowDown className="icon-sm" aria-hidden="true" />
                        <span>下移当前行</span>
                    </DropdownMenuItem>
                    <DropdownMenuItem
                        disabled={!tableInfo.canMoveColLeft}
                        onClick={() => runCommand("moveColLeft")}
                    >
                        <ArrowLeft className="icon-sm" aria-hidden="true" />
                        <span>左移当前列</span>
                    </DropdownMenuItem>
                    <DropdownMenuItem
                        disabled={!tableInfo.canMoveColRight}
                        onClick={() => runCommand("moveColRight")}
                    >
                        <ArrowRight className="icon-sm" aria-hidden="true" />
                        <span>右移当前列</span>
                    </DropdownMenuItem>

                    <DropdownMenuSeparator />

                    <DropdownMenuItem
                        role="menuitemcheckbox"
                        aria-checked={tableInfo.isHeaderRow}
                        onClick={() => runCommand("toggleHeaderRow")}
                    >
                        <Check
                            className={`icon-sm ${
                                tableInfo.isHeaderRow
                                    ? "opacity-100"
                                    : "opacity-0"
                            }`}
                            aria-hidden="true"
                        />
                        <span>表头行</span>
                    </DropdownMenuItem>
                    <DropdownMenuItem
                        role="menuitemcheckbox"
                        aria-checked={tableInfo.isHeaderCol}
                        onClick={() => runCommand("toggleHeaderCol")}
                    >
                        <Check
                            className={`icon-sm ${
                                tableInfo.isHeaderCol
                                    ? "opacity-100"
                                    : "opacity-0"
                            }`}
                            aria-hidden="true"
                        />
                        <span>表头列</span>
                    </DropdownMenuItem>
                    <DropdownMenuItem
                        disabled={!tableInfo.canWidenCol}
                        onClick={() => runCommand("widenCol")}
                    >
                        <ArrowLeftRight
                            className="icon-sm"
                            aria-hidden="true"
                        />
                        <span>加宽当前列</span>
                    </DropdownMenuItem>
                    <DropdownMenuItem
                        disabled={!tableInfo.canNarrowCol}
                        onClick={() => runCommand("narrowCol")}
                    >
                        <ArrowLeftRight
                            className="icon-sm"
                            aria-hidden="true"
                        />
                        <span>收窄当前列</span>
                    </DropdownMenuItem>
                    <DropdownMenuItem
                        disabled={!tableInfo.hasCustomColWidths}
                        onClick={() => runCommand("resetColWidths")}
                    >
                        <RotateCcw className="icon-sm" aria-hidden="true" />
                        <span>重置列宽</span>
                    </DropdownMenuItem>

                    <DropdownMenuSeparator />

                    <DropdownMenuItem
                        disabled={!tableInfo.canClearCells}
                        onClick={() => runCommand("clearSelectedCells")}
                    >
                        <Eraser className="icon-sm" aria-hidden="true" />
                        <span>清空选中单元格</span>
                    </DropdownMenuItem>
                </DropdownMenuContent>
            </DropdownMenu>

            <span
                className="editor-floating-bar__divider mx-[2px] h-[18px] w-px shrink-0 bg-[var(--border)]"
                aria-hidden="true"
            />

            <ToolbarButton
                render={
                    <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="editor-floating-bar__btn editor-floating-bar__btn--danger"
                        aria-label="删除表格"
                        title="删除表格"
                        onClick={() => runCommand("deleteTable")}
                    />
                }
            >
                <Trash2 size="1em" className="icon-sm" aria-hidden="true" />
            </ToolbarButton>

            <span className="sr-only" role="status" aria-live="polite">
                {announcement}
            </span>
        </Toolbar>,
        target,
    );
}
