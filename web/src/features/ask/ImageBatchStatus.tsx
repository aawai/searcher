import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { TaskSnapshot } from "@shared/ai/tasks.ts";
import { Button } from "../../components/ui/button.tsx";
import { AccountContext } from "../../app/confirmed-account.tsx";
import { api, ApiError } from "../../lib/api.ts";
import { useCommittedRef } from "../../lib/use-committed-ref.ts";
import { useAiScope } from "./ai-access.tsx";
import { sanitizeFailureReason } from "./assistant-message-adapter.ts";
import { imageBatchEvidence, imageCells, imageTask, projectImageBatch, type ImageBatch, type ImageEvidenceCell } from "./image-batch.ts";
import type { AskSession } from "./useAskSession.ts";
import type { ConversationFullData } from "./types.ts";
import { conversationUrl } from "./useConversationView.ts";
import "./image-results.css";

interface Batches {
    byId: Map<string, ImageBatch>;
    unresolved: boolean;
    blockProposalsThrough: number;
    checkProposalsThrough: number;
    historyState?: "checking" | "failed";
    checkHistory: (since: number) => void;
    revoked: ReadonlySet<string>;
    verify: AskSession["tasks"]["verify"];
    recovering: ReadonlySet<string>;
    cancelling: ReadonlySet<string>;
}
const Images = createContext<Batches | null>(null);
export function useImageBatches() {
    return useContext(Images);
}

interface HistoryTurn {
    id: string;
    messageId: string;
    createdAt: number;
    uncertain?: boolean;
    cells: ImageEvidenceCell[];
}

function historyState(turn: HistoryTurn, tasks: AskSession["tasks"], snapshots: Map<string, TaskSnapshot>) {
    const { id, messageId, cells, uncertain } = turn;
    if (tasks.revokedImageIds.has(id) || tasks.revokedImageIds.has(messageId) || tasks.recoveringImageIds.has(id)) return "blocked";
    const task = snapshots.get(id);
    const batch = imageBatchEvidence(id, cells, task, uncertain);
    if (batch.active || batch.unknown || batch.expired) return "blocked";
    if (!batch.syncing) return "ready";
    return task || cells.some(cell => cell.type === "image-pending") ? "refresh" : "missing";
}

function historyTurns(data: ConversationFullData, reading: { conversation?: string | null; revision?: number; messages: AskSession["messages"] }) {
    const { conversation, revision, messages } = reading;
    if (data.conversation.id !== conversation || data.conversation.revision !== revision) return;
    const missing = new Set(messages.filter(m => m.unloaded && m.role === "assistant" &&
        m.conversationId === conversation && !m.sideThreadId).map(m => m.id));
    const loaded = new Set(messages.filter(m => !m.unloaded).map(m => m.id));
    const turns: HistoryTurn[] = [];
    for (const m of data.messages) {
        if (m.conversationId !== conversation || m.role !== "assistant" || m.sideThreadId || loaded.has(m.id)) continue;
        if (m.unloaded) return;
        missing.delete(m.id);
        const cells = imageCells(m);
        if (!cells?.length) continue;
        turns.push({ id: cells.find(cell => cell.type !== "image-deleted")?.taskId ?? m.id,
            messageId: m.id, createdAt: m.createdAt, uncertain: m.uncertainOutcome,
            cells: cells.map(cell => cell.type === "image-deleted" ? cell : {
                type: cell.type, taskId: cell.taskId, position: cell.position, uncertain: cell.type === "image-failed" && cell.uncertain,
            }) });
    }
    if (!missing.size) return turns;
}

export function ImageBatchProvider({ session, children }: { session: AskSession; children: ReactNode }) {
    const { messages, tasks } = session;
    const conversation = session.conversation?.id ?? session.adoptingImage;
    const intent = session.studio?.pending?.taskId;
    const owner = useContext(AccountContext)?.owner;
    const scope = useAiScope();
    const revision = session.conversation?.revision;
    const reading = useMemo(() => ({ messages, conversation, owner, scope, revision }), [messages, conversation, owner, scope, revision]);
    const [history, setHistory] = useState<{ reading: typeof reading; state: "checking" | "failed" | "ready"; turns?: HistoryTurn[] }>();
    const result = history?.reading === reading ? history : undefined;
    const snapshots = useMemo(() => {
        const latest = new Map<string, TaskSnapshot>();
        if (!tasks) return latest;
        for (const task of tasks.tasks) {
            if (!imageTask(task) || task.conversationId !== conversation || tasks.revokedImageIds.has(task.taskId)) continue;
            const last = latest.get(task.taskId);
            if (!last || task.generation > last.generation || (task.generation === last.generation && task.seq > last.seq)) {
                latest.set(task.taskId, task);
            }
        }
        return latest;
    }, [conversation, tasks?.tasks, tasks?.revokedImageIds]);
    const current = useCommittedRef({ tasks, snapshots });
    const request = useRef<AbortController | null>(null);
    useLayoutEffect(() => () => { request.current?.abort(); request.current = null; }, [reading]);
    const batches = useMemo(() => {
        if (!tasks || (!conversation && !intent)) return null;
        const revoked = tasks.revokedImageIds;
        const byId = new Map<string, ImageBatch>();
        // An image turn attaches to the current leaf or edited image, not the proposal.
        // Without an intent key only later proposals are provably independent.
        let blockProposalsThrough = -Infinity;
        let checkProposalsThrough = -Infinity;
        let unloadedThrough = -Infinity;
        const missing = new Map<string, HistoryTurn>();
        for (const message of messages) {
            if (message.role !== "assistant" || message.conversationId !== conversation) continue;
            if (message.unloaded) {
                if (!message.sideThreadId) unloadedThrough = Math.max(unloadedThrough, message.createdAt);
                continue;
            }
            const cells = imageCells(message);
            if (!cells?.length) continue;
            const id = cells.find(cell => cell.type !== "image-deleted")?.taskId ?? message.id;
            const hidden = revoked.has(id) || revoked.has(message.id);
            const batch = hidden ? undefined : projectImageBatch(id, cells, snapshots.get(id), message.uncertainOutcome);
            if (batch) byId.set(id, batch);
            if (batch?.syncing && !batch.task && !tasks.recoveringImageIds.has(id) && !cells.some(cell => cell.type === "image-pending")) {
                checkProposalsThrough = Math.max(checkProposalsThrough, message.createdAt);
                missing.set(id, { id, messageId: message.id, createdAt: message.createdAt, cells, uncertain: message.uncertainOutcome });
            } else if (!batch || batch.unknown || batch.syncing || batch.active || tasks.recoveringImageIds.has(id)) {
                blockProposalsThrough = Math.max(blockProposalsThrough, message.createdAt);
            }
        }
        if (result?.turns) {
            for (const turn of result.turns) {
                const state = historyState(turn, tasks, snapshots);
                if (state === "blocked") blockProposalsThrough = Math.max(blockProposalsThrough, turn.createdAt);
                else if (state !== "ready") checkProposalsThrough = Math.max(checkProposalsThrough, turn.createdAt);
                if (state === "missing") missing.set(turn.id, turn);
            }
        } else checkProposalsThrough = Math.max(checkProposalsThrough, unloadedThrough);
        for (const [id, task] of snapshots) {
            if (!byId.has(id)) byId.set(id, projectImageBatch(id, [], task));
        }
        for (const id of tasks.recoveringImageIds) {
            if (!byId.has(id) && !revoked.has(id)) byId.set(id, projectImageBatch(id, []));
        }
        if (intent && !byId.has(intent) && !revoked.has(intent)) byId.set(intent, projectImageBatch(intent, [], undefined, true));
        let unresolved = tasks.recoveringImageIds.size > 0;
        for (const batch of byId.values()) {
            if (!batch.unknown && !batch.active && !tasks.recoveringImageIds.has(batch.id)) continue;
            unresolved = true;
            if (!batch.cells.length)
                blockProposalsThrough = Math.max(blockProposalsThrough, batch.task?.createdAt ?? Infinity);
        }
        async function checkHistory(since: number) {
            if (!conversation || request.current) return;
            const ctl = new AbortController();
            request.current = ctl;
            let turns = result?.turns;
            setHistory({ reading, state: "checking", turns });
            try {
                const needed = new Map<string, HistoryTurn>();
                for (const [id, turn] of missing) if (turn.createdAt >= since) needed.set(id, turn);
                if (since <= unloadedThrough && (!turns || !needed.size)) {
                    const data = await api<ConversationFullData>(conversationUrl(conversation), { expectedUserId: owner, signal: ctl.signal });
                    if (ctl.signal.aborted) return;
                    turns = historyTurns(data, reading);
                    if (!turns) {
                        setHistory({ reading, state: "failed" });
                        return;
                    }
                    for (const turn of turns) {
                        if (turn.createdAt < since) continue;
                        const state = historyState(turn, current.current.tasks, current.current.snapshots);
                        if (state === "blocked" || state === "refresh") {
                            needed.clear();
                            break;
                        }
                        if (state === "missing") needed.set(turn.id, turn);
                    }
                }
                // Verify only missing failures after this proposal. The observer owns
                // ordering and access; never use a promise result to authorize a click.
                for (const [id, turn] of needed) {
                    const { tasks, snapshots } = current.current;
                    const state = historyState(turn, tasks, snapshots);
                    if (state === "ready") continue;
                    if (state !== "missing") break;
                    const task = await tasks.verify(id, "image");
                    if (ctl.signal.aborted) return;
                    if (task.conversationId !== conversation || task.taskId !== id || !imageTask(task)) {
                        setHistory({ reading, state: "failed", turns });
                        return;
                    }
                    if (!imageBatchEvidence(id, turn.cells, task, turn.uncertain).settled) break;
                }
                setHistory({ reading, state: "ready", turns });
            } catch {
                if (!ctl.signal.aborted) setHistory({ reading, state: "failed", turns });
            } finally {
                if (request.current === ctl) request.current = null;
            }
        }
        return { byId, unresolved, blockProposalsThrough, checkProposalsThrough,
            historyState: result?.state === "ready" ? undefined : result?.state,
            checkHistory,
            revoked, verify: tasks.verify, recovering: tasks.recoveringImageIds, cancelling: tasks.cancellingIds };
    }, [conversation, intent, messages, result, reading, owner, current, snapshots, tasks?.recoveringImageIds, tasks?.revokedImageIds, tasks?.cancellingIds, tasks?.verify]);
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
    const recovered = session.studio?.draft?.initial.recoveredTaskId === id;
    useEffect(() => {
        if (recovered) setDismissed(true);
    }, [recovered]);
    if ((dismissed || recovered) && beforeStart) return null;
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
        {canRecover && <Button size="sm" data-ask-action="recover-image-draft" onClick={() => session.recoverImage(id)}>恢复图片草稿</Button>}
        {beforeStart && <Button size="sm" variant="ghost" aria-label="关闭图片任务提示" onClick={() => setDismissed(true)}>关闭</Button>}
    </div>;
}

export function ImageBatchStatus({ session }: { session: AskSession }) {
    const batches = useImageBatches();
    const scope = useAiScope();
    if (!batches) return null;
    const rows = [];
    for (const batch of batches.byId.values()) {
        if (!batch.active && session.studio?.editing && !session.view.side && session.studio.pending?.taskId === batch.id) continue;
        if (batch.active || batch.unknown || batch.beforeStart || session.tasks.recoveringImageIds.has(batch.id) ||
            (batch.syncing && (batch.task || batch.cells.some(cell => cell.type === "image-pending")))) {
            rows.push(<BatchRow key={`${scope}:${session.conversation?.id ?? session.adoptingImage}:${batch.id}`} batch={batch} session={session} />);
        }
    }
    return rows.length ? <div className="image-batches">{rows}</div> : null;
}
