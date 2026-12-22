import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
    Check,
    Download,
    Eye,
    FileOutput,
    Pencil,
    RefreshCw,
    Trash2,
    X,
} from "lucide-react";
import { isInlinePreviewableMime } from "@shared/document-attachments.ts";
import { isParseableDocumentFile } from "../../lib/document-parser.ts";
import { Button } from "../../components/ui/button.tsx";
import { Input } from "../../components/ui/input.tsx";
import { useEscapeLayer } from "../../components/ui/escape-layer-stack.tsx";
import { toLocalOverlayPosition } from "./editor-overlay-position.ts";

export interface SelectedAttachmentState {
    pos: number;
    assetId: string;
    name: string;
    mimeType: string;
    originalName: string;
    position: { top: number; left: number };
}

export interface EditorAttachmentPopoverProps {
    attachment: SelectedAttachmentState;
    portalContainer?: HTMLElement | null;
    extracting?: boolean;
    onDownload: () => void;
    onPreview: () => void;
    onExtract: () => void;
    onRename: (nextName: string) => void;
    onRemoveFromBody: () => void;
    onClose: () => void;
}

export function EditorAttachmentPopover({
    attachment,
    portalContainer,
    extracting = false,
    onDownload,
    onPreview,
    onExtract,
    onRename,
    onRemoveFromBody,
    onClose,
}: EditorAttachmentPopoverProps) {
    const [renaming, setRenaming] = useState(false);
    const [draft, setDraft] = useState(attachment.name);
    const renameBtnRef = useRef<HTMLButtonElement>(null);

    useEffect(() => {
        setDraft(attachment.name);
        setRenaming(false);
    }, [attachment.pos, attachment.assetId, attachment.name]);

    const exitRename = useCallback(() => {
        setRenaming(false);
        requestAnimationFrame(() => renameBtnRef.current?.focus());
    }, []);

    useEscapeLayer(
        true,
        () => {
            if (renaming) exitRename();
            else onClose();
        },
        "overlay",
    );

    const target = portalContainer ??
        (typeof document !== "undefined" ? document.body : null);
    if (!target) return null;

    const canPreview = isInlinePreviewableMime(attachment.mimeType);
    const canExtract = isParseableDocumentFile({
        name: attachment.originalName || attachment.name,
        type: attachment.mimeType,
    });

    const localPos = toLocalOverlayPosition(
        portalContainer,
        attachment.position,
        { width: renaming ? 300 : 280, height: renaming ? 96 : 42 },
        8,
    );

    return createPortal(
        <div
            className="editor-floating-bar editor-attachment-popover flex flex-col items-stretch gap-2 rounded bg-[var(--surface-l3)] p-1 text-[var(--foreground)]"
            role="dialog"
            aria-label="附件操作"
            data-notes-attachment-popover="true"
            style={{ top: `${localPos.top}px`, left: `${localPos.left}px` }}
            onKeyDown={(e) => {
                if (e.key === "Escape") {
                    e.preventDefault();
                    e.stopPropagation();
                    if (renaming) exitRename();
                    else onClose();
                }
            }}
        >
            <div
                className="flex items-center gap-[2px]"
                onPointerDown={(e) => e.preventDefault()}
            >
                <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="editor-floating-bar__label-btn gap-1"
                    aria-label="下载附件"
                    onClick={onDownload}
                >
                    <Download
                        size="1em"
                        className="icon-xs"
                        aria-hidden="true"
                    />
                    <span>下载</span>
                </Button>
                {canPreview && (
                    <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="editor-floating-bar__label-btn gap-1"
                        aria-label="预览附件"
                        onClick={onPreview}
                    >
                        <Eye
                            size="1em"
                            className="icon-xs"
                            aria-hidden="true"
                        />
                        <span>预览</span>
                    </Button>
                )}
                {canExtract && (
                    <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="editor-floating-bar__label-btn gap-1"
                        aria-label="提取为正文"
                        disabled={extracting}
                        onClick={onExtract}
                    >
                        {extracting
                            ? (
                                <RefreshCw
                                    size="1em"
                                    className="icon-xs motion-safe:animate-spin"
                                    aria-hidden="true"
                                />
                            )
                            : (
                                <FileOutput
                                    size="1em"
                                    className="icon-xs"
                                    aria-hidden="true"
                                />
                            )}
                        <span>{extracting ? "提取中…" : "提取正文"}</span>
                    </Button>
                )}
                <Button
                    ref={renameBtnRef}
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="editor-floating-bar__btn"
                    aria-label="重命名显示名"
                    aria-pressed={renaming}
                    title="重命名显示名"
                    onClick={() => setRenaming((v) => !v)}
                >
                    <Pencil size="1em" className="icon-sm" aria-hidden="true" />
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
                    data-notes-action="remove-attachment-from-body"
                    aria-label="从正文移除"
                    title="从正文移除"
                    onClick={onRemoveFromBody}
                >
                    <Trash2 size="1em" className="icon-sm" aria-hidden="true" />
                </Button>
            </div>

            {renaming && (
                <form
                    className="flex min-w-[260px] items-center gap-1 p-1"
                    onSubmit={(e) => {
                        e.preventDefault();
                        const next = draft.trim();
                        if (next) {
                            onRename(next);
                            setRenaming(false);
                        }
                    }}
                >
                    <Input
                        value={draft}
                        onChange={(e) => setDraft(e.target.value)}
                        aria-label="附件显示名称"
                        placeholder="显示名称"
                        autoFocus
                    />
                    <Button
                        type="submit"
                        variant="default"
                        size="icon"
                        aria-label="保存显示名"
                    >
                        <Check
                            size="1em"
                            className="icon-xs"
                            aria-hidden="true"
                        />
                    </Button>
                    <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        aria-label="取消重命名"
                        onClick={exitRename}
                    >
                        <X size="1em" className="icon-xs" aria-hidden="true" />
                    </Button>
                </form>
            )}
        </div>,
        target,
    );
}
