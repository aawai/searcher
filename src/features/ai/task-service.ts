import type { DatabaseSync } from "node:sqlite";
import { projectMessage } from "@shared/ai/projection.ts";
import type { DatabaseStore } from "../../db/database.ts";
import type { ImageRecoveryScope, ImageRequest, RecoveredImageDraft } from "@shared/ai/image-studio.ts";
import {
    isTaskActive,
    type TaskBudget,
    type TaskCancellation,
    type TaskControl,
    type TaskRequest,
    type TaskSnapshot,
    type UsageLimits,
} from "../../shared/ai/tasks.ts";
import type {
    TaskExecutor,
    TaskTarget,
    TaskContext,
    TaskCompletion,
    AttemptQuote,
    AttemptUsage,
} from "./task-executor.ts";
import { outsideRequestSession, requestSessionValid } from "../auth/service.ts";
import { guardTaskStage } from "./rollout.ts";
import { checkConnectionConditions, connectionFingerprint } from "./cost-consent.ts";
import { assertAiDispatchAllowed } from "../../db/ai-restore.ts";
import { AiServiceError } from "./errors.ts";
import {
    checkLedger,
    SERVER_MAX_CONCURRENT,
    taskBudget,
    readLimits,
    updateLimits,
    usageReport,
    adminUsage,
    adminQuotasOverview,
    adminUserQuotaDetail,
    readSharedPolicy,
    resolveEffectiveSharedUserPolicy,
    updateSharedPolicy,
    updateSharedUserOverride,
    requireSharedScope,
    resolveAttemptBillingScope,
} from "./usage-ledger.ts";
import type { SharedQuotaPolicy, SharedUserQuotaOverride } from "../../shared/ai/tasks.ts";
import {
    abandon,
    assertVisible,
    digest,
    discardEmptyImageConversation,
    expire,
    identity,
    retentionMs,
    snapshot,
    type TaskRow,
} from "./task-state.ts";
import {
    attemptQuote,
    dispatchAttempt,
    reserveAttempt,
    settleAttempt,
} from "./task-attempt.ts";
import { publishAiChange } from "./ai-events.ts";
export { purgeConversationTasks } from "./task-state.ts";
export type {
    TaskExecutor,
    TaskContext,
    TaskCompletion,
    AttemptUsage,
    AttemptQuote,
    TaskIdentity,
    TaskTarget,
} from "./task-executor.ts";

function changesConversation(kind: string) {
    return kind === "chat" || kind === "research" || kind === "image-generation" || kind === "image-editing";
}

function compatible(target: TaskTarget, next: TaskTarget) {
    if (
        target.authorizationVersion !== next.authorizationVersion ||
        target.localOnly !== next.localOnly ||
        target.disclosure?.scope !== next.disclosure?.scope ||
        target.disclosure?.spaceId !== next.disclosure?.spaceId ||
        !!target.disclosure?.eachTime !== !!next.disclosure?.eachTime ||
        (target.recipients?.length ?? 0) !== (next.recipients?.length ?? 0) ||
        (target.recipients ?? []).some(
            (entry) =>
                !next.recipients?.some(
                    (other) =>
                        entry.modelId === other.modelId &&
                        entry.providerId === other.providerId,
                ),
        ) ||
        target.providerId !== next.providerId ||
        target.modelId !== next.modelId ||
        (target.conversationId ?? null) !== (next.conversationId ?? null)
    )
        throw new AiServiceError("授权或目标已变化，请核对后重新提交", 409);
}
function errorReason(error: unknown) {
    return error instanceof AiServiceError && error.statusCode !== 404
        ? error.message
        : "授权失效或执行失败，请核对后重新提交";
}
// Each projection keeps the owner and redaction checks, even after async authorization.
function taskReader<K extends keyof TaskRow>(...columns: K[]) {
    const sql = `select ${columns.join(",")} from ai_tasks where id=? and user_id=? and payload_json is not null`;
    return (db: DatabaseSync, id: string, userId: string) => {
        const row = db.prepare(sql).get(id, userId) as Pick<TaskRow, K> | undefined;
        if (!row) throw new AiServiceError("任务不存在", 404);
        return row;
    };
}
const taskState = taskReader("status", "generation", "conversation_id");
const taskSnapshot = taskReader(
    "id", "user_id", "kind", "provider_id", "model_id", "conversation_id",
    "budget_json", "status", "generation", "seq", "progress_json", "result_id",
    "reason", "created_at", "updated_at", "terminal_at",
);
const taskPayload = taskReader("conversation_id", "payload_json", "status");
const taskKind = taskReader("kind");
const controlState = taskReader("kind", "status", "conversation_id");
const imageRequest = taskReader("kind", "conversation_id", "status", "payload_json", "progress_json", "result_id", "terminal_at");
const priorTask = taskReader("target_json", "result_id", "status", "conversation_id");
type TaskState = Pick<TaskRow, "status" | "generation" | "conversation_id">;

function checkCurrent(row: TaskState, generation: number) {
    if (row.status !== "running" || row.generation !== generation)
        throw new AiServiceError("任务已停止", 409);
}
function touch(db: DatabaseSync, id: string, now: number) {
    db.prepare("update ai_tasks set seq=seq+1,updated_at=? where id=?").run(
        now,
        id,
    );
}
function effectiveBudget(request: TaskRequest, target: TaskTarget) {
    const approved = taskBudget(target.budget);
    const wanted = taskBudget({ ...approved, ...request.budget });
    if (
        wanted.maxCalls > approved.maxCalls ||
        wanted.maxImages > approved.maxImages ||
        wanted.maxDurationMs > approved.maxDurationMs ||
        (approved.maxCostMicros !== null &&
            (wanted.maxCostMicros === null ||
                wanted.maxCostMicros > approved.maxCostMicros ||
                wanted.currency !== approved.currency))
    )
        throw new AiServiceError("任务预算超出许可范围", 409);
    return wanted;
}
function predecessor(db: DatabaseSync, row: TaskRow) {
    if (!row.predecessor_id) return;
    const prior = priorTask(db, row.predecessor_id, row.user_id);
    const advance = JSON.parse(prior.target_json).advance;
    if (
        !prior.result_id ||
        !advance ||
        prior.status !== "succeeded" ||
        prior.conversation_id !== row.conversation_id
    )
        throw new AiServiceError(
            "上轮未推进分支，已暂停，请确认分支后重新提交",
            409,
        );
    return {
        resultId: prior.result_id,
        branchRevision: advance.branchRevision,
        revision: advance.revision,
    };
}

export class AiTaskService {
    readonly #store: DatabaseStore;
    readonly #now: () => number;
    readonly #executors = new Map<string, TaskExecutor>();
    readonly #running = new Map<string, AbortController>();
    readonly #listeners = new Map<string, Set<() => void>>();
    #draining = false;
    #dirty = false;
    #closed = false;
    readonly #workers = new Set<Promise<void>>();
    readonly #creating = new Set<string>();
    readonly #revocations = new Map<string, number>();
    #maintenance?: NodeJS.Timeout;
    async revokeUser(userId: string, purged?: readonly Pick<TaskRow, "id" | "status">[]) {
        this.#revocations.set(userId, (this.#revocations.get(userId) ?? 0) + 1);
        // Soft deletion already terminalized the rows in the account transaction.
        const removed: string[] = [];
        const rows = purged ?? await this.#store.nativeTransaction((db) => {
            const rows = db
                .prepare(
                    `select id,status from ai_tasks where user_id=? and status in ('queued','running','cancel_requested')`,
                )
                .all(userId) as Pick<TaskRow, "id" | "status">[];
            for (const row of rows) {
                if (row.status === "queued") {
                    abandon(db, row.id);
                    if (discardEmptyImageConversation(db, userId, row.id)) removed.push(row.id);
                }
                db.prepare(
                    `update ai_tasks set status=?,reason='账户已退出，任务已停止',updated_at=?,seq=seq+1 where id=?`,
                ).run(
                    row.status === "queued" ? "cancelled" : "cancel_requested",
                    this.#now(),
                    row.id,
                );
            }
            return rows;
        });
        for (const id of removed) publishAiChange(userId, "conversation", id);
        for (const { id, status } of rows) {
            if (!isTaskActive(status)) continue;
            this.#running.get(id)?.abort();
            this.#notify(userId, id);
        }
    }
    async shutdown() {
        this.#closed = true;
        clearInterval(this.#maintenance);
        for (const controller of this.#running.values()) controller.abort();
        await Promise.allSettled(this.#workers);
    }
    #nextSweep = -Infinity;
    async #sweep() {
        if (this.#closed || this.#now() < this.#nextSweep) return;
        await this.#store.nativeTransaction((db) => {
            const now = this.#now();
            if (now < this.#nextSweep) return;
            expire(db, now);
            const first = db.prepare(
                "SELECT terminal_at FROM ai_tasks WHERE payload_json IS NOT NULL AND terminal_at IS NOT NULL ORDER BY terminal_at LIMIT 1",
            ).get();
            this.#nextSweep = Math.min(now + 60_000, first ? Number(first.terminal_at) + retentionMs : Infinity);
        });
    }
    constructor(deps: { store: DatabaseStore; now?: () => number }) {
        this.#store = deps.store;
        this.#now = deps.now ?? Date.now;
    }
    register(kind: string, executor: TaskExecutor) {
        if (this.#executors.has(kind)) throw new Error("重复注册任务类型");
        this.#executors.set(kind, executor);
    }
    #executor(kind: string) {
        const executor = this.#executors.get(kind);
        if (!executor) throw new AiServiceError("不支持此任务类型");
        return executor;
    }
    #wake(id: string) {
        for (const fn of this.#listeners.get(id) ?? []) fn();
    }
    #notify(userId: string, id: string) {
        this.#wake(id);
        publishAiChange(userId, "task", id);
    }
    async submit(
        userId: string,
        request: TaskRequest,
        onCreated?: (id: string) => void,
    ): Promise<TaskSnapshot> {
        if (this.#closed) throw new AiServiceError("任务服务已停止", 503);
        if (
            !request.requestKey?.trim() ||
            request.requestKey.length > 256 ||
            request.payload === undefined
        )
            throw new AiServiceError("请提供有效的请求键和任务参数");
        const epoch = this.#revocations.get(userId);
        const executor = this.#executor(request.kind);
        await this.#sweep();
        const key = digest(request.requestKey);
        const hash = digest(request);
        const taskId = crypto.randomUUID();
        const guardAdmission = (db: DatabaseSync) => {
            if (!requestSessionValid(db, userId))
                throw new AiServiceError("未登录或登录已失效", 401);
            if (this.#closed || epoch !== this.#revocations.get(userId))
                throw new AiServiceError("账户已退出或服务已停止", 409);
        };
        const prior = await this.#store.nativeTransaction((db) => {
            guardAdmission(db);
            return db
                .prepare(
                    "select id,request_hash from ai_tasks where user_id=? and key_hash=?",
                )
                .get(userId, key);
        });
        if (prior) {
            if (prior.request_hash === null)
                throw new AiServiceError("请求已过期，请确认后发起新操作", 409);
            const previous = await this.get(userId, String(prior.id));
            if (prior.request_hash !== hash)
                throw new AiServiceError("请求键已用于其他参数", 409);
            return previous;
        }
        const input = {
            taskId,
            userId,
            payload: structuredClone(request.payload),
        };
        const target = { ...await executor.authorize(input, "submit") };
        // Only the synchronous SSE entry attaches its stream at creation.
        if (request.kind === "chat" && onCreated) target.interactiveChat = true;
        const budget = effectiveBudget(request, target);
        this.#creating.add(taskId);
        try {
            const result = await this.#store.nativeTransaction((db) => {
                const now = this.#now();
                guardAdmission(db);
                const existing = db
                    .prepare(
                        "select id,request_hash from ai_tasks where user_id=? and key_hash=?",
                    )
                    .get(userId, key);
                if (existing) {
                    if (existing.request_hash !== hash)
                        throw new AiServiceError("请求键冲突或已过期", 409);
                    return String(existing.id);
                }
                assertVisible(db, userId, target.conversationId ?? null, now);
                if (request.predecessorId) {
                    const p = taskState(db, request.predecessorId, userId);
                    if (
                        !p.conversation_id ||
                        p.conversation_id !== target.conversationId
                    )
                        throw new AiServiceError("前驱任务不属于当前对话", 409);
                }
                guardTaskStage(db, userId, request.kind, input.payload, target);
                executor.guard?.(db, input, "submit");
                if (request.kind !== "source-index") {
                    assertAiDispatchAllowed(db);
                    target.connectionFingerprint = connectionFingerprint(db, target);
                }
                db.prepare(
                    `insert into ai_tasks(id,user_id,key_hash,request_hash,kind,payload_json,target_json,provider_id,model_id,conversation_id,predecessor_id,budget_json,confirmed,status,created_at,updated_at) values(?,?,?,?,?,?,?,?,?,?,?,?,?,'queued',?,?)`,
                ).run(
                    taskId,
                    userId,
                    key,
                    hash,
                    request.kind,
                    JSON.stringify(input.payload),
                    JSON.stringify(target),
                    target.providerId,
                    target.modelId,
                    target.conversationId ?? null,
                    request.predecessorId ?? null,
                    JSON.stringify(budget),
                    0,
                    now,
                    now,
                );
                executor.queued?.(db, { ...input, queuedBehind: !!request.predecessorId }, now);
                return snapshot(db, taskSnapshot(db, taskId, userId));
            });
            if (typeof result === "string") return this.get(userId, result);
            onCreated?.(taskId);
            this.#notify(userId, taskId);
            return result;
        } finally {
            this.#creating.delete(taskId);
            this.#kick();
        }
    }
    async originalQuestion(userId: string, id: string) {
        const task = await this.get(userId, id);
        if (task.kind !== "chat") throw new AiServiceError("任务不存在", 404);
        return this.#store.nativeTransaction((db) => {
            const row = taskPayload(db, id, userId);
            if (row.status === "succeeded" || row.status === "running" || row.status === "cancel_requested")
                throw new AiServiceError("任务不存在", 404);
            assertVisible(db, userId, row.conversation_id, this.#now());
            const request = JSON.parse(row.payload_json);
            return { message: projectMessage("user", request.message ?? "") };
        });
    }
    async originalImage(userId: string, id: string, scope: ImageRecoveryScope): Promise<RecoveredImageDraft> {
        await this.#sweep();
        const missing = () => new AiServiceError("任务不存在", 404);
        const read = (db: DatabaseSync) => {
            const row = imageRequest(db, id, userId);
            const now = this.#now();
            if ((row.kind !== "image-generation" && row.kind !== "image-editing") ||
                row.status !== "failed" || row.result_id || row.terminal_at == null ||
                row.terminal_at + retentionMs <= now || !requestSessionValid(db, userId))
                throw missing();
            assertVisible(db, userId, row.conversation_id, now);
            const p: ImageRequest = JSON.parse(row.payload_json);
            const progress = row.progress_json && JSON.parse(row.progress_json);
            // Existing unbound history failures predate submit-time binding.
            const bound = p.conversationId ?? (p.historyEnabled && row.conversation_id === null ? null : id);
            if (row.conversation_id !== bound ||
                row.conversation_id !== scope.conversationId || p.spaceId !== scope.spaceId ||
                p.historyEnabled !== scope.historyEnabled || p.expectedRevision !== scope.expectedRevision ||
                p.expectedBranchRevision !== scope.expectedBranchRevision ||
                p.expectedActiveLeafMessageId !== scope.expectedActiveLeafMessageId ||
                progress?.saved !== 0 || !progress.failed?.length ||
                !db.prepare(`SELECT count(*) FROM ai_task_attempts WHERE task_id=? AND user_id=?
                    HAVING count(*)=? AND min(status='settled' AND receipt_conflict=0 AND images=0)=1`)
                    .get(id, userId, progress.failed.length))
                throw missing();
            return { kind: row.kind, payload: p, raw: row.payload_json };
        };
        try {
            const original = await this.#store.nativeTransaction(read);
            const executor = this.#executor(original.kind);
            const target = await executor.authorize({ userId, taskId: id, payload: original.payload }, "submit");
            return await this.#store.nativeTransaction((db) => {
                const { kind, payload, raw } = read(db);
                if (raw !== original.raw || kind !== original.kind || !executor.guard) throw missing();
                guardTaskStage(db, userId, kind, payload, target);
                executor.guard(db, { userId, taskId: id, payload }, "submit");
                const { edit, sourceId, modelPk } = payload;
                const first = payload.items?.[0];
                return { prompt: first?.prompt ?? payload.prompt, edit, sourceId, modelPk,
                    size: first?.size ?? payload.size, count: 1 as const };
            });
        } catch (error) {
            if (error instanceof AiServiceError) throw missing();
            throw error;
        }
    }
    async get(userId: string, id: string): Promise<TaskSnapshot> {
        await this.#sweep();
        const row = await this.#store.nativeTransaction((db) => {
            const r = db.prepare(
                `select kind,conversation_id,predecessor_id,status,progress_json<>'' as has_progress,result_id,payload_json
                 from ai_tasks where id=? and user_id=? and payload_json is not null`,
            ).get(id, userId) as (Pick<TaskRow,
                "kind" | "conversation_id" | "predecessor_id" | "status" | "result_id" | "payload_json"
            > & { has_progress: number | null }) | undefined;
            if (!r) throw new AiServiceError("任务不存在", 404);
            assertVisible(db, userId, r.conversation_id, this.#now());
            return r;
        });
        let executor: TaskExecutor | undefined;
        try {
            // A rejected queue entry has no derived content. The question belongs to its author,
            // even when the selected source was revoked before the first dispatch.
            if (!(
                row.kind === "chat" &&
                row.predecessor_id &&
                (row.status === "failed" || row.status === "cancelled") &&
                !row.has_progress &&
                !row.result_id
            )) {
                executor = this.#executor(row.kind);
                await executor.authorize({
                    taskId: id, userId, payload: JSON.parse(row.payload_json),
                }, "read");
            }
        } catch {
            throw new AiServiceError("任务不存在", 404);
        }
        // Reauthorize after awaits, including the exact expiry boundary.
        await this.#sweep();
        return this.#store.nativeTransaction((db) => {
            const current = taskSnapshot(db, id, userId);
            assertVisible(db, userId, current.conversation_id, this.#now());
            try {
                // ID-only guards need no payload. Other guards still see a fresh
                // copy from this transaction, isolated from authorize's edits.
                let payload: unknown;
                executor?.guardRead?.(db, {
                    taskId: id,
                    userId,
                    get payload() {
                        if (payload === undefined)
                            payload = JSON.parse(taskPayload(db, id, userId).payload_json);
                        return payload;
                    },
                });
            } catch (error) {
                if (!(error instanceof AiServiceError)) throw error;
                throw new AiServiceError("任务不存在", 404);
            }
            return snapshot(db, current);
        });
    }
    // Match cancel's ownership and conversation checks without reading derived content.
    async control(userId: string, id: string): Promise<TaskControl> {
        return this.#store.nativeTransaction((db) => {
            const row = controlState(db, id, userId);
            if (row.kind !== "chat" || (row.status !== "running" && row.status !== "queued"))
                throw new AiServiceError("任务不存在", 404);
            assertVisible(db, userId, row.conversation_id, this.#now());
            return { taskId: id, status: row.status, redacted: true as const };
        });
    }
    async recent(userId: string) {
        await this.#sweep();
        const ids = await this.#store.nativeTransaction((db) => {
            return db
                .prepare(
                    `select id,status in ('queued','running','cancel_requested') as active
                     from ai_tasks where user_id=? and payload_json is not null
                     and (updated_at>? or status in ('queued','running','cancel_requested','unknown'))
                     order by active desc,updated_at desc,id desc`,
                )
                .all(userId, this.#now() - retentionMs);
        });
        const list: (TaskSnapshot | TaskControl)[] = [];
        let history = 0;
        for (const r of ids) {
            try {
                const task = await this.get(userId, String(r.id)).catch((error) => {
                    if (!r.active || !(error instanceof AiServiceError) || error.statusCode !== 404)
                        throw error;
                    return this.control(userId, String(r.id));
                });
                list.push(task);
                // Do not spend the history allowance on tasks finishing during authorization.
                if (!r.active) history++;
            } catch (e) {
                if (!(e instanceof AiServiceError && e.statusCode === 404))
                    throw e;
            }
            if (history === 50) break;
        }
        return list;
    }
    async *observe(userId: string, id: string, signal?: AbortSignal) {
        const listeners = this.#listeners.get(id) ?? new Set<() => void>();
        this.#listeners.set(id, listeners);
        let wake: () => void;
        let dirty = true;
        const notify = () => {
            dirty = true;
            wake?.();
        };
        listeners.add(notify);
        signal?.addEventListener("abort", notify);
        let seq = 0;
        try {
            while (!signal?.aborted) {
                dirty = false;
                const value = await this.get(userId, id);
                if (signal?.aborted) return;
                if (value.seq > seq) {
                    seq = value.seq;
                    yield value;
                }
                if (!isTaskActive(value.status) || signal?.aborted) return;
                if (!dirty) {
                    const { promise, resolve } = Promise.withResolvers<void>();
                    wake = resolve;
                    const timer = setTimeout(() => resolve(), 10000);
                    await promise;
                    clearTimeout(timer);
                }
            }
        } finally {
            signal?.removeEventListener("abort", notify);
            listeners.delete(notify);
            if (!listeners.size) this.#listeners.delete(id);
        }
    }
    async wait(userId: string, id: string): Promise<TaskSnapshot> {
        for await (const s of this.observe(userId, id))
            if (!isTaskActive(s.status)) return s;
        throw new AiServiceError("任务观察已停止");
    }
    async cancel(userId: string, id: string): Promise<TaskCancellation> {
        // Stopping an owned chat does not require access to its derived answer.
        await this.#sweep();
        const chat = await this.#store.nativeTransaction((db) => taskKind(db, id, userId).kind === "chat");
        if (!chat) await this.get(userId, id);
        const changed = await this.#store.nativeTransaction((db) => {
            const row = taskState(db, id, userId);
            assertVisible(db, userId, row.conversation_id, this.#now());
            if (row.status !== "queued" && row.status !== "running")
                return null;
            const removed = row.status === "queued" && discardEmptyImageConversation(db, userId, id);
            if (row.status === "queued") abandon(db, id);
            db.prepare(
                `update ai_tasks set status=?,updated_at=?,seq=seq+1 where id=?`,
            ).run(
                row.status === "queued" ? "cancelled" : "cancel_requested",
                this.#now(),
                id,
            );
            return { status: row.status, removed };
        });
        if (changed) {
            if (changed.removed) publishAiChange(userId, "conversation", id);
            this.#running.get(id)?.abort();
            this.#notify(userId, id);
            this.#kick();
        }
        try {
            return await this.get(userId, id);
        } catch (error) {
            if (!chat || !changed || !(error instanceof AiServiceError) || error.statusCode !== 404)
                throw error;
            return { taskId: id, status: changed.status === "queued" ? "cancelled" : "cancel_requested", redacted: true };
        }
    }
    async recover() {
        if (!this.#closed && !this.#maintenance) {
            this.#maintenance = setInterval(() => {
                void this.#sweep().catch(() => console.error("AI 任务到期清理失败"));
            }, 60_000).unref();
        }
        const changed = await this.#store.nativeTransaction((db) => {
            const now = this.#now();
            expire(db, now);
            const rows = db
                .prepare(
                    `select * from ai_tasks where status in ('running','cancel_requested')`,
                )
                .all() as TaskRow[];
            for (const row of rows) {
                const executor = this.#executors.get(row.kind);
                const dispatched = db
                    .prepare(
                        `select status from ai_task_attempts where task_id=? and status not in ('prepared','released') limit 1`,
                    )
                    .get(row.id);
                const stagedImage = (row.kind === "image-generation" || row.kind === "image-editing") &&
                    db.prepare("SELECT 1 FROM ai_messages WHERE task_id=? AND status='streaming'").get(row.id);
                const uncertain =
                    (dispatched || stagedImage || row.status === "cancel_requested") &&
                    abandon(db, row.id);
                const status =
                    row.status === "cancel_requested"
                        ? "cancelled"
                        : uncertain
                          ? "unknown"
                          : dispatched || stagedImage
                            ? "partial"
                            : "queued";
                if (status !== "queued") {
                    executor?.interrupt?.(db, identity(row));
                    if (!stagedImage) discardEmptyImageConversation(db, row.user_id, row.id);
                }
                db.prepare(
                    `update ai_tasks set status=?,reason=?,seq=seq+1,generation=generation+1,progress_json=case when ?='queued' then null else progress_json end,updated_at=? where id=?`,
                ).run(
                    status,
                    uncertain
                        ? "服务中断，结果未知，请核对任务状态"
                        : dispatched || stagedImage
                          ? "服务中断，未重复派发"
                          : null,
                    status,
                    now,
                    row.id,
                );
            }
            return rows;
        });
        for (const row of changed) {
            if (changesConversation(row.kind) && row.conversation_id)
                publishAiChange(row.user_id, "conversation", row.conversation_id);
            this.#notify(row.user_id, row.id);
        }
        this.#kick();
        const unknown = await this.#store.nativeTransaction((db) => db.prepare(
            `select id,user_id,kind,target_json from ai_tasks where target_json is not null and id in (
                select task_id from ai_task_attempts where status in ('unknown','settled')
                and cost_micros is null and upstream_id is not null and upstream_id!=''
            )`,
        ).all() as Pick<TaskRow, "id" | "user_id" | "kind" | "target_json">[]);
        for (const row of unknown) await this.#queryUpstream(row);
    }
    async #queryUpstream(row: Pick<TaskRow, "id" | "user_id" | "kind" | "target_json">) {
        const executor = this.#executors.get(row.kind);
        if (!executor?.reconcile) return;
        const ids = await this.#store.nativeTransaction((db) => db.prepare(
            `select id,upstream_id,provider_id,model_id,currency,price_version from ai_task_attempts
             where task_id=? and user_id=? and status in ('unknown','settled') and cost_micros is null
             and upstream_id is not null and upstream_id!=''`,
        ).all(row.id, row.user_id));
        for (const a of ids) {
            try {
                const target: TaskTarget = JSON.parse(row.target_json);
                if (!target.authorizationVersion || ![target, ...target.recipients ?? []].some(
                    t => t.providerId === a.provider_id && t.modelId === a.model_id,
                )) continue;
                const input = { taskId: row.id, userId: row.user_id, payload: null };
                const quote = { providerId: String(a.provider_id), modelId: String(a.model_id),
                    currency: String(a.currency), priceVersion: a.price_version === null ? undefined : String(a.price_version) };
                const authorize = async () => {
                    const next = await executor.authorize(input, "dispatch", quote);
                    // A read-only lookup cannot restore the original conversation grant.
                    compatible({ ...target, conversationId: null }, { ...next, conversationId: null });
                };
                await authorize();
                const usage = await executor.reconcile(input, String(a.id), String(a.upstream_id));
                if (!usage || !usage.upstreamId || !usage.currency || usage.priceVersion === undefined) continue;
                await authorize();
                await this.#receipt(row, String(a.id), usage, (db) => {
                    if (!db.prepare("select 1 from ai_tasks where id=? and user_id=? and target_json=?")
                        .get(row.id, row.user_id, row.target_json))
                        throw new AiServiceError("核实授权已变化", 409);
                    executor.guard?.(db, input, "dispatch", quote);
                });
            } catch {
                // A revoked, unavailable or malformed lookup cannot release the hold.
                continue;
            }
        }
    }
    async #receipt(row: Pick<TaskRow, "id" | "user_id">, attemptId: string, usage: AttemptUsage,
        guard?: (db: DatabaseSync) => void) {
        const saved = await this.#store.nativeTransaction((db) => {
            guard?.(db);
            const prior = db.prepare("select status from ai_task_attempts where id=? and task_id=? and user_id=?")
                .get(attemptId, row.id, row.user_id);
            if (!prior || !settleAttempt(db, row.id, attemptId, usage, this.#now())) return false;
            db.prepare(
                `update ai_tasks set seq=seq+1,
                 status=case when status='unknown' and not exists(
                    select 1 from ai_task_attempts where task_id=? and status='unknown'
                 ) then 'partial' else status end,
                 reason=case when status in ('unknown','cancelled') and not exists(
                    select 1 from ai_task_attempts where task_id=? and status='unknown'
                 ) then case when status='cancelled' then '任务已取消，服务商已确认执行'
                         else '服务商已确认执行，请检查可用结果' end else reason end
                 where id=? and payload_json is not null`,
            ).run(row.id, row.id, row.id);
            db.prepare(
                `update ai_tasks set kind='',target_json=null
                 where id=? and payload_json is null and not exists(
                    select 1 from ai_task_attempts where task_id=? and status in ('unknown','settled') and cost_micros is null
                 )`,
            ).run(row.id, row.id);
            // Never reopen a result commit when only the invoice changed.
            return prior.status !== "settled";
        });
        if (saved) this.#notify(row.user_id, row.id);
        return saved;
    }
    usage(userId: string, period?: string, timeZone?: string) {
        return this.#store.nativeTransaction((db) => usageReport(db, userId, period, timeZone, this.#now()));
    }
    adminUsage(scope: string, actorId: string) {
        return this.#store.nativeTransaction((db) => {
            if (!requestSessionValid(db, actorId)) throw new AiServiceError("未登录或登录已失效", 401);
            if (!db.prepare("select 1 from users where id=? and role='admin'").get(actorId))
                throw new AiServiceError("权限不足，仅管理员可访问", 403);
            return adminUsage(db, scope, this.#now());
        });
    }
    adminQuotas(actorId: string, query: { q?: string; page?: number; pageSize?: number } = {}) {
        return this.#store.nativeTransaction((db) => {
            if (!requestSessionValid(db, actorId)) throw new AiServiceError("未登录或登录已失效", 401);
            if (!db.prepare("select 1 from users where id=? and role='admin'").get(actorId))
                throw new AiServiceError("权限不足，仅管理员可访问", 403);
            return adminQuotasOverview(db, query, this.#now());
        });
    }
    adminUserQuota(actorId: string, userId: string) {
        return this.#store.nativeTransaction((db) => {
            if (!requestSessionValid(db, actorId)) throw new AiServiceError("未登录或登录已失效", 401);
            if (!db.prepare("select 1 from users where id=? and role='admin'").get(actorId))
                throw new AiServiceError("权限不足，仅管理员可访问", 403);
            return adminUserQuotaDetail(db, userId, this.#now());
        });
    }
    async setSharedPolicy(
        scope: string,
        policy: Partial<SharedQuotaPolicy>,
        revision: number,
        actorId: string,
    ) {
        const result = await this.#store.nativeTransaction((db) => {
            if (!requestSessionValid(db, actorId))
                throw new AiServiceError("未登录或登录已失效", 401);
            if (!db.prepare("select 1 from users where id=? and role='admin'").get(actorId))
                throw new AiServiceError("权限不足，仅管理员可访问", 403);
            requireSharedScope(db, scope);
            if (scope.startsWith("shared:user:")) {
                throw new AiServiceError("请使用单用户共享额度覆盖接口", 400);
            }
            const now = this.#now();
            const updated = updateSharedPolicy(db, scope, policy, revision, now);
            const targetType = scope === "system" || scope === "shared:default_user" ? "system" : "ai_provider";
            const targetId = scope.startsWith("provider:") ? scope.slice(9) : scope;
            db.prepare(
                "insert into audit_logs(id,actor_user_id,action,target_type,target_id,metadata_json,created_at) values(?,?,'ai.quota.update',?,?,?,?)",
            ).run(crypto.randomUUID(), actorId, targetType, targetId, JSON.stringify({ scope }), now);
            return updated;
        });
        this.#kick();
        return result;
    }
    async setSharedUserOverride(
        actorId: string,
        userId: string,
        override: Partial<SharedUserQuotaOverride>,
        revision: number,
    ) {
        const result = await this.#store.nativeTransaction((db) => {
            if (!requestSessionValid(db, actorId))
                throw new AiServiceError("未登录或登录已失效", 401);
            if (!db.prepare("select 1 from users where id=? and role='admin'").get(actorId))
                throw new AiServiceError("权限不足，仅管理员可访问", 403);
            if (!db.prepare("select 1 from users where id=?").get(userId))
                throw new AiServiceError("用户不存在", 404);
            const now = this.#now();
            updateSharedUserOverride(db, userId, override, revision, now);
            db.prepare(
                "insert into audit_logs(id,actor_user_id,action,target_type,target_id,metadata_json,created_at) values(?,?,'ai.quota.update','user',?,?,?)",
            ).run(crypto.randomUUID(), actorId, userId, JSON.stringify({ scope: `shared:user:${userId}` }), now);
            return adminUserQuotaDetail(db, userId, now);
        });
        this.#kick();
        return result;
    }
    sharedPolicy(scope: string) {
        return this.#store.nativeTransaction((db) => readSharedPolicy(db, scope));
    }
    async setLimits(scope: string, limits: UsageLimits, revision: number, actorId?: string) {
        const settings = await this.#store.nativeTransaction((db) => {
            if (actorId !== undefined) {
                if (!requestSessionValid(db, actorId))
                    throw new AiServiceError("未登录或登录已失效", 401);
                if (
                    scope !== `user:${actorId}` &&
                    !db.prepare("select 1 from users where id=? and role='admin'").get(actorId)
                )
                    throw new AiServiceError("权限不足，仅管理员可访问", 403);
                if (scope !== `user:${actorId}`) requireSharedScope(db, scope);
            }
            updateLimits(db, scope, limits, revision);
            if (actorId !== undefined && scope !== `user:${actorId}`) {
                const targetType = scope === "system" ? "system" : scope.startsWith("provider:") ? "ai_provider" : "user";
                const targetId = scope.startsWith("provider:") ? scope.slice(9) : scope;
                db.prepare(
                    "insert into audit_logs(id,actor_user_id,action,target_type,target_id,metadata_json,created_at) values(?,?,'ai.quota.update',?,?,?,?)",
                ).run(crypto.randomUUID(), actorId, targetType, targetId, JSON.stringify({ scope }), this.#now());
            }
            return readLimits(db, scope);
        });
        this.#kick();
        return settings;
    }
    limits(scope: string) {
        return this.#store.nativeTransaction((db) => readLimits(db, scope));
    }
    #kick() {
        if (this.#closed) return;
        this.#dirty = true;
        if (this.#draining) return;
        this.#draining = true;
        void outsideRequestSession(() => this.#drain())
            .catch(() => {
                console.error("AI 任务队列读取失败");
            })
            .finally(() => {
                this.#draining = false;
                if (this.#dirty) this.#kick();
            });
    }
    async #drain() {
        while (this.#dirty) {
            this.#dirty = false;
            const queue = await this.#store.nativeTransaction((db) =>
                db
                    .prepare(
                        `select id,user_id from ai_tasks where status='queued' order by created_at,rowid`,
                    )
                    .all(),
            );
            for (const item of queue) {
                const userId = String(item.user_id),
                    id = String(item.id);
                if (this.#closed) return;
                if (this.#creating.has(id)) continue;
                const claim = await this.#store.nativeTransaction((db) => {
                    if (this.#closed) return;
                    const row = db
                        .prepare(
                            `select predecessor_id,conversation_id,provider_id from ai_tasks where id=? and status='queued'`,
                        )
                        .get(id) as Pick<TaskRow, "predecessor_id" | "conversation_id" | "provider_id"> | undefined;
                    if (!row) return;
                    if (
                        row.predecessor_id &&
                        db
                            .prepare(
                                `select 1 from ai_tasks where id=? and user_id=? and status in ('queued','running','cancel_requested')`,
                            )
                            .get(row.predecessor_id, userId)
                    )
                        return;
                    if (
                        row.conversation_id &&
                        db
                            .prepare(
                                `select 1 from ai_tasks where conversation_id=? and status in ('running','cancel_requested')`,
                            )
                            .get(row.conversation_id)
                    )
                        return;
                    const nowKick = this.#now();
                    const isLocalOrPersonal =
                        row.provider_id === "local" ||
                        resolveAttemptBillingScope(db, row.provider_id) === "personal";
                    const concurrencyScopes: [string, string | number, number, boolean][] = [
                        ["1", 1, SERVER_MAX_CONCURRENT, false],
                        ["user_id", userId, Math.max(1, readLimits(db, `user:${userId}`).limits.maxConcurrent), false],
                    ];
                    if (!isLocalOrPersonal) {
                        concurrencyScopes.push(
                            ["1", 1, readSharedPolicy(db, "system").policy.maxConcurrent, true],
                            ["user_id", userId, resolveEffectiveSharedUserPolicy(db, userId, nowKick).policy.maxConcurrent, true],
                            ["provider_id", row.provider_id, readSharedPolicy(db, `provider:${row.provider_id}`).policy.maxConcurrent, true],
                        );
                    }
                    const sharedOnlySql =
                        " and provider_id!='local' and not exists (select 1 from ai_providers p where p.id=ai_tasks.provider_id and p.scope='user')";
                    for (const [field, val, limit, sharedOnly] of concurrencyScopes) {
                        if (
                            limit > 0 &&
                            Number(
                                db
                                    .prepare(
                                        `select count(*) n from ai_tasks where status in ('running','cancel_requested') and ${field}=?${sharedOnly ? sharedOnlySql : ""}`,
                                    )
                                    .get(val)?.n,
                            ) >= limit
                        )
                            return;
                        if (!limit) {
                            abandon(db, id);
                            db.prepare(
                                `update ai_tasks set status='failed',reason='并发额度为零，已暂停',updated_at=?,seq=seq+1 where id=?`,
                            ).run(this.#now(), id);
                            return discardEmptyImageConversation(db, userId, id) ? false : null;
                        }
                    }
                    const now = this.#now();
                    return db
                        .prepare(
                            `update ai_tasks set status='running',seq=seq+1,generation=generation+1,started_at=coalesce(started_at,?),updated_at=? where id=? and status='queued' returning *`,
                        )
                        .get(now, now, id) as TaskRow;
                });
                if (claim === undefined) continue;
                this.#notify(userId, id);
                if (!claim) {
                    if (claim === false) publishAiChange(userId, "conversation", id);
                    this.#dirty = true;
                    continue;
                }
                const controller = new AbortController();
                this.#running.set(id, controller);
                if (this.#closed) controller.abort();
                const worker = this.#execute(claim, controller)
                    .catch(() => {
                        console.error("AI 任务终态提交失败");
                    })
                    .finally(() => {
                        this.#workers.delete(worker);
                        this.#running.delete(id);
                        this.#kick();
                    });
                this.#workers.add(worker);
            }
        }
    }
    async #execute(row: TaskRow, controller: AbortController) {
        const { id, user_id: userId, generation } = row;
        const signal = controller.signal;
        const input = identity(row);
        const budget: TaskBudget = JSON.parse(row.budget_json);
        const target: TaskTarget = JSON.parse(row.target_json);
        let timer: ReturnType<typeof setTimeout> | undefined;
        const taskDeadline = Number(row.started_at) + budget.maxDurationMs;
        const pending = new Map<string, number>();
        let deadline = taskDeadline;
        let ordinal = 0;
        const arm = () => {
            if (signal.aborted) return;
            deadline = taskDeadline;
            for (const end of pending.values()) deadline = Math.min(deadline, end);
            clearTimeout(timer);
            timer = setTimeout(
                () => controller.abort(),
                Math.max(0, deadline - this.#now()),
            );
        };
        const executor = this.#executors.get(row.kind);
        const mutate = async <T>(
            fn: (db: DatabaseSync, current: TaskState, now: number) => T,
            phase?: "claim" | "dispatch" | "result" | "checkpoint",
            quote?: AttemptQuote,
        ) => {
            const result = await this.#store.nativeTransaction((db) => {
                const current = taskState(db, id, userId);
                checkCurrent(current, generation);
                if (signal.aborted || this.#now() >= deadline)
                    throw new AiServiceError("任务已停止或时长耗尽", 409);
                assertVisible(db, userId, current.conversation_id, this.#now());
                if (phase === "claim" || phase === "dispatch") {
                    guardTaskStage(db, userId, row.kind, input.payload, target);
                    if (row.kind !== "source-index") assertAiDispatchAllowed(db);
                }
                if (phase && phase !== "checkpoint")
                    executor?.guard?.(db, input, phase, quote);
                const now = this.#now();
                if (phase === "claim" || phase === "dispatch") {
                    if (now >= deadline) throw new AiServiceError("任务已停止或时长耗尽", 409);
                    checkConnectionConditions(db, target, row.kind);
                }
                const value = fn(db, current, now);
                // Checkpoints advance the sequence in the progress write itself.
                if (phase !== "checkpoint") touch(db, id, now);
                return value;
            });
            // Token checkpoints belong to this task's stream. The account channel
            // carries lifecycle changes, not one invalidation per chunk per window.
            if (row.kind === "chat" && (!phase || phase === "checkpoint")) this.#wake(id);
            else this.#notify(userId, id);
            return result;
        };
        let completion: TaskCompletion | undefined;
        let changedConversation: string | null = null;
        let grace: ReturnType<typeof setTimeout> | undefined;
        const stopped = Promise.withResolvers<never>();
        const stop = () => {
            grace = setTimeout(
                () =>
                    stopped.reject(
                        new AiServiceError("任务已停止，未收到完整结果", 409),
                    ),
                2000,
            );
        };
        try {
            if (!executor) throw new AiServiceError("任务类型暂不可用");
            input.predecessor = await this.#store.nativeTransaction((db) =>
                predecessor(db, row),
            );
            arm();
            const receipt = async (attemptId: string, usage: AttemptUsage) => {
                const saved = await this.#receipt(row, attemptId, usage);
                if (pending.delete(attemptId)) {
                    // A synchronous SQLite transaction may outlast the timer tick.
                    if (this.#now() >= deadline) controller.abort();
                    else arm();
                }
                return saved;
            };
            const authorize = async (
                phase: "claim" | "dispatch" | "result",
                quote?: AttemptQuote,
            ) =>
                compatible(
                    target,
                    await executor.authorize(input, phase, quote),
                );
            await authorize("claim");
            await mutate((db, _row, now) => {
                const scope =
                    row.kind === "source-index" || target.providerId === "local"
                        ? "personal"
                        : resolveAttemptBillingScope(db, target.providerId);
                checkLedger(
                    db,
                    userId,
                    target.providerId,
                    id,
                    budget,
                    false,
                    scope,
                    now,
                );
            }, "claim");
            const ctx: TaskContext = {
                ...input,
                signal,
                budget,
                bindConversation: async (conversationId) => {
                    await mutate((db, current) => {
                        if (
                            current.conversation_id &&
                            current.conversation_id !== conversationId
                        )
                            throw new AiServiceError("任务已绑定其他对话", 409);
                        assertVisible(db, userId, conversationId, this.#now());
                        db.prepare(
                            "update ai_tasks set conversation_id=? where id=?",
                        ).run(conversationId, id);
                    });
                },
                checkpoint: async (progress, guard) => {
                    await mutate((db) => {
                        guard?.(db);
                        db.prepare(
                            "update ai_tasks set progress_json=?,seq=seq+1,updated_at=? where id=?",
                        ).run(JSON.stringify(progress), this.#now(), id);
                    }, "checkpoint");
                },
                reserve: async (quote = {}) => {
                    const index = ordinal++;
                    // Attempt billing uses the immutable terms of this claim.
                    return mutate((db) =>
                        reserveAttempt(db, row, index, quote, this.#now()),
                    );
                },
                dispatch: async (attemptId) => {
                    try {
                        const quote = await this.#store.nativeTransaction(
                            (db) => attemptQuote(db, id, attemptId),
                        );
                        await authorize("dispatch", quote);
                        if (
                            ![target, ...(target.recipients ?? [])].some(
                                (t) =>
                                    t.providerId === quote.providerId &&
                                    t.modelId === quote.modelId,
                            )
                        )
                            throw new AiServiceError("接收方未获授权", 409);
                        const end = await mutate(
                            (db, _current, now) => dispatchAttempt(db, row, attemptId, now),
                            "dispatch",
                            quote,
                        );
                        pending.set(attemptId, end);
                        arm();
                    } catch (error) {
                        // Only the current owner may release a pre-flight hold. Never undo a committed dispatch.
                        const released = await this.#store.nativeTransaction(
                            (db) => {
                                const changed = db
                                    .prepare(
                                        "update ai_task_attempts set status='released' where task_id=? and id=? and status='prepared' and exists(select 1 from ai_tasks where id=? and generation=? and status='running')",
                                    )
                                    .run(id, attemptId, id, generation).changes;
                                if (changed) touch(db, id, this.#now());
                                return changed;
                            },
                        );
                        if (released) this.#notify(userId, id);
                        throw error;
                    }
                },
                accepted: async (attemptId, upstreamId) => {
                    // Like receipts, acceptance may arrive after cancellation or abandonment.
                    await this.#store.nativeTransaction((db) => {
                        if (
                            !db
                                .prepare(
                                    `update ai_task_attempts set upstream_id=? where id=? and task_id=? and status in ('dispatching','unknown') and (upstream_id is null or upstream_id=?)`,
                                )
                                .run(upstreamId, attemptId, id, upstreamId).changes
                        )
                            throw new AiServiceError("尝试已失效", 409);
                        db.prepare(
                            "update ai_tasks set seq=seq+1,updated_at=? where id=? and payload_json is not null",
                        ).run(this.#now(), id);
                    });
                    if (row.kind === "chat") this.#wake(id);
                    else this.#notify(userId, id);
                },
                settle: async (attemptId, usage, commit) => {
                    const saved = await receipt(attemptId, usage);
                    if (!commit) return;
                    if (!saved || signal.aborted)
                        throw new AiServiceError("任务已停止，结果未保存", 409);
                    await authorize("result");
                    await mutate(commit, "result");
                },
            };
            signal.throwIfAborted();
            signal.addEventListener("abort", stop, { once: true });
            completion = await Promise.race([
                // A receipt outlives the result race, including the abort grace period.
                executor.execute(ctx).then(async (result) => {
                    const attempt = result.finalAttempt;
                    if (attempt)
                        await receipt(attempt.attemptId, attempt.usage);
                    return result;
                }),
                stopped.promise,
            ]);
            await authorize("result");
            await this.#store.nativeTransaction((db) => {
                const current = taskState(db, id, userId);
                if (
                    generation !== current.generation ||
                    !["running", "cancel_requested"].includes(current.status)
                )
                    return;
                const cancelled = current.status === "cancel_requested";
                const unresolved = abandon(db, id);
                assertVisible(db, userId, current.conversation_id, this.#now());
                executor.guard?.(db, input, "result");
                const stopped = signal.aborted || this.#now() >= deadline;
                const status = cancelled
                    ? "cancelled"
                    : unresolved
                      ? "unknown"
                      : stopped
                        ? "partial"
                        : (completion?.status ?? "succeeded");
                if (cancelled || stopped || unresolved) {
                    if (completion?.commitCancelled)
                        completion.commitCancelled(db);
                    else executor.interrupt?.(db, input);
                } else completion?.commit?.(db);
                if (
                    status === "succeeded" &&
                    completion?.advance &&
                    completion.resultId &&
                    db
                        .prepare(
                            `select 1 from ai_conversations where id=? and user_id=? and active_leaf_message_id=? and branch_revision=? and revision=?`,
                        )
                        .get(
                            current.conversation_id,
                            userId,
                            completion.resultId,
                            completion.advance.branchRevision,
                            completion.advance.revision,
                        )
                )
                    db.prepare(
                        "update ai_tasks set target_json=? where id=?",
                    ).run(
                        JSON.stringify({
                            ...target,
                            advance: completion.advance,
                        }),
                        id,
                    );
                const over = db
                    .prepare(
                        "select 1 from ai_task_attempts where task_id=? and over_limit=1",
                    )
                    .get(id);
                db.prepare(
                    "update ai_tasks set status=?,result_id=?,reason=?,updated_at=?,seq=seq+1 where id=?",
                ).run(
                    status,
                    cancelled || unresolved || stopped
                        ? null
                        : (completion?.resultId ?? null),
                    unresolved
                        ? "结果未知，请核对任务状态"
                        : over
                          ? "实际用量超限，已停止新增调用"
                          : cancelled
                            ? null
                            : stopped
                              ? "时长耗尽"
                              : (completion?.reason ?? null),
                    this.#now(),
                    id,
                );
                if (changesConversation(row.kind))
                    changedConversation = current.conversation_id;
            });
        } catch (error) {
            await this.#store.nativeTransaction((db) => {
                const current = db
                    .prepare(
                        "select status,generation,conversation_id from ai_tasks where id=?",
                    )
                    .get(id);
                if (
                    current?.generation !== generation ||
                    !["running", "cancel_requested"].includes(
                        String(current.status),
                    )
                )
                    return;
                // A returned completion failed result authorization or commit. Never
                // downgrade it to a recoverable interruption, even if the route has
                // changed back since the async check. Receipts are independent.
                if (completion && row.kind === "chat")
                    db.prepare("UPDATE ai_tasks SET progress_json=NULL, result_id=NULL WHERE id=?").run(id);
                const unknown = abandon(db, id);
                executor?.interrupt?.(db, input);
                if (current.conversation_id === id) discardEmptyImageConversation(db, userId, id);
                const cancelled = current.status === "cancel_requested";
                const status = cancelled
                    ? "cancelled"
                    : unknown
                      ? "unknown"
                      : db
                              .prepare(
                                  "select 1 from ai_task_attempts where task_id=? and status='settled'",
                              )
                              .get(id) && !completion
                        ? "partial"
                        : "failed";
                db.prepare(
                    `update ai_tasks set status=?,reason=?,seq=seq+1,updated_at=? where id=?`,
                ).run(
                    status,
                    unknown
                        ? "结果未知，请勿重复提交"
                        : cancelled
                          ? null
                          : errorReason(error),
                    this.#now(),
                    id,
                );
                if (changesConversation(row.kind) && current.conversation_id)
                    changedConversation = String(current.conversation_id);
            });
        } finally {
            clearTimeout(timer);
            pending.clear();
            clearTimeout(grace);
            signal.removeEventListener("abort", stop);
            this.#notify(userId, id);
            // The stream only stages the turn. Invalidate other windows after the terminal transaction.
            if (changedConversation)
                publishAiChange(userId, "conversation", changedConversation);
        }
    }
}
