import type { DatabaseSync } from "node:sqlite";
import { expect, test, vi } from "vitest";
import { AiService } from "./service.ts";
import { dispatchAttempt, settleAttempt } from "./task-attempt.ts";
import type { TaskRow } from "./task-state.ts";
import { ADMIN_USER, SECOND_USER, TEST_KEY, TEST_USER, createOpenAIMockFetch, createTestProvider, withAiTestStore } from "./test-helpers.ts";
import { adminUserQuotaDetail, checkLedger, sharedUsageSummary, updateSharedPolicy, updateSharedUserOverride, usageReport } from "./usage-ledger.ts";

const user = TEST_USER.id;
const budget = { maxCalls: 20, maxImages: 10, maxDurationMs: 60000, maxCostMicros: null, currency: "USD" };
const earlier = Date.UTC(2026, 0, 10, 15);
const later = Date.UTC(2026, 0, 10, 17);
const tomorrow = Date.UTC(2026, 0, 11, 16);

function seed(db: DatabaseSync) {
    const task = db.prepare(`insert into ai_tasks(id,user_id,key_hash,kind,provider_id,model_id,budget_json,confirmed,status,created_at,updated_at)
        values('task',?,'hash','chat','provider','model',?,0,'running',?,?) returning *`)
        .get(user, JSON.stringify(budget), earlier, earlier) as TaskRow;
    const insert = db.prepare(`insert into ai_task_attempts(id,task_id,user_id,ordinal,provider_id,model_id,billing_scope,status,currency,upper_micros,cost_micros,images,purpose,prepared_at,dispatched_at,settled_at,upstream_id,price_version,reserved_ms)
        values(?,'task',?,?,'provider','model',?,?,'USD',?,?,0,'chat',?,?,?,?, 'v1',100)`);
    let ordinal = 0;
    function attempt(id: string, scope: string, status: string, upper: number, paid: number | null, at = earlier) {
        insert.run(id, user, ++ordinal, scope, status, upper, paid, at, status === 'prepared' ? null : at, status === 'settled' ? at : null, id);
    }
    return { task, attempt };
}

test("部分继承以用户实际日界延续消费，独立日历不受默认月界变更影响", () =>
    withAiTestStore(async store => store.nativeTransaction(db => {
        const { attempt } = seed(db);
        const previous = earlier - 2 * 86400000;
        updateSharedUserOverride(db, user, { period: "day", maxConcurrent: null }, 0, previous);
        updateSharedUserOverride(db, user, { maxImages: 3 }, 1, earlier);
        updateSharedUserOverride(db, SECOND_USER.id, { period: "day", timeZone: "UTC" }, 0, previous);
        attempt("spent", "shared", "settled", 0, 0);
        updateSharedPolicy(db, "shared:default_user", { timeZone: "Asia/Shanghai", maxCalls: 1 }, 0, later);
        const detail = adminUserQuotaDetail(db, user, later);
        expect(detail.override.maxConcurrent).toBeNull();
        expect(detail.usage).toMatchObject({ calls: 1, since: Date.UTC(2026, 0, 10), resetsAt: tomorrow });
        expect(usageReport(db, user, "total", "UTC", later).sharedSummary?.usage).toEqual(detail.usage);
        attempt("probe", "shared", "prepared", 0, null, later);
        expect(() => checkLedger(db, user, "provider", "task", budget, false, "shared", later)).toThrow(/个人共享额度：调用次数/);
        expect(adminUserQuotaDetail(db, user, tomorrow).usage.calls).toBe(0);
        updateSharedPolicy(db, "shared:default_user", { period: "day" }, 1, later);
        expect(adminUserQuotaDetail(db, SECOND_USER.id, later).usage.since).toBe(Date.UTC(2026, 0, 10));
    })));

test("累计恢复完全继承后再切换默认时区，历史消费保留到新日界", () =>
    withAiTestStore(async store => store.nativeTransaction(db => {
        const { attempt } = seed(db);
        const previous = earlier - 2 * 86400000;
        updateSharedPolicy(db, "shared:default_user", { period: "day", timeZone: "UTC", maxCalls: 1 }, 0, previous);
        updateSharedUserOverride(db, user, { period: "total" }, 0, previous);
        attempt("spent", "shared", "settled", 0, 0, previous);
        updateSharedUserOverride(db, user, { period: "inherit" }, 1, earlier);
        updateSharedPolicy(db, "shared:default_user", { timeZone: "Asia/Shanghai" }, 1, later);
        const midnight = Date.UTC(2026, 0, 11);
        expect(adminUserQuotaDetail(db, user, midnight).usage).toMatchObject({ calls: 1, resetsAt: tomorrow });
        attempt("probe", "shared", "prepared", 0, null, midnight);
        expect(() => checkLedger(db, user, "provider", "task", budget, false, "shared", midnight)).toThrow(/个人共享额度：调用次数/);
        expect(adminUserQuotaDetail(db, user, tomorrow).usage.calls).toBe(0);
    })));

test("共享数量只统计可用流式文本和已审批图片模型，手动关闭优先", () =>
    withAiTestStore(async store => {
        const service = new AiService({ store, encryptionKey: TEST_KEY, fetchFn: createOpenAIMockFetch({ models: ["gpt-4o"] }) });
        try {
            const shared = await createTestProvider(service, ADMIN_USER.id, { scope: "system" });
            vi.stubEnv("AI_ROLLOUT", undefined);
            vi.stubEnv("NODE_ENV", "production");
            await store.nativeTransaction(db => {
                const count = () => usageReport(db, user).sharedSummary?.availableModelsCount;
                db.prepare("update ai_providers set shared_usage_pending=1 where id=?").run(shared.id);
                expect(count()).toBe(1);
                const update = db.prepare("update ai_models set supports_streaming=0,metadata_json=? where provider_id=?");
                update.run(JSON.stringify({ capabilities: { overrides: { imageEditing: true } } }), shared.id);
                expect(count()).toBe(0);
                db.prepare("update ai_providers set shared_usage_pending=0 where id=?").run(shared.id);
                expect(count()).toBe(1);
                update.run(JSON.stringify({ capabilities: { overrides: { imageGeneration: false }, discovered: { imageGeneration: true } } }), shared.id);
                expect(count()).toBe(0);
            });
        } finally {
            vi.unstubAllEnvs();
            await service.tasks.shutdown();
        }
    }));

test.each(["system", "provider:provider"])("%s 历史预留只替换为一次实付，其他历史付款不归入共享", scope =>
    withAiTestStore(async store => store.nativeTransaction(db => {
        const { attempt } = seed(db);
        const { policy } = updateSharedPolicy(db, scope, { maxCostMicros: 100 }, 0, earlier);
        attempt("old", "legacy_unknown", "settled", 200, 200);
        attempt("pending", "legacy_unknown", "settled", 80, null);
        attempt("probe", "shared", "prepared", 50, null);
        const check = () => checkLedger(db, user, "provider", "task", budget, false, "shared", later);
        expect(check).toThrow(/费用已超限/);
        const receipt = { upstreamId: "pending", currency: "USD", priceVersion: "v1", costMicros: 50 };
        expect(settleAttempt(db, "task", "pending", receipt, later)).toBe(true);
        expect(settleAttempt(db, "task", "pending", receipt, later + 1)).toBe(false);
        check();
        expect(sharedUsageSummary(db, "system", "", policy, later)).toMatchObject({ calls: 1, settledMicros: 0, reservedMicros: 50, legacyUnknown: 2 });
        attempt("extra", "shared", "prepared", 1, null);
        expect(check).toThrow(/费用已超限/);
    })));

test("跨日付款按原派发日检查超限，不计入新日", () =>
    withAiTestStore(async store => store.nativeTransaction(db => {
        const { attempt } = seed(db);
        const { policy } = updateSharedPolicy(db, "system", { period: "day", maxCostMicros: 100 }, 0, earlier);
        attempt("spent", "shared", "settled", 70, 70);
        attempt("late", "shared", "settled", 50, null);
        expect(settleAttempt(db, "task", "late", { upstreamId: "late", currency: "USD", priceVersion: "v1", costMicros: 40 }, tomorrow)).toBe(true);
        expect(db.prepare("select over_limit from ai_task_attempts where id='late'").get()?.over_limit).toBe(1);
        expect(sharedUsageSummary(db, "system", "", policy, tomorrow)).toMatchObject({ calls: 0, settledMicros: 0 });
        expect(sharedUsageSummary(db, "system", "", policy, earlier).settledMicros).toBe(110);
    })));

test.each([0, 1])("V12 全站共享并发 %i 已用尽仍可领取和派发个人任务、领取本地任务", limit =>
    withAiTestStore(async store => {
        const service = new AiService({ store, encryptionKey: TEST_KEY, fetchFn: createOpenAIMockFetch({ models: ["model"] }) });
        try {
            const personal = await createTestProvider(service, user, { scope: "user" });
            const shared = await createTestProvider(service, ADMIN_USER.id, { scope: "system" });
            await store.nativeTransaction(db => {
                updateSharedPolicy(db, "system", { maxConcurrent: limit }, 0, earlier);
                if (limit) db.prepare(`insert into ai_tasks(id,user_id,key_hash,kind,provider_id,model_id,budget_json,confirmed,status,created_at,updated_at)
                    values('occupied',?,'occupied','chat',?,'model',?,0,'running',?,?)`).run(user, shared.id, JSON.stringify(budget), earlier, earlier);
            });
            const submit = async (providerId: string) => {
                const kind = `run-${providerId}`;
                service.tasks.register(kind, {
                    async authorize() { return { providerId, modelId: "model", authorizationVersion: "v1", budget }; },
                    async execute() { return { status: "succeeded" }; },
                });
                return service.tasks.submit(user, { kind, requestKey: kind, payload: {} });
            };
            const blocked = await submit(shared.id);
            for (const id of [personal.id, "local"]) {
                const task = await submit(id);
                expect((await service.tasks.wait(user, task.taskId)).status).toBe("succeeded");
            }
            expect(await store.nativeTransaction(db => db.prepare("select status from ai_tasks where id=?").get(blocked.taskId)?.status))
                .toBe(limit ? "queued" : "failed");
            if (limit) await service.tasks.cancel(user, blocked.taskId);
            await store.nativeTransaction(db => {
                const { task, attempt } = seed(db);
                if (limit) attempt("active", "shared", "dispatching", 0, null);
                attempt("personal", "personal", "prepared", 0, null);
                expect(dispatchAttempt(db, task, "personal", earlier)).toBe(earlier + 100);
            });
        } finally {
            await service.tasks.shutdown();
        }
    }));
test.each(["shared", "personal"])("混合派发时 %s 也受同一用户技术并发上限约束", scope =>
    withAiTestStore(async store => store.nativeTransaction(db => {
        const { task, attempt } = seed(db);
        updateSharedUserOverride(db, user, { maxConcurrent: 1 }, 0, earlier);
        attempt("first", scope === "shared" ? "personal" : "shared", "dispatching", 0, null);
        attempt("second", scope, "prepared", 0, null);
        dispatchAttempt(db, task, "second", earlier);
        attempt("third", scope, "prepared", 0, null);
        expect(() => dispatchAttempt(db, task, "third", earlier)).toThrow(/账户并发已满/);
    })));

test.each(["shared", "personal"])("混合领取时 %s 不得越过技术并发上限", scope =>
    withAiTestStore(async store => {
        const service = new AiService({ store, encryptionKey: TEST_KEY, fetchFn: createOpenAIMockFetch({ models: ["model"] }) });
        try {
            const personal = await createTestProvider(service, user, { scope: "user" });
            const shared = await createTestProvider(service, ADMIN_USER.id, { scope: "system" });
            const first = scope === "shared" ? personal : shared;
            const next = scope === "shared" ? shared : personal;
            await store.nativeTransaction(db => {
                const insert = db.prepare(`insert into ai_tasks(id,user_id,key_hash,kind,provider_id,model_id,budget_json,confirmed,status,created_at,updated_at)
                    values(?,?,?,'chat',?,'model',?,0,'running',?,?)`);
                for (const id of ["one", "two"]) insert.run(id, user, id, first.id, JSON.stringify(budget), earlier, earlier);
            });
            service.tasks.register("check-queue", {
                async authorize() { return { providerId: next.id, modelId: "model", authorizationVersion: "v1", budget }; },
                async execute() { return { status: "succeeded" }; },
            });
            const submit = (id: string) => service.tasks.submit(id, { kind: "check-queue", requestKey: id, payload: {} });
            const blocked = await submit(user);
            const sentinel = await submit(SECOND_USER.id);
            expect((await service.tasks.wait(SECOND_USER.id, sentinel.taskId)).status).toBe("succeeded");
            expect(await store.nativeTransaction(db => db.prepare("select status from ai_tasks where id=?").get(blocked.taskId)?.status)).toBe("queued");
            await service.tasks.cancel(user, blocked.taskId);
        } finally {
            await service.tasks.shutdown();
        }
    }));
