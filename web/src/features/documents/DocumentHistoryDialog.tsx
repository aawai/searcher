import { useEffect, useRef, useState } from "react";
import type { DocumentVersionDto } from "@shared/documents.ts";
import {
    Dialog,
    DialogClose,
    DialogContent,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from "../../components/ui/dialog.tsx";
import { Button } from "../../components/ui/button.tsx";
import {
    LoadingState,
    StatusBanner,
} from "../../components/searcher/semantic.tsx";

export interface DocumentHistoryDialogProps {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    onLoadVersions: () => Promise<DocumentVersionDto[]>;
    onRestoreVersion: (version: number) => Promise<boolean>;
    isDirty: boolean;
    onSaveDirtyFirst: () => Promise<boolean>;
}

const REASON_LABELS: Record<string, string> = {
    manual: "手动保存",
    snapshot: "自动保存",
    conflict_resolution: "处理冲突",
    restore: "版本恢复",
    system: "系统保存",
};

export function DocumentHistoryDialog({
    open,
    onOpenChange,
    onLoadVersions,
    onRestoreVersion,
    isDirty,
    onSaveDirtyFirst,
}: DocumentHistoryDialogProps) {
    const [versions, setVersions] = useState<DocumentVersionDto[]>([]);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [selectedVersion, setSelectedVersion] = useState<
        DocumentVersionDto | null
    >(null);
    const [restoring, setRestoring] = useState(false);
    const onLoadVersionsRef = useRef(onLoadVersions);
    onLoadVersionsRef.current = onLoadVersions;

    useEffect(() => {
        if (!open) {
            setSelectedVersion(null);
            return;
        }
        let cancelled = false;
        setLoading(true);
        setError(null);
        onLoadVersionsRef.current()
            .then((list) => {
                if (cancelled) return;
                const sorted = [...list].sort((a, b) => b.version - a.version);
                setVersions(sorted);
                setSelectedVersion((prev) =>
                    (prev &&
                        sorted.find((v) =>
                            v.id === prev.id || v.version === prev.version
                        )) || sorted[0] || null
                );
            })
            .catch((err) => {
                if (!cancelled) {
                    setError(
                        err instanceof Error ? err.message : "获取版本历史失败",
                    );
                }
            })
            .finally(() => {
                if (!cancelled) setLoading(false);
            });
        return () => {
            cancelled = true;
        };
    }, [open]);

    const handleRestore = async (version: DocumentVersionDto) => {
        setRestoring(true);
        setError(null);
        try {
            if (isDirty && !await onSaveDirtyFirst()) {
                setError("当前修改保存失败，已取消恢复");
                return;
            }
            if (await onRestoreVersion(version.version)) onOpenChange(false);
            else setError("恢复失败，请重试");
        } catch (err) {
            setError(
                err instanceof Error ? err.message : "恢复失败，请重试",
            );
        } finally {
            setRestoring(false);
        }
    };

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent className="document-history-dialog flex flex-col gap-[var(--space-4)] overflow-hidden">
                <DialogHeader>
                    <DialogTitle>历史版本</DialogTitle>
                </DialogHeader>
                {error && (
                    <StatusBanner tone="error" density="compact">
                        {error}
                    </StatusBanner>
                )}
                <div className="document-history-body flex min-h-0 flex-1 flex-col gap-[var(--space-4)]">
                    <div className="document-history-list-pane flex min-h-0 flex-col gap-2">
                        {loading
                            ? (
                                <LoadingState density="compact">
                                    加载中…
                                </LoadingState>
                            )
                            : (
                                <div className="document-history-versions -m-1 flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto p-1">
                                    {versions.length === 0
                                        ? (
                                            <p className="m-0 py-[var(--space-4)] text-center text-[length:var(--font-body-size)] leading-[var(--font-body-line-height)] text-[var(--muted)]">
                                                暂无版本
                                            </p>
                                        )
                                        : versions.map((ver) => {
                                            const selected =
                                                selectedVersion?.id === ver.id;
                                            return (
                                                <Button
                                                    key={ver.id}
                                                    type="button"
                                                    variant={selected
                                                        ? "outline"
                                                        : "ghost"}
                                                    aria-pressed={selected}
                                                    className="document-history-version flex-col items-stretch justify-center gap-0 py-2 text-start"
                                                    onClick={() =>
                                                        setSelectedVersion(ver)}
                                                >
                                                    <span className="flex items-center justify-between gap-2 tabular-nums">
                                                        <span>
                                                            #{ver.version}
                                                        </span>
                                                        <span className="text-[length:var(--font-metadata-size)] leading-[var(--font-metadata-line-height)] font-normal text-[var(--muted)]">
                                                            {REASON_LABELS[
                                                                ver.reason
                                                            ] ?? ver.reason}
                                                        </span>
                                                    </span>
                                                    <span className="text-[length:var(--font-metadata-size)] leading-[var(--font-metadata-line-height)] font-normal text-[var(--muted)] tabular-nums">
                                                        {new Date(ver.createdAt)
                                                            .toLocaleString(
                                                                "zh-CN",
                                                                {
                                                                    month:
                                                                        "2-digit",
                                                                    day: "2-digit",
                                                                    hour:
                                                                        "2-digit",
                                                                    minute:
                                                                        "2-digit",
                                                                },
                                                            )}
                                                    </span>
                                                </Button>
                                            );
                                        })}
                                </div>
                            )}
                    </div>
                    {selectedVersion && (
                        <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-2">
                            <div className="flex items-start justify-between gap-[var(--space-3)]">
                                <div className="flex min-w-0 flex-col">
                                    <h4 className="m-0 wrap-anywhere text-[length:var(--font-body-size)] leading-[var(--font-body-line-height)] font-medium text-[var(--foreground)]">
                                        {selectedVersion.title || "无标题文档"}
                                    </h4>
                                    <span className="text-[length:var(--font-metadata-size)] leading-[var(--font-metadata-line-height)] text-[var(--muted)] tabular-nums">
                                        #{selectedVersion.version} ·{" "}
                                        {new Date(selectedVersion.createdAt)
                                            .toLocaleString("zh-CN")}
                                    </span>
                                </div>
                                <Button
                                    type="button"
                                    variant="default"
                                    size="sm"
                                    disabled={restoring}
                                    onClick={() =>
                                        void handleRestore(selectedVersion)}
                                >
                                    {restoring ? "恢复中…" : "恢复"}
                                </Button>
                            </div>
                            <div className="min-h-0 flex-1 overflow-y-auto rounded-[var(--control-radius)] border border-[var(--border-subtle)] bg-[var(--surface-code-well)] p-[var(--space-3)]">
                                <pre className="m-0 font-[family-name:var(--font-mono)] text-[length:var(--font-code-size)] leading-[var(--font-code-line-height)] wrap-anywhere whitespace-pre-wrap text-[var(--foreground)]">
                                    {selectedVersion.body || "无正文"}
                                </pre>
                            </div>
                        </div>
                    )}
                </div>
                <DialogFooter>
                    <DialogClose
                        render={<Button type="button" variant="outline" />}
                    >
                        关闭
                    </DialogClose>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
