import { addPicos, type PriceSnapshot } from "../../shared/ai/pricing.ts";
import { needsSharedApproval } from "./rollout.ts";
import type { DatabaseSync, SQLOutputValue } from "node:sqlite";
import type {
    TaskBudget,
    UsageLimits,
    UsageReport, UsagePeriod, UsageMetrics, UsageGroup,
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
        .prepare(`select currency,count(*) as calls,sum(images) as images,sum(duration_ms) as duration,sum(case when duration_ms is null then reserved_ms else 0 end) as held,
 sum(${cost}) as settled,
 sum(case when ${cost} is null then upper_micros else 0 end) as reserved,
 sum(case when ${cost} is null and upper_micros is null then 1 else 0 end) as uncertain,
 sum(case when cost_micros is null and dispatched_at is not null then 1 else 0 end) as outstanding,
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
        outstanding: sum("outstanding"),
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
    usage: Pick<ReturnType<typeof totals>, "calls" | "images" | "durationMs" | "totals"> & {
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
export function requireSharedScope(db: DatabaseSync, scope: string) {
    if (scope === "system") return;
    if (!scope.startsWith("provider:") || !db.prepare(
        "select 1 from ai_providers where id=? and scope='system'",
    ).get(scope.slice(9))) throw new AiServiceError("共享服务商不存在", 404);
}
export function adminUsage(db: DatabaseSync, scope: string) {
    requireSharedScope(db, scope);
    const settings = readLimits(db, scope);
    const provider = scope === "system" ? null : scope.slice(9);
    const usage = totals(db, provider === null ? "system" : "provider_id", provider ?? "");
    const affectedModels = db.prepare(
        `select p.id as providerId,p.name as providerName,m.model_id as modelId
         from ai_models m join ai_providers p on p.id=m.provider_id
         where p.enabled=1 and m.enabled=1 and p.scope='system' and (? is null or p.id=?)`,
    ).all(provider, provider);
    return {
        ...settings,
        exposure: {
            outstanding: usage.outstanding,
            reason: violation(usage, settings.limits),
            affectedModels,
            holds: settings.limits.maxCostMicros === null ? [] : usage.totals
                .filter(t => t.reservedMicros > 0).map(({ currency, reservedMicros }) => ({ currency, reservedMicros })),
        },
    };
}
export function usageWindow(period = "total", timeZone = "UTC", now: number): {
    period: UsagePeriod; timeZone: string; since: number | null;
} {
    if (period !== "month" && period !== "30d" && period !== "total")
        throw new AiServiceError("不支持的用量周期");
    let calendar: Intl.DateTimeFormat;
    try {
        calendar = new Intl.DateTimeFormat("en-CA", {
            timeZone, year: "numeric", month: "2-digit", day: "2-digit",
        });
    } catch (error) {
        if (!(error instanceof RangeError)) throw error;
        throw new AiServiceError("时区无效");
    }
    if (period === "total") return { period, timeZone, since: null };
    // Compare local calendar days, not fixed UTC offsets: midnight may be skipped by DST.
    const dayAt = (at: number) => {
        const parts = calendar.formatToParts(at);
        const value = (type: string) => Number(parts.find((p) => p.type === type)?.value);
        return Date.UTC(value("year"), value("month") - 1, value("day"));
    };
    const today = new Date(dayAt(now));
    const first = period === "month" ? today.setUTCDate(1) : today.setUTCDate(today.getUTCDate() - 29);
    let low = first - 86400000, high = first + 86400000;
    while (low < high) {
        const mid = Math.floor((low + high) / 2);
        if (dayAt(mid) < first) low = mid + 1;
        else high = mid;
    }
    return { period, timeZone, since: low };
}
function metrics(): UsageMetrics {
    return {
        calls: 0, possibleCalls: 0, inputTokens: 0, outputTokens: 0,
        missingInput: 0, missingOutput: 0, images: 0, requestedImages: 0,
        pendingImages: 0, missingImages: 0, durationMs: 0, missingDuration: 0, unknown: 0,
        conflicts: 0, free: 0, subscription: 0, local: 0, totals: [],
    };
}
function money(m: UsageMetrics, currency: string) {
    let entry = m.totals.find((t) => t.currency === currency);
    if (!entry) {
        entry = {
            currency, settledMicros: 0, reservedMicros: 0, receipts: 0,
            receivedAt: null, legacyDeclarations: 0, legacyMicros: 0,
            estimatedPicos: "0", estimates: 0, partial: 0, sources: [],
        };
        m.totals.push(entry);
    }
    return entry;
}
type Dispatch = Record<string, SQLOutputValue>;
function countDispatch(m: UsageMetrics, a: Dispatch, personalCap: boolean, price: PriceSnapshot | null) {
    const settled = a.status === "settled";
    if (settled || a.upstream_id) m.calls++;
    else m.possibleCalls++;
    const requested = Number(a.requested_images ?? a.images);
    m.requestedImages += requested;
    if (!settled) m.pendingImages += requested;
    else if (a.reported_images !== null) m.images += Number(a.reported_images);
    else if (requested) m.missingImages++;
    if (a.input_tokens === null) m.missingInput++;
    else m.inputTokens += Number(a.input_tokens);
    if (a.output_tokens === null) m.missingOutput++;
    else m.outputTokens += Number(a.output_tokens);
    if (a.duration_ms === null) m.missingDuration++;
    else m.durationMs += Number(a.duration_ms);
    if (a.receipt_conflict) m.conflicts++;
    const unit = String(a.currency);
    if (a.personal_cost_micros !== null) {
        const t = money(m, unit);
        t.legacyDeclarations++;
        t.legacyMicros += Number(a.personal_cost_micros);
    }
    if (a.cost_micros !== null) {
        const t = money(m, unit);
        t.settledMicros += Number(a.cost_micros);
        t.receipts++;
        const received = a.received_at ?? a.settled_at;
        if (received !== null) t.receivedAt = Math.max(t.receivedAt ?? 0, Number(received));
        return;
    }
    if (personalCap && a.personal_cost_micros === null && a.upper_micros !== null)
        money(m, unit).reservedMicros += Number(a.upper_micros);
    if (price && price.kind !== "metered") m[price.kind]++;
    if (!price || a.estimated_picos === null) {
        if (price?.kind !== "free") m.unknown++;
        return;
    }
    const total = money(m, price.currency);
    total.estimatedPicos = addPicos(total.estimatedPicos, String(a.estimated_picos));
    total.estimates++;
    if (a.estimate_partial) total.partial++;
    const tier = a.estimate_tier === null ? null : String(a.estimate_tier);
    const covered: string[] = JSON.parse(String(a.estimate_covered_json ?? "[]"));
    if (!total.sources.some((s) => s.version === price.version && s.source === price.source &&
        s.updatedAt === price.updatedAt && s.tier === tier && s.covered.length === covered.length &&
        s.covered.every((label, i) => label === covered[i]))) {
        const { source, version, updatedAt } = price;
        total.sources.push({ source, version, updatedAt, tier, covered });
    }
}
export function usageReport(db: DatabaseSync, userId: string, period?: string, timeZone?: string, now = Date.now()): UsageReport {
    const window = usageWindow(period, timeZone, now);
    const settings = readLimits(db, `user:${userId}`);
    const personalCap = settings.limits.maxCostMicros !== null;
    const lifetime = totals(db, "user_id", userId);
    const size = storage(db, userId);
    const report = metrics();
    const groups = new Map<string, UsageGroup>();
    const visible = "(p.owner_user_id=? or p.scope='system')";
    const attempts = db.prepare(`select a.provider_id,a.model_id,a.purpose,a.status,a.upstream_id,
        a.requested_images,a.images,a.reported_images,a.input_tokens,a.output_tokens,a.duration_ms,a.receipt_conflict,
        a.currency,a.personal_cost_micros,a.cost_micros,a.received_at,a.settled_at,a.upper_micros,
        a.price_snapshot_json,a.estimated_picos,a.estimate_partial,a.estimate_tier,a.estimate_covered_json,
        p.name as provider_name from ai_task_attempts a left join ai_providers p on p.id=a.provider_id and ${visible}
        where a.user_id=? and a.status in ('dispatching','settled','unknown') and a.dispatched_at between ? and ?`)
        .iterate(userId, userId, window.since ?? 0, now);
    for (const a of attempts) {
        const providerId = String(a.provider_id), modelId = String(a.model_id), purpose = String(a.purpose || "unknown");
        const key = JSON.stringify([providerId, modelId, purpose]);
        let group = groups.get(key);
        if (!group) {
            group = { ...metrics(), providerId, modelId, purpose,
                ...(a.provider_name ? { providerName: String(a.provider_name) } : {}) };
            groups.set(key, group);
        }
        const price = a.price_snapshot_json ? JSON.parse(String(a.price_snapshot_json)) : null;
        countDispatch(report, a, personalCap, price);
        countDispatch(group, a, personalCap, price);
    }
    const affectedModels = db.prepare(`select p.id as providerId,p.name as providerName,m.model_id as modelId
        from ai_models m join ai_providers p on p.id=m.provider_id where p.enabled=1 and m.enabled=1 and (p.owner_user_id=? or
        (p.scope='system' and m.visible_to_users=1 and (?=0 or p.shared_usage_pending=0
            or (m.supports_text=1 and m.supports_streaming=1))))`)
        .all(userId, Number(needsSharedApproval())) as unknown as UsageReport["affectedModels"];
    return {
        ...settings, ...size, ...window, ...report, groups: [...groups.values()], affectedModels,
        outstanding: lifetime.outstanding,
        holds: personalCap ? lifetime.totals.filter(t => t.reservedMicros > 0)
            .map(({ currency, reservedMicros }) => ({ currency, reservedMicros })) : [],
        reservedMs: lifetime.reservedMs,
        overLimit: !!violation(lifetime, settings.limits) || size.storageBytes > settings.limits.maxStorageBytes,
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
