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
    const attempts = db
        .prepare(
            `select id as attemptId,model_id as modelId,provider_id as providerId,status,upper_micros as upperMicros,cost_micros as costMicros,personal_cost_micros as personalCostMicros,currency,price_version as priceVersion,duration_ms as durationMs,input_tokens as inputTokens,output_tokens as outputTokens,images,upstream_id as upstreamId,over_limit as overLimit from ai_task_attempts where task_id=? order by ordinal`,
        )
        .all(row.id)
        .map((a) => ({ ...a, overLimit: !!a.overLimit })) as TaskAttempt[];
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
function redact(db: DatabaseSync, id: string) {
    // Shared usage can remain unknown even after a personal declaration.
    // Acceptance may arrive after the request itself has been erased.
    const keepBilling = abandon(db, id);
    db.prepare("delete from ai_research where task_id=?").run(id);
    db.prepare(
        `update ai_tasks set request_hash=null,payload_json=null,
         target_json=case when ? then json_object(
             'providerId',provider_id,'modelId',model_id,
             'authorizationVersion',json_extract(target_json,'$.authorizationVersion'),
             'conversationId',json_extract(target_json,'$.conversationId'),
             'recipients',json_extract(target_json,'$.recipients')
         ) end,kind=case when ? then kind else '' end,
         progress_json=null,predecessor_id=null,conversation_id=null,result_id=null,reason=null,
         provider_id='',model_id='',budget_json='{}',confirmed=0,seq=seq+1,generation=generation+1,
         status=case when status in ('queued','running','cancel_requested') then 'cancelled' else status end where id=?`,
    ).run(Number(keepBilling), Number(keepBilling), id);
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
export function expire(db: DatabaseSync, now: number) {
    for (const row of db
        .prepare(
            `select id from ai_tasks t where payload_json is not null and status in ('succeeded','failed','partial','cancelled') and updated_at<=? and not exists(
                select 1 from ai_task_attempts a where a.task_id=t.id
                and a.status in ('unknown','settled') and a.cost_micros is null and a.personal_cost_micros is null
            )`,
        )
        .all(now - retentionMs))
        redact(db, String(row.id));
    for (const row of db
        .prepare(
            `select distinct conversation_id from ai_tasks t where conversation_id is not null and not exists(select 1 from ai_conversations c where c.id=t.conversation_id and c.user_id=t.user_id and (c.history_enabled=1 or exists(select 1 from ai_temporary_leases l where l.conversation_id=c.id and l.user_id=c.user_id and l.released=0 and l.expires_at>?)))`,
        )
        .all(now))
        purgeConversationTasks(db, String(row.conversation_id));
}
