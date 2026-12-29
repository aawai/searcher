import type { DatabaseSync } from "node:sqlite";
import type {
    TaskBudget,
    UsageLimits,
    UsageReport,
} from "../../shared/ai/tasks.ts";
import { AiServiceError } from "./errors.ts";

const defaults: UsageLimits = {
    maxConcurrent: 2,
    maxCalls: 10000,
    maxImages: 1000,
    maxDurationMs: 86400000,
    maxStorageBytes: 1024 ** 3,
    maxCostMicros: null,
    currency: "USD",
};
export const defaultTaskBudget: TaskBudget = {
    maxCalls: 12,
    maxImages: 4,
    maxDurationMs: 600000,
    maxCostMicros: null,
    currency: "USD",
};
export function amount(n: unknown): number {
    if (typeof n !== "number" || !Number.isSafeInteger(n) || n < 0 || n > 1e12)
        throw new AiServiceError("用量必须为范围内的非负整数");
    return n;
}
export function currency(s: unknown): string {
    if (typeof s !== "string" || !/^([A-Z]{3})$/.test(s))
        throw new AiServiceError("请使用三位大写币种代码");
    return s;
}
export function taskBudget(input: Partial<TaskBudget> = {}): TaskBudget {
    const value = validatedBudget({ ...defaultTaskBudget, ...input });
    if (value.maxDurationMs > 2147483647)
        throw new AiServiceError("任务时长过长");
    return value;
}
function validatedBudget(value: TaskBudget): TaskBudget {
    const { maxCalls, maxImages, maxDurationMs, maxCostMicros } = value;
    return {
        maxCalls: amount(maxCalls),
        maxImages: amount(maxImages),
        maxDurationMs: amount(maxDurationMs),
        maxCostMicros: maxCostMicros === null ? null : amount(maxCostMicros),
        currency: currency(value.currency),
    };
}
export function readLimits(
    db: DatabaseSync,
    scope: string,
): { limits: UsageLimits; revision: number } {
    const row = db
        .prepare(
            "select limits_json,revision from ai_usage_limits where scope=?",
        )
        .get(scope);
    if (row)
        return {
            limits: JSON.parse(String(row.limits_json)),
            revision: Number(row.revision),
        };
    if (scope === "system")
        return {
            limits: {
                ...defaults,
                maxConcurrent: 32,
                maxStorageBytes: 100 * 1024 ** 3,
            },
            revision: 0,
        };
    return {
        limits: {
            ...defaults,
            maxConcurrent: scope.startsWith("provider:") ? 4 : 2,
        },
        revision: 0,
    };
}
export function updateLimits(
    db: DatabaseSync,
    scope: string,
    input: UsageLimits,
    revision: number,
) {
    const limits = {
        ...validatedBudget(input),
        maxStorageBytes: amount(input.maxStorageBytes),
        maxConcurrent: amount(input.maxConcurrent),
    };
    if (limits.maxConcurrent > 32)
        throw new AiServiceError("并发上限不能超过 32");
    if (readLimits(db, scope).revision !== revision)
        throw new AiServiceError("设置已变更，请刷新后重试", 409);
    db.prepare(
        "insert into ai_usage_limits(scope,limits_json,revision) values(?,?,1) on conflict(scope) do update set limits_json=excluded.limits_json,revision=revision+1",
    ).run(scope, JSON.stringify(limits));
}
function storage(db: DatabaseSync, userId?: string) {
    const row = db
        .prepare(
            `select sum(size) as bytes,sum(case when state in ('pending','deleting') then size else 0 end) as reclaimable from ai_blobs ${userId ? "where user_id=?" : ""}`,
        )
        .get(...(userId ? [userId] : []));
    const text = db
        .prepare(
            `select sum(max(0,v.size-coalesce(b.size,0))) as bytes from ai_source_versions v
             left join ai_blobs b on b.id=v.asset_id and b.user_id=v.user_id ${userId ? "where v.user_id=?" : ""}`,
        )
        .get(...(userId ? [userId] : []));
    return {
        storageBytes: Number(row?.bytes ?? 0) + Number(text?.bytes ?? 0),
        reclaimableBytes: Number(row?.reclaimable ?? 0),
    };
}
export function assertStorageCapacity(
    db: DatabaseSync,
    userId: string,
    additionalBytes: number,
) {
    if (!amount(additionalBytes)) return;
    if (
        storage(db, userId).storageBytes + additionalBytes >
        readLimits(db, `user:${userId}`).limits.maxStorageBytes
    )
        throw new AiServiceError("账户存储空间不足，请先清理附件", 409);
    if (
        storage(db).storageBytes + additionalBytes >
        readLimits(db, "system").limits.maxStorageBytes
    )
        throw new AiServiceError("系统存储空间不足，请联系管理员", 409);
}
type Scope = "user_id" | "provider_id" | "task_id" | "system";
function totals(db: DatabaseSync, scope: Scope, id: string) {
    // Owner declarations never release shared holds or replace a provider receipt.
    const cost = scope === "user_id"
        ? "coalesce(cost_micros,personal_cost_micros)"
        : "cost_micros";
    const rows = db
        .prepare(`select currency,count(*) as calls,sum(images) as images,sum(duration_ms) as duration,sum(case when status!='settled' then reserved_ms else 0 end) as held,
 sum(${cost}) as settled,
 sum(case when ${cost} is null then upper_micros else 0 end) as reserved,
 sum(case when ${cost} is null and (status='settled' or upper_micros is null) then 1 else 0 end) as uncertain,
 sum(case when ${cost} is null and (status in ('unknown','settled') or upper_micros is null) then 1 else 0 end) as unknown,
 sum(case when status='dispatching' then 1 else 0 end) as active
 from ai_task_attempts where ${scope === "system" ? "" : `${scope}=? and `}status!='released' group by currency`)
        .all(...(scope === "system" ? [] : [id]));
    const sum = (field: string) =>
        rows.reduce((acc, row) => acc + Number(row[field] ?? 0), 0);
    return {
        calls: sum("calls"),
        images: sum("images"),
        durationMs: sum("duration"),
        reservedMs: sum("held"),
        unknown: sum("unknown"),
        active: sum("active"),
        uncertain: sum("uncertain"),
        totals: rows.map((row) => ({
            currency: String(row.currency),
            settledMicros: Number(row.settled ?? 0),
            reservedMicros: Number(row.reserved ?? 0),
        })),
    };
}
function violation(
    usage: Pick<UsageReport, "calls" | "images" | "durationMs" | "totals"> & {
        uncertain: number;
        reservedMs: number;
    },
    limits: TaskBudget,
) {
    if (usage.calls > limits.maxCalls) return "调用次数已超限";
    if (usage.images > limits.maxImages) return "图片数量已超限";
    if (usage.durationMs + usage.reservedMs > limits.maxDurationMs)
        return "累计调用时长已超限";
    if (limits.maxCostMicros !== null) {
        if (
            usage.uncertain ||
            usage.totals.some((row) => row.currency !== limits.currency)
        )
            return "存在未知费用或不同币种，无法满足硬金额限制";
        if (
            usage.totals.some(
                (row) =>
                    row.settledMicros + row.reservedMicros >
                    Number(limits.maxCostMicros),
            )
        )
            return "费用已超限";
    }
    return null;
}
export function usageReport(db: DatabaseSync, userId: string): UsageReport {
    const settings = readLimits(db, `user:${userId}`);
    const usage = totals(db, "user_id", userId);
    const size = storage(db, userId);
    const pending = db
        .prepare(
            `select task_id as taskId,id as attemptId,provider_id as providerId,model_id as modelId,currency,upper_micros as upperMicros,dispatched_at as dispatchedAt from ai_task_attempts where user_id=? and status in ('unknown','settled') and cost_micros is null and personal_cost_micros is null order by dispatched_at desc limit 50`,
        )
        .all(userId) as UsageReport["pending"];
    return {
        ...settings,
        ...size,
        pending,
        totals: usage.totals,
        calls: usage.calls,
        images: usage.images,
        durationMs: usage.durationMs,
        reservedMs: usage.reservedMs,
        unknown: usage.unknown,
        overLimit:
            !!violation(usage, settings.limits) ||
            size.storageBytes > settings.limits.maxStorageBytes,
    };
}
// Called inside the same transaction *after* tentative mutation: rollback is the release on denial.
export function checkLedger(
    db: DatabaseSync,
    userId: string,
    providerId: string,
    taskId: string,
    budget: TaskBudget,
    settling = false,
) {
    const scopes: [Scope, string, TaskBudget, string][] = [
        ["task_id", taskId, budget, "任务"],
        ["user_id", userId, readLimits(db, `user:${userId}`).limits, "账户"],
        [
            "provider_id",
            providerId,
            readLimits(db, `provider:${providerId}`).limits,
            "服务商",
        ],
        ["system", "", readLimits(db, "system").limits, "系统"],
    ];
    let remaining = Infinity;
    for (const [field, id, limit, label] of scopes) {
        // Retention removes only the task budget, never shared accounting.
        if (settling && field === "task_id" && !budget.currency) continue;
        const usage = totals(db, field, id);
        const issue = violation(usage, limit);
        if (issue)
            throw new AiServiceError(`${label}：${issue}，请检查用量设置`, 409);
        if (
            !settling &&
            "maxConcurrent" in limit &&
            usage.active > Number(limit.maxConcurrent)
        )
            throw new AiServiceError(`${label}并发已满`, 429);
        remaining = Math.min(
            remaining,
            limit.maxDurationMs - usage.durationMs - usage.reservedMs,
        );
    }

    return remaining;
}
