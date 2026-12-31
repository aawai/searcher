import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { TaskSnapshot } from "@shared/ai/tasks.ts";
import { Button } from "../../components/ui/button.tsx";
import { ApiError } from "../../lib/api.ts";
import { useCommittedRef } from "../../lib/use-committed-ref.ts";
import { useAiScope } from "./ai-access.tsx";
import { sanitizeFailureReason } from "./assistant-message-adapter.ts";
import { imageCells, imageTask, projectImageBatch, type ImageBatch } from "./image-batch.ts";
import type { AskSession } from "./useAskSession.ts";
import "./image-results.css";

interface Batches {
    byId: Map<string, ImageBatch>;
    unresolved: boolean;
    unverifiedParents: ReadonlySet<string>;
    revoked: ReadonlySet<string>;
    verify: AskSession["tasks"]["verify"];
    recovering: ReadonlySet<string>;
    cancelling: ReadonlySet<string>;
}
const Images = createContext<Batches | null>(null);
export function useImageBatches() {
    return useContext(Images);
}

export function ImageBatchProvider({ session, children }: { session: AskSession; children: ReactNode }) {
    const { messages, tasks } = session;
    const conversation = session.conversation?.id ?? session.adoptingImage;
    const intent = session.studio?.pending?.taskId;
    const batches = useMemo(() => {
        if (!tasks || (!conversation && !intent)) return null;
        const snapshots = new Map<string, TaskSnapshot>();
        const revoked = tasks.revokedImageIds;
        for (const task of tasks.tasks) {
            if (!imageTask(task) || task.conversationId !== conversation || revoked.has(task.taskId)) continue;
            const last = snapshots.get(task.taskId);
            if (!last || task.generation > last.generation || (task.generation === last.generation && task.seq > last.seq)) {
                snapshots.set(task.taskId, task);
            }
        }
        const byId = new Map<string, ImageBatch>();
        const unverifiedQuestions = new Set<string>();
        for (const message of messages) {
            if (message.role !== "assistant" || message.unloaded || message.conversationId !== conversation) continue;
            const cells = imageCells(message);
            if (!cells?.length) continue;
            const part = cells.find(cell => cell.type !== "image-deleted");
            const id = part?.taskId ?? message.id;
            const hidden = revoked.has(id) || revoked.has(message.id);
            const batch = hidden ? undefined : projectImageBatch(id, cells, snapshots.get(id), message.uncertainOutcome);
            if (message.parentMessageId && (!batch || batch.unknown || batch.syncing))
                unverifiedQuestions.add(message.parentMessageId);
            if (batch) byId.set(id, batch);
        }
        for (const [id, task] of snapshots) {
            if (!byId.has(id)) byId.set(id, projectImageBatch(id, [], task));
        }
        for (const id of tasks.recoveringImageIds) {
            if (!byId.has(id) && !revoked.has(id)) byId.set(id, projectImageBatch(id, []));
        }
        if (intent && !byId.has(intent) && !revoked.has(intent)) byId.set(intent, projectImageBatch(intent, [], undefined, true));
        // A reloaded proposal has no durable key. Don't offer a shortcut to
        // repeat an unverified charge from the turn that preceded it.
        const unverifiedParents = new Set<string>();
        if (unverifiedQuestions.size) {
            for (const message of messages) {
                if (message.parentMessageId && unverifiedQuestions.has(message.id))
                    unverifiedParents.add(message.parentMessageId);
            }
        }
        let unresolved = tasks.recoveringImageIds.size > 0;
        for (const batch of byId.values()) {
            if (batch.unknown || batch.active) { unresolved = true; break; }
        }
        return { byId, unresolved, unverifiedParents, revoked, verify: tasks.verify, recovering: tasks.recoveringImageIds, cancelling: tasks.cancellingIds };
    }, [conversation, intent, messages, tasks?.tasks, tasks?.recoveringImageIds, tasks?.revokedImageIds, tasks?.cancellingIds, tasks?.verify]);
    return <Images.Provider value={batches}>{children}</Images.Provider>;
}

export function imageReadFailure(error: unknown) {
    if (error instanceof ApiError && [401, 403, 404, 410].includes(error.code)) return "图片任务已不可用。";
    return error instanceof Error && error.message ? sanitizeFailureReason(error.message) : "暂时无法核实，请稍后再试。";
}

function progress(batch: ImageBatch, stopping: boolean) {
    const { task, generating, saved } = batch;
    if (batch.unknown) return "结果未知，可能已计费";
    if (batch.expired) return "任务记录已过期，无法核实。";
    if (batch.beforeStart) return task?.reason ? sanitizeFailureReason(task.reason) :
        task?.status === "cancelled" ? "图片任务已停止，尚未开始。" : "图片任务未启动。";
    if (stopping) return "正在停止";
    if (batch.syncing || !task) return saved ? `正在同步，已保存 ${saved} 张` : "正在同步";
    if (task.status === "queued") return "图片任务排队中";
    if (generating) return `正在生成第 ${generating} 张，共 ${batch.cells.length} 张`;
    if (batch.cells.length && !batch.cells.some(cell => cell.type === "image-pending")) return "正在确认图片结果";
    return saved ? `已保存 ${saved} 张，等待下一张` : "正在准备图片";
}

function BatchRow({ session, batch }: { session: AskSession; batch: ImageBatch }) {
    const { id, task, unknown, active, beforeStart, expired } = batch;
    const { tasks } = session;
    const [checking, setChecking] = useState(false);
    const [note, setNote] = useState("");
    const [cancelFailed, setCancelFailed] = useState(false);
    const [dismissed, setDismissed] = useState(false);
    const current = useCommittedRef(session);
    const stopping = tasks.cancellingIds.has(id) || task?.status === "cancel_requested";
    const canStop = active && !unknown && !expired && !stopping;
    const stopError = cancelFailed && !unknown && task?.status !== "cancel_requested";
    const canRecover = beforeStart && !expired && session.canRecoverImage(id);
    const conflict = batch.syncing && !!task && !expired && !!batch.cells.length;
    const refreshed = useRef<string | undefined>(undefined);
    const revision = `${task?.generation}:${task?.seq}`;
    // Checkpoint and conversation notifications travel separately. Coalesce a
    // short gap and re-read only once per conflicting revision, never per cell.
    useEffect(() => {
        if (!conflict || refreshed.current === revision) return;
        const timer = setTimeout(() => {
            refreshed.current = revision;
            const s = current.current;
            void s.tasks.verify(id, "image").then(() => {
                if (current.current.conversation?.id === s.conversation?.id) void current.current.view.refresh();
            }, error => setNote(imageReadFailure(error)));
        }, 600);
        return () => clearTimeout(timer);
    }, [current, id, conflict, revision]);
    async function verify() {
        setChecking(true);
        setNote("");
        try {
            const next = await tasks.verify(id, "image");
            if (next.taskId !== id || next.conversationId !== (session.conversation?.id ?? session.adoptingImage) || !imageTask(next)) {
                setNote("图片任务已不可用。");
                return;
            }
            setCancelFailed(false);
            setNote(next.seq === task?.seq && next.generation === task.generation ? "已核实，状态未变。" : "已核实任务状态。");
            if (current.current.conversation?.id === next.conversationId) void current.current.view.refresh();
        } catch (error) {
            setNote(imageReadFailure(error));
        } finally {
            setChecking(false);
        }
    }
    async function cancel() {
        setNote("");
        setCancelFailed(false);
        try {
            await tasks.cancel(id);
        } catch {
            setCancelFailed(true);
        }
    }
    if (dismissed && beforeStart) return null;
    const verifyOnly = unknown || (!active && !beforeStart) || (stopError && stopping);
    return <div className="image-batch" data-ask-image-batch={id}>
        <div role={unknown || stopError || beforeStart ? "alert" : "status"} aria-atomic="true">
            {progress(batch, stopping)}
            {stopError && <span>；{!canStop ? "停止未确认，请核实状态。" : "停止失败，已核实仍可停止。"}</span>}
            {note && <span> {note}</span>}
        </div>
        {canStop && <Button size="sm" variant="ghost-danger" data-ask-action="stop-image-batch"
            data-agent-confirm="停止本批生成" onClick={cancel}>停止本批生成</Button>}
        {verifyOnly && !expired && <Button size="sm" variant="ghost" disabled={checking}
            data-ask-action="verify-image-batch" onClick={verify}>{checking ? "正在核实" : "核实状态"}</Button>}
        {canRecover && <Button size="sm" data-ask-action="recover-image-draft" onClick={() => {
            session.recoverImage(id);
            setDismissed(true);
        }}>恢复图片草稿</Button>}
        {beforeStart && <Button size="sm" variant="ghost" aria-label="关闭图片任务提示" onClick={() => setDismissed(true)}>关闭</Button>}
    </div>;
}

export function ImageBatchStatus({ session }: { session: AskSession }) {
    const batches = useImageBatches();
    const scope = useAiScope();
    if (!batches) return null;
    const rows = [];
    for (const batch of batches.byId.values()) {
        if (session.studio?.editing && !session.view.side && session.studio.pending?.taskId === batch.id) continue;
        if (batch.active || batch.unknown || batch.beforeStart || session.tasks.recoveringImageIds.has(batch.id) ||
            (batch.syncing && (batch.task || batch.cells.some(cell => cell.type === "image-pending")))) {
            rows.push(<BatchRow key={`${scope}:${session.conversation?.id ?? session.adoptingImage}:${batch.id}`} batch={batch} session={session} />);
        }
    }
    return rows.length ? <div className="image-batches">{rows}</div> : null;
}
