import { useState } from "react";
import { Button } from "../../components/ui/button.tsx";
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
import type { useConversationDraft } from "./useConversationDraft.ts";
import type { DraftRecord } from "./draft-store.ts";
import "./draft-actions.css";

type Draft = ReturnType<typeof useConversationDraft>;
function preview(record: DraftRecord) {
    return (
        record.text.trim().slice(0, 64) ||
        (record.attachments ? "附件需重选" : "引用")
    );
}
export function DraftNotice({
    draft: d,
    mode = "all",
    onClear,
}: {
    draft: Draft;
    mode?: "all" | "action" | "status";
    onClear?: () => void;
}) {
    const [confirm, setConfirm] = useState<DraftRecord | null>(null);
    const conflict = d.versions.length > (d.current ? 1 : 0);
    if (mode === "action") {
        if (!d.current || conflict) return null;
        return (
            <Button
                variant="ghost"
                size="sm"
                type="button"
                data-ask-action="clear-draft"
                disabled={d.pending}
                onClick={() => {
                    d.clear();
                    onClear?.();
                }}
            >
                {d.pending ? "等待发送确认，暂不能清除草稿" : "清除草稿"}
            </Button>
        );
    }
    return (
        <div className="ask-draft-notice">
            {d.failed && (
                <span role="status">
                    {d.protectedDrafts
                        ? "检测到疑似密钥，相关草稿仅在此窗口保留"
                        : "无法保存到本机，请复制草稿后再离开"}
                </span>
            )}
            {d.canUndoClear && (
                <span role="status">
                    草稿已清除
                    <Button type="button" variant="ghost" size="sm" data-ask-action="undo-clear-draft" onClick={d.undoClear}>
                        撤销
                    </Button>
                </span>
            )}
            {d.invalid && (
                <span role="alert">部分引用已失效，请重新选择。</span>
            )}
            {d.missing && (
                <span role="alert">
                    附件未保存，请重新选择。
                    <Button variant="ghost" size="sm" type="button" onClick={d.dismissMissing}>
                        移除附件提示
                    </Button>
                </span>
            )}
            {conflict && (
                <details open>
                    <summary>{d.pending ? "正在确认发送，稍后再选择草稿版本" : "有其他草稿，请选择保留的版本"}</summary>
                    {d.versions.map((r) => (
                        <Button variant="ghost" size="sm"
                            key={r.revision}
                            type="button"
                            disabled={d.pending}
                            onClick={() => setConfirm(r)}
                        >
                            {r.revision === d.current?.revision
                                ? "当前 · "
                                : ""}
                            {new Date(r.savedAt).toLocaleString("zh-CN", { dateStyle: "medium", timeStyle: "short" })} ·{" "}
                            {preview(r)}
                        </Button>
                    ))}
                </details>
            )}
            {d.alternatives.length > 0 && (
                <details>
                    <summary>其他新对话草稿（{d.alternatives.length}）</summary>
                    {d.alternatives.map((r) => (
                        <Button variant="ghost" size="sm"
                            key={r.revision}
                            type="button"
                            onClick={() => d.choose(r)}
                        >
                            {d.orphanedSpace(r) && "空间不可用，改为独立对话 · "}
                            {preview(r)}
                        </Button>
                    ))}
                </details>
            )}
            {mode === "all" && d.current && !conflict && (
                <Button variant="ghost" size="sm" type="button" data-ask-action="clear-draft" disabled={d.pending} onClick={() => {
                    d.clear();
                    onClear?.();
                }}>
                    {d.pending ? "等待发送确认，暂不能清除草稿" : "清除草稿"}
                </Button>
            )}
            <AlertDialog
                open={!!confirm}
                onOpenChange={(open) => {
                    if (!open) setConfirm(null);
                }}
            >
                <AlertDialogContent>
                    <AlertDialogHeader>
                        <AlertDialogTitle>
                            只保留这个版本？
                        </AlertDialogTitle>
                        <AlertDialogDescription>
                            其他冲突版本将被清除。
                        </AlertDialogDescription>
                    </AlertDialogHeader>
                    {confirm && (
                        <pre className="ask-draft-preview">{confirm.text}</pre>
                    )}
                    <AlertDialogFooter>
                        <AlertDialogCancel>取消</AlertDialogCancel>
                        <AlertDialogAction
                            disabled={d.pending}
                            onClick={() => {
                                if (confirm) d.choose(confirm);
                                setConfirm(null);
                            }}
                        >
                            保留此版本
                        </AlertDialogAction>
                    </AlertDialogFooter>
                </AlertDialogContent>
            </AlertDialog>
        </div>
    );
}
