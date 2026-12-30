import { useEffect, useRef, useState } from "react";
import {
    Check,
    Copy,
    Download,
    ExternalLink,
    FileCode,
    FileText,
    X,
} from "lucide-react";
import type { DocumentAssetDto } from "@shared/documents.ts";
import {
    attachmentCategoryLabel,
    classifyAttachmentCategory,
    formatAssetBytes,
    isHttpInlineDispositionAllowed,
} from "@shared/document-attachments.ts";
import { Button } from "../../components/ui/button.tsx";
import {
    Dialog,
    DialogClose,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
} from "../../components/ui/dialog.tsx";
import {
    buildDocumentAssetUrl,
    triggerDocumentAssetDownload,
} from "./document-attachments-api.ts";

const MAX_TEXT_PREVIEW_BYTES = 512 * 1024;

export interface DocumentAttachmentPreviewDialogProps {
    asset: DocumentAssetDto | null;
    open: boolean;
    onOpenChange: (open: boolean) => void;
}

export function DocumentAttachmentPreviewDialog({
    asset,
    open,
    onOpenChange,
}: DocumentAttachmentPreviewDialogProps) {
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [textContent, setTextContent] = useState<string | null>(null);
    const [truncated, setTruncated] = useState(false);
    const [copied, setCopied] = useState(false);
    const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

    const clearCopyTimer = () => {
        if (copyTimerRef.current !== null) {
            clearTimeout(copyTimerRef.current);
            copyTimerRef.current = null;
        }
    };

    const copyEpoch = useRef(0);

    const isPdf = asset?.mimeType.toLowerCase() === "application/pdf";
    const category = asset
        ? classifyAttachmentCategory(asset.mimeType, asset.originalName)
        : "generic";
    const typeLabel = asset
        ? attachmentCategoryLabel(category, asset.originalName)
        : "";
    const inlineUrl = asset && isPdf
        ? buildDocumentAssetUrl(asset.documentId, asset.assetId, {
            inline: true,
        })
        : "";

    useEffect(() => () => {
        copyEpoch.current++;
        clearCopyTimer();
    }, [open, asset]);

    useEffect(() => {
        setCopied(false);
        if (!open || !asset || isPdf) {
            setLoading(false);
            setError(null);
            setTextContent(null);
            setTruncated(false);
            return;
        }
        const controller = new AbortController();
        setLoading(true);
        setError(null);
        setTextContent(null);
        setTruncated(false);

        const url = buildDocumentAssetUrl(asset.documentId, asset.assetId, {
            inline: isHttpInlineDispositionAllowed(asset.mimeType),
        });
        fetch(url, { signal: controller.signal })
            .then(async (res) => {
                if (!res.ok) throw new Error(`HTTP ${res.status}`);
                let slice: Uint8Array;
                let isTrunc = false;
                if (res.body) {
                    const reader = res.body.getReader();
                    const chunks: Uint8Array[] = [];
                    let total = 0;
                    const limit = MAX_TEXT_PREVIEW_BYTES + 1;
                    try {
                        while (total < limit) {
                            const { value, done } = await reader.read();
                            if (done || !value) break;
                            const remaining = limit - total;
                            const part = value.byteLength > remaining
                                ? value.subarray(0, remaining)
                                : value;
                            chunks.push(part);
                            total += part.byteLength;
                            if (total >= limit) {
                                isTrunc = true;
                                await reader.cancel().catch(() => {});
                                break;
                            }
                        }
                    } finally {
                        reader.releaseLock();
                    }
                    const merged = new Uint8Array(
                        isTrunc ? MAX_TEXT_PREVIEW_BYTES : total,
                    );
                    let offset = 0;
                    for (const chunk of chunks) {
                        const room = merged.byteLength - offset;
                        if (room <= 0) break;
                        const copy = chunk.byteLength > room
                            ? chunk.subarray(0, room)
                            : chunk;
                        merged.set(copy, offset);
                        offset += copy.byteLength;
                    }
                    slice = merged;
                } else {
                    const buf = new Uint8Array(await res.arrayBuffer());
                    isTrunc = buf.byteLength > MAX_TEXT_PREVIEW_BYTES;
                    slice = isTrunc
                        ? buf.subarray(0, MAX_TEXT_PREVIEW_BYTES)
                        : buf;
                }
                if (controller.signal.aborted) return;
                setTruncated(isTrunc);
                const decoder = new TextDecoder("utf-8");
                setTextContent(
                    isTrunc
                        ? decoder.decode(slice, { stream: true })
                        : decoder.decode(slice),
                );
            })
            .catch((err) => {
                if (controller.signal.aborted) return;
                setError(
                    err instanceof Error
                        ? `加载失败：${err.message}`
                        : "加载失败",
                );
            })
            .finally(() => {
                if (!controller.signal.aborted) setLoading(false);
            });

        return () => controller.abort();
    }, [open, asset, isPdf]);

    const handleCopy = async () => {
        if (!textContent) return;
        const epoch = ++copyEpoch.current;
        try {
            await navigator.clipboard.writeText(textContent);
            if (epoch !== copyEpoch.current) return;
            clearCopyTimer();
            setCopied(true);
            copyTimerRef.current = setTimeout(() => {
                copyTimerRef.current = null;
                setCopied(false);
            }, 1800);
        } catch {
            // Clipboard API may be unavailable in restricted contexts.
        }
    };

    const CopyIcon = copied ? Check : Copy;

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent
                className="document-attachment-preview-dialog flex flex-col gap-0 overflow-hidden p-0"
                data-notes-attachment-preview="true"
            >
                <DialogHeader className="document-attachment-preview-header shrink-0">
                    <div className="flex min-w-0 flex-1 items-center gap-2.5">
                        <span
                            className="document-attachment-preview-icon"
                            aria-hidden="true"
                        >
                            {isPdf
                                ? (
                                    <FileText
                                        size="1em"
                                        className="icon-sm"
                                        aria-hidden="true"
                                    />
                                )
                                : (
                                    <FileCode
                                        size="1em"
                                        className="icon-sm"
                                        aria-hidden="true"
                                    />
                                )}
                        </span>
                        <DialogTitle className="m-0 min-w-0 truncate text-[length:var(--font-title-size)] leading-tight font-semibold text-[var(--foreground)]">
                            {asset?.originalName ?? "附件预览"}
                        </DialogTitle>
                        {asset && (
                            <DialogDescription className="document-attachment-preview-meta m-0 inline-flex shrink-0 items-center tabular-nums">
                                {`${typeLabel} · ${
                                    formatAssetBytes(asset.byteSize)
                                }`}
                            </DialogDescription>
                        )}
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                        {asset && !isPdf && !loading && !error &&
                            textContent !== null && (
                            <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                className="shrink-0 gap-1"
                                onClick={() => void handleCopy()}
                            >
                                <CopyIcon
                                    size="1em"
                                    className="icon-xs"
                                    aria-hidden="true"
                                />
                                <span>{copied ? "已复制" : "复制"}</span>
                            </Button>
                        )}
                        {asset && isPdf && (
                            <Button
                                variant="ghost"
                                size="sm"
                                className="shrink-0 gap-1"
                                render={
                                    <a
                                        href={inlineUrl}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        aria-label="在新标签页打开 PDF"
                                    />
                                }
                            >
                                <ExternalLink
                                    size="1em"
                                    className="icon-xs"
                                    aria-hidden="true"
                                />
                                <span>新标签打开</span>
                            </Button>
                        )}
                        {asset && (
                            <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                className="shrink-0 gap-1"
                                onClick={() =>
                                    triggerDocumentAssetDownload(
                                        asset.documentId,
                                        asset.assetId,
                                        asset.originalName,
                                    )}
                            >
                                <Download
                                    size="1em"
                                    className="icon-xs"
                                    aria-hidden="true"
                                />
                                <span>下载</span>
                            </Button>
                        )}
                        <span
                            className="mx-1 h-4 w-px shrink-0 bg-[var(--border-subtle)]"
                            aria-hidden="true"
                        />
                        <DialogClose
                            render={
                                <Button
                                    type="button"
                                    variant="ghost"
                                    size="icon"
                                    aria-label="关闭预览"
                                />
                            }
                        >
                            <X
                                size="1em"
                                className="icon-sm"
                                aria-hidden="true"
                            />
                        </DialogClose>
                    </div>
                </DialogHeader>

                {asset && isPdf
                    ? (
                        <div className="document-attachment-preview-stage min-h-0 flex-1 bg-[var(--surface-stage)]">
                            <iframe
                                src={inlineUrl}
                                title={asset.originalName}
                                className="document-attachment-preview-iframe"
                            />
                        </div>
                    )
                    : (
                        <div className="flex min-h-0 flex-1 flex-col">
                            {truncated && (
                                <p className="m-0 shrink-0 border-b border-[var(--border-subtle)] bg-[var(--warning-soft)] px-[var(--space-4)] py-[var(--space-2)] text-[length:var(--font-metadata-size)] text-[var(--warning)]">
                                    文件较大，仅预览前 512 KB，请下载查看完整内容。
                                </p>
                            )}
                            <div className="document-attachment-preview-text min-h-0 flex-1 overflow-auto bg-[var(--surface-code-well)]">
                                {loading
                                    ? (
                                        <p className="m-0 py-8 text-center text-[length:var(--font-body-size)] text-[var(--muted)]">
                                            加载中…
                                        </p>
                                    )
                                    : error
                                    ? (
                                        <p
                                            className="m-0 py-8 text-center text-[length:var(--font-body-size)] text-[var(--danger)]"
                                            role="alert"
                                        >
                                            {error}
                                        </p>
                                    )
                                    : (
                                        <pre className="m-0 font-[family-name:var(--font-mono)] text-[length:var(--font-code-size)] leading-[var(--font-code-line-height)] text-[var(--foreground)] whitespace-pre-wrap break-words">
                                            {textContent ?? ""}
                                        </pre>
                                    )}
                            </div>
                        </div>
                    )}
            </DialogContent>
        </Dialog>
    );
}
