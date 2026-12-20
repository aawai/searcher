import type { PointerEvent } from "react";
import { createPortal } from "react-dom";
import {
    AlignCenter,
    AlignLeft,
    AlignRight,
    ArrowDown,
    ArrowLeft,
    ArrowRight,
    ArrowUp,
    Minus,
    Trash2,
} from "lucide-react";

import { Button } from "../../components/ui/button.tsx";
import type { TableCommand } from "../markdown-editor/types.ts";
import { toLocalOverlayPosition } from "./editor-overlay-position.ts";

export interface EditorTableToolbarProps {
    position: { top: number; left: number };
    portalContainer?: HTMLElement | null;
    align: "left" | "center" | "right" | null;
    canDeleteRow: boolean;
    canDeleteCol: boolean;
    onCommand: (command: TableCommand) => void;
}

const preventFocusLoss = (event: PointerEvent<HTMLElement>) => {
    if (event.button === 0) event.preventDefault();
};

export function EditorTableToolbar({
    position,
    portalContainer,
    align,
    canDeleteRow,
    canDeleteCol,
    onCommand,
}: EditorTableToolbarProps) {
    const target = portalContainer ??
        (typeof document !== "undefined" ? document.body : null);
    if (!target) return null;

    const localPos = toLocalOverlayPosition(
        portalContainer,
        position,
        { width: 420, height: 38 },
        8,
    );

    return createPortal(
        <div
            className="editor-floating-bar editor-table-toolbar flex items-center gap-[2px] rounded bg-[var(--surface-l3)] p-1 text-[var(--foreground)]"
            role="toolbar"
            aria-label="表格操作"
            style={{ top: `${localPos.top}px`, left: `${localPos.left}px` }}
            onPointerDown={preventFocusLoss}
        >
            <Button
                type="button"
                variant="ghost"
                size="sm"
                className="editor-floating-bar__label-btn"
                aria-label="上方插入行"
                title="上方插入行"
                onClick={() => onCommand("addRowBefore")}
            >
                <ArrowUp size="1em" className="icon-xs" aria-hidden="true" />
                <span>行</span>
            </Button>
            <Button
                type="button"
                variant="ghost"
                size="sm"
                className="editor-floating-bar__label-btn"
                aria-label="下方插入行"
                title="下方插入行"
                onClick={() => onCommand("addRowAfter")}
            >
                <ArrowDown size="1em" className="icon-xs" aria-hidden="true" />
                <span>行</span>
            </Button>
            <Button
                type="button"
                variant="ghost"
                size="sm"
                className="editor-floating-bar__label-btn"
                aria-label="删除当前行"
                title="删除当前行"
                disabled={!canDeleteRow}
                onClick={() => onCommand("deleteRow")}
            >
                <Minus size="1em" className="icon-xs" aria-hidden="true" />
                <span>行</span>
            </Button>

            <span
                className="editor-floating-bar__divider mx-[2px] h-[18px] w-px shrink-0 bg-[var(--border)]"
                aria-hidden="true"
            />

            <Button
                type="button"
                variant="ghost"
                size="sm"
                className="editor-floating-bar__label-btn"
                aria-label="左侧插入列"
                title="左侧插入列"
                onClick={() => onCommand("addColBefore")}
            >
                <ArrowLeft size="1em" className="icon-xs" aria-hidden="true" />
                <span>列</span>
            </Button>
            <Button
                type="button"
                variant="ghost"
                size="sm"
                className="editor-floating-bar__label-btn"
                aria-label="右侧插入列"
                title="右侧插入列"
                onClick={() => onCommand("addColAfter")}
            >
                <ArrowRight size="1em" className="icon-xs" aria-hidden="true" />
                <span>列</span>
            </Button>
            <Button
                type="button"
                variant="ghost"
                size="sm"
                className="editor-floating-bar__label-btn"
                aria-label="删除当前列"
                title="删除当前列"
                disabled={!canDeleteCol}
                onClick={() => onCommand("deleteCol")}
            >
                <Minus size="1em" className="icon-xs" aria-hidden="true" />
                <span>列</span>
            </Button>

            <span
                className="editor-floating-bar__divider mx-[2px] h-[18px] w-px shrink-0 bg-[var(--border)]"
                aria-hidden="true"
            />

            <Button
                type="button"
                variant="ghost"
                size="icon"
                className="editor-floating-bar__btn"
                aria-label="左对齐"
                aria-pressed={align === "left"}
                title="左对齐"
                onClick={() => onCommand("alignLeft")}
            >
                <AlignLeft size="1em" className="icon-sm" aria-hidden="true" />
            </Button>
            <Button
                type="button"
                variant="ghost"
                size="icon"
                className="editor-floating-bar__btn"
                aria-label="居中对齐"
                aria-pressed={align === "center"}
                title="居中对齐"
                onClick={() => onCommand("alignCenter")}
            >
                <AlignCenter
                    size="1em"
                    className="icon-sm"
                    aria-hidden="true"
                />
            </Button>
            <Button
                type="button"
                variant="ghost"
                size="icon"
                className="editor-floating-bar__btn"
                aria-label="右对齐"
                aria-pressed={align === "right"}
                title="右对齐"
                onClick={() => onCommand("alignRight")}
            >
                <AlignRight size="1em" className="icon-sm" aria-hidden="true" />
            </Button>

            <span
                className="editor-floating-bar__divider mx-[2px] h-[18px] w-px shrink-0 bg-[var(--border)]"
                aria-hidden="true"
            />

            <Button
                type="button"
                variant="ghost"
                size="icon"
                className="editor-floating-bar__btn editor-floating-bar__btn--danger"
                aria-label="删除表格"
                title="删除表格"
                onClick={() => onCommand("deleteTable")}
            >
                <Trash2 size="1em" className="icon-sm" aria-hidden="true" />
            </Button>
        </div>,
        target,
    );
}
