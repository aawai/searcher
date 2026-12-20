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

const TEXT_PRESET_CLASS: Record<string, string> = {
    gray: "text-[var(--editor-text-gray)]",
    red: "text-[var(--editor-text-red)]",
    orange: "text-[var(--editor-text-orange)]",
    yellow: "text-[var(--editor-text-yellow)]",
    green: "text-[var(--editor-text-green)]",
    blue: "text-[var(--editor-text-blue)]",
    purple: "text-[var(--editor-text-purple)]",
    pink: "text-[var(--editor-text-pink)]",
};

const BG_PRESET_CLASS: Record<string, string> = {
    gray: "bg-[var(--editor-bg-gray)]",
    red: "bg-[var(--editor-bg-red)]",
    orange: "bg-[var(--editor-bg-orange)]",
    yellow: "bg-[var(--editor-bg-yellow)]",
    green: "bg-[var(--editor-bg-green)]",
    blue: "bg-[var(--editor-bg-blue)]",
    purple: "bg-[var(--editor-bg-purple)]",
    pink: "bg-[var(--editor-bg-pink)]",
};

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
            className="editor-color-picker flex w-[248px] flex-col gap-2 rounded bg-[var(--surface-l3)] p-2"
            role="dialog"
            aria-label="文字颜色与高亮"
            style={{ top: `${top}px`, left: `${left}px` }}
            onPointerDown={(e) => e.preventDefault()}
            onMouseEnter={onMouseEnter}
            onMouseLeave={onMouseLeave}
        >
            <div className="flex flex-col gap-[6px]">
                <div className="px-[2px] text-[length:var(--font-metadata-size)] text-[var(--muted)]">
                    文字颜色
                </div>
                <div
                    className="grid grid-cols-9 gap-1"
                    role="group"
                    aria-label="文字颜色预设"
                >
                    {TEXT_COLOR_PRESETS.map((preset) => {
                        const active = activeColor === preset.value;
                        const presetClass = TEXT_PRESET_CLASS[preset.id] ?? "";
                        return (
                            <button
                                key={preset.id}
                                type="button"
                                className={`editor-color-swatch inline-flex h-[22px] w-[22px] cursor-pointer items-center justify-center rounded-[var(--radius-inline-code)] bg-[var(--surface)] p-0 text-[12px] leading-none font-semibold ${presetClass || "text-[var(--foreground)]"}`}
                                data-preset={preset.id}
                                aria-label={`文字颜色：${preset.label}`}
                                aria-pressed={active}
                                title={preset.label}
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

            <div className="flex flex-col gap-[6px]">
                <div className="px-[2px] text-[length:var(--font-metadata-size)] text-[var(--muted)]">
                    背景高亮
                </div>
                <div
                    className="grid grid-cols-9 gap-1"
                    role="group"
                    aria-label="背景高亮预设"
                >
                    {BG_COLOR_PRESETS.map((preset) => {
                        const active = activeBackground === preset.value;
                        const presetClass = BG_PRESET_CLASS[preset.id] ?? "";
                        return (
                            <button
                                key={preset.id}
                                type="button"
                                className={`editor-color-swatch inline-flex h-[22px] w-[22px] cursor-pointer items-center justify-center rounded-[var(--radius-inline-code)] p-0 text-[12px] leading-none font-semibold text-[var(--foreground)] ${presetClass || "bg-[var(--surface)]"}`}
                                data-preset={preset.id}
                                aria-label={`背景高亮：${preset.label}`}
                                aria-pressed={active}
                                title={preset.label}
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
