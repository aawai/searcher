import { expect, it, vi } from "vitest";
import { managePrice } from "./pricing.ts";
import { AiService } from "./service.ts";
import { AiTaskService, type TaskExecutor } from "./task-service.ts";
import { retentionMs } from "./task-state.ts";
import { ADMIN_USER, SECOND_USER, TEST_KEY, TEST_USER, createOpenAIMockFetch, createTestProvider, withAiTestStore } from "./test-helpers.ts";
import { assertStorageCapacity } from "./usage-ledger.ts";

const first = TEST_USER.id;
const second = SECOND_USER.id;
const quote = { upperMicros: 100, priceVersion: "v1", images: 1 };
function register(tasks: AiTaskService, execute: TaskExecutor["execute"]) {
    tasks.register("local", {
        async authorize({ userId }) {
            return {
                providerId: `provider-${userId}`,
                modelId: "local",
                authorizationVersion: "v1",
            };
        },
        execute,
    });
}
function submit(tasks: AiTaskService, userId: string, requestKey = "once") {
    return tasks.submit(userId, {
        kind: "local",
        requestKey,
        payload: {},
        confirmUnknownCost: true,
    });
}

it.each([{ maxCalls: 1 }, { maxImages: 1 }, { maxCostMicros: 100 }])(
    "两个账户、不同服务商竞争系统余额 %j",
    (cap) => withAiTestStore(async (store) => {
        const tasks = new AiTaskService({ store });
        const { limits } = await tasks.limits("system");
        await tasks.setLimits("system", { ...limits, ...cap }, 0);
        let sent = 0;
        register(tasks, async (ctx) => {
            const attemptId = await ctx.reserve(quote);
            await ctx.dispatch(attemptId);
            sent++;
            return { finalAttempt: { attemptId, usage: { costMicros: 100 } } };
        });
        const states = await Promise.all([first, second].map(async (user) => {
            const { taskId } = await submit(tasks, user);
            return (await tasks.wait(user, taskId)).status;
        }));
        expect(states.sort()).toEqual(["failed", "succeeded"]);
        expect(sent).toBe(1);
    }),
);

it.each([
    { maxImages: 0 },
    { maxDurationMs: 0 },
    { maxStorageBytes: 0 },
    { maxCostMicros: 100 },
])("系统限制 %j 阻止已确认未知报价的生图请求", (cap) =>
    withAiTestStore(async (store) => {
        const tasks = new AiTaskService({ store });
        const { limits } = await tasks.limits("system");
        await tasks.setLimits("system", { ...limits, ...cap }, 0);
        let sent = 0;
        register(tasks, async (ctx) => {
            await ctx.dispatch(await ctx.reserve({ images: 1 }));
            sent++;
            return {};
        });
        const { taskId } = await submit(tasks, first);
        expect((await tasks.wait(first, taskId)).status).toBe("failed");
        expect(sent).toBe(0);
        expect((await tasks.usage(first)).calls).toBe(0);
        if ("maxStorageBytes" in cap)
            await expect(store.nativeTransaction((db) =>
                assertStorageCapacity(db, second, 1),
            )).rejects.toThrow("系统存储");
    }));

it("取消未派发尝试释放系统预占，下调时派发重新检查", () =>
    withAiTestStore(async (store) => {
        const tasks = new AiTaskService({ store });
        const { limits } = await tasks.limits("system");
        const cap = { ...limits, maxCalls: 1, maxDurationMs: 5000 };
        await tasks.setLimits("system", cap, 0);
        const ready = Promise.withResolvers<void>();
        let sent = 0;
        register(tasks, async (ctx) => {
            const attemptId = await ctx.reserve(quote);
            if (ctx.userId === first) {
                ready.resolve();
                const stopped = Promise.withResolvers<void>();
                ctx.signal.addEventListener("abort", () => stopped.resolve());
                await stopped.promise;
            } else {
                await tasks.setLimits("system", { ...cap, maxCalls: 0 }, 1);
            }
            await ctx.dispatch(attemptId);
            sent++;
            return {};
        });
        const item = await submit(tasks, first);
        await ready.promise;
        expect((await tasks.usage(first)).reservedMs).toBe(5000);
        await tasks.cancel(first, item.taskId);
        await tasks.wait(first, item.taskId);
        expect(await tasks.usage(first)).toMatchObject({ calls: 0, reservedMs: 0 });
        const next = await submit(tasks, second);
        expect((await tasks.wait(second, next.taskId)).status).toBe("failed");
        expect((await tasks.limits("system")).revision).toBe(2);
        expect(sent).toBe(0);
    }));

it("保留期后仍核算未知实付上界，系统超额不可再派发", () =>
    withAiTestStore(async (store) => {
        let now = 1000;
        const tasks = new AiTaskService({ store, now: () => now });
        let sent = 0;
        register(tasks, async (ctx) => {
            const attemptId = await ctx.reserve(quote);
            await ctx.dispatch(attemptId);
            sent++;
            return { finalAttempt: { attemptId, usage: { costMicros: null } } };
        });
        const { taskId } = await submit(tasks, first);
        await tasks.wait(first, taskId);
        now += retentionMs;
        expect(await tasks.recent(first)).toEqual([]);
        const report = await tasks.usage(first);
        expect(report).toMatchObject({ holds: [], outstanding: 1, unknown: 1 });
        const { limits } = await tasks.limits("system");
        await tasks.setLimits("system", { ...limits, maxCostMicros: 50 }, 0);
        expect(await store.nativeTransaction((db) => db.prepare(
            "select cost_micros,upper_micros from ai_task_attempts where task_id=?",
        ).get(taskId))).toMatchObject({ cost_micros: null, upper_micros: 100 });
        const next = await submit(tasks, second);
        expect((await tasks.wait(second, next.taskId)).status).toBe("failed");
        expect(sent).toBe(1);
    }));

it("个人限额的影响清单按部署策略处理待确认的共享模型", () =>
    withAiTestStore(async (store) => {
        const service = new AiService({ store, encryptionKey: TEST_KEY, fetchFn: createOpenAIMockFetch({ models: ["shared-model", { id: "paint", supports_text: false, supports_image_generation: true }] }) });
        const provider = await createTestProvider(service, ADMIN_USER.id, { scope: "system" });
        await store.nativeTransaction(db => {
            db.prepare("update ai_providers set enabled=1,shared_usage_pending=1 where id=?").run(provider.id);
            db.prepare("update ai_models set enabled=1,visible_to_users=1 where provider_id=?").run(provider.id);
        });
        const tasks = new AiTaskService({ store });
        try {
            vi.stubEnv("NODE_ENV", "production");
            vi.stubEnv("AI_ROLLOUT", undefined);
            // Legacy immediate chat remains available, but a new image purpose needs approval.
            expect((await tasks.usage(first)).affectedModels).toMatchObject([{ providerId: provider.id, modelId: "shared-model" }]);
            vi.stubEnv("AI_ROLLOUT", "*=send");
            expect((await tasks.usage(first)).affectedModels.map(m => m.modelId).sort()).toEqual(["paint", "shared-model"]);
        } finally {
            vi.unstubAllEnvs();
        }
    }));

it.each([["0.0000000000006", "6", "5.4"], ["0.0000000000004", "4", "3.6"]])(
    "按币种累计十次 %s 并仅替换收到回执的估算",
    (call, sum, remaining) => withAiTestStore(async store => {
        const tasks = new AiTaskService({ store });
        await store.nativeTransaction(db => {
            db.prepare("insert into ai_providers(id,owner_user_id,scope,name,base_url,encrypted_api_key,created_at,updated_at) values(?,NULL,'system','provider','https://example.org','unused',1,1)").run(`provider-${first}`);
            db.prepare("insert into ai_models(id,provider_id,model_id,display_name,updated_at) values('m',?,'local','m',1)").run(`provider-${first}`);
            const { revision } = managePrice(db, ADMIN_USER, "m", 1);
            managePrice(db, ADMIN_USER, "m", 2, { revision, manual: { kind: "metered", currency: "USD", unit: "token", prices: { call } } });
        });
        let settle!: Parameters<TaskExecutor["execute"]>[0]["settle"];
        register(tasks, async ctx => {
            const attemptId = await ctx.reserve({ ...quote, images: 0 });
            await ctx.dispatch(attemptId);
            await ctx.accepted(attemptId, attemptId);
            settle = ctx.settle;
            return { finalAttempt: { attemptId, usage: { costMicros: null } } };
        });
        let id = "";
        for (let i = 0; i < 10; i++) {
            const { taskId } = await submit(tasks, first, "tiny-" + i);
            const done = await tasks.wait(first, taskId);
            expect(done.status).toBe("succeeded");
            id = done.attempts[0].attemptId;
        }
        const totals = [{ currency: "USD", estimatedPicos: sum, estimates: 10 }];
        expect(await tasks.usage(first)).toMatchObject({ calls: 10, free: 0, unknown: 0, totals, groups: [{ totals }] });
        await settle(id, { upstreamId: id, costMicros: 1, priceVersion: quote.priceVersion, currency: "USD" });
        expect(await tasks.usage(first)).toMatchObject({ calls: 10, totals: [{ estimatedPicos: remaining, estimates: 9, receipts: 1, settledMicros: 1 }] });
    }),
);
