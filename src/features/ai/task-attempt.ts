import type { DatabaseSync } from "node:sqlite";
import type { PriceSnapshot } from "../../shared/ai/pricing.ts";
import { estimatePrice, snapshotPrice } from "./pricing.ts";
import type { AttemptQuote, AttemptUsage } from "./task-executor.ts";
import type { TaskRow } from "./task-state.ts";
import type { TaskBudget } from "../../shared/ai/tasks.ts";
import {
    amount,
    assertStorageCapacity,
    checkLedger,
    currency,
} from "./usage-ledger.ts";
import { AiServiceError } from "./errors.ts";

export function reserveAttempt(
    db: DatabaseSync,
    row: TaskRow,
    ordinal: number,
    quote: AttemptQuote,
    now: number,
) {
    const provider = quote.providerId ?? row.provider_id;
    const model = quote.modelId ?? row.model_id;
    const budget: TaskBudget = JSON.parse(row.budget_json);
    const upper = quote.upperMicros == null ? null : amount(quote.upperMicros);
    if (upper === null && !row.confirmed)
        throw new AiServiceError("无法估算费用，请明确确认可能收费", 409);
    if (upper !== null && !quote.priceVersion)
        throw new AiServiceError("价格缺少版本");
    const unit = currency(quote.currency ?? budget.currency);
    const images = amount(quote.images ?? 0);
    const prior = db
        .prepare("select * from ai_task_attempts where task_id=? and ordinal=?")
        .get(row.id, ordinal);
    if (prior) {
        if (
            prior.status !== "prepared" ||
            prior.provider_id !== provider ||
            prior.model_id !== model ||
            prior.upper_micros !== upper ||
            prior.currency !== unit ||
            prior.images !== images ||
            prior.purpose !== (quote.purpose ?? row.kind) ||
            prior.price_version !== (quote.priceVersion ?? null)
        )
            throw new AiServiceError("预占信息变化，请重新确认", 409);
    } else {
        db.prepare(
            `insert into ai_task_attempts(id,task_id,user_id,ordinal,provider_id,model_id,status,upper_micros,price_version,currency,images,requested_images,purpose,prepared_at) values(?,?,?,?,?,?,'prepared',?,?,?,?,?,?,?)`,
        ).run(
            crypto.randomUUID(),
            row.id,
            row.user_id,
            ordinal,
            provider,
            model,
            upper,
            quote.priceVersion ?? null,
            unit,
            images,
            images,
            quote.purpose ?? row.kind,
            now,
        );
    }
    const free = checkLedger(db, row.user_id, provider, row.id, budget);
    // Images need nonempty output; asset writes check the exact physical size.
    if (images) assertStorageCapacity(db, row.user_id, images);
    if (!prior) {
        const hold = Math.min(
            free,
            budget.maxDurationMs - Math.max(0, now - Number(row.started_at)),
            amount(quote.durationMs ?? budget.maxDurationMs),
        );
        if (hold <= 0) throw new AiServiceError("可用时长已耗尽", 409);
        db.prepare(
            "update ai_task_attempts set reserved_ms=? where task_id=? and ordinal=?",
        ).run(hold, row.id, ordinal);
    }
    return String(
        db
            .prepare(
                "select id from ai_task_attempts where task_id=? and ordinal=?",
            )
            .get(row.id, ordinal)?.id,
    );
}
export function attemptQuote(
    db: DatabaseSync,
    taskId: string,
    id: string,
): AttemptQuote {
    const a = db
        .prepare(
            `select * from ai_task_attempts where task_id=? and id=? and status='prepared'`,
        )
        .get(taskId, id);
    if (!a) throw new AiServiceError("尝试已派发或已失效", 409);
    return {
        durationMs: Number(a.reserved_ms),
        purpose: String(a.purpose),
        providerId: String(a.provider_id),
        modelId: String(a.model_id),
        images: Number(a.images),
        upperMicros: a.upper_micros === null ? null : Number(a.upper_micros),
        priceVersion:
            a.price_version === null ? undefined : String(a.price_version),
        currency: String(a.currency),
    };
}
export function dispatchAttempt(
    db: DatabaseSync,
    row: TaskRow,
    id: string,
    now: number,
) {
    const a = db
        .prepare(
            `update ai_task_attempts set status='dispatching',dispatched_at=? where task_id=? and id=? and status='prepared' returning provider_id,model_id,reserved_ms,images`,
        )
        .get(now, row.id, id);
    if (!a) throw new AiServiceError("尝试已派发或已失效", 409);
    if (a.images) assertStorageCapacity(db, row.user_id, Number(a.images));
    // This flag also covers task-only estimates. Account, provider and system
    // limits are re-evaluated against their own live totals by checkLedger.
    if (
        db
            .prepare(
                `select 1 from ai_task_attempts where task_id=? and over_limit=1 and status='settled'`,
            )
            .get(row.id)
    )
        throw new AiServiceError("调用超出预估，请核对用量", 409);
    checkLedger(
        db,
        row.user_id,
        String(a.provider_id),
        row.id,
        JSON.parse(row.budget_json),
    );
    if (!a.reserved_ms)
        throw new AiServiceError("没有时长预占，请重新提交", 409);
    const price = snapshotPrice(db, String(a.provider_id), String(a.model_id), now);
    if (price) db.prepare(
        "update ai_task_attempts set price_snapshot_json=?,currency=case when price_version is null then coalesce(nullif(?,''),currency) else currency end,price_version=coalesce(price_version,?) where id=?",
    ).run(JSON.stringify(price), price.currency, price.version, id);
    return now + Number(a.reserved_ms);
}
export function settleAttempt(
    db: DatabaseSync,
    taskId: string,
    id: string,
    usage: AttemptUsage,
    now: number,
) {
    const a = db
        .prepare(
            `select a.*,t.budget_json from ai_task_attempts a join ai_tasks t on t.id=a.task_id where task_id=? and a.id=?`,
        )
        .get(taskId, id);
    if (!a) throw new AiServiceError("尝试不存在", 404);
    const settled = a.status === "settled";
    if (!settled && a.status !== "dispatching" && a.status !== "unknown")
        throw new AiServiceError("尝试尚未派发", 409);
    const cost = usage.costMicros == null ? null : amount(usage.costMicros);
    if ((usage.upstreamId !== undefined && (!usage.upstreamId.trim() ||
            (a.upstream_id !== null && a.upstream_id !== usage.upstreamId))) ||
        (usage.currency !== undefined && usage.currency !== a.currency) ||
        (usage.priceVersion !== undefined && usage.priceVersion !== a.price_version) ||
        (settled && a.cost_micros !== null && cost !== null && cost !== a.cost_micros)) {
        db.prepare("update ai_task_attempts set receipt_conflict=1 where id=?").run(id);
        return false;
    }
    if (settled && (a.cost_micros !== null || cost === null)) return false;
    // A subsequent payment receipt must refer to the original acceptance. A
    // callback without that evidence cannot retroactively price an execution.
    if (settled && (!a.upstream_id || usage.upstreamId !== a.upstream_id ||
        usage.currency !== a.currency || usage.priceVersion !== a.price_version)) return false;
    const reported = settled ? a.reported_images : usage.images === undefined ? null : amount(usage.images);
    // Without a measured output keep the requested upper bound for the image cap.
    const images = Number(reported ?? a.images);
    const duration = settled ? a.duration_ms : usage.durationMs !== undefined
        ? amount(usage.durationMs) : a.status === "unknown" ? null
        : Math.max(0, now - Number(a.dispatched_at));
    const price: PriceSnapshot | null = a.price_snapshot_json ? JSON.parse(String(a.price_snapshot_json)) : null;
    const estimate = cost === null && price ? estimatePrice(price, { ...usage, calls: 1 }) : null;
    const count = (n: number | undefined) => n === undefined || settled ? null : amount(n);
    db.prepare(
        `update ai_task_attempts set status='settled', cost_micros=?, received_at=?, images=?,reported_images=?,
         input_tokens=coalesce(input_tokens,?),output_tokens=coalesce(output_tokens,?),
         cache_read_tokens=coalesce(cache_read_tokens,?),cache_write_tokens=coalesce(cache_write_tokens,?),
         upstream_id=coalesce(upstream_id,?),duration_ms=?,settled_at=coalesce(settled_at,?),
         estimated_picos=?,estimate_partial=?,estimate_covered_json=?,estimate_tier=? where id=?`,
    ).run(
        cost, cost === null ? null : now, images, reported, count(usage.inputTokens), count(usage.outputTokens),
        count(usage.cacheReadTokens), count(usage.cacheWriteTokens), usage.upstreamId ?? null,
        duration, now, estimate?.picos ?? null, Number(estimate?.partial ?? false),
        estimate ? JSON.stringify(estimate.covered) : null, estimate?.tier ?? null, id,
    );
    let over = Number(duration) > Number(a.reserved_ms) ||
        images > Number(a.requested_images ?? a.images) ||
        (cost !== null && a.upper_micros !== null && cost > Number(a.upper_micros));
    const budget: TaskBudget = JSON.parse(String(a.budget_json));
    try {
        checkLedger(
            db,
            String(a.user_id),
            String(a.provider_id),
            taskId,
            budget,
            true,
        );
    } catch (error) {
        if (!(error instanceof AiServiceError)) throw error;
        over = true;
    }
    db.prepare("update ai_task_attempts set over_limit=? where id=?").run(Number(over), id);
    return true;
}
