import { type ReactNode, useEffect, useState } from "react";
import { ChevronDown } from "lucide-react";
import {
    AlertDialog,
    AlertDialogAction,
    AlertDialogCancel,
    AlertDialogContent,
    AlertDialogDescription,
    AlertDialogFooter,
    AlertDialogHeader,
    AlertDialogTitle,
} from "../ui/alert-dialog.tsx";
import {
    Dialog,
    DialogContent,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from "../ui/dialog.tsx";
import { Button } from "../ui/button.tsx";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "../ui/tabs.tsx";
import { StatusBanner } from "./semantic.tsx";

export interface ConflictDialogProps {
    open: boolean;
    serverVersion:
        | { title?: string | null; body: string; version: number }
        | null;
    localTitle: string;
    localBody: string;
    onResolve: (choice: "server" | "local" | "new") => Promise<void>;
    /** 暂不处理：关闭弹窗并保留编辑状态，冲突仍待解决。 */
    onDismiss: () => void;
    mergeContent?: ReactNode;
    onMerge?: () => Promise<void>;
}

type ConflictChoice = "server" | "local" | "new";

type ConfirmKind = "server" | "local" | "merge";

const DESTRUCTIVE_CONFIRM: Record<ConfirmKind, string> = {
    server: "将丢弃你的本地修改，改用云端版本。此操作无法撤销。",
    local: "将用你的本地修改覆盖云端版本，其他设备或窗口的更新会被替换。",
    merge: "将用合并后的内容覆盖云端版本，此操作无法撤销。",
};

function ConflictSnapshot({
    version,
    title,
    body,
}: {
    version?: number | string;
    title?: string | null;
    body?: string;
}) {
    return (
        <>
            {version !== undefined && (
                <span className="conflict-label">版本 #{version}</span>
            )}
            <div className="conflict-field">
                <span className="conflict-label">标题</span>
                <p className="conflict-value">{title || "无标题笔记"}</p>
            </div>
            <div className="conflict-field">
                <span className="conflict-label">正文</span>
                <pre className="conflict-preview">{body || "（正文为空）"}</pre>
            </div>
        </>
    );
}

export function ConflictDialog({
    open,
    serverVersion,
    localTitle,
    localBody,
    onResolve,
    onDismiss,
    mergeContent,
    onMerge,
}: ConflictDialogProps) {
    const [submittingChoice, setSubmittingChoice] = useState<
        ConflictChoice | null
    >(null);
    const [confirming, setConfirming] = useState<ConfirmKind | null>(null);
    const [mergeExpanded, setMergeExpanded] = useState(false);
    const [error, setError] = useState("");

    useEffect(() => {
        if (!open) setMergeExpanded(false);
    }, [open]);

    const handleChoice = async (choice: ConflictChoice | "merge") => {
        setError("");
        setConfirming(null);
        try {
            setSubmittingChoice(choice === "merge" ? "local" : choice);
            if (choice === "merge") await onMerge?.();
            else await onResolve(choice);
        } catch (err) {
            const reason = err instanceof Error && err.message
                ? err.message
                : "未知错误";
            setError(
                `处理冲突失败：${reason}。你的本地修改仍保留在编辑器中。`,
            );
        } finally {
            setSubmittingChoice(null);
        }
    };

    const busy = submittingChoice !== null;
    const isServerConfirm = confirming === "server";

    return (
        <Dialog
            open={open}
            onOpenChange={(next) => {
                if (next || busy) return;
                setConfirming(null);
                onDismiss();
            }}
        >
            <DialogContent className="conflict-dialog" size="wide" scrollable>
                <DialogHeader>
                    <DialogTitle>发现版本冲突</DialogTitle>
                </DialogHeader>

                <div className="conflict-body">
                    <Tabs defaultValue="local" className="conflict-tabs">
                        <TabsList className="conflict-tabs-list">
                            <TabsTrigger value="local">本地修改</TabsTrigger>
                            <TabsTrigger value="server">云端版本</TabsTrigger>
                        </TabsList>

                        <div className="conflict-compare-grid">
                            <TabsContent
                                value="local"
                                keepMounted
                                className="conflict-panel conflict-panel--local"
                            >
                                <div className="conflict-panel-heading">
                                    本地修改
                                </div>
                                <ConflictSnapshot
                                    title={localTitle}
                                    body={localBody}
                                />
                            </TabsContent>

                            <TabsContent
                                value="server"
                                keepMounted
                                className="conflict-panel conflict-panel--server"
                            >
                                <div className="conflict-panel-heading">
                                    云端版本
                                </div>
                                <ConflictSnapshot
                                    version={serverVersion?.version ?? "?"}
                                    title={serverVersion?.title}
                                    body={serverVersion?.body}
                                />
                            </TabsContent>
                        </div>
                    </Tabs>
                    {mergeContent && (
                        <div
                            className="conflict-merge"
                            data-expanded={String(mergeExpanded)}
                        >
                            <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                className="conflict-merge-toggle"
                                aria-expanded={mergeExpanded}
                                onClick={() =>
                                    setMergeExpanded((prev) => !prev)}
                            >
                                <span>
                                    {mergeExpanded
                                        ? "收起手动合并"
                                        : "手动合并"}
                                </span>
                                <ChevronDown
                                    size="1em"
                                    className="icon-sm conflict-merge-chevron"
                                    aria-hidden="true"
                                />
                            </Button>
                            {mergeExpanded && (
                                <div className="conflict-merge-body">
                                    {mergeContent}
                                    {onMerge && (
                                        <div className="conflict-merge-actions">
                                            <Button
                                                type="button"
                                                variant="outline"
                                                disabled={busy}
                                                onClick={() =>
                                                    setConfirming("merge")}
                                            >
                                                保存合并内容
                                            </Button>
                                        </div>
                                    )}
                                </div>
                            )}
                        </div>
                    )}
                </div>

                {error && (
                    <StatusBanner tone="error" density="compact">
                        {error}
                    </StatusBanner>
                )}

                <DialogFooter bordered className="conflict-actions">
                    <Button
                        type="button"
                        variant="ghost"
                        disabled={busy}
                        onClick={() => {
                            if (!busy) onDismiss();
                        }}
                    >
                        暂不处理
                    </Button>
                    <Button
                        type="button"
                        variant="outline"
                        disabled={busy}
                        onClick={() => setConfirming("server")}
                    >
                        用云端版本
                    </Button>
                    <Button
                        type="button"
                        variant="outline"
                        disabled={busy}
                        onClick={() => setConfirming("local")}
                    >
                        用本地修改
                    </Button>
                    <Button
                        type="button"
                        variant="default"
                        className="conflict-action-primary"
                        disabled={busy}
                        onClick={() => void handleChoice("new")}
                    >
                        {submittingChoice === "new"
                            ? "创建中…"
                            : "保留两份（另存副本）"}
                    </Button>
                </DialogFooter>
            </DialogContent>
            <AlertDialog
                open={confirming !== null}
                onOpenChange={(next) => {
                    if (!next && !busy) setConfirming(null);
                }}
            >
                <AlertDialogContent>
                    {confirming && (
                        <>
                            <AlertDialogHeader>
                                <AlertDialogTitle>
                                    {isServerConfirm
                                        ? "用云端版本？"
                                        : "覆盖云端版本？"}
                                </AlertDialogTitle>
                                <AlertDialogDescription>
                                    {DESTRUCTIVE_CONFIRM[confirming]}
                                </AlertDialogDescription>
                            </AlertDialogHeader>
                            <AlertDialogFooter>
                                <AlertDialogCancel>返回</AlertDialogCancel>
                                <AlertDialogAction
                                    type="button"
                                    disabled={busy}
                                    data-agent-confirm={isServerConfirm
                                        ? "使用云端版本并覆盖当前本地修改"
                                        : "覆盖云端版本"}
                                    onClick={() =>
                                        void handleChoice(confirming)}
                                >
                                    {isServerConfirm
                                        ? "确认用云端版本"
                                        : "确认覆盖云端"}
                                </AlertDialogAction>
                            </AlertDialogFooter>
                        </>
                    )}
                </AlertDialogContent>
            </AlertDialog>
        </Dialog>
    );
}
