import type { PointerEvent } from "react";
import { Fragment, useEffect, useRef } from "react";
import {
    Toolbar,
    ToolbarButton,
    ToolbarGroup,
    ToolbarSeparator,
} from "@ui-sdk/react/toolbar";
import {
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
    Minus,
    Quote,
    Redo2,
    SeparatorHorizontal,
    Strikethrough,
    Table,
    Undo2,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { Button } from "../../components/ui/button.tsx";
import {
    Tooltip,
    TooltipContent,
    TooltipTrigger,
} from "../../components/ui/tooltip.tsx";
import type { MarkdownEditorCommand } from "../markdown-editor/types.ts";

export interface DocumentToolbarProps {
    canUndo?: boolean;
    canRedo?: boolean;
    onUndo?: () => void;
    onRedo?: () => void;
    onCommand: (command: MarkdownEditorCommand) => void;
    onInsertPageBreak: () => void;
    onUploadImage: () => void;
    activeCommands?: Partial<
        Record<MarkdownEditorCommand, boolean | "mixed">
    >;
    disabled?: boolean;
}

interface ToolbarButtonSpec {
    label: string;
    Icon: LucideIcon;
    disabled: boolean;
    onAction: () => void;
    pressed?: boolean | "mixed";
}

export function DocumentToolbar({
    canUndo = true,
    canRedo = true,
    onUndo,
    onRedo,
    onCommand,
    onInsertPageBreak,
    onUploadImage,
    activeCommands,
    disabled = false,
}: DocumentToolbarProps) {
    const toolbarRef = useRef<HTMLDivElement>(null);

    useEffect(() => {
        const toolbar = toolbarRef.current;
        if (!toolbar || typeof ResizeObserver === "undefined") return;

        const updateDividers = () => {
            const dividers = toolbar.querySelectorAll<HTMLElement>(
                ":scope > .document-editor-toolbar-divider",
            );
            for (const divider of dividers) {
                const prev = divider.previousElementSibling as
                    | HTMLElement
                    | null;
                const next = divider.nextElementSibling as HTMLElement | null;
                const wrapped = Boolean(
                    prev && next && prev.offsetTop !== next.offsetTop,
                );
                if (wrapped) {
                    divider.setAttribute("data-line-break", "true");
                } else {
                    divider.removeAttribute("data-line-break");
                }
            }
        };

        updateDividers();
        const observer = new ResizeObserver(updateDividers);
        observer.observe(toolbar);
        return () => observer.disconnect();
    }, []);
    const handlePointerDown = (event: PointerEvent<HTMLButtonElement>) => {
        if (event.button === 0) {
            event.preventDefault();
        }
    };

    const commandButton = (
        command: MarkdownEditorCommand,
        label: string,
        Icon: LucideIcon,
        toggle = true,
    ): ToolbarButtonSpec => ({
        label,
        Icon,
        disabled,
        onAction: () => onCommand(command),
        ...(toggle && { pressed: activeCommands?.[command] ?? false }),
    });

    const groups: Array<{
        label: string;
        buttons: ToolbarButtonSpec[];
    }> = [
        {
            label: "撤销与重做",
            buttons: [
                {
                    label: "撤销",
                    Icon: Undo2,
                    disabled: disabled || !canUndo,
                    onAction: () => onUndo?.(),
                },
                {
                    label: "重做",
                    Icon: Redo2,
                    disabled: disabled || !canRedo,
                    onAction: () => onRedo?.(),
                },
            ],
        },
        {
            label: "标题",
            buttons: [
                commandButton("heading1", "一级标题", Heading1),
                commandButton("heading2", "二级标题", Heading2),
                commandButton("heading3", "三级标题", Heading3),
            ],
        },
        {
            label: "文本样式",
            buttons: [
                commandButton("bold", "粗体", Bold),
                commandButton("italic", "斜体", Italic),
                commandButton("strike", "删除线", Strikethrough),
                commandButton("inlineCode", "行内代码", Code),
            ],
        },
        {
            label: "段落",
            buttons: [
                commandButton("blockquote", "引用", Quote),
                commandButton("codeBlock", "代码块", CodeXml),
            ],
        },
        {
            label: "列表",
            buttons: [
                commandButton("bulletList", "无序列表", List),
                commandButton("orderedList", "有序列表", ListOrdered),
                commandButton("taskList", "任务列表", ListChecks),
            ],
        },
        {
            label: "插入",
            buttons: [
                commandButton("link", "链接", Link),
                commandButton("table", "表格", Table, false),
                commandButton("horizontalRule", "分隔线", Minus, false),
                {
                    label: "分页符",
                    Icon: SeparatorHorizontal,
                    disabled,
                    onAction: onInsertPageBreak,
                },
                {
                    label: "图片",
                    Icon: Image,
                    disabled,
                    onAction: onUploadImage,
                },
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
                        {group.buttons.map((button) => {
                            const Icon = button.Icon;
                            return (
                                <Tooltip key={button.label}>
                                    <TooltipTrigger
                                        render={
                                            <ToolbarButton
                                                disabled={button.disabled}
                                                focusableWhenDisabled={false}
                                                render={
                                                    <Button
                                                        type="button"
                                                        variant="ghost"
                                                        size="icon"
                                                        aria-label={button
                                                            .label}
                                                        aria-pressed={button
                                                            .pressed}
                                                        onPointerDown={handlePointerDown}
                                                        onClick={(event) => {
                                                            event
                                                                .preventDefault();
                                                            button.onAction();
                                                        }}
                                                    />
                                                }
                                            />
                                        }
                                    >
                                        <Icon
                                            size="1em"
                                            className="icon-md"
                                            aria-hidden="true"
                                        />
                                    </TooltipTrigger>
                                    <TooltipContent>
                                        {button.label}
                                    </TooltipContent>
                                </Tooltip>
                            );
                        })}
                    </ToolbarGroup>
                </Fragment>
            ))}
        </Toolbar>
    );
}
