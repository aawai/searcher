import type { DatabaseSync } from "node:sqlite";
import { projectMessage } from "@shared/ai/projection.ts";
import type { DatabaseStore } from "../../db/database.ts";
import {
    isTaskActive,
    type TaskBudget,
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
import { AiServiceError } from "./errors.ts";
import {
    checkLedger,
    taskBudget,
    readLimits,
    updateLimits,
    usageReport,
    amount,
} from "./usage-ledger.ts";
import {
    abandon,
    assertVisible,
    digest,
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

function compatible(target: TaskTarget, next: TaskTarget) {
    if (
        target.authorizationVersion !== next.authorizationVersion ||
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
    "reason", "created_at", "updated_at",
);
const taskPayload = taskReader("conversation_id", "payload_json");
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
    async revokeUser(userId: string) {
        this.#revocations.set(userId, (this.#revocations.get(userId) ?? 0) + 1);
        const rows = await this.#store.nativeTransaction((db) => {
            const rows = db
                .prepare(
                    `select id,status from ai_tasks where user_id=? and status in ('queued','running','cancel_requested')`,
                )
                .all(userId);
            for (const row of rows) {
                if (row.status === "queued") abandon(db, String(row.id));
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
        for (const row of rows) {
            const id = String(row.id);
            this.#running.get(id)?.abort();
            this.#notify(userId, id);
        }
    }
    async shutdown() {
        this.#closed = true;
        for (const controller of this.#running.values()) controller.abort();
        await Promise.allSettled(this.#workers);
    }
    #lastSweep = -Infinity;
    async #sweep() {
        const now = this.#now();
        if (now - this.#lastSweep < 60000) return;
        await this.#store.nativeTransaction((db) => expire(db, now));
        this.#lastSweep = now;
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
        const target = await executor.authorize(input, "submit");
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
                guardTaskStage(
                    userId,
                    request.kind,
                    input.payload,
                    target.interactiveChat,
                );
                executor.guard?.(db, input, "submit");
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
                    request.confirmUnknownCost === true ? 1 : 0,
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
        if (
            task.kind !== "chat" ||
            task.status === "succeeded" ||
            isTaskActive(task.status)
        )
            throw new AiServiceError("任务不存在", 404);
        return this.#store.nativeTransaction((db) => {
            const row = taskPayload(db, id, userId);
            assertVisible(db, userId, row.conversation_id, this.#now());
            const request = JSON.parse(row.payload_json);
            return { message: projectMessage("user", request.message ?? "") };
        });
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
        const list: TaskSnapshot[] = [];
        let history = 0;
        for (const r of ids) {
            try {
                const task = await this.get(userId, String(r.id));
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
    async cancel(userId: string, id: string) {
        await this.get(userId, id);
        const changed = await this.#store.nativeTransaction((db) => {
            const row = taskState(db, id, userId);
            if (row.status !== "queued" && row.status !== "running")
                return false;
            if (row.status === "queued") abandon(db, id);
            db.prepare(
                `update ai_tasks set status=?,updated_at=?,seq=seq+1 where id=?`,
            ).run(
                row.status === "queued" ? "cancelled" : "cancel_requested",
                this.#now(),
                id,
            );
            return true;
        });
        if (changed) {
            this.#running.get(id)?.abort();
            this.#notify(userId, id);
            this.#kick();
        }
        return this.get(userId, id);
    }
    async recover() {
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
                const uncertain =
                    (dispatched || row.status === "cancel_requested") &&
                    abandon(db, row.id);
                const status =
                    row.status === "cancel_requested"
                        ? "cancelled"
                        : uncertain
                          ? "unknown"
                          : dispatched
                            ? "partial"
                            : "queued";
                if (status !== "queued")
                    executor?.interrupt?.(db, identity(row));
                db.prepare(
                    `update ai_tasks set status=?,reason=?,seq=seq+1,generation=generation+1,progress_json=case when ?='queued' then null else progress_json end,updated_at=? where id=?`,
                ).run(
                    status,
                    uncertain
                        ? "服务中断，可能已收费，请核对"
                        : dispatched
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
            this.#notify(row.user_id, row.id);
        }
        this.#kick();
        const unknown = await this.#store.nativeTransaction(
            (db) =>
                db
                    .prepare(
                        `select * from ai_tasks where target_json is not null and id in (
                            select task_id from ai_task_attempts where status='unknown' and upstream_id is not null
                        )`,
                    )
                    .all() as TaskRow[],
        );
        for (const row of unknown) await this.#queryUpstream(row);
    }
    async #queryUpstream(row: TaskRow) {
        const executor = this.#executors.get(row.kind);
        if (!executor?.reconcile) return;
        const ids = await this.#store.nativeTransaction((db) =>
            db
                .prepare(
                    `select id,upstream_id from ai_task_attempts where task_id=? and status='unknown' and upstream_id is not null`,
                )
                .all(row.id),
        );
        for (const a of ids) {
            try {
                // Expired tasks retain only billing authorization, never the request.
                const input = row.payload_json === null
                    ? { taskId: row.id, userId: row.user_id, payload: null }
                    : identity(row);
                compatible(
                    JSON.parse(row.target_json),
                    await executor.authorize(input, "dispatch"),
                );
                const usage = await executor.reconcile(
                    input,
                    String(a.id),
                    String(a.upstream_id),
                );
                if (usage) await this.#receipt(row, String(a.id), usage);
            } catch {
                continue;
            }
        }
    }
    async #receipt(row: TaskRow, attemptId: string, usage: AttemptUsage) {
        const saved = await this.#store.nativeTransaction((db) => {
            if (!settleAttempt(db, row.id, attemptId, usage, this.#now()))
                return false;
            this.#resolved(db, row.id);
            db.prepare(
                `update ai_tasks set kind='',target_json=null
                 where id=? and payload_json is null and not exists(
                     select 1 from ai_task_attempts where task_id=? and status='unknown'
                 )`,
            ).run(row.id, row.id);
            return true;
        });
        if (saved) this.#notify(row.user_id, row.id);
        return saved;
    }
    #resolved(db: DatabaseSync, id: string) {
        db.prepare(
            `update ai_tasks set seq=seq+1,updated_at=?,
                status=case when status='unknown' and not exists(
                    select 1 from ai_task_attempts where task_id=? and status='unknown' and personal_cost_micros is null
                ) then 'partial' else status end,
                reason=case when status in ('unknown','cancelled') and not exists(
                    select 1 from ai_task_attempts where task_id=? and status in ('unknown','settled') and cost_micros is null and personal_cost_micros is null
                ) then case when status='cancelled' then '任务已取消，费用已记录'
                            else '费用已记录，请检查可用结果' end else reason end
             where id=? and payload_json is not null`,
        ).run(this.#now(), id, id, id);
    }
    async reconcile(
        userId: string,
        id: string,
        attemptId: string,
        costMicros: number,
        evidence: string,
    ) {
        if (!evidence.trim() || evidence.length > 500)
            throw new AiServiceError("请提供对账依据");
        await this.#store.nativeTransaction((db) => {
            const a = db
                .prepare(
                    `select status,cost_micros,personal_cost_micros from ai_task_attempts where task_id=? and user_id=? and id=?`,
                )
                .get(id, userId, attemptId);
            if (!a) throw new AiServiceError("尝试不存在", 404);
            if (
                a.personal_cost_micros !== null ||
                a.cost_micros !== null ||
                (a.status !== "unknown" && a.status !== "settled")
            )
                throw new AiServiceError("此尝试无需对账", 409);
            db.prepare(
                "update ai_task_attempts set personal_cost_micros=?,evidence=? where task_id=? and user_id=? and id=?",
            ).run(amount(costMicros), evidence.trim(), id, userId, attemptId);
            this.#resolved(db, id);
        });
        this.#notify(userId, id);
        return this.usage(userId);
    }
    usage(userId: string) {
        return this.#store.nativeTransaction((db) => usageReport(db, userId));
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
            }
            updateLimits(db, scope, limits, revision);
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
                    for (const [scope, field, val] of [
                        ["system", "1", 1],
                        [`user:${userId}`, "user_id", userId],
                        [
                            `provider:${row.provider_id}`,
                            "provider_id",
                            row.provider_id,
                        ],
                    ] as const) {
                        const limit = readLimits(db, scope).limits
                            .maxConcurrent;
                        if (
                            limit > 0 &&
                            Number(
                                db
                                    .prepare(
                                        `select count(*) n from ai_tasks where status in ('running','cancel_requested') and ${field}=?`,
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
                            return null;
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
            fn: (db: DatabaseSync, current: TaskState) => T,
            phase?: "claim" | "dispatch" | "result" | "checkpoint",
            quote?: AttemptQuote,
        ) => {
            const result = await this.#store.nativeTransaction((db) => {
                const current = taskState(db, id, userId);
                checkCurrent(current, generation);
                if (signal.aborted || this.#now() >= deadline)
                    throw new AiServiceError("任务已停止或时长耗尽", 409);
                assertVisible(db, userId, current.conversation_id, this.#now());
                if (phase === "claim" || phase === "dispatch")
                    guardTaskStage(
                        userId,
                        row.kind,
                        input.payload,
                        target.interactiveChat,
                    );
                if (phase && phase !== "checkpoint")
                    executor?.guard?.(db, input, phase, quote);
                const value = fn(db, current);
                // Checkpoints advance the sequence in the progress write itself.
                if (phase !== "checkpoint") touch(db, id, this.#now());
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
            await mutate((db) => {
                checkLedger(db, userId, target.providerId, id, budget);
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
                            (db) =>
                                dispatchAttempt(
                                    db,
                                    row,
                                    attemptId,
                                    this.#now(),
                                ),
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
                                    `update ai_task_attempts set upstream_id=? where id=? and task_id=? and status in ('dispatching','unknown') and upstream_id is null`,
                                )
                                .run(upstreamId, attemptId, id).changes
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
                        ? "可能已收费，请核对"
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
                if (row.kind === "chat")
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
                executor?.interrupt?.(db, input);
                const unknown = abandon(db, id);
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
                        ? "无法确认结果，可能已收费，请对账"
                        : cancelled
                          ? null
                          : errorReason(error),
                    this.#now(),
                    id,
                );
                if (row.kind === "chat" && current.conversation_id)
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
