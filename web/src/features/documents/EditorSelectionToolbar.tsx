import { type PointerEvent, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
    Baseline,
    Bold,
    Code,
    Italic,
    Link,
    Sparkles,
    Strikethrough,
} from "lucide-react";

import { Button } from "../../components/ui/button.tsx";
import type { MarkdownEditorCommand } from "../markdown-editor/types.ts";
import { EditorColorPicker } from "./EditorColorPicker.tsx";
import { toLocalOverlayPosition } from "./editor-overlay-position.ts";

export interface EditorSelectionToolbarProps {
    position: { top: number; left: number };
    portalContainer?: HTMLElement | null;
    showAi: boolean;
    activeCommands?: Partial<
        Record<MarkdownEditorCommand, boolean | "mixed">
    >;
    activeTextStyle?: { color: string; backgroundColor: string };
    onOpenAi: () => void;
    onCommand: (command: MarkdownEditorCommand) => void;
    onTextColor: (color: string) => void;
    onTextBackground: (color: string) => void;
}

const preventFocusLoss = (event: PointerEvent<HTMLElement>) => {
    if (event.button === 0) event.preventDefault();
};

const INLINE_ACTIONS: ReadonlyArray<{
    command: MarkdownEditorCommand;
    label: string;
    Icon: typeof Bold;
}> = [
    { command: "bold", label: "粗体", Icon: Bold },
    { command: "italic", label: "斜体", Icon: Italic },
    { command: "strike", label: "删除线", Icon: Strikethrough },
    { command: "inlineCode", label: "行内代码", Icon: Code },
    { command: "link", label: "链接", Icon: Link },
];

/**
 * Unified floating bubble toolbar shown on fine-pointer text selections.
 * Combines AI Assist with inline Markdown formatting so overlays never collide.
 */
export function EditorSelectionToolbar({
    position,
    portalContainer,
    showAi,
    activeCommands,
    activeTextStyle,
    onOpenAi,
    onCommand,
    onTextColor,
    onTextBackground,
}: EditorSelectionToolbarProps) {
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

    useEffect(() => () => cancelColorClose(), []);

    const target = portalContainer ??
        (typeof document !== "undefined" ? document.body : null);
    if (!target) return null;

    const estimatedWidth = showAi ? 288 : 228;
    const localPos = toLocalOverlayPosition(
        portalContainer,
        position,
        { width: estimatedWidth, height: 38 },
        8,
    );

    return createPortal(
        <>
            <div
                className="editor-floating-bar editor-selection-toolbar flex items-center gap-[2px] rounded bg-[var(--surface-l3)] p-1 text-[var(--foreground)]"
                role="toolbar"
                aria-label="选中文本格式"
                style={{ top: `${localPos.top}px`, left: `${localPos.left}px` }}
                onPointerDown={preventFocusLoss}
            >
                {showAi && (
                    <>
                        <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            className="h-[28px] gap-1 px-2 text-[length:var(--font-metadata-size)] text-[var(--accent)]"
                            aria-label="对选中内容使用 AI 辅助"
                            onPointerDown={preventFocusLoss}
                            onClick={onOpenAi}
                        >
                            <Sparkles
                                size="1em"
                                className="icon-xs"
                                aria-hidden="true"
                            />
                            <span>AI</span>
                        </Button>
                        <span
                            className="editor-floating-bar__divider mx-[2px] h-[18px] w-px shrink-0 bg-[var(--border)]"
                            aria-hidden="true"
                        />
                    </>
                )}
                {INLINE_ACTIONS.map(({ command, label, Icon }) => (
                    <Button
                        key={command}
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="editor-floating-bar__btn"
                        aria-label={label}
                        aria-pressed={activeCommands?.[command] ?? false}
                        title={label}
                        onPointerDown={preventFocusLoss}
                        onClick={() => onCommand(command)}
                    >
                        <Icon
                            size="1em"
                            className="icon-sm"
                            aria-hidden="true"
                        />
                    </Button>
                ))}
                <Button
                    ref={colorTriggerRef}
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="editor-floating-bar__btn"
                    aria-label="文字颜色与高亮"
                    aria-pressed={Boolean(
                        activeTextStyle?.color ||
                            activeTextStyle?.backgroundColor ||
                            colorAnchor,
                    )}
                    title="文字颜色与高亮"
                    onPointerDown={preventFocusLoss}
                    onMouseEnter={openColorPicker}
                    onMouseLeave={scheduleColorClose}
                    onClick={() => {
                        cancelColorClose();
                        if (colorAnchor) {
                            setColorAnchor(null);
                        } else {
                            openColorPicker();
                        }
                    }}
                >
                    <span className="relative inline-flex flex-col items-center justify-center">
                        <Baseline
                            size="1em"
                            className="icon-sm"
                            aria-hidden="true"
                        />
                        <span
                            className="-mt-px h-[2px] w-[14px] rounded-full bg-current"
                            aria-hidden="true"
                            style={{
                                backgroundColor: activeTextStyle?.color ||
                                    activeTextStyle?.backgroundColor ||
                                    undefined,
                            }}
                        />
                    </span>
                </Button>
            </div>
            {colorAnchor && (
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
        </>,
        target,
    );
}
