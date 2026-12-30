import { type DragEvent, useRef, useState } from "react";
import {
    Download,
    Eye,
    File,
    FileArchive,
    FileCode,
    FileOutput,
    FileSpreadsheet,
    FileText,
    MoreHorizontal,
    Plus,
    RefreshCw,
    Trash2,
    Upload,
    X,
} from "lucide-react";
import {
    attachmentCategoryLabel,
    classifyAttachmentCategory,
    DOCUMENT_ATTACHMENT_ACCEPT,
    type DocumentAttachmentCategory,
    formatAssetBytes,
    isInlinePreviewableMime,
} from "@shared/document-attachments.ts";
import type { DocumentAssetDto } from "@shared/documents.ts";
import { isParseableDocumentFile } from "../../lib/document-parser.ts";
import { Button } from "../../components/ui/button.tsx";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
} from "../../components/ui/dropdown-menu.tsx";
import {
    AlertDialog,
    AlertDialogAction,
    AlertDialogCancel,
    AlertDialogContent,
    AlertDialogDescription,
    AlertDialogFooter,
    AlertDialogHeader,
    AlertDialogTitle,
} from "../../components/ui/alert-dialog.tsx";

export interface UploadingAttachmentItem {
    id: string;
    name: string;
    size: number;
}

export interface DocumentAttachmentsPanelProps {
    assets: DocumentAssetDto[];
    uploading: UploadingAttachmentItem[];
    loading: boolean;
    error: string | null;
    disabled?: boolean;
    extractingId?: string | null;
    onUploadFiles: (files: File[]) => void;
    onDownload: (asset: DocumentAssetDto) => void;
    onInsert: (asset: DocumentAssetDto) => void;
    onPreview: (asset: DocumentAssetDto) => void;
    onExtract: (asset: DocumentAssetDto) => void;
    onDelete: (asset: DocumentAssetDto) => Promise<{ retained: boolean } | false>;
    onRetryLoad: () => void;
    onClose?: () => void;
}

function CategoryIcon({
    category,
}: {
    category: DocumentAttachmentCategory;
}) {
    switch (category) {
        case "pdf":
        case "word":
        case "ppt":
            return <FileText size="1em" className="icon-md" aria-hidden="true" />;
        case "excel":
            return (
                <FileSpreadsheet
                    size="1em"
                    className="icon-md"
                    aria-hidden="true"
                />
            );
        case "archive":
            return (
                <FileArchive
                    size="1em"
                    className="icon-md"
                    aria-hidden="true"
                />
            );
        case "text":
            return <FileCode size="1em" className="icon-md" aria-hidden="true" />;
        default:
            return <File size="1em" className="icon-md" aria-hidden="true" />;
    }
}

export function DocumentAttachmentsPanel({
    assets,
    uploading,
    loading,
    error,
    disabled = false,
    extractingId = null,
    onUploadFiles,
    onDownload,
    onInsert,
    onPreview,
    onExtract,
    onDelete,
    onRetryLoad,
    onClose,
}: DocumentAttachmentsPanelProps) {
    const fileInputRef = useRef<HTMLInputElement>(null);
    const [dragOver, setDragOver] = useState(false);
    const [deleteTarget, setDeleteTarget] = useState<DocumentAssetDto | null>(
        null,
    );
    const [deleting, setDeleting] = useState(false);
    const [retained, setRetained] = useState(false);

    const handleDragOver = (event: DragEvent<HTMLDivElement>) => {
        if (disabled) return;
        event.preventDefault();
        setDragOver(true);
    };

    const handleDragLeave = (event: DragEvent<HTMLDivElement>) => {
        if (event.currentTarget.contains(event.relatedTarget as Node | null)) {
            return;
        }
        setDragOver(false);
    };

    const handleDrop = (event: DragEvent<HTMLDivElement>) => {
        event.preventDefault();
        setDragOver(false);
        if (disabled) return;
        const files = Array.from(event.dataTransfer?.files ?? []);
        if (files.length > 0) onUploadFiles(files);
    };

    const confirmDelete = async () => {
        if (!deleteTarget || deleting || disabled) return;
        setDeleting(true);
        try {
            const result = await onDelete(deleteTarget);
            if (result !== false) {
                setRetained(result.retained);
                setDeleteTarget(null);
            }
        } catch {
            // Caller surfaces actionable error banner.
        } finally {
            setDeleting(false);
        }
    };

    return (
        <aside
            className="document-outline-sidebar document-attachments-panel box-border flex h-full flex-none flex-col gap-[var(--space-control-gap)] overflow-y-auto bg-[var(--surface-l3)] p-[var(--space-3)]"
            aria-label="文档附件"
            data-notes-attachments-panel="true"
        >
            <div className="flex min-h-[var(--control-height)] items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-2">
                    <h3 className="m-0 text-[length:var(--font-title-size)] leading-[var(--font-title-line-height)] font-semibold tracking-[var(--tracking-heading)] text-[var(--foreground)]">
                        附件
                    </h3>
                    {assets.length > 0 && (
                        <span className="document-attachments-badge tabular-nums">
                            {assets.length}
                        </span>
                    )}
                </div>
                {onClose && (
                    <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        aria-label="收起附件"
                        onClick={onClose}
                    >
                        <X size="1em" className="icon-sm" aria-hidden="true" />
                    </Button>
                )}
            </div>

            {retained && (
                <p role="status" className="text-sm text-[var(--muted)]">
                    已从当前文档移除。历史版本仍使用该附件，仍占用账户空间。
                </p>
            )}
            <input
                ref={fileInputRef}
                disabled={disabled}
                type="file"
                multiple
                accept={DOCUMENT_ATTACHMENT_ACCEPT}
                className="sr-only"
                aria-hidden="true"
                tabIndex={-1}
                onChange={(e) => {
                    const files = Array.from(e.target.files ?? []);
                    if (files.length > 0) onUploadFiles(files);
                    e.target.value = "";
                }}
            />

            <div
                className={`document-attachments-dropzone ${
                    dragOver ? "is-drag-over" : ""
                }`}
                data-notes-attachments-dropzone="true"
                data-disabled={disabled ? "true" : undefined}
                role="button"
                tabIndex={disabled ? -1 : 0}
                aria-label="上传附件"
                aria-disabled={disabled}
                onDragOver={handleDragOver}
                onDragLeave={handleDragLeave}
                onDrop={handleDrop}
                onClick={() => {
                    if (!disabled) fileInputRef.current?.click();
                }}
                onKeyDown={(e) => {
                    if (disabled) return;
                    if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        fileInputRef.current?.click();
                    }
                }}
            >
                <Upload
                    size="1em"
                    className="icon-md text-[var(--muted)]"
                    aria-hidden="true"
                />
                <span className="text-[length:var(--font-body-size)] font-medium text-[var(--foreground)]">
                    拖入或点击上传
                </span>
                <span className="text-[length:var(--font-metadata-size)] text-[var(--muted)]">
                    PDF / Office / 压缩包
                </span>
                <span className="text-[length:var(--font-metadata-size)] text-[var(--muted)] tabular-nums">
                    单文件 ≤ 25 MB
                </span>
            </div>

            {error && (
                <div
                    className="flex items-center justify-between gap-2 rounded-[var(--radius-sm)] bg-[var(--danger-soft)] px-[var(--space-2)] py-[var(--space-1)] text-[length:var(--font-metadata-size)] text-[var(--danger)]"
                    role="alert"
                >
                    <span className="min-w-0 truncate">{error}</span>
                    <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={onRetryLoad}
                    >
                        重试
                    </Button>
                </div>
            )}

            {uploading.length > 0 && (
                <ul className="m-0 flex list-none flex-col gap-1 p-0">
                    {uploading.map((item) => (
                        <li
                            key={item.id}
                            className="document-attachments-item document-attachments-item--uploading"
                        >
                            <RefreshCw
                                size="1em"
                                className="icon-sm shrink-0 motion-safe:animate-spin text-[var(--muted)]"
                                aria-hidden="true"
                            />
                            <div className="min-w-0 flex-1">
                                <div className="truncate text-[length:var(--font-body-size)] text-[var(--foreground)]">
                                    {item.name}
                                </div>
                                <div className="text-[length:var(--font-metadata-size)] text-[var(--muted)] tabular-nums">
                                    上传中… · {formatAssetBytes(item.size)}
                                </div>
                            </div>
                        </li>
                    ))}
                </ul>
            )}

            {loading && assets.length === 0
                ? (
                    <p className="m-0 py-[var(--space-4)] text-center text-[length:var(--font-body-size)] text-[var(--muted)]">
                        加载中…
                    </p>
                )
                : assets.length === 0 && uploading.length === 0
                ? (
                    <p className="m-0 py-[var(--space-4)] text-center text-[length:var(--font-body-size)] text-[var(--muted)]">
                        暂无附件
                    </p>
                )
                : (
                    <ul className="m-0 flex list-none flex-col gap-1 p-0">
                        {assets.map((asset) => {
                            const category = classifyAttachmentCategory(
                                asset.mimeType,
                                asset.originalName,
                            );
                            const label = attachmentCategoryLabel(
                                category,
                                asset.originalName,
                            );
                            const canPreview = isInlinePreviewableMime(
                                asset.mimeType,
                            );
                            const canExtract = isParseableDocumentFile({
                                name: asset.originalName,
                                type: asset.mimeType,
                            });
                            const isExtracting = extractingId === asset.assetId;
                            const referenced = Boolean(asset.referencedInBody);

                            return (
                                <li
                                    key={asset.assetId}
                                    className="document-attachments-item"
                                    data-notes-attachment-item={asset.assetId}
                                    data-category={category}
                                >
                                    <div className="flex min-w-0 items-center gap-2">
                                        <span className="document-attachments-item__icon">
                                            <CategoryIcon category={category} />
                                        </span>
                                        <span
                                            className="min-w-0 flex-1 truncate text-[length:var(--font-body-size)] font-medium text-[var(--foreground)]"
                                            title={asset.originalName}
                                        >
                                            {asset.originalName}
                                        </span>
                                        <div className="flex shrink-0 items-center gap-0.5">
                                            <Button
                                                type="button"
                                                variant="ghost"
                                                size="icon"
                                                aria-label={`下载 ${asset.originalName}`}
                                                title="下载"
                                                onClick={() =>
                                                    onDownload(asset)}
                                            >
                                                <Download
                                                    size="1em"
                                                    className="icon-sm"
                                                    aria-hidden="true"
                                                />
                                            </Button>
                                            <DropdownMenu>
                                                <DropdownMenuTrigger
                                                    render={
                                                        <Button
                                                            type="button"
                                                            variant="ghost"
                                                            size="icon"
                                                            aria-label={`更多操作 ${asset.originalName}`}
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
                                                    sideOffset={4}
                                                >
                                                    <DropdownMenuItem
                                                        onClick={() =>
                                                            onDownload(asset)}
                                                    >
                                                        <Download
                                                            className="icon-sm"
                                                            aria-hidden="true"
                                                        />
                                                        <span>下载</span>
                                                    </DropdownMenuItem>
                                                    <DropdownMenuItem
                                                        disabled={disabled}
                                                        onClick={() =>
                                                            onInsert(asset)}
                                                    >
                                                        <Plus
                                                            className="icon-sm"
                                                            aria-hidden="true"
                                                        />
                                                        <span>插入正文</span>
                                                    </DropdownMenuItem>
                                                    {canPreview && (
                                                        <DropdownMenuItem
                                                            data-notes-action="preview-attachment"
                                                            onClick={() =>
                                                                onPreview(
                                                                    asset,
                                                                )}
                                                        >
                                                            <Eye
                                                                className="icon-sm"
                                                                aria-hidden="true"
                                                            />
                                                            <span>预览</span>
                                                        </DropdownMenuItem>
                                                    )}
                                                    {canExtract && (
                                                        <DropdownMenuItem
                                                            data-notes-action="extract-attachment"
                                                            disabled={disabled || Boolean(
                                                                extractingId,
                                                            )}
                                                            onClick={() =>
                                                                onExtract(
                                                                    asset,
                                                                )}
                                                        >
                                                            <FileOutput
                                                                className="icon-sm"
                                                                aria-hidden="true"
                                                            />
                                                            <span>
                                                                {isExtracting
                                                                    ? "提取中…"
                                                                    : "提取正文"}
                                                            </span>
                                                        </DropdownMenuItem>
                                                    )}
                                                    <DropdownMenuSeparator />
                                                    <DropdownMenuItem
                                                        variant="destructive"
                                                        disabled={disabled || referenced}
                                                        title={referenced
                                                            ? "正文引用中，请先从正文移除"
                                                            : undefined}
                                                        data-notes-action="delete-attachment"
                                                        onClick={() =>
                                                            setDeleteTarget(
                                                                asset,
                                                            )}
                                                    >
                                                        <Trash2
                                                            className="icon-sm"
                                                            aria-hidden="true"
                                                        />
                                                        <span>
                                                            {referenced
                                                                ? "引用中，不可删除"
                                                                : "删除"}
                                                        </span>
                                                    </DropdownMenuItem>
                                                </DropdownMenuContent>
                                            </DropdownMenu>
                                        </div>
                                    </div>
                                    <div className="document-attachments-item__meta flex items-center justify-between gap-2 text-[length:var(--font-metadata-size)] text-[var(--muted)] tabular-nums">
                                        <span className="min-w-0 truncate">
                                            {label} ·{" "}
                                            {formatAssetBytes(asset.byteSize)}
                                        </span>
                                        <span className="document-attachments-badge">
                                            {referenced ? "正文中" : "仅附件"}
                                        </span>
                                    </div>
                                </li>
                            );
                        })}
                    </ul>
                )}

            <AlertDialog
                open={Boolean(deleteTarget)}
                onOpenChange={(open) => {
                    if (!open && !deleting) setDeleteTarget(null);
                }}
            >
                <AlertDialogContent>
                    <AlertDialogHeader>
                        <AlertDialogTitle>移除附件</AlertDialogTitle>
                        <AlertDialogDescription>
                            从当前文档移除「{deleteTarget?.originalName}」？如果历史版本仍在使用，文件会保留并继续占用空间；否则将永久删除。
                        </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                        <AlertDialogCancel disabled={deleting}>
                            取消
                        </AlertDialogCancel>
                        <AlertDialogAction
                            variant="destructive"
                            disabled={disabled || deleting}
                            data-notes-action="confirm-delete-attachment"
                            onClick={(e) => {
                                e.preventDefault();
                                void confirmDelete();
                            }}
                        >
                            {deleting ? "移除中…" : "移除附件"}
                        </AlertDialogAction>
                    </AlertDialogFooter>
                </AlertDialogContent>
            </AlertDialog>
        </aside>
    );
}
