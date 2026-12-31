import { addPicos, type PriceSnapshot } from "../../shared/ai/pricing.ts";
import { needsSharedApproval } from "./rollout.ts";
import { parseModelMetadata } from "./model-capabilities.ts";
import type { DatabaseSync, SQLOutputValue } from "node:sqlite";
import type {
    SharedAccessMode,
    SharedQuotaPeriod,
    SharedQuotaPolicy,
    SharedQuotaUsageSummary,
    SharedQuotaWindowFloor,
    SharedUserQuotaOverride,
    TaskBudget,
    UsageLimits,
    UsageReport,
    UsagePeriod,
    UsageMetrics,
    UsageGroup,
} from "../../shared/ai/tasks.ts";
import { AiServiceError } from "./errors.ts";

// Server capacity applies to every task, independently of the shared-key policy.
export const SERVER_MAX_CONCURRENT = 32;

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
    maxCalls: 30,
    maxImages: 4,
    maxDurationMs: 600000,
    maxCostMicros: null,
    currency: "USD",
};

/** Determines billing ownership from authoritative DB provider scope; never returns legacy_unknown. */
export function resolveAttemptBillingScope(
    db: DatabaseSync,
    providerId: string,
    explicit?: "personal" | "shared",
): "personal" | "shared" {
    // P1-09: pure local tasks (e.g. source-index) never consume shared quotas.
    if (providerId === "local") {
        return "personal";
    }
    if (providerId) {
        const row = db
            .prepare("select scope from ai_providers where id=?")
            .get(providerId);
        if (row) {
            return row.scope === "user" ? "personal" : "shared";
        }
    }
    if (providerId.startsWith("search:") || providerId === "public-web") {
        return "shared";
    }
    if (explicit === "personal" || explicit === "shared") {
        return explicit;
    }
    return "shared";
}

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
                maxConcurrent: SERVER_MAX_CONCURRENT,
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

function nullableAmount(n: unknown): number | null {
    if (n === null || n === undefined) return null;
    return amount(n);
}

function validateSharedPeriod(period: unknown): SharedQuotaPeriod {
    if (period !== "day" && period !== "month" && period !== "total") {
        throw new AiServiceError("不支持的共享限额周期，仅支持 day、month 或 total");
    }
    return period;
}

function validateTimeZone(timeZone: unknown): string {
    if (typeof timeZone !== "string" || !timeZone.trim()) {
        throw new AiServiceError("时区无效");
    }
    try {
        new Intl.DateTimeFormat("en-CA", {
            timeZone,
            year: "numeric",
            month: "2-digit",
            day: "2-digit",
        });
    } catch (error) {
        if (!(error instanceof RangeError)) throw error;
        throw new AiServiceError("时区无效");
    }
    return timeZone;
}

function localDayStartUtc(
    calendar: Intl.DateTimeFormat,
    targetDayUtcMs: number,
): number {
    const dayAt = (at: number) => {
        const parts = calendar.formatToParts(at);
        const value = (type: string) =>
            Number(parts.find((p) => p.type === type)?.value);
        return Date.UTC(value("year"), value("month") - 1, value("day"));
    };
    let low = targetDayUtcMs - 86400000;
    let high = targetDayUtcMs + 86400000;
    while (low < high) {
        const mid = Math.floor((low + high) / 2);
        if (dayAt(mid) < targetDayUtcMs) low = mid + 1;
        else high = mid;
    }
    return low;
}

/** DST-safe local calendar window for shared quota periods (day / month / total). */
export function sharedWindow(
    period: SharedQuotaPeriod = "month",
    timeZone = "UTC",
    now = Date.now(),
): {
    period: SharedQuotaPeriod;
    timeZone: string;
    since: number | null;
    resetsAt: number | null;
} {
    const validPeriod = validateSharedPeriod(period);
    const validZone = validateTimeZone(timeZone);
    if (validPeriod === "total") {
        return { period: validPeriod, timeZone: validZone, since: null, resetsAt: null };
    }
    const calendar = new Intl.DateTimeFormat("en-CA", {
        timeZone: validZone,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
    });
    const parts = calendar.formatToParts(now);
    const part = (type: string) => Number(parts.find((p) => p.type === type)?.value);
    const year = part("year");
    const month = part("month") - 1;
    const day = part("day");
    if (validPeriod === "day") {
        const startDay = Date.UTC(year, month, day);
        const nextDay = Date.UTC(year, month, day + 1);
        return {
            period: validPeriod,
            timeZone: validZone,
            since: localDayStartUtc(calendar, startDay),
            resetsAt: localDayStartUtc(calendar, nextDay),
        };
    }
    const startMonth = Date.UTC(year, month, 1);
    const nextMonth = Date.UTC(year, month + 1, 1);
    return {
        period: validPeriod,
        timeZone: validZone,
        since: localDayStartUtc(calendar, startMonth),
        resetsAt: localDayStartUtc(calendar, nextMonth),
    };
}

function defaultSharedPolicy(scope: string): SharedQuotaPolicy {
    return {
        period: "month",
        timeZone: "UTC",
        maxCalls: null,
        maxImages: null,
        maxTokens: null,
        maxCostMicros: null,
        maxDurationMs: null,
        currency: "USD",
        maxConcurrent: scope === "system" ? 32 : scope.startsWith("provider:") ? 4 : 2,
        ...(scope === "system" ? { maxStorageBytes: 100 * 1024 ** 3 } : {}),
        sharedAccess: "allowed",
    };
}

function normalizeWindowFloor(raw: unknown): SharedQuotaWindowFloor | null {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    const obj = raw as Record<string, unknown>;
    const since = obj.since === null ? null : typeof obj.since === "number" && Number.isFinite(obj.since) ? obj.since : undefined;
    const until = obj.until === null ? null : typeof obj.until === "number" && Number.isFinite(obj.until) ? obj.until : undefined;
    if (since === undefined || until === undefined) return null;
    return { since, until };
}

function mergeActiveFloors(
    floors: Array<SharedQuotaWindowFloor | null | undefined>,
    now: number,
): SharedQuotaWindowFloor | null {
    let best: SharedQuotaWindowFloor | null = null;
    for (const floor of floors) {
        if (!floor) continue;
        if (floor.until !== null && now >= floor.until) continue;
        if (!best) {
            best = floor;
            continue;
        }
        const since =
            best.since === null || floor.since === null
                ? null
                : Math.min(best.since, floor.since);
        const until =
            best.until === null || floor.until === null
                ? null
                : Math.max(best.until, floor.until);
        best = { since, until };
    }
    return best;
}

function effectiveWindow(policy: SharedQuotaPolicy, now: number) {
    const win = sharedWindow(policy.period, policy.timeZone, now);
    const activeFloor = mergeActiveFloors([policy.windowFloor], now);
    if (!activeFloor) {
        return { ...win, effectiveSince: win.since };
    }
    const effectiveSince =
        win.since === null || activeFloor.since === null
            ? null
            : Math.min(win.since, activeFloor.since);
    return { ...win, effectiveSince };
}

function computeNextFloor(
    prevPolicy: SharedQuotaPolicy,
    nextPeriod: SharedQuotaPeriod,
    nextTimeZone: string,
    now: number,
): SharedQuotaWindowFloor | null {
    const prevWin = effectiveWindow(prevPolicy, now);
    const nextWin = sharedWindow(nextPeriod, nextTimeZone, now);
    if (
        nextWin.since !== null &&
        (prevWin.effectiveSince === null || nextWin.since > prevWin.effectiveSince)
    ) {
        return { since: prevWin.effectiveSince, until: nextWin.resetsAt };
    }
    return null;
}

function normalizeStoredSharedPolicy(
    scope: string,
    raw: Record<string, unknown>,
): SharedQuotaPolicy {
    const base = defaultSharedPolicy(scope);
    const period: SharedQuotaPeriod =
        raw.period === "day" || raw.period === "month" || raw.period === "total"
            ? raw.period
            : "total";
    const timeZone = typeof raw.timeZone === "string" && raw.timeZone.trim()
        ? raw.timeZone
        : "UTC";
    const numOrNull = (val: unknown) =>
        val === null || val === undefined ? null : Number(val);
    const windowFloor = normalizeWindowFloor(raw.windowFloor);
    return {
        period,
        timeZone,
        maxCalls: numOrNull(raw.maxCalls),
        maxImages: numOrNull(raw.maxImages),
        maxTokens: numOrNull(raw.maxTokens),
        maxCostMicros: numOrNull(raw.maxCostMicros),
        maxDurationMs: numOrNull(raw.maxDurationMs),
        currency: typeof raw.currency === "string" ? raw.currency : "USD",
        maxConcurrent: typeof raw.maxConcurrent === "number"
            ? raw.maxConcurrent
            : base.maxConcurrent,
        ...(typeof raw.maxStorageBytes === "number"
            ? { maxStorageBytes: raw.maxStorageBytes }
            : scope === "system"
              ? { maxStorageBytes: base.maxStorageBytes }
              : {}),
        sharedAccess: raw.sharedAccess === "disabled" ? "disabled" : "allowed",
        ...(windowFloor ? { windowFloor } : {}),
    };
}

export function readSharedPolicy(
    db: DatabaseSync,
    scope: string,
): { policy: SharedQuotaPolicy; revision: number } {
    const row = db
        .prepare("select limits_json,revision from ai_usage_limits where scope=?")
        .get(scope);
    if (!row) {
        return { policy: defaultSharedPolicy(scope), revision: 0 };
    }
    const raw = JSON.parse(String(row.limits_json)) as Record<string, unknown>;
    return {
        policy: normalizeStoredSharedPolicy(scope, raw),
        revision: Number(row.revision),
    };
}

export function updateSharedPolicy(
    db: DatabaseSync,
    scope: string,
    input: Partial<SharedQuotaPolicy>,
    revision: number,
    now = Date.now(),
): { policy: SharedQuotaPolicy; revision: number } {
    if (scope.startsWith("shared:user:")) {
        throw new AiServiceError("请使用单用户共享额度覆盖接口", 400);
    }
    const current = readSharedPolicy(db, scope);
    if (current.revision !== revision) {
        throw new AiServiceError("设置已变更，请刷新后重试", 409);
    }
    const maxConcurrent = input.maxConcurrent === undefined
        ? current.policy.maxConcurrent
        : amount(input.maxConcurrent);
    if (maxConcurrent > 32) {
        throw new AiServiceError("并发上限不能超过 32");
    }
    const nextPeriod = input.period !== undefined
        ? validateSharedPeriod(input.period)
        : current.policy.period;
    const nextTimeZone = input.timeZone !== undefined
        ? validateTimeZone(input.timeZone)
        : current.policy.timeZone;
    const windowFloor = computeNextFloor(
        current.policy,
        nextPeriod,
        nextTimeZone,
        now,
    );
    const policy: SharedQuotaPolicy = {
        period: nextPeriod,
        timeZone: nextTimeZone,
        maxCalls: input.maxCalls !== undefined
            ? nullableAmount(input.maxCalls)
            : current.policy.maxCalls,
        maxImages: input.maxImages !== undefined
            ? nullableAmount(input.maxImages)
            : current.policy.maxImages,
        maxTokens: input.maxTokens !== undefined
            ? nullableAmount(input.maxTokens)
            : current.policy.maxTokens,
        maxCostMicros: input.maxCostMicros !== undefined
            ? nullableAmount(input.maxCostMicros)
            : current.policy.maxCostMicros,
        maxDurationMs: input.maxDurationMs !== undefined
            ? nullableAmount(input.maxDurationMs)
            : current.policy.maxDurationMs,
        currency: input.currency !== undefined
            ? currency(input.currency)
            : current.policy.currency,
        maxConcurrent,
        ...(scope === "system"
            ? {
                  maxStorageBytes: input.maxStorageBytes !== undefined
                      ? amount(input.maxStorageBytes)
                      : (current.policy.maxStorageBytes ?? 100 * 1024 ** 3),
              }
            : {}),
        sharedAccess:
            input.sharedAccess !== undefined
                ? input.sharedAccess === "disabled"
                    ? "disabled"
                    : "allowed"
                : (current.policy.sharedAccess ?? "allowed"),
        ...(windowFloor ? { windowFloor } : {}),
    };
    if (scope === "shared:default_user" &&
        (nextPeriod !== current.policy.period || nextTimeZone !== current.policy.timeZone)) {
        // Partial calendars have their own boundaries. Full inheritance can also
        // carry an earlier start from a previous, independent calendar.
        const rows = db.prepare(
            "select scope,limits_json from ai_usage_limits where scope glob 'shared:user:*'",
        ).all();
        for (const row of rows) {
            const override = JSON.parse(String(row.limits_json)) as SharedUserQuotaOverride;
            const ownPeriod = override.period === "inherit" ? undefined : override.period;
            const ownZone = override.timeZone === "inherit" ? undefined : override.timeZone;
            if (ownPeriod && ownZone) continue;
            const inheritsBoth = !ownPeriod && !ownZone;
            if (inheritsBoth && !override.windowFloor) continue;
            const previous = {
                ...current.policy,
                period: ownPeriod ?? current.policy.period,
                timeZone: ownZone ?? current.policy.timeZone,
                windowFloor: inheritsBoth
                    ? mergeActiveFloors([override.windowFloor, current.policy.windowFloor], now)
                    : override.windowFloor,
            };
            const period = ownPeriod ?? nextPeriod;
            const zone = ownZone ?? nextTimeZone;
            if (period === previous.period && zone === previous.timeZone) continue;
            const floor = computeNextFloor(previous, period, zone, now);
            if (!floor && !override.windowFloor) continue;
            db.prepare("update ai_usage_limits set limits_json=? where scope=?")
                .run(JSON.stringify({ ...override, windowFloor: floor }), row.scope);
        }
    }
    db.prepare(
        "insert into ai_usage_limits(scope,limits_json,revision) values(?,?,1) on conflict(scope) do update set limits_json=excluded.limits_json,revision=revision+1",
    ).run(scope, JSON.stringify(policy));
    return readSharedPolicy(db, scope);
}

const DEFAULT_USER_OVERRIDE: SharedUserQuotaOverride = {
    sharedAccess: "inherit",
    period: "inherit",
    timeZone: "inherit",
    maxCalls: "inherit",
    maxImages: "inherit",
    maxTokens: "inherit",
    maxCostMicros: "inherit",
    currency: "inherit",
    maxConcurrent: "inherit",
};

function validateOverrideValue(val: unknown): "inherit" | number | null {
    if (val === undefined || val === "inherit") return "inherit";
    if (val === null) return null;
    return amount(val);
}

export function readSharedUserOverride(
    db: DatabaseSync,
    userId: string,
): { override: SharedUserQuotaOverride; revision: number } {
    const row = db
        .prepare("select limits_json,revision from ai_usage_limits where scope=?")
        .get(`shared:user:${userId}`);
    if (!row) {
        return { override: { ...DEFAULT_USER_OVERRIDE }, revision: 0 };
    }
    const raw = JSON.parse(String(row.limits_json)) as Record<string, unknown>;
    const access: SharedAccessMode =
        raw.sharedAccess === "allowed" || raw.sharedAccess === "disabled"
            ? raw.sharedAccess
            : "inherit";
    const field = (v: unknown): "inherit" | number | null =>
        v === null ? null : typeof v === "number" ? v : "inherit";
    return {
        override: {
            sharedAccess: access,
            period: raw.period === "day" || raw.period === "month" || raw.period === "total"
                ? raw.period
                : "inherit",
            timeZone: typeof raw.timeZone === "string" && raw.timeZone !== "inherit"
                ? raw.timeZone
                : "inherit",
            maxCalls: field(raw.maxCalls),
            maxImages: field(raw.maxImages),
            maxTokens: field(raw.maxTokens),
            maxCostMicros: field(raw.maxCostMicros),
            currency: typeof raw.currency === "string" && raw.currency !== "inherit"
                ? raw.currency
                : "inherit",
            maxConcurrent: field(raw.maxConcurrent),
            ...(normalizeWindowFloor(raw.windowFloor)
                ? { windowFloor: normalizeWindowFloor(raw.windowFloor) }
                : {}),
        },
        revision: Number(row.revision),
    };
}

export function updateSharedUserOverride(
    db: DatabaseSync,
    userId: string,
    input: Partial<SharedUserQuotaOverride>,
    revision: number,
    now = Date.now(),
): { override: SharedUserQuotaOverride; revision: number } {
    const current = readSharedUserOverride(db, userId);
    if (current.revision !== revision) {
        throw new AiServiceError("用户共享额度设置已变更，请刷新后重试", 409);
    }
    const prevResolved = resolveEffectiveSharedUserPolicy(db, userId, now);
    const access: SharedAccessMode =
        input.sharedAccess === undefined
            ? current.override.sharedAccess
            : input.sharedAccess === "inherit" ||
                input.sharedAccess === "allowed" ||
                input.sharedAccess === "disabled"
              ? input.sharedAccess
              : (() => {
                    throw new AiServiceError("无效的共享访问权限值");
                })();
    const maxConcurrent = input.maxConcurrent === undefined
        ? current.override.maxConcurrent
        : validateOverrideValue(input.maxConcurrent);
    if (typeof maxConcurrent === "number" && maxConcurrent > 32) {
        throw new AiServiceError("并发上限不能超过 32");
    }
    const nextPeriod = input.period === undefined
        ? (current.override.period ?? "inherit")
        : input.period === "inherit"
          ? "inherit"
          : validateSharedPeriod(input.period);
    const nextTimeZone = input.timeZone === undefined
        ? (current.override.timeZone ?? "inherit")
        : input.timeZone === "inherit"
          ? "inherit"
          : validateTimeZone(input.timeZone);
    const effectivePeriod = nextPeriod === "inherit" ? prevResolved.defaultPolicy.period : nextPeriod;
    const effectiveTimeZone = nextTimeZone === "inherit" ? prevResolved.defaultPolicy.timeZone : nextTimeZone;
    const windowFloor = computeNextFloor(
        prevResolved.policy,
        effectivePeriod,
        effectiveTimeZone,
        now,
    );
    const override: SharedUserQuotaOverride = {
        sharedAccess: access,
        period: nextPeriod,
        timeZone: nextTimeZone,
        maxCalls: input.maxCalls === undefined
            ? current.override.maxCalls
            : validateOverrideValue(input.maxCalls),
        maxImages: input.maxImages === undefined
            ? current.override.maxImages
            : validateOverrideValue(input.maxImages),
        maxTokens: input.maxTokens === undefined
            ? current.override.maxTokens
            : validateOverrideValue(input.maxTokens),
        maxCostMicros: input.maxCostMicros === undefined
            ? current.override.maxCostMicros
            : validateOverrideValue(input.maxCostMicros),
        currency: input.currency === undefined
            ? (current.override.currency ?? "inherit")
            : input.currency === "inherit"
              ? "inherit"
              : currency(input.currency),
        maxConcurrent,
        ...(windowFloor ? { windowFloor } : {}),
    };
    db.prepare(
        "insert into ai_usage_limits(scope,limits_json,revision) values(?,?,1) on conflict(scope) do update set limits_json=excluded.limits_json,revision=revision+1",
    ).run(`shared:user:${userId}`, JSON.stringify(override));
    return readSharedUserOverride(db, userId);
}

export function resolveEffectiveSharedUserPolicy(
    db: DatabaseSync,
    userId: string,
    now = Date.now(),
): {
    access: "allowed" | "disabled";
    policy: SharedQuotaPolicy;
    override: SharedUserQuotaOverride;
    overrideRevision: number;
    defaultPolicy: SharedQuotaPolicy;
    defaultRevision: number;
} {
    const { policy: defaultPolicy, revision: defaultRevision } = readSharedPolicy(
        db,
        "shared:default_user",
    );
    const { override, revision: overrideRevision } = readSharedUserOverride(
        db,
        userId,
    );
    const pick = (v: QuotaOverrideVal, fallback: number | null): number | null =>
        v === "inherit" ? fallback : v;
    const access: "allowed" | "disabled" =
        override.sharedAccess === "inherit"
            ? (defaultPolicy.sharedAccess ?? "allowed")
            : override.sharedAccess;
    const usesDefaultWindow = override.period === "inherit" && override.timeZone === "inherit";
    const mergedFloor = mergeActiveFloors(
        [override.windowFloor, usesDefaultWindow ? defaultPolicy.windowFloor : null], now,
    );
    const policy: SharedQuotaPolicy = {
        period: override.period && override.period !== "inherit"
            ? override.period
            : defaultPolicy.period,
        timeZone: override.timeZone && override.timeZone !== "inherit"
            ? override.timeZone
            : defaultPolicy.timeZone,
        maxCalls: pick(override.maxCalls, defaultPolicy.maxCalls),
        maxImages: pick(override.maxImages, defaultPolicy.maxImages),
        maxTokens: pick(override.maxTokens, defaultPolicy.maxTokens),
        maxCostMicros: pick(override.maxCostMicros, defaultPolicy.maxCostMicros),
        maxDurationMs: defaultPolicy.maxDurationMs,
        currency: override.currency && override.currency !== "inherit"
            ? override.currency
            : defaultPolicy.currency,
        maxConcurrent: override.maxConcurrent !== undefined && override.maxConcurrent !== "inherit"
            ? (override.maxConcurrent ?? 32)
            : defaultPolicy.maxConcurrent,
        sharedAccess: access,
        ...(mergedFloor ? { windowFloor: mergedFloor } : {}),
    };
    return { access, policy, override, overrideRevision, defaultPolicy, defaultRevision };
}
type QuotaOverrideVal = "inherit" | number | null;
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
function activeCount(db: DatabaseSync, scope: Scope, id: string, sharedOnly = false): number {
    const clauses: string[] = ["status='dispatching'"];
    const params: SQLOutputValue[] = [];
    if (scope !== "system") {
        clauses.push(`${scope}=?`);
        params.push(id);
    }
    if (sharedOnly) {
        clauses.push("billing_scope='shared'");
    }
    const row = db
        .prepare(`select count(*) as active from ai_task_attempts where ${clauses.join(" and ")}`)
        .get(...params);
    return Number(row?.active ?? 0);
}
function totals(
    db: DatabaseSync,
    scope: Scope,
    id: string,
    sharedOnly = false,
    since: number | null = null,
    includeLegacyHolds = sharedOnly,
    until: number | null = null,
) {
    // Owner declarations never release shared holds or replace a provider receipt.
    const cost = scope === "user_id" && !sharedOnly
        ? "coalesce(cost_micros,personal_cost_micros)"
        : "cost_micros";
    const where: string[] = ["status!='released'"];
    const params: SQLOutputValue[] = [];
    if (scope !== "system") {
        where.push(`${scope}=?`);
        params.push(id);
    }
    if (sharedOnly) {
        if (scope === "user_id" || !includeLegacyHolds) {
            // Strictly isolate deterministic shared counts from personal keys and legacy_unknown.
            where.push("billing_scope='shared'");
        } else {
            // Only actual payments replacing a carried hold constrain the shared pool.
            where.push(
                `(billing_scope='shared' or (billing_scope='legacy_unknown' and (
                    status in ('dispatching','unknown') or
                    (status='settled' and upper_micros is not null and (cost_micros is null or legacy_hold_paid=1))
                )))`,
            );
        }
    }
    if (since !== null) {
        where.push("coalesce(dispatched_at,prepared_at)>=?");
        params.push(since);
    }
    if (until !== null) {
        // P2-01: enforce window upper bound so late receipts from prior periods never bleed into new periods.
        where.push("coalesce(dispatched_at,prepared_at)<?");
        params.push(until);
    }
    const countExpr = "billing_scope!='legacy_unknown' or status in ('dispatching','unknown')";
    const rows = db
        .prepare(`select currency,
 sum(case when ${countExpr} then 1 else 0 end) as calls,
 sum(case when ${countExpr} then images else 0 end) as images,
 sum(case when ${countExpr} then duration_ms else 0 end) as duration,
 sum(case when (${countExpr}) and duration_ms is null then reserved_ms else 0 end) as held,
 sum(case when (${countExpr}) and status='settled' and input_tokens is not null and output_tokens is not null then input_tokens+output_tokens else 0 end) as settled_tokens,
 sum(case when (${countExpr}) and (status in ('prepared','dispatching','unknown') or (status='settled' and (input_tokens is null or output_tokens is null))) then reserved_tokens else 0 end) as reserved_tokens,
 sum(case when (${countExpr}) and (status in ('prepared','dispatching','unknown') or (status='settled' and (input_tokens is null or output_tokens is null))) and reserved_tokens<=0 and purpose not in ('web-search','webpage-fetch','image-generation','image-editing') then 1 else 0 end) as uncertain_tokens,
 sum(${cost}) as settled,
 sum(case when ${cost} is null then upper_micros else 0 end) as reserved,
 sum(case when (${countExpr}) and ${cost} is null and upper_micros is null then 1 else 0 end) as uncertain,
 sum(case when cost_micros is null and dispatched_at is not null then 1 else 0 end) as outstanding,
 sum(case when (${countExpr}) and status='dispatching' then 1 else 0 end) as active
 from ai_task_attempts where ${where.join(" and ")} group by currency`)
        .all(...params);
    const sum = (field: string) =>
        rows.reduce((acc, row) => acc + Number(row[field] ?? 0), 0);
    return {
        calls: sum("calls"),
        images: sum("images"),
        settledTokens: sum("settled_tokens"),
        reservedTokens: sum("reserved_tokens"),
        uncertainTokens: sum("uncertain_tokens"),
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
function formatResetHint(resetsAt: number | null, timeZone: string): string {
    if (resetsAt === null) return "";
    try {
        const label = new Intl.DateTimeFormat("zh-CN", {
            timeZone,
            month: "numeric",
            day: "numeric",
            hour: "2-digit",
            minute: "2-digit",
        }).format(resetsAt);
        return `（将于 ${label} 重置）`;
    } catch {
        return "";
    }
}
function sharedPolicyViolation(
    usage: ReturnType<typeof totals>,
    policy: SharedQuotaPolicy,
    resetsAt: number | null,
    label: string,
): string | null {
    const suffix = `${formatResetHint(resetsAt, policy.timeZone)}，可切换个人模型或添加个人服务商`;
    if (policy.maxCalls !== null && usage.calls > policy.maxCalls) {
        return `${label}：调用次数已超限${suffix}`;
    }
    if (policy.maxImages !== null && usage.images > policy.maxImages) {
        return `${label}：图片数量已超限${suffix}`;
    }
    if (policy.maxTokens !== null) {
        if (usage.uncertainTokens > 0) {
            return `${label}：当前共享调用缺少可信 Token 上界，无法满足 Token 硬上限；管理员可改用次数或图片限额`;
        }
        if (usage.settledTokens + usage.reservedTokens > policy.maxTokens) {
            return `${label}：Token 用量已超限${suffix}`;
        }
    }
    if (
        policy.maxDurationMs !== null &&
        usage.durationMs + usage.reservedMs > policy.maxDurationMs
    ) {
        return `${label}：累计调用时长已超限${suffix}`;
    }
    if (policy.maxCostMicros !== null) {
        if (usage.uncertain) {
            return `${label}：缺少可信费用上界，参考价与手动费率仅用于估算。请管理员改用调用次数或 Token 限额`;
        }
        if (usage.totals.some((row) => row.currency !== policy.currency)) {
            return `${label}：币种与金额限额不一致，无法派发`;
        }
        if (
            usage.totals.some(
                (row) =>
                    row.settledMicros + row.reservedMicros >
                    Number(policy.maxCostMicros),
            )
        ) {
            return `${label}：费用已超限${suffix}`;
        }
    }
    return null;
}
function violation(
    usage: Pick<ReturnType<typeof totals>, "calls" | "images" | "durationMs" | "totals"> & {
        uncertain: number;
        reservedMs: number;
    },
    limits: TaskBudget,
    skipCost = false,
) {
    if (usage.calls > limits.maxCalls) return "调用次数已超限";
    if (usage.images > limits.maxImages) return "图片数量已超限";
    if (usage.durationMs + usage.reservedMs > limits.maxDurationMs)
        return "累计调用时长已超限";
    if (!skipCost && limits.maxCostMicros !== null) {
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
    if (scope === "system" || scope === "shared:default_user") return;
    if (scope.startsWith("shared:user:")) {
        if (!db.prepare("select 1 from users where id=?").get(scope.slice(12))) {
            throw new AiServiceError("用户不存在", 404);
        }
        return;
    }
    if (!scope.startsWith("provider:") || !db.prepare(
        "select 1 from ai_providers where id=? and scope='system'",
    ).get(scope.slice(9))) throw new AiServiceError("共享服务商不存在", 404);
}
export function sharedUsageSummary(
    db: DatabaseSync,
    scope: Scope,
    id: string,
    policy: SharedQuotaPolicy,
    now = Date.now(),
): SharedQuotaUsageSummary {
    const window = effectiveWindow(policy, now);
    const usage = totals(db, scope, id, true, window.effectiveSince, false, window.resetsAt);
    const legacyWhere = ["billing_scope='legacy_unknown'", "status!='released'"];
    const legacyParams: SQLOutputValue[] = [];
    if (scope !== "system") {
        legacyWhere.push("provider_id=?");
        legacyParams.push(id);
    }
    if (window.effectiveSince !== null) {
        legacyWhere.push("coalesce(dispatched_at,prepared_at)>=?");
        legacyParams.push(window.effectiveSince);
    }
    if (window.resetsAt !== null) {
        legacyWhere.push("coalesce(dispatched_at,prepared_at)<?");
        legacyParams.push(window.resetsAt);
    }
    const legacyUnknown = scope === "user_id"
        ? undefined
        : Number(
              db
                  .prepare(
                      `select count(*) as n from ai_task_attempts where ${legacyWhere.join(" and ")}`,
                  )
                  .get(...legacyParams)?.n ?? 0,
          );
    // P2-03: never relabel another currency's spend as policy.currency.
    const currencyEntry = usage.totals.find((t) => t.currency === policy.currency);
    return {
        period: window.period,
        timeZone: window.timeZone,
        since: window.effectiveSince,
        resetsAt: window.resetsAt,
        unknownCosts: usage.uncertain,
        calls: usage.calls,
        images: usage.images,
        tokens: usage.settledTokens,
        reservedTokens: usage.reservedTokens,
        settledMicros: currencyEntry?.settledMicros ?? 0,
        reservedMicros: currencyEntry?.reservedMicros ?? 0,
        currency: policy.currency,
        currencyTotals: usage.totals,
        ...(legacyUnknown !== undefined ? { legacyUnknown } : {}),
    };
}
export function adminUsage(db: DatabaseSync, scope: string, now = Date.now()) {
    requireSharedScope(db, scope);
    if (scope === "shared:default_user") {
        const { policy, revision } = readSharedPolicy(db, scope);
        return { limits: policy, policy, revision, legacyUnknown: 0, exposure: { outstanding: 0, reason: null, affectedModels: [], holds: [] } };
    }
    if (scope.startsWith("shared:user:")) {
        const userId = scope.slice(12);
        const resolved = resolveEffectiveSharedUserPolicy(db, userId, now);
        const usage = sharedUsageSummary(db, "user_id", userId, resolved.policy, now);
        return {
            limits: resolved.policy,
            override: resolved.override,
            effective: resolved.policy,
            defaultPolicy: resolved.defaultPolicy,
            usage,
            revision: resolved.overrideRevision,
            legacyUnknown: 0,
            exposure: { outstanding: 0, reason: null, affectedModels: [], holds: [] },
        };
    }
    const { policy, revision } = readSharedPolicy(db, scope);
    const settings = readLimits(db, scope);
    const provider = scope === "system" ? null : scope.slice(9);
    const window = effectiveWindow(policy, now);
    const usage = totals(db, provider === null ? "system" : "provider_id", provider ?? "", true, window.effectiveSince, true, window.resetsAt);
    const summary = sharedUsageSummary(db, provider === null ? "system" : "provider_id", provider ?? "", policy, now);
    const affectedModels = db.prepare(
        `select p.id as providerId,p.name as providerName,m.model_id as modelId
         from ai_models m join ai_providers p on p.id=m.provider_id
         where p.enabled=1 and m.enabled=1 and p.scope='system' and (? is null or p.id=?)`,
    ).all(provider, provider);
    return {
        ...settings,
        policy,
        usage: summary,
        legacyUnknown: summary.legacyUnknown ?? 0,
        exposure: {
            outstanding: usage.outstanding,
            reason: sharedPolicyViolation(usage, policy, window.resetsAt, provider === null ? "系统" : "服务商"),
            affectedModels,
            holds: policy.maxCostMicros === null ? [] : usage.totals
                .filter(t => t.reservedMicros > 0).map(({ currency, reservedMicros }) => ({ currency, reservedMicros })),
        },
    };
}
export function adminQuotasOverview(
    db: DatabaseSync,
    query: { q?: string; page?: number; pageSize?: number } = {},
    now = Date.now(),
) {
    const sys = readSharedPolicy(db, "system");
    const sysUsage = sharedUsageSummary(db, "system", "", sys.policy, now);
    const def = readSharedPolicy(db, "shared:default_user");
    const providerRows = db
        .prepare("select id,name,base_url,enabled,shared_usage_pending from ai_providers where scope='system' order by created_at desc")
        .all() as Array<{ id: string; name: string; base_url: string; enabled: number; shared_usage_pending: number }>;
    const providers = providerRows.map((p) => {
        const cfg = readSharedPolicy(db, `provider:${p.id}`);
        const usage = sharedUsageSummary(db, "provider_id", p.id, cfg.policy, now);
        return {
            id: p.id,
            name: p.name,
            baseUrl: p.base_url,
            enabled: Boolean(p.enabled),
            sharedUsagePending: Boolean(p.shared_usage_pending),
            policy: cfg.policy,
            revision: cfg.revision,
            usage,
        };
    });
    const page = Math.max(1, Number(query.page ?? 1));
    const pageSize = Math.min(50, Math.max(1, Number(query.pageSize ?? 20)));
    const term = (query.q ?? "").trim();
    const pattern = term ? `%${term}%` : null;
    const whereUser = pattern ? "where (username like ? or display_name like ?)" : "";
    const userParams: SQLOutputValue[] = pattern ? [pattern, pattern] : [];
    const total = Number(
        db.prepare(`select count(*) as n from users ${whereUser}`).get(...userParams)?.n ?? 0,
    );
    const userRows = db
        .prepare(`select id,username,display_name,role,disabled from users ${whereUser} order by created_at asc limit ? offset ?`)
        .all(...userParams, pageSize, (page - 1) * pageSize) as Array<{
        id: string; username: string; display_name: string | null; role: string; disabled: number;
    }>;
    const users = userRows.map((u) => {
        const resolved = resolveEffectiveSharedUserPolicy(db, u.id, now);
        const usage = sharedUsageSummary(db, "user_id", u.id, resolved.policy, now);
        return {
            id: u.id,
            username: u.username,
            displayName: u.display_name || u.username,
            role: u.role,
            disabled: Boolean(u.disabled),
            access: resolved.access,
            override: resolved.override,
            effective: resolved.policy,
            revision: resolved.overrideRevision,
            usage,
        };
    });
    return {
        system: { policy: sys.policy, revision: sys.revision, usage: sysUsage },
        defaultUser: { policy: def.policy, revision: def.revision },
        providers,
        users: { items: users, total, page, pageSize },
    };
}
export function adminUserQuotaDetail(db: DatabaseSync, userId: string, now = Date.now()) {
    const user = db
        .prepare("select id,username,display_name,role,disabled from users where id=?")
        .get(userId) as { id: string; username: string; display_name: string | null; role: string; disabled: number } | undefined;
    if (!user) throw new AiServiceError("用户不存在", 404);
    const resolved = resolveEffectiveSharedUserPolicy(db, userId, now);
    const usage = sharedUsageSummary(db, "user_id", userId, resolved.policy, now);
    return {
        user: {
            id: user.id,
            username: user.username,
            displayName: user.display_name || user.username,
            role: user.role,
            disabled: Boolean(user.disabled),
        },
        access: resolved.access,
        override: resolved.override,
        effective: resolved.policy,
        defaultPolicy: resolved.defaultPolicy,
        revision: resolved.overrideRevision,
        usage,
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
    const personalReport = metrics();
    const personalGroups = new Map<string, UsageGroup>();
    const visible = "(p.owner_user_id=? or p.scope='system')";
    const attempts = db.prepare(`select a.provider_id,a.model_id,a.purpose,a.billing_scope,a.status,a.upstream_id,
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
        if (a.billing_scope === "personal") {
            let personalGroup = personalGroups.get(key);
            if (!personalGroup) {
                personalGroup = { ...metrics(), providerId, modelId, purpose,
                    ...(a.provider_name ? { providerName: String(a.provider_name) } : {}) };
                personalGroups.set(key, personalGroup);
            }
            countDispatch(personalReport, a, personalCap, price);
            countDispatch(personalGroup, a, personalCap, price);
        }
    }
    const affectedModels: UsageReport["affectedModels"] = [];
    let availableSharedCount = 0;
    const models = db.prepare(`select p.id as providerId,p.name as providerName,m.model_id as modelId,
        p.scope, m.supports_text and m.supports_streaming as chat,
        case when p.scope='system' and not (m.supports_text and m.supports_streaming) then m.metadata_json end as metadata
        from ai_models m join ai_providers p on p.id=m.provider_id where p.enabled=1 and m.enabled=1 and (p.owner_user_id=? or
        (p.scope='system' and m.visible_to_users=1 and (?=0 or p.shared_usage_pending=0
            or (m.supports_text=1 and m.supports_streaming=1))))`)
        .iterate(userId, Number(needsSharedApproval()));
    for (const model of models) {
        if (model.scope === "system") {
            if (!model.chat) {
                const caps = parseModelMetadata(model.metadata as string | null).capabilities;
                if (!(caps?.overrides?.imageGeneration ?? caps?.discovered?.imageGeneration) &&
                    !(caps?.overrides?.imageEditing ?? caps?.discovered?.imageEditing)) continue;
            }
            availableSharedCount++;
        }
        affectedModels.push({
            providerId: String(model.providerId), providerName: String(model.providerName), modelId: String(model.modelId),
        });
    }
    const sharedResolved = resolveEffectiveSharedUserPolicy(db, userId, now);
    const sharedUsage = sharedUsageSummary(db, "user_id", userId, sharedResolved.policy, now);
    return {
        ...settings, ...size, ...window, ...report, groups: [...groups.values()],
        personalUsage: { ...personalReport, groups: [...personalGroups.values()] },
        affectedModels,
        outstanding: lifetime.outstanding,
        holds: personalCap ? lifetime.totals.filter(t => t.reservedMicros > 0)
            .map(({ currency, reservedMicros }) => ({ currency, reservedMicros })) : [],
        reservedMs: lifetime.reservedMs,
        overLimit: size.storageBytes > settings.limits.maxStorageBytes,
        legacyPersonalCostLimitNotice: settings.revision > 0 && settings.limits.maxCostMicros !== null,
        sharedSummary: {
            access: sharedResolved.access,
            effectivePolicy: sharedResolved.policy,
            usage: sharedUsage,
            availableModelsCount: availableSharedCount,
        },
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
    billingScope: "personal" | "shared" = "shared",
    now = Date.now(),
) {
    const taskUsage = totals(db, "task_id", taskId);
    const taskIssue = settling && !budget.currency
        ? null
        : violation(taskUsage, budget, billingScope === "personal");
    if (taskIssue) {
        throw new AiServiceError(`任务：${taskIssue}`, 409);
    }
    let remaining = budget.maxDurationMs - taskUsage.durationMs - taskUsage.reservedMs;

    if (!settling) {
        const userMax = Math.max(1, readLimits(db, `user:${userId}`).limits.maxConcurrent);
        if (activeCount(db, "user_id", userId) > userMax)
            throw new AiServiceError("账户并发已满", 429);
        if (activeCount(db, "system", "") > SERVER_MAX_CONCURRENT)
            throw new AiServiceError("系统并发已满", 429);
    }
    if (billingScope === "personal") return remaining;

    const userResolved = resolveEffectiveSharedUserPolicy(db, userId, now);
    if (!settling && userResolved.access === "disabled") {
        throw new AiServiceError(
            "管理员已停用您的共享模型使用权限，请使用个人 API Key",
            403,
        );
    }
    const layers: [Scope, string, SharedQuotaPolicy, string][] = [
        ["user_id", userId, userResolved.policy, "个人共享额度"],
        ["provider_id", providerId, readSharedPolicy(db, `provider:${providerId}`).policy, "服务商"],
        ["system", "", readSharedPolicy(db, "system").policy, "系统"],
    ];
    for (const [field, id, policy, label] of layers) {
        const win = effectiveWindow(policy, now);
        const usage = totals(db, field, id, true, win.effectiveSince, true, win.resetsAt);
        const issue = sharedPolicyViolation(usage, policy, win.resetsAt, label);
        if (issue) {
            throw new AiServiceError(issue, 409);
        }
        // P2-02: shared concurrency only counts shared dispatches, never personal keys.
        if (!settling && activeCount(db, field, id, true) > Number(policy.maxConcurrent)) {
            throw new AiServiceError(`${label}并发已满`, 429);
        }
        if (policy.maxDurationMs !== null) {
            remaining = Math.min(
                remaining,
                policy.maxDurationMs - usage.durationMs - usage.reservedMs,
            );
        }
    }

    return remaining;
}
