import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";

import {
    BG_COLOR_PRESETS,
    TEXT_COLOR_PRESETS,
} from "../../components/searcher/text-style-remark.ts";
import { toLocalAnchorBox } from "./editor-overlay-position.ts";

export interface EditorColorPickerProps {
    anchorRect: { top: number; bottom: number; left: number; right: number };
    portalContainer?: HTMLElement | null;
    activeColor: string;
    activeBackground: string;
    onSelectColor: (color: string) => void;
    onSelectBackground: (color: string) => void;
    onClose: () => void;
    onMouseEnter?: () => void;
    onMouseLeave?: () => void;
}

/**
 * Compact portal color palette popover for text color & background highlight.
 * Uses `onPointerDown` preventDefault so clicking swatches never loses editor selection.
 */
export function EditorColorPicker({
    anchorRect,
    portalContainer,
    activeColor,
    activeBackground,
    onSelectColor,
    onSelectBackground,
    onClose,
    onMouseEnter,
    onMouseLeave,
}: EditorColorPickerProps) {
    const panelRef = useRef<HTMLDivElement>(null);

    useEffect(() => {
        const onPointerDown = (event: PointerEvent) => {
            const target = event.target;
            if (target instanceof Node && panelRef.current?.contains(target)) {
                return;
            }
            onClose();
        };
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.key === "Escape") {
                event.preventDefault();
                event.stopPropagation();
                onClose();
            }
        };
        document.addEventListener("pointerdown", onPointerDown, true);
        document.addEventListener("keydown", onKeyDown, true);
        return () => {
            document.removeEventListener("pointerdown", onPointerDown, true);
            document.removeEventListener("keydown", onKeyDown, true);
        };
    }, [onClose]);

    const target = portalContainer ??
        (typeof document !== "undefined" ? document.body : null);
    if (!target) return null;

    const panelWidth = 248;
    const panelHeight = 148;
    const local = toLocalAnchorBox(portalContainer, anchorRect);

    const flipAbove = local.bottom + panelHeight + 12 > local.hostHeight &&
        local.top > panelHeight + 16;
    const top = flipAbove
        ? Math.max(8, local.top - panelHeight - 6)
        : Math.min(Math.max(8, local.hostHeight - panelHeight - 8), local.bottom + 6);
    const left = Math.max(
        8,
        Math.min(Math.max(8, local.hostWidth - panelWidth - 8), local.left),
    );

    return createPortal(
        <div
            ref={panelRef}
            className="editor-color-picker"
            role="dialog"
            aria-label="文字颜色与高亮"
            style={{ top: `${top}px`, left: `${left}px` }}
            onPointerDown={(e) => e.preventDefault()}
            onMouseEnter={onMouseEnter}
            onMouseLeave={onMouseLeave}
        >
            <div className="editor-color-picker__section">
                <div className="editor-color-picker__title">文字颜色</div>
                <div
                    className="editor-color-picker__grid"
                    role="group"
                    aria-label="文字颜色预设"
                >
                    {TEXT_COLOR_PRESETS.map((preset) => {
                        const active = activeColor === preset.value;
                        return (
                            <button
                                key={preset.id}
                                type="button"
                                className="editor-color-swatch editor-color-swatch--text"
                                data-preset={preset.id}
                                aria-label={`文字颜色：${preset.label}`}
                                aria-pressed={active}
                                title={preset.label}
                                style={preset.value
                                    ? { color: preset.value }
                                    : undefined}
                                onClick={() => {
                                    onSelectColor(preset.value);
                                    onClose();
                                }}
                            >
                                A
                            </button>
                        );
                    })}
                </div>
            </div>

            <div className="editor-color-picker__section">
                <div className="editor-color-picker__title">背景高亮</div>
                <div
                    className="editor-color-picker__grid"
                    role="group"
                    aria-label="背景高亮预设"
                >
                    {BG_COLOR_PRESETS.map((preset) => {
                        const active = activeBackground === preset.value;
                        return (
                            <button
                                key={preset.id}
                                type="button"
                                className="editor-color-swatch editor-color-swatch--bg"
                                data-preset={preset.id}
                                aria-label={`背景高亮：${preset.label}`}
                                aria-pressed={active}
                                title={preset.label}
                                style={preset.value
                                    ? { backgroundColor: preset.value }
                                    : undefined}
                                onClick={() => {
                                    onSelectBackground(preset.value);
                                    onClose();
                                }}
                            >
                                {preset.value ? "" : "×"}
                            </button>
                        );
                    })}
                </div>
            </div>
        </div>,
        target,
    );
}
