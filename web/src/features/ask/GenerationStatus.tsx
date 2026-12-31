import { createContext, useContext, useLayoutEffect, useRef, useState } from "react";
import type { AiMessageDto } from "./types.ts";
import { X } from "lucide-react";
import type { TaskSnapshot } from "@shared/ai/tasks.ts";
import { StatusBanner } from "../../components/searcher/semantic.tsx";
import { Button } from "../../components/ui/button.tsx";
import { api } from "../../lib/api.ts";
import { useCommittedRef } from "../../lib/use-committed-ref.ts";
import type { ChatTaskState } from "./useChatTasks.ts";
import { sanitizeFailureReason } from "./assistant-message-adapter.ts";

export const UncertainMessages = createContext<ReadonlySet<string> | undefined>(undefined);

export function useGenerationNotice(message?: AiMessageDto | null) {
    const live = useContext(UncertainMessages);
    if (!message || message.role !== "assistant" || message.parts?.some((part) =>
        part.type === "image-result" || part.type === "image-failed" || part.type === "image-pending")) return;
    if (message.uncertainOutcome || live?.has(message.id))
        return { status: "unknown", label: "结果未知，可能已计费" } as const;
    if ((message.status === "interrupted" || message.status === "failed" || message.context?.verification === "partial") &&
        message.parts?.some((part) => part.type === "research-report"))
        return { status: "partial", label: "部分研究报告，请查看报告中的资料缺口" } as const;
}

export function RestrictedGenerations({ state, onStopped }: { state: ChatTaskState; onStopped?: (id: string) => void }) {
    const [failed, setFailed] = useState<ReadonlySet<string>>(() => new Set());
    if (!state.controls.length) return null;
    const needsCheck = state.controls.some(({ taskId }) => failed.has(taskId) && state.cancellingIds.has(taskId));
    return <StatusBanner className="ask-generation-status" tone="warning" density="compact">
        <span>{needsCheck ? "未能确认停止，请刷新核实。" : "部分回答的内容已不可查看，仍可停止生成。"}</span>
        {state.controls.map(({ taskId, status }, index) => {
            const pending = state.cancellingIds.has(taskId);
            const refresh = pending && failed.has(taskId);
            return <Button key={taskId} variant={refresh ? "ghost" : "ghost-danger"} size="sm" disabled={pending && !refresh}
                data-ask-action={refresh ? "refresh-control" : "cancel-task"} onClick={async () => {
                    if (refresh) return state.invalidateTask(taskId, "manual");
                    setFailed((old) => {
                        if (!old.has(taskId)) return old;
                        const next = new Set(old);
                        next.delete(taskId);
                        return next;
                    });
                    try {
                        if (await state.cancel(taskId)) onStopped?.(taskId);
                    }
                    catch { setFailed((old) => new Set(old).add(taskId)); }
                }}>
                {refresh ? "刷新核实" : pending ? "正在停止…" : status === "queued" ? "取消等待" : "停止"}
                {state.controls.length > 1 && ` ${index + 1}`}
            </Button>;
        })}
    </StatusBanner>;
}

interface StatusProps {
    owner: string | null;
    conversationId: string | null;
    state: ChatTaskState;
    draftIdentity?: string;
    onResearch?: (taskId: string) => void;
    onRecover: (text: string) => void;
}

export function uncertainOutcome(task: TaskSnapshot) {
    return task.status === "unknown" || task.attempts.some((attempt) =>
        attempt.status === "unknown" || attempt.receiptConflict);
}

export function GenerationStatus({ state, owner, conversationId, draftIdentity, onRecover, onResearch }: StatusProps) {
    const recover = useCommittedRef(onRecover);
    const [dismissed, setDismissed] = useState<Set<string>>(() => new Set());
    const [recovering, setRecovering] = useState(false);
    const [error, setError] = useState("");
    const pending = useRef<AbortController | null>(null);
    let unresolved: TaskSnapshot | undefined;
    let failed: TaskSnapshot | undefined;
    let lastSuccess = -Infinity;
    for (const item of state.tasks) {
        if (dismissed.has(item.taskId) || item.kind === "image-generation" || item.kind === "image-editing") continue;
        if (item.kind === "research" && !onResearch) continue;
        if (conversationId === null && item.status === "succeeded") {
            lastSuccess = Math.max(lastSuccess, item.updatedAt);
            continue;
        }
        if (item.conversationId !== conversationId) continue;
        if (uncertainOutcome(item)) {
            if (!unresolved || item.updatedAt > unresolved.updatedAt) unresolved = item;
        } else if (item.status === "succeeded") lastSuccess = Math.max(lastSuccess, item.updatedAt);
        else if (item.status === "failed" || (item.kind === "chat" && item.status === "partial")) {
            if (!failed || item.updatedAt > failed.updatedAt) failed = item;
        }
    }
    const task = unresolved ?? (failed && failed.updatedAt > lastSuccess ? failed : undefined);
    useLayoutEffect(() => {
        setRecovering(false);
        setError("");
        return () => pending.current?.abort();
    }, [owner, conversationId, draftIdentity, task?.taskId, task?.generation, task?.seq]);
    if (!owner) return null;
    const errorBanner = state.error ? (
        <StatusBanner tone="warning" density="compact" className="ask-generation-status">
            <span>{state.error}</span>
            <Button variant="ghost" size="sm" data-ask-action="refresh-progress" onClick={state.refresh}>刷新进度</Button>
        </StatusBanner>
    ) : null;
    if (!task) return errorBanner;
    const uncertain = !!unresolved;
    const { taskId, expiresAt } = task;
    const dismiss = () => setDismissed((old) => new Set(old).add(taskId));
    return <>
        <StatusBanner tone={uncertain ? "warning" : "error"} density="compact" className="ask-generation-status">
            <span>{uncertain ? "结果未知，可能已计费。请先核实，不要重复发送。" :
                task.reason ? sanitizeFailureReason(task.reason) : "生成未完成。"}</span>
            {uncertain ? (
                <Button variant="ghost" size="sm" data-ask-action="verify-task" disabled={recovering}
                    onClick={async () => {
                        const request = new AbortController();
                        pending.current = request;
                        setRecovering(true);
                        setError("");
                        try {
                            const latest = await state.verify(taskId);
                            if (!request.signal.aborted && uncertainOutcome(latest)) setError("已核实，结果仍未知。");
                        } catch {
                            if (!request.signal.aborted) setError("暂时无法核实，请稍后再试。");
                        } finally {
                            if (!request.signal.aborted) setRecovering(false);
                        }
                    }}>{recovering ? "正在核实…" : "核实状态"}</Button>
            ) : task.kind === "chat" && (
                <Button variant="ghost" size="sm" disabled={recovering} data-ask-action="recover-question"
                    onClick={async () => {
                        const request = new AbortController();
                        pending.current = request;
                        setRecovering(true);
                        setError("");
                        try {
                            const { message } = await api<{ message: string }>(
                                "/api/ai/tasks/" + encodeURIComponent(taskId) + "/question",
                                { expectedUserId: owner, signal: request.signal },
                            );
                            if (request.signal.aborted) return;
                            if (expiresAt !== undefined && expiresAt <= Date.now()) return state.refresh();
                            if (!message) return setError("原问题只有附件，请重新选择附件。");
                            recover.current(message);
                            dismiss();
                        } catch {
                            if (!request.signal.aborted) setError("无法找回原问题，请核对访问权限和有效期。");
                        } finally {
                            if (!request.signal.aborted) setRecovering(false);
                        }
                    }}>
                    {recovering ? "正在找回…" : "找回原问题到草稿"}
                </Button>
            )}
            {task.kind === "research" && onResearch && (
                <Button variant="ghost" size="sm" data-ask-action="research-details" onClick={() => onResearch(taskId)}>研究详情</Button>
            )}
            {error && <span>{error}</span>}
            <Button variant="ghost" size="icon" data-ask-action="dismiss-generation" aria-label="关闭生成提示" onClick={dismiss}>
                <X aria-hidden="true" size="1em" />
            </Button>
        </StatusBanner>
        {errorBanner}
    </>;
}
