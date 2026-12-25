import type { PointerEvent } from "react";
import { Fragment, useEffect, useRef, useState } from "react";
import {
    Toolbar,
    ToolbarButton,
    ToolbarGroup,
    ToolbarSeparator,
} from "@ui-sdk/react/toolbar";
import {
    Baseline,
    Bold,
    Code,
    CodeXml,
    Heading1,
    Heading2,
    Heading3,
    Image,
    Italic,
    Link,
    List,
    ListChecks,
    ListOrdered,
    type LucideIcon,
    Minus,
    Paperclip,
    Quote,
    Redo2,
    SeparatorHorizontal,
    Strikethrough,
    Table,
    Undo2,
} from "lucide-react";
import {
    ChromeIcon,
} from "../../components/ui/retro-pixel-icons.tsx";
import type { AnyRetroPixelIconName } from "../../components/ui/retro-pixel-icons.tsx";
import { Button } from "../../components/ui/button.tsx";
import {
    Tooltip,
    TooltipContent,
    TooltipTrigger,
} from "../../components/ui/tooltip.tsx";
import type { MarkdownEditorCommand } from "../markdown-editor/types.ts";
import { EditorColorPicker } from "./EditorColorPicker.tsx";

export interface DocumentToolbarProps {
    canUndo?: boolean;
    canRedo?: boolean;
    onUndo?: () => void;
    onRedo?: () => void;
    onCommand: (command: MarkdownEditorCommand) => void;
    onInsertPageBreak: () => void;
    onUploadImage: () => void;
    onUploadAttachment?: () => void;
    activeCommands?: Partial<
        Record<MarkdownEditorCommand, boolean | "mixed">
    >;
    activeTextStyle?: { color: string; backgroundColor: string };
    onTextColor?: (color: string) => void;
    onTextBackground?: (color: string) => void;
    portalContainer?: HTMLElement | null;
    disabled?: boolean;
}

interface ToolbarButtonSpec {
    label: string;
    Icon: LucideIcon;
    pixelName?: AnyRetroPixelIconName;
    disabled: boolean;
    onAction: () => void;
    pressed?: boolean | "mixed";
    dataAction?: string;
}

const preventPrimaryFocusLoss = (event: PointerEvent<HTMLButtonElement>) => {
    if (event.button === 0) event.preventDefault();
};

export function DocumentToolbar({
    canUndo = true,
    canRedo = true,
    onUndo,
    onRedo,
    onCommand,
    onInsertPageBreak,
    onUploadImage,
    onUploadAttachment,
    activeCommands,
    activeTextStyle,
    onTextColor,
    onTextBackground,
    portalContainer,
    disabled = false,
}: DocumentToolbarProps) {
    const toolbarRef = useRef<HTMLDivElement>(null);
    const colorTriggerRef = useRef<HTMLButtonElement>(null);
    const colorCloseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
        null,
    );
    const [colorAnchor, setColorAnchor] = useState<
        { top: number; bottom: number; left: number; right: number } | null
    >(null);

    const cancelColorClose = () => {
        if (colorCloseTimerRef.current) {
            clearTimeout(colorCloseTimerRef.current);
            colorCloseTimerRef.current = null;
        }
    };

    const scheduleColorClose = () => {
        cancelColorClose();
        colorCloseTimerRef.current = setTimeout(() => {
            colorCloseTimerRef.current = null;
            setColorAnchor(null);
        }, 150);
    };

    const openColorPicker = () => {
        if (disabled) return;
        cancelColorClose();
        const rect = colorTriggerRef.current?.getBoundingClientRect();
        if (rect) {
            setColorAnchor({
                top: rect.top,
                bottom: rect.bottom,
                left: rect.left,
                right: rect.right,
            });
        }
    };

    useEffect(() => {
        if (disabled) {
            cancelColorClose();
            setColorAnchor(null);
        }
    }, [disabled]);

    useEffect(() => () => cancelColorClose(), []);

    useEffect(() => {
        const toolbar = toolbarRef.current;
        if (!toolbar || typeof ResizeObserver === "undefined") return;
        const updateDividers = () => {
            const dividers = Array.from(
                toolbar.querySelectorAll<HTMLElement>(
                    ":scope > .document-editor-toolbar-divider",
                ),
            );
            // Batch all offsetTop reads before mutating attributes to avoid layout thrashing.
            const states = dividers.map((divider) => {
                const prev = divider.previousElementSibling as
                    | HTMLElement
                    | null;
                const next = divider.nextElementSibling as HTMLElement | null;
                return Boolean(
                    prev && next && prev.offsetTop !== next.offsetTop,
                );
            });
            for (let i = 0; i < dividers.length; i++) {
                const divider = dividers[i];
                const wrapped = states[i];
                const hasAttr = divider.hasAttribute("data-line-break");
                if (wrapped && !hasAttr) {
                    divider.setAttribute("data-line-break", "true");
                } else if (!wrapped && hasAttr) {
                    divider.removeAttribute("data-line-break");
                }
            }
        };
        let lastWidth = -1;
        const observer = new ResizeObserver((entries) => {
            const width = entries[0]?.contentRect.width ?? toolbar.clientWidth;
            if (width === lastWidth) return;
            lastWidth = width;
            updateDividers();
        });
        observer.observe(toolbar);
        return () => observer.disconnect();
    }, []);

    const cmd = (
        command: MarkdownEditorCommand,
        label: string,
        Icon: LucideIcon,
        toggle = true,
        pixelName?: AnyRetroPixelIconName,
    ): ToolbarButtonSpec => ({
        label,
        Icon,
        pixelName,
        disabled,
        onAction: () => onCommand(command),
        ...(toggle && { pressed: activeCommands?.[command] ?? false }),
    });

    const groups: Array<{ label: string; buttons: ToolbarButtonSpec[] }> = [
        {
            label: "撤销与重做",
            buttons: [
                {
                    label: "撤销",
                    Icon: Undo2,
                    pixelName: "undo",
                    disabled: disabled || !canUndo,
                    onAction: () => onUndo?.(),
                },
                {
                    label: "重做",
                    Icon: Redo2,
                    pixelName: "redo",
                    disabled: disabled || !canRedo,
                    onAction: () => onRedo?.(),
                },
            ],
        },
        {
            label: "标题",
            buttons: [
                cmd("heading1", "一级标题", Heading1),
                cmd("heading2", "二级标题", Heading2),
                cmd("heading3", "三级标题", Heading3),
            ],
        },
        {
            label: "文本样式",
            buttons: [
                cmd("bold", "粗体", Bold),
                cmd("italic", "斜体", Italic),
                cmd("strike", "删除线", Strikethrough),
                cmd("inlineCode", "行内代码", Code),
            ],
        },
        {
            label: "段落",
            buttons: [
                cmd("blockquote", "引用", Quote, true, "quote"),
                cmd("codeBlock", "代码块", CodeXml),
            ],
        },
        {
            label: "列表",
            buttons: [
                cmd("bulletList", "无序列表", List),
                cmd("orderedList", "有序列表", ListOrdered),
                cmd("taskList", "任务列表", ListChecks),
            ],
        },
        {
            label: "插入",
            buttons: [
                cmd("link", "链接", Link, true, "link"),
                cmd("table", "表格", Table, false),
                cmd("horizontalRule", "分隔线", Minus, false, "minus"),
                {
                    label: "分页符",
                    Icon: SeparatorHorizontal,
                    disabled,
                    onAction: onInsertPageBreak,
                },
                {
                    label: "图片",
                    Icon: Image,
                    pixelName: "image",
                    disabled,
                    onAction: onUploadImage,
                },
                ...(onUploadAttachment
                    ? [{
                        label: "附件",
                        Icon: Paperclip,
                        pixelName: "paperclip" as const,
                        disabled,
                        onAction: onUploadAttachment,
                        dataAction: "upload-attachment",
                    }]
                    : []),
            ],
        },
    ];

    return (
        <Toolbar
            ref={toolbarRef}
            className="document-editor-toolbar"
            aria-label="格式工具栏"
            orientation="horizontal"
            disabled={disabled}
        >
            {groups.map((group, groupIndex) => (
                <Fragment key={group.label}>
                    {groupIndex > 0 && (
                        <ToolbarSeparator className="document-editor-toolbar-divider" />
                    )}
                    <ToolbarGroup
                        className="document-editor-toolbar-group"
                        aria-label={group.label}
                    >
                        {group.buttons.map((b) => (
                            <Tooltip key={b.label}>
                                <TooltipTrigger
                                    render={
                                        <ToolbarButton
                                            disabled={b.disabled}
                                            focusableWhenDisabled={false}
                                            render={
                                                <Button
                                                    type="button"
                                                    variant="ghost"
                                                    size="icon"
                                                    aria-label={b.label}
                                                    aria-pressed={b.pressed}
                                                    data-notes-action={b.dataAction}
                                                    onPointerDown={preventPrimaryFocusLoss}
                                                    onClick={(event) => {
                                                        event.preventDefault();
                                                        b.onAction();
                                                    }}
                                                />
                                            }
                                        />
                                    }
                                >
                                    {b.pixelName
                                        ? (
                                            <ChromeIcon
                                                name={b.pixelName}
                                                fallback={b.Icon}
                                                size="1em"
                                                className="icon-md"
                                                aria-hidden="true"
                                            />
                                        )
                                        : (
                                            <b.Icon
                                                size="1em"
                                                className="icon-md"
                                                aria-hidden="true"
                                            />
                                        )}
                                </TooltipTrigger>
                                <TooltipContent>{b.label}</TooltipContent>
                            </Tooltip>
                        ))}
                        {group.label === "文本样式" &&
                            onTextColor && onTextBackground && (
                            <Tooltip disabled={Boolean(colorAnchor)}>
                                <TooltipTrigger
                                    render={
                                        <ToolbarButton
                                            disabled={disabled}
                                            focusableWhenDisabled={false}
                                            render={
                                                <Button
                                                    ref={colorTriggerRef}
                                                    type="button"
                                                    variant="ghost"
                                                    size="icon"
                                                    className="document-toolbar-color-btn"
                                                    aria-label="文字颜色与高亮"
                                                    aria-pressed={Boolean(
                                                        activeTextStyle
                                                            ?.color ||
                                                            activeTextStyle
                                                                ?.backgroundColor ||
                                                            colorAnchor,
                                                    )}
                                                    onPointerDown={preventPrimaryFocusLoss}
                                                    onMouseEnter={openColorPicker}
                                                    onMouseLeave={scheduleColorClose}
                                                    onClick={(event) => {
                                                        event.preventDefault();
                                                        cancelColorClose();
                                                        if (colorAnchor) {
                                                            setColorAnchor(
                                                                null,
                                                            );
                                                        } else {
                                                            openColorPicker();
                                                        }
                                                    }}
                                                />
                                            }
                                        />
                                    }
                                >
                                    <span className="relative inline-flex flex-col items-center justify-center">
                                        <Baseline
                                            size="1em"
                                            className="icon-md"
                                            aria-hidden="true"
                                        />
                                        <span
                                            className="-mt-px h-[2px] w-[14px] rounded-full bg-current"
                                            aria-hidden="true"
                                            style={{
                                                backgroundColor: activeTextStyle
                                                    ?.color ||
                                                    activeTextStyle
                                                        ?.backgroundColor ||
                                                    undefined,
                                            }}
                                        />
                                    </span>
                                </TooltipTrigger>
                                <TooltipContent>文字颜色与高亮</TooltipContent>
                            </Tooltip>
                        )}
                    </ToolbarGroup>
                </Fragment>
            ))}
            {colorAnchor && onTextColor && onTextBackground && (
                <EditorColorPicker
                    anchorRect={colorAnchor}
                    portalContainer={portalContainer}
                    activeColor={activeTextStyle?.color ?? ""}
                    activeBackground={activeTextStyle?.backgroundColor ?? ""}
                    onSelectColor={onTextColor}
                    onSelectBackground={onTextBackground}
                    onMouseEnter={cancelColorClose}
                    onMouseLeave={scheduleColorClose}
                    onClose={() => {
                        cancelColorClose();
                        setColorAnchor(null);
                    }}
                />
            )}
        </Toolbar>
    );
}
