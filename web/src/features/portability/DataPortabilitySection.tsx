import { Download, Upload } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import {
    SettingsGroup,
    SettingsRow,
} from "../../components/searcher/semantic.tsx";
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
import { Button } from "../../components/ui/button.tsx";
import { useAuthState } from "../../app/state.tsx";
import { DocumentImportRow } from "./DocumentImportRow.tsx";
import { api, ApiError } from "../../lib/api.ts";

const MAX_BOOKMARK_FILE_BYTES = 5 * 1024 * 1024;

interface BookmarkImportPreviewItem {
    name: string;
    url: string;
    folder: string | null;
}

interface BookmarkImportPreview {
    totalParsed: number;
    toImportCount: number;
    duplicateCount: number;
    invalidCount: number;
    truncated: boolean;
    newGroups: string[];
    existingGroups: string[];
    sampleItems: BookmarkImportPreviewItem[];
}

interface BookmarkImportResult {
    importedCount: number;
    createdGroupsCount: number;
    duplicateCount: number;
    invalidCount: number;
    truncated: boolean;
}

export interface DataPortabilitySectionProps {
    active: boolean;
    onNotify: (message: string, tone?: "success" | "error") => void;
    children?: ReactNode;
}

function formatErrorMessage(error: unknown, fallback: string): string {
    if (error instanceof ApiError) return error.message;
    if (error instanceof Error && /[\u4e00-\u9fff]/.test(error.message)) {
        return error.message;
    }
    return fallback;
}

function extractFilename(contentDisposition: string | null): string {
    if (contentDisposition) {
        const match = /filename="([^"]+)"/i.exec(contentDisposition);
        if (match?.[1]) return match[1];
    }
    const today = new Date().toISOString().slice(0, 10);
    return `searcher-data-${today}.zip`;
}

export function DataPortabilitySection({
    active,
    onNotify,
    children,
}: DataPortabilitySectionProps) {
    const { authConfirmed, authSession } = useAuthState();
    const fileInputRef = useRef<HTMLInputElement>(null);
    const mounted = useRef(true);
    useEffect(() => {
        mounted.current = true;
        return () => {
            mounted.current = false;
        };
    }, []);

    const [previewing, setPreviewing] = useState(false);
    const [importing, setImporting] = useState(false);
    const [exporting, setExporting] = useState(false);
    const [pendingFile, setPendingFile] = useState<File | null>(null);
    const [preview, setPreview] = useState<BookmarkImportPreview | null>(null);

    async function handleFileSelected(file: File) {
        if (!authSession.isCurrent() || !authSession.userId) return;
        if (file.size === 0) {
            onNotify("书签文件不能为空", "error");
            return;
        }
        if (file.size > MAX_BOOKMARK_FILE_BYTES) {
            onNotify("书签文件大小不能超过 5 MB", "error");
            return;
        }

        setPreviewing(true);
        try {
            const form = new FormData();
            form.append("file", file);
            const result = await api<BookmarkImportPreview>(
                "/api/portability/bookmarks/preview",
                {
                    method: "POST",
                    expectedUserId: authSession.userId,
                    body: form,
                },
            );
            if (!mounted.current || !authSession.isCurrent()) return;
            setPendingFile(file);
            setPreview(result);
        } catch (error) {
            if (!mounted.current || !authSession.isCurrent()) return;
            onNotify(
                formatErrorMessage(error, "书签解析失败，请检查格式"),
                "error",
            );
        } finally {
            if (mounted.current) setPreviewing(false);
        }
    }

    async function handleConfirmImport() {
        if (!pendingFile || importing || !authSession.isCurrent() || !authSession.userId) return;
        setImporting(true);
        try {
            const form = new FormData();
            form.append("file", pendingFile);
            const result = await api<BookmarkImportResult>(
                "/api/portability/bookmarks/import",
                {
                    method: "POST",
                    expectedUserId: authSession.userId,
                    body: form,
                },
            );
            if (!mounted.current || !authSession.isCurrent()) return;
            setPreview(null);
            setPendingFile(null);

            const parts: string[] = [`已导入 ${result.importedCount} 个应用`];
            if (result.createdGroupsCount > 0) {
                parts.push(`新建 ${result.createdGroupsCount} 个文件夹`);
            }
            if (result.duplicateCount > 0) {
                parts.push(`跳过 ${result.duplicateCount} 个重复链接`);
            }
            onNotify(parts.join("，"), "success");
        } catch (error) {
            if (!mounted.current || !authSession.isCurrent()) return;
            onNotify(
                formatErrorMessage(error, "导入书签失败，请重试"),
                "error",
            );
        } finally {
            if (mounted.current) setImporting(false);
        }
    }

    async function handleExportZip() {
        if (
            exporting ||
            !authConfirmed ||
            !authSession.userId ||
            !authSession.isCurrent()
        )
            return;
        setExporting(true);
        try {
            const response = await fetch("/api/portability/export", {
                method: "GET",
                credentials: "same-origin",
                headers: { "X-Expected-User-Id": authSession.userId },
            });
            if (!authSession.isCurrent()) return;
            if (response.status === 401) {
                globalThis.dispatchEvent(new Event("searcher:auth-expired"));
                throw new ApiError(401, "登录已失效，请重新登录");
            }
            if (!response.ok) {
                let message = "导出个人数据失败，请重试";
                const contentType = response.headers.get("content-type") ?? "";
                if (contentType.includes("application/json")) {
                    const errJson = (await response.json()) as {
                        message?: string;
                    };
                    if (errJson.message) message = errJson.message;
                }
                throw new ApiError(response.status, message);
            }

            const blob = await response.blob();
            if (!mounted.current || !authSession.isCurrent()) return;
            const filename = extractFilename(
                response.headers.get("content-disposition"),
            );
            const url = URL.createObjectURL(blob);
            try {
                const anchor = document.createElement("a");
                anchor.href = url;
                anchor.download = filename;
                document.body.appendChild(anchor);
                anchor.click();
                anchor.remove();
            } finally {
                URL.revokeObjectURL(url);
            }
            const missing = Number(response.headers.get("X-Missing-Assets"));
            if (missing > 0) {
                onNotify(
                    `导出的 ZIP 不完整：${missing} 个附件缺失或损坏，详见 documents.json。`,
                    "error",
                );
            } else {
                onNotify("已导出个人数据（ZIP）", "success");
            }
        } catch (error) {
            if (mounted.current && authSession.isCurrent()) {
                onNotify(
                    formatErrorMessage(error, "导出个人数据失败，请重试"),
                    "error",
                );
            }
        } finally {
            if (mounted.current) setExporting(false);
        }
    }

    const previewOpen = active && preview !== null;

    return (
        <>
            <SettingsGroup
                title="数据管理"
                data-portability-section=""
                data-testid="data-portability-group"
            >
                <SettingsRow
                    title="导入书签"
                    description="HTML 格式，自动去重"
                >
                    <input
                        ref={fileInputRef}
                        type="file"
                        accept=".html,.htm,text/html"
                        className="hidden"
                        data-testid="portability-bookmarks-file-input"
                        onChange={(event) => {
                            const file = event.target.files?.[0];
                            event.target.value = "";
                            if (file) void handleFileSelected(file);
                        }}
                    />
                    <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={previewing || importing}
                        onClick={() => fileInputRef.current?.click()}
                        data-testid="portability-import-bookmarks-btn"
                    >
                        <Upload
                            size="1em"
                            className="icon-sm"
                            aria-hidden="true"
                        />
                        {previewing ? "解析中…" : "选择文件"}
                    </Button>
                </SettingsRow>
                {authConfirmed && authSession.userId && (
                    <DocumentImportRow
                        active={active}
                        userId={authSession.userId}
                        events={authSession.documentEvents}
                        isCurrent={authSession.isCurrent}
                    />
                )}
                <SettingsRow
                    title="导出数据"
                    description="含非私密文档、当前附件、应用与 AI 对话，不含历史版本"
                >
                    <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={
                            exporting || !authConfirmed || !authSession.userId
                        }
                        onClick={() => void handleExportZip()}
                        data-testid="portability-export-zip-btn"
                    >
                        <Download
                            size="1em"
                            className="icon-sm"
                            aria-hidden="true"
                        />
                        {exporting ? "打包中…" : "导出 ZIP"}
                    </Button>
                </SettingsRow>
                {children}
            </SettingsGroup>

            <AlertDialog
                open={previewOpen}
                onOpenChange={(open) => {
                    if (!open && !importing) {
                        setPreview(null);
                        setPendingFile(null);
                    }
                }}
            >
                <AlertDialogContent data-testid="portability-import-dialog">
                    <AlertDialogHeader>
                        <AlertDialogTitle>导入书签</AlertDialogTitle>
                        <AlertDialogDescription>
                            {preview && preview.toImportCount > 0
                                ? `共解析 ${preview.totalParsed} 条书签，将新增 ${preview.toImportCount} 个应用` +
                                    (preview.newGroups.length > 0
                                        ? `，新建 ${preview.newGroups.length} 个文件夹`
                                        : "") +
                                    (preview.existingGroups.length > 0
                                        ? `，复用 ${preview.existingGroups.length} 个已有文件夹`
                                        : "") +
                                    (preview.duplicateCount > 0
                                        ? `；跳过 ${preview.duplicateCount} 条重复链接`
                                        : "") +
                                    (preview.invalidCount > 0
                                        ? `，忽略 ${preview.invalidCount} 条无效链接`
                                        : "") +
                                    "。"
                                : preview
                                ? `未发现可新增的书签（共解析 ${preview.totalParsed} 条，其中 ${preview.duplicateCount} 条已存在，${preview.invalidCount} 条无效）。`
                                : ""}
                        </AlertDialogDescription>
                    </AlertDialogHeader>
                    {preview && preview.sampleItems.length > 0 && (
                        <div className="max-h-48 overflow-y-auto rounded-md border border-[var(--border)] px-3 py-2 text-xs text-[var(--muted)]">
                            <ul className="space-y-1">
                                {preview.sampleItems.slice(0, 8).map((item) => (
                                    <li
                                        key={item.url}
                                        className="flex items-center justify-between gap-2 truncate"
                                    >
                                        <span className="truncate font-medium text-[var(--foreground)]">
                                            {item.name}
                                        </span>
                                        {item.folder && (
                                            <span className="shrink-0 opacity-80">
                                                {item.folder}
                                            </span>
                                        )}
                                    </li>
                                ))}
                            </ul>
                            {preview.toImportCount > 8 && (
                                <p className="mt-1.5 opacity-80">
                                    另有 {preview.toImportCount - 8} 个应用…
                                </p>
                            )}
                        </div>
                    )}
                    <AlertDialogFooter>
                        <AlertDialogCancel
                            disabled={importing}
                            data-testid="portability-import-cancel-btn"
                        >
                            取消
                        </AlertDialogCancel>
                        {preview && preview.toImportCount > 0 && (
                            <AlertDialogAction
                                disabled={importing}
                                onClick={() => void handleConfirmImport()}
                                data-testid="portability-import-confirm-btn"
                            >
                                {importing ? "导入中…" : "导入"}
                            </AlertDialogAction>
                        )}
                    </AlertDialogFooter>
                </AlertDialogContent>
            </AlertDialog>
        </>
    );
}
