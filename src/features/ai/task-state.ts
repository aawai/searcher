import type { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import type {
    TaskSnapshot,
    TaskStatus,
    TaskAttempt,
} from "../../shared/ai/tasks.ts";
import { AiServiceError } from "./errors.ts";
import type { TaskIdentity } from "./task-executor.ts";

export type TaskRow = {
    id: string;
    user_id: string;
    kind: string;
    payload_json: string;
    target_json: string;
    provider_id: string;
    model_id: string;
    conversation_id: string | null;
    predecessor_id: string | null;
    budget_json: string;
    confirmed: number;
    status: TaskStatus;
    generation: number;
    seq: number;
    progress_json: string | null;
    result_id: string | null;
    reason: string | null;
    started_at: number | null;
    terminal_at?: number | null;
    created_at: number;
    updated_at: number;
};
export const retentionMs = 7 * 86400000;
export function digest(input: unknown) {
    const canonical = JSON.stringify(input, (_, value) =>
        value && typeof value === "object" && !Array.isArray(value)
            ? Object.fromEntries(
                  Object.keys(value)
                      .sort()
                      .map((key) => [key, value[key]]),
              )
            : value,
    );
    return createHash("sha256").update(canonical).digest("hex");
}
export function taskRow(db: DatabaseSync, id: string, userId: string) {
    const row = db
        .prepare(
            "select * from ai_tasks where id=? and user_id=? and payload_json is not null",
        )
        .get(id, userId) as TaskRow | undefined;
    if (!row) throw new AiServiceError("任务不存在", 404);
    return row;
}
export function identity(row: TaskRow): TaskIdentity {
    return {
        taskId: row.id,
        userId: row.user_id,
        payload: JSON.parse(row.payload_json),
    };
}
export function hasActiveConversationTask(db: DatabaseSync, userId: string, conversationId: string) {
    return !!db.prepare(
        `SELECT 1 FROM ai_tasks WHERE conversation_id=? AND user_id=?
         AND status IN ('queued','running','cancel_requested') LIMIT 1`,
    ).get(conversationId, userId);
}
export function assertBranchIdle(db: DatabaseSync, userId: string, conversationId: string) {
    if (hasActiveConversationTask(db, userId, conversationId))
        throw new AiServiceError("当前对话还有任务进行中，请等待结束后再切换分支。", 409);
}
export function assertVisible(
    db: DatabaseSync,
    userId: string,
    id: string | null,
    now: number,
) {
    if (
        id !== null &&
        !db
            .prepare(
                `select 1 from ai_conversations c where c.id=? and c.user_id=? and deleted_at is null and temporary_delete_pending=0 and (history_enabled=1 or exists(select 1 from ai_temporary_leases l where l.user_id=c.user_id and l.conversation_id=c.id and l.released=0 and l.expires_at>?))`,
            )
            .get(id, userId, now)
    )
        throw new AiServiceError("对话不存在或临时租约已到期", 404);
}
export function snapshot(
    db: DatabaseSync,
    row: Omit<TaskRow, "payload_json" | "target_json" | "confirmed" | "started_at" | "predecessor_id">,
): TaskSnapshot {
    const progress = row.progress_json ? JSON.parse(row.progress_json) : null;
    const meta = row.kind === "chat" && progress?.meta;
    const lease = meta?.temporaryLease;
    if (lease && row.conversation_id && meta.conversationId === row.conversation_id) {
        // A lease can be renewed after the last progress checkpoint. Never substitute
        // another tab's lease when reauthorizing a delayed snapshot.
        const current = db.prepare(
            "select expires_at from ai_temporary_leases where id=? and conversation_id=? and user_id=? and released=0",
        ).get(lease.id, row.conversation_id, row.user_id);
        if (current) lease.expiresAt = current.expires_at;
    }
    let expiresAt = row.terminal_at == null ? undefined : row.terminal_at + retentionMs;
    // Follow-up tasks and image tasks may lack the initial lease in progress.
    // Their cached copies may not outlive the last current holder either.
    if (row.conversation_id && expiresAt !== undefined && !lease) {
        const lastLease = db.prepare(
            "select max(expires_at) as deadline from ai_temporary_leases where conversation_id=? and user_id=? and released=0",
        ).get(row.conversation_id, row.user_id);
        if (typeof lastLease?.deadline === "number") expiresAt = Math.min(expiresAt, lastLease.deadline);
    }
    const attempts = db
        .prepare(
            `select id as attemptId,model_id as modelId,provider_id as providerId,billing_scope as billingScope,status,upper_micros as upperMicros,cost_micros as costMicros,estimated_picos as estimatedPicos,estimate_partial as estimatePartial,
                    json_extract(price_snapshot_json,'$.currency') as estimateCurrency,
                    receipt_conflict as receiptConflict,currency,price_version as priceVersion,duration_ms as durationMs,input_tokens as inputTokens,output_tokens as outputTokens,images,reported_images as reportedImages,requested_images as requestedImages,upstream_id as upstreamId,over_limit as overLimit from ai_task_attempts where task_id=? order by ordinal`,
        )
        .all(row.id)
        .map((a) => ({
            ...a,
            overLimit: !!a.overLimit,
            estimatePartial: !!a.estimatePartial,
            receiptConflict: !!a.receiptConflict,
        })) as TaskAttempt[];
    return {
        taskId: row.id,
        kind: row.kind,
        conversationId: row.conversation_id,
        providerId: row.provider_id,
        modelId: row.model_id,
        status: row.status,
        seq: row.seq,
        generation: row.generation,
        resultId: row.result_id,
        progress,
        reason: row.reason,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        expiresAt,
        budget: JSON.parse(row.budget_json),
        attempts,
    };
}
export function abandon(db: DatabaseSync, id: string) {
    db.prepare(
        `update ai_task_attempts set status=case status when 'prepared' then 'released' else 'unknown' end where task_id=? and status in ('prepared','dispatching')`,
    ).run(id);
    return !!db
        .prepare(
            `select 1 from ai_task_attempts where task_id=? and status='unknown'`,
        )
        .get(id);
}
// Only image tasks creating their own conversation use their task id as its id.
// Keep an idempotency tombstone but never leave a temporary prompt without a lease.
export function discardEmptyImageConversation(db: DatabaseSync, userId: string, id: string) {
    const deleted = db.prepare(`DELETE FROM ai_conversations WHERE id=? AND user_id=?
        AND EXISTS (SELECT 1 FROM ai_tasks WHERE id=? AND user_id=? AND conversation_id=id
            AND kind IN ('image-generation','image-editing'))
        AND NOT EXISTS (SELECT 1 FROM ai_messages WHERE conversation_id=?) RETURNING history_enabled`)
        .get(id, userId, id, userId, id);
    if (!deleted) return false;
    // Backup redaction also recognizes unbound temporary requests.
    db.prepare("UPDATE ai_tasks SET conversation_id=NULL,payload_json=? WHERE id=?")
        .run(deleted.history_enabled ? "{}" : '{"historyEnabled":false}', id);
    return true;
}

export function redact(db: DatabaseSync, id: string, now?: number) {
    // An execution receipt need not contain a price. Keep authorization
    // for late billing independently of personal declarations.
    const keepBilling = abandon(db, id) || !!db.prepare(
        `select 1 from ai_task_attempts where task_id=? and status='settled' and cost_micros is null`,
    ).get(id);
    db.prepare("delete from ai_research where task_id=?").run(id);
    // A revoked worker cannot finish its streaming placeholder on restore.
    const stagedImages = db.prepare(
        `select m.id, m.parent_message_id parentId from ai_messages m
         join ai_tasks t on t.id=m.task_id
         where m.task_id=? and m.role='assistant' and m.status='streaming'
         and t.kind in ('image-generation','image-editing')`,
    ).all(id) as Array<{ id: string; parentId: string | null }>;
    db.prepare("delete from ai_messages where task_id=? and role='assistant' and status='streaming'").run(id);
    for (const row of stagedImages) {
        if (!row.parentId) continue;
        db.prepare(
            `delete from ai_messages where id=? and role='user'
             and not exists (select 1 from ai_messages child where child.parent_message_id=ai_messages.id)`,
        ).run(row.parentId);
    }
    db.prepare(
        `update ai_tasks set request_hash=null,payload_json=null,
         target_json=case when ? then json_object(
             'providerId',provider_id,'modelId',model_id,
             'authorizationVersion',json_extract(target_json,'$.authorizationVersion'),
             -- Scalar subqueries do not preserve SQLite's JSON subtype.
             'recipients',json((
                 select json_group_array(json_object('providerId',a.provider_id,'modelId',a.model_id))
                 from ai_task_attempts a where a.task_id=ai_tasks.id and a.user_id=ai_tasks.user_id
                 and a.status in ('unknown','settled') and a.cost_micros is null
                 and exists(select 1 from json_each(ai_tasks.target_json,'$.recipients') r
                     where r.value->>'providerId'=a.provider_id and r.value->>'modelId'=a.model_id)
             ))
         ) end,kind=case when ? then kind else '' end,
         terminal_at=coalesce(terminal_at,?),
         progress_json=null,predecessor_id=null,conversation_id=null,result_id=null,reason=null,
         provider_id='',model_id='',budget_json='{}',confirmed=0,seq=seq+1,generation=generation+1,
         status=case when status in ('queued','running','cancel_requested') then 'cancelled' else status end where id=? and payload_json is not null`,
    ).run(Number(keepBilling), Number(keepBilling), now ?? null, id);
}
export function purgeAccountTasks(db: DatabaseSync, userId: string, now: number) {
    const rows = db.prepare(
        "select id,status from ai_tasks where user_id=? and payload_json is not null",
    ).all(userId) as Pick<TaskRow, "id" | "status">[];
    for (const row of rows) {
        if (row.status === "queued" || row.status === "running" || row.status === "cancel_requested")
            discardEmptyImageConversation(db, userId, row.id);
        redact(db, row.id, now);
    }
    return rows;
}
export function purgeConversationTasks(
    db: DatabaseSync,
    conversationId: string,
) {
    for (const row of db
        .prepare("select id from ai_tasks where conversation_id=?")
        .all(conversationId)) {
        redact(db, String(row.id));
    }
}
/** A later lease or history conversion must not resurrect expired task copies. */
export function purgeUnleasedTasks(db: DatabaseSync, conversationId: string, now: number) {
    if (!db.prepare(
        `select 1 from ai_temporary_leases where conversation_id=? and released=0 and expires_at>?`,
    ).get(conversationId, now))
        purgeConversationTasks(db, conversationId);
}

/** Run in the scope-change transaction, before publishing the new scope. */
export function freezeUnresolvedTasks(
    db: DatabaseSync,
    userId: string,
    scope: { conversationId: string } | { spaceId: string },
) {
    const conversations = "conversationId" in scope
        ? "select id from ai_conversations where user_id=? and id=?"
        : "select id from ai_conversations where user_id=? and space_id=? and deleted_at is null";
    const id = "conversationId" in scope ? scope.conversationId : scope.spaceId;
    if (db.prepare(
        `with affected as (${conversations})
         select 1 from ai_tasks where conversation_id in affected and user_id=?
             and status in ('queued','running','cancel_requested')
         union all select 1 from ai_messages where conversation_id in affected and status='streaming'
         limit 1`,
    ).get(userId, id, userId))
        throw new AiServiceError("对话中有排队或正在生成的任务，请先等待或停止。", 409);
    for (const row of db.prepare(
        `select id from ai_tasks t where user_id=? and conversation_id in (${conversations}) and
         (status='unknown' or exists(select 1 from ai_task_attempts a
             where a.task_id=t.id and a.status in ('dispatching','unknown')))`,
    ).all(userId, userId, id))
        redact(db, String(row.id));
}

export function expire(db: DatabaseSync, now: number) {
    for (const owner of db.prepare(
        `select id,soft_deleted_at from users where soft_deleted_at is not null
         and exists(select 1 from ai_tasks where user_id=users.id and payload_json is not null)`,
    ).all())
        purgeAccountTasks(db, String(owner.id), Number(owner.soft_deleted_at));
    for (const row of db
        .prepare(
            `select id from ai_tasks where terminal_at<=? and payload_json is not null
             and status in ('succeeded','failed','partial','cancelled','unknown')`,
        )
        .all(now - retentionMs))
        redact(db, String(row.id));
    for (const row of db
        .prepare(
            `select id from ai_tasks t where conversation_id is not null and not exists(
                select 1 from ai_conversations c where c.id=t.conversation_id and c.user_id=t.user_id
                and c.deleted_at is null and c.temporary_delete_pending=0 and
                (c.history_enabled=1 or exists(select 1 from ai_temporary_leases l
                    where l.conversation_id=c.id and l.user_id=c.user_id and l.released=0 and l.expires_at>?)))`,
        )
        .all(now))
        redact(db, String(row.id));
}
