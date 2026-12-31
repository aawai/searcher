import { type RefObject, useEffect, useState } from "react";
import { WindowPopover } from "../../components/ui/window-popover.tsx";
import { Button } from "../../components/ui/button.tsx";
import { Textarea } from "../../components/ui/textarea.tsx";

interface SystemInstructionDialogProps {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    anchorRef: RefObject<HTMLElement | null>;
    currentInstruction?: string | null;
    onSave: (instruction: string | null) => Promise<void>;
}

/**
 * Anchored window-scoped popover for editing the conversation's system
 * instruction (clamped inside the AI window, supports Cmd/Ctrl+Enter).
 */
export function SystemInstructionDialog({
    open,
    onOpenChange,
    anchorRef,
    currentInstruction,
    onSave,
}: SystemInstructionDialogProps) {
    const [text, setText] = useState(currentInstruction ?? "");
    const [saving, setSaving] = useState(false);

    useEffect(() => {
        if (open) setText(currentInstruction ?? "");
    }, [currentInstruction, open]);

    async function handleSave() {
        if (saving) return;
        setSaving(true);
        try {
            await onSave(text.trim() ? text.trim() : null);
            onOpenChange(false);
        } finally {
            setSaving(false);
        }
    }

    return (
        <WindowPopover
            open={open}
            onOpenChange={(next) => {
                if (!saving) onOpenChange(next);
            }}
            anchorRef={anchorRef}
            side="bottom"
            align="end"
            width="min(360px, calc(100% - var(--space-6)))"
            label="本对话要求"
            dataAttributes={{ "data-ask-popover": "system-instruction" }}
        >
            <div className="flex flex-col gap-3">
                <h2 className="m-0 text-[length:var(--font-title-size)] leading-[var(--font-title-line-height)] font-semibold text-[var(--foreground)]">
                    本对话要求
                </h2>
                <p className="m-0 text-[var(--muted)]">只影响本对话接下来的回答，不会写入记忆。</p>
                <Textarea
                    rows={5}
                    autoFocus
                    placeholder="如：用简洁的中文回答，优先给代码示例"
                    aria-label="本对话要求"
                    value={text}
                    onChange={(e) => setText(e.target.value)}
                    onKeyDown={(e) => {
                        if (
                            (e.metaKey || e.ctrlKey) &&
                            e.key === "Enter"
                        ) {
                            e.preventDefault();
                            void handleSave();
                        }
                    }}
                    className="ask-system-dialog__textarea resize-y"
                />
                <div className="flex items-center justify-end gap-2">
                    {text.trim() && (
                        <Button
                            variant="ghost"
                            size="sm"
                            type="button"
                            className="me-auto"
                            onClick={() => setText("")}
                            disabled={saving}
                        >
                            清空
                        </Button>
                    )}
                    <Button
                        variant="outline"
                        size="sm"
                        type="button"
                        onClick={() => onOpenChange(false)}
                        disabled={saving}
                    >
                        取消
                    </Button>
                    <Button
                        variant="default"
                        size="sm"
                        type="button"
                        onClick={() => void handleSave()}
                        disabled={saving}
                    >
                        {saving ? "保存中…" : "保存"}
                    </Button>
                </div>
            </div>
        </WindowPopover>
    );
}
