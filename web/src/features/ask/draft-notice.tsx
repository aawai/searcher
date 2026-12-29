import { useState } from "react";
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
export function DraftNotice({ draft: d }: { draft: Draft }) {
    const [confirm, setConfirm] = useState<"clear" | DraftRecord | null>(null);
    const conflict = d.versions.length > (d.current ? 1 : 0);
    return (
        <div className="ask-draft-notice">
            <span role="status">
                {d.temporary
                    ? "临时草稿仅在此窗口保留"
                    : d.protectedDrafts
                      ? "检测到疑似密钥，相关草稿仅在此窗口保留"
                      : d.failed
                        ? "无法保存到本机，请复制草稿后再离开"
                        : d.current
                          ? "草稿仅存本机，退出账户时清除"
                          : "草稿仅存本机"}
            </span>
            {d.invalid && (
                <span role="alert">部分引用已失效，请重新选择。</span>
            )}
            {d.missing && (
                <span role="alert">
                    附件未保存，请重新选择。
                    <button type="button" onClick={d.dismissMissing}>
                        移除附件提示
                    </button>
                </span>
            )}
            {conflict && (
                <details open>
                    <summary>有其他草稿，请选择保留的版本</summary>
                    {d.versions.map((r) => (
                        <button
                            key={r.revision}
                            type="button"
                            onClick={() => setConfirm(r)}
                        >
                            {r.revision === d.current?.revision
                                ? "当前 · "
                                : ""}
                            {new Date(r.savedAt).toLocaleString()} ·{" "}
                            {preview(r)}
                        </button>
                    ))}
                </details>
            )}
            {d.alternatives.length > 0 && (
                <details>
                    <summary>其他新对话草稿（{d.alternatives.length}）</summary>
                    {d.alternatives.map((r) => (
                        <button
                            key={r.revision}
                            type="button"
                            onClick={() => d.choose(r)}
                        >
                            {d.orphanedSpace(r) && "空间不可用，改为独立对话 · "}
                            {preview(r)}
                        </button>
                    ))}
                </details>
            )}
            {d.current && (
                <button type="button" onClick={() => setConfirm("clear")}>
                    清除草稿
                </button>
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
                            {confirm === "clear"
                                ? "清除此分支的草稿？"
                                : "只保留这个版本？"}
                        </AlertDialogTitle>
                        <AlertDialogDescription>
                            {confirm === "clear"
                                ? "本机此分支的所有草稿版本都会被清除。"
                                : "其他冲突版本将被清除。"}
                        </AlertDialogDescription>
                    </AlertDialogHeader>
                    {confirm && confirm !== "clear" && (
                        <pre className="ask-draft-preview">{confirm.text}</pre>
                    )}
                    <AlertDialogFooter>
                        <AlertDialogCancel>取消</AlertDialogCancel>
                        <AlertDialogAction
                            onClick={() => {
                                if (confirm === "clear") d.clear();
                                else if (confirm) d.choose(confirm);
                                setConfirm(null);
                            }}
                        >
                            {confirm === "clear" ? "清除" : "保留此版本"}
                        </AlertDialogAction>
                    </AlertDialogFooter>
                </AlertDialogContent>
            </AlertDialog>
        </div>
    );
}
