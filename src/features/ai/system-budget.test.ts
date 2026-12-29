import { expect, it } from "vitest";
import { AiTaskService, type TaskExecutor } from "./task-service.ts";
import { retentionMs } from "./task-state.ts";
import { SECOND_USER, TEST_USER, withAiTestStore } from "./test-helpers.ts";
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

it("保留期后仍能对账未知实付金额，系统超额不可再派发", () =>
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
        expect(report.totals[0].reservedMicros).toBe(100);
        const { limits } = await tasks.limits("system");
        await tasks.setLimits("system", { ...limits, maxCostMicros: 50 }, 0);
        const attemptId = report.pending[0].attemptId;
        await tasks.reconcile(first, taskId, attemptId, 75, "receipt");
        expect((await tasks.usage(first)).totals[0]).toMatchObject({
            settledMicros: 75, reservedMicros: 0,
        });
        expect(await store.nativeTransaction((db) => db.prepare(
            "select cost_micros,personal_cost_micros,over_limit from ai_task_attempts where id=?",
        ).get(attemptId))).toMatchObject({
            cost_micros: null, personal_cost_micros: 75, over_limit: 0,
        });
        const next = await submit(tasks, second);
        expect((await tasks.wait(second, next.taskId)).status).toBe("failed");
        expect(sent).toBe(1);
    }));
