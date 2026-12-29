import { getEventListeners } from "node:events";
import { describe, expect, it, vi } from "vitest";
import { AiTaskService, type TaskExecutor } from "./task-service.ts";
import {
    TEST_USER,
    SECOND_USER,
    ADMIN_USER,
    withAiTestStore,
} from "./test-helpers.ts";
import { assertStorageCapacity } from "./usage-ledger.ts";
import { AiConversationService } from "./conversation-service.ts";
import { AiServiceError } from "./errors.ts";
import { retentionMs } from "./task-state.ts";

const owner = TEST_USER.id;
const target = {
    providerId: "shared",
    modelId: "model",
    authorizationVersion: "v1",
};
const request = {
    kind: "test",
    requestKey: "once",
    payload: { question: "hello" },
    confirmUnknownCost: true,
};
const quote = { upperMicros: 100, currency: "USD", priceVersion: "2026-01" };
function register(service: AiTaskService, execute: TaskExecutor["execute"]) {
    service.register("test", {
        async authorize() {
            return target;
        },
        execute,
    });
}

it("三模型并发两路，前两次结算后第三次使用独立截止时间", () =>
    withAiTestStore(async (store) => {
        let now = 1000;
        const tasks = new AiTaskService({ store, now: () => now });
        const recipients = ["a", "b", "c"].map((modelId) => ({ providerId: target.providerId, modelId }));
        const dispatched: string[] = [];
        tasks.register("test", {
            async authorize() { return { ...target, recipients }; },
            guard(_db, _input, phase, attempt) {
                if (phase === "dispatch") dispatched.push(attempt!.modelId!);
            },
            async execute(ctx) {
                const start = async (modelId: string) => {
                    const id = await ctx.reserve({ ...quote, modelId, durationMs: 120000 });
                    await ctx.dispatch(id);
                    return id;
                };
                const first = await Promise.all([start("a"), start("b")]);
                now += 70000;
                await Promise.all(first.map((id) => ctx.settle(id, { costMicros: 75 })));
                const last = await start("c");
                now += 70000;
                await ctx.checkpoint("third");
                return { finalAttempt: { attemptId: last, usage: { costMicros: 75 } } };
            },
        });
        const task = await tasks.submit(owner, { ...request, budget: { maxDurationMs: 360000 } });
        expect(await tasks.wait(owner, task.taskId)).toMatchObject({ status: "succeeded", progress: "third" });
        expect(dispatched.sort()).toEqual(["a", "b", "c"]);
    }));

it("结算最早调用后仍受并发在途调用的截止时间约束", () =>
    withAiTestStore(async (store) => {
        let now = 1000;
        const tasks = new AiTaskService({ store, now: () => now });
        register(tasks, async (ctx) => {
            const a = await ctx.reserve({ ...quote, durationMs: 60000 });
            const b = await ctx.reserve({ ...quote, durationMs: 120000 });
            await ctx.dispatch(a);
            await ctx.dispatch(b);
            now += 30000;
            await ctx.settle(a, { costMicros: 10 });
            now += 40000;
            await ctx.checkpoint("active");
            now += 51000;
            await ctx.checkpoint("expired");
            return {};
        });
        const task = await tasks.submit(owner, request);
        expect(await tasks.wait(owner, task.taskId)).toMatchObject({ status: "unknown", progress: "active" });
    }));

it("累计允许 30 天，单任务定时器仍有上限", () =>
    withAiTestStore(async (store) => {
        const tasks = new AiTaskService({ store });
        register(tasks, async () => ({}));
        const maxDurationMs = 30 * 86400000;
        for (const scope of [`user:${owner}`, "provider:shared", "system"]) {
            const { limits, revision } = await tasks.limits(scope);
            await tasks.setLimits(scope, { ...limits, maxDurationMs }, revision);
            expect((await tasks.limits(scope)).limits.maxDurationMs).toBe(maxDurationMs);
        }
        await expect(tasks.submit(owner, { ...request, budget: { maxDurationMs } })).rejects.toThrow("任务时长过长");
    }));

it("保存进度和读取快照均在事务内重查权限", () =>
    withAiTestStore(async (store) => {
        const tasks = new AiTaskService({ store });
        let hidden = false;
        tasks.register("test", {
            async authorize() { return target; },
            guardRead(db) {
                if (hidden && db.isTransaction) throw new AiServiceError("revoked", 403);
            },
            async execute(ctx) {
                await ctx.checkpoint("public");
                await ctx.checkpoint("private", (db) => {
                    if (db.isTransaction) throw new AiServiceError("revoked", 403);
                });
                return {};
            },
        });
        const task = await tasks.submit(owner, request);
        expect(await tasks.wait(owner, task.taskId)).toMatchObject({ status: "failed", progress: "public" });
        hidden = true;
        await expect(tasks.get(owner, task.taskId)).rejects.toMatchObject({ statusCode: 404 });
    }));

it.each(["task", "user", "provider", "system"])("缺失费用回执仅阻止相应作用域内的预占派发：%s", (scope) =>
    withAiTestStore(async (store) => {
        const tasks = new AiTaskService({ store });
        const ready = Promise.withResolvers<void>();
        const resume = Promise.withResolvers<void>();
        const dispatched: string[] = [];
        if (scope !== "task") {
            const key = scope === "user" ? "user:" + owner : scope === "provider" ? "provider:shared" : "system";
            const { limits } = await tasks.limits(key);
            await tasks.setLimits(key, { ...limits, maxCostMicros: 500 }, 0);
        }
        register(tasks, async (ctx) => {
            const attemptId = await ctx.reserve(quote);
            if (ctx.userId !== owner) {
                ready.resolve();
                await resume.promise;
            }
            await ctx.dispatch(attemptId);
            dispatched.push(ctx.userId);
            return { finalAttempt: { attemptId, usage: {} } };
        });
        const b = await tasks.submit(SECOND_USER.id, request);
        await ready.promise;
        const a = await tasks.submit(owner, {
            ...request, budget: scope === "task" ? { maxCostMicros: 100 } : {},
        });
        const done = await tasks.wait(owner, a.taskId);
        resume.resolve();
        await tasks.wait(SECOND_USER.id, b.taskId);
        expect(dispatched).toEqual(scope === "provider" || scope === "system" ? [owner] : [owner, SECOND_USER.id]);
        expect(done.attempts[0].overLimit).toBe(true);
        if (scope === "user") expect((await tasks.usage(owner)).overLimit).toBe(true);
    }));

it.each([true, false])("恢复按未知尝试核账，保留原终态：取消=%s", (cancel) =>
    withAiTestStore(async (store) => {
        const tasks = new AiTaskService({ store });
        const ready = Promise.withResolvers<void>();
        const resume = Promise.withResolvers<void>();
        register(tasks, async (ctx) => {
            const id = await ctx.reserve(quote);
            await ctx.dispatch(id);
            await ctx.accepted(id, "receipt-id");
            ready.resolve();
            await resume.promise;
            return {};
        });
        const { taskId } = await tasks.submit(owner, request);
        await ready.promise;
        if (cancel) await tasks.cancel(owner, taskId);
        resume.resolve();
        const { attempts } = await tasks.wait(owner, taskId);
        const id = attempts[0].attemptId;
        if (!cancel) await tasks.reconcile(owner, taskId, id, 0, "个人申报");
        const restart = new AiTaskService({ store });
        const execute = vi.fn<TaskExecutor["execute"]>();
        const reconcile = vi.fn<NonNullable<TaskExecutor["reconcile"]>>().mockResolvedValue({ costMicros: 42 });
        restart.register("test", { async authorize() { return target; }, execute, reconcile });
        await restart.recover();
        await restart.recover();
        expect(reconcile).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ taskId }), id, "receipt-id");
        expect(execute).not.toHaveBeenCalled();
        expect(await restart.get(owner, taskId)).toMatchObject({
            status: cancel ? "cancelled" : "partial", resultId: null,
            attempts: [{ status: "settled", costMicros: 42 }],
        });
        expect((await restart.usage(owner)).totals[0]).toMatchObject({ settledMicros: 42, reservedMicros: 0 });
    }));

it.each(["none", "retention", "lease", "late-lease"])("取消前后收到受理编号仍能核账，清理方式=%s", (mode) =>
    withAiTestStore(async (store) => {
        const temporary = mode === "lease" || mode === "late-lease";
        const expired = mode !== "none";
        if (temporary) await store.nativeTransaction((db) => db.prepare(
            "insert into ai_conversations(id,user_id,title,created_at,updated_at) values('c',?,'pending',1,1)",
        ).run(owner));
        let now = 1000;
        const tasks = new AiTaskService({ store, now: () => now });
        const dispatched = Promise.withResolvers<void>();
        const resume = Promise.withResolvers<void>();
        const commit = vi.fn();
        let accepted!: Parameters<TaskExecutor["execute"]>[0]["accepted"];
        register(tasks, async (ctx) => {
            if (temporary) {
                await ctx.bindConversation("c");
                await ctx.checkpoint({ text: "private" });
            }
            accepted = (id, reference) => ctx.accepted(id, reference);
            const id = await ctx.reserve(quote);
            await ctx.dispatch(id);
            if (mode === "lease") await ctx.accepted(id, "late-id");
            dispatched.resolve();
            await resume.promise;
            if (!temporary) await ctx.accepted(id, "late-id");
            return { commit, resultId: "forbidden" };
        });
        const { taskId } = await tasks.submit(owner, request);
        await dispatched.promise;
        await tasks.cancel(owner, taskId);
        resume.resolve();
        const stopped = await tasks.wait(owner, taskId);
        expect(stopped).toMatchObject({ status: "cancelled", resultId: null });
        expect(commit).not.toHaveBeenCalled();
        const id = stopped.attempts[0].attemptId;
        if (expired) {
            await tasks.reconcile(owner, taskId, id, 0, "个人申报");
            if (temporary) {
                const conversations = new AiConversationService({
                    store, now: () => now,
                    getAiBlobs() { throw new Error("no attachments"); },
                });
                const converted = await conversations.updateConversation(owner, "c", {
                    expectedRevision: 0, historyEnabled: false, confirmTemporary: true,
                });
                now = converted.temporaryLease!.expiresAt;
                await expect(tasks.get(owner, taskId)).rejects.toMatchObject({ statusCode: 404 });
                expect(await store.nativeTransaction((db) => db.prepare(
                    "select payload_json,progress_json from ai_tasks where id=?",
                ).get(taskId))).toMatchObject({ payload_json: null, progress_json: null });
                if (mode === "late-lease") await accepted(id, "late-id");
            } else now += retentionMs + 1;
        }
        const restart = new AiTaskService({ store, now: () => now });
        const execute = vi.fn<TaskExecutor["execute"]>();
        const reconcile = vi.fn<NonNullable<TaskExecutor["reconcile"]>>().mockResolvedValue({ costMicros: 42 });
        restart.register("test", { async authorize() { return target; }, execute, reconcile });
        await restart.recover();
        await restart.recover();
        expect(reconcile).toHaveBeenCalledExactlyOnceWith(
            expect.objectContaining({ taskId, payload: expired ? null : request.payload }), id, "late-id",
        );
        expect(execute).not.toHaveBeenCalled();
        expect((await restart.usage(owner)).totals[0]).toMatchObject({ settledMicros: 42, reservedMicros: 0 });
        if (expired) {
            await expect(restart.get(owner, taskId)).rejects.toMatchObject({ statusCode: 404 });
            expect(await store.nativeTransaction((db) => db.prepare(
                "select payload_json,target_json,progress_json,result_id from ai_tasks where id=?",
            ).get(taskId))).toMatchObject({ payload_json: null, target_json: null, progress_json: null, result_id: null });
        } else {
            expect(await restart.get(owner, taskId)).toMatchObject({ status: "cancelled", resultId: null });
        }
    }));

it("最终授权达到截止时刻时只中断，保留已结算回执", () =>
    withAiTestStore(async (store) => {
        let now = 100;
        const tasks = new AiTaskService({ store, now: () => now });
        const commit = vi.fn(), interrupt = vi.fn();
        tasks.register("test", {
            async authorize(_, phase) {
                if (phase === "result") now += 5000;
                return target;
            },
            interrupt,
            async execute(ctx) {
                const attemptId = await ctx.reserve(quote);
                await ctx.dispatch(attemptId);
                return { commit, resultId: "late", finalAttempt: { attemptId, usage: { costMicros: 45 } } };
            },
        });
        const { taskId } = await tasks.submit(owner, { ...request, budget: { maxDurationMs: 5000 } });
        expect(await tasks.wait(owner, taskId)).toMatchObject({
            status: "partial", resultId: null, attempts: [{ status: "settled", costMicros: 45 }],
        });
        expect(commit).not.toHaveBeenCalled();
        expect(interrupt).toHaveBeenCalledTimes(1);
    }));

it("观察器首帧鉴权期间断开不产出内容并注销监听", () =>
    withAiTestStore(async (store) => {
        const tasks = new AiTaskService({ store });
        const ready = Promise.withResolvers<void>();
        const resume = Promise.withResolvers<void>();
        let paused = false;
        tasks.register("test", {
            async authorize(_, phase) {
                if (paused && phase === "read") {
                    ready.resolve();
                    await resume.promise;
                }
                return target;
            },
            async execute() { return {}; },
        });
        const { taskId } = await tasks.submit(owner, request);
        await tasks.wait(owner, taskId);
        paused = true;
        const controller = new AbortController();
        const read = tasks.observe(owner, taskId, controller.signal).next();
        await ready.promise;
        controller.abort();
        resume.resolve();
        expect((await read).done).toBe(true);
        expect(getEventListeners(controller.signal, "abort")).toEqual([]);
    }));

describe("持久任务", () => {
    it("并发重交、断线及结果推送前重启均不会重复出站或重复提交", () =>
        withAiTestStore(async (store) => {
            let now = 1000;
            const tasks = new AiTaskService({ store, now: () => now });
            let sent = 0;
            let commits = 0;
            const gate = Promise.withResolvers<void>();
            const checkpoint = Promise.withResolvers<void>();
            register(tasks, async (ctx) => {
                const id = await ctx.reserve(quote);
                await ctx.dispatch(id);
                sent++;
                await ctx.checkpoint("部分结果");
                checkpoint.resolve();
                await gate.promise;
                return {
                    resultId: "saved",
                    commit() {
                        commits++;
                    },
                    finalAttempt: {
                        attemptId: id,
                        usage: {
                            costMicros: 75,
                            inputTokens: 3,
                            outputTokens: 9,
                        },
                    },
                };
            });
            const [a, b] = await Promise.all([
                tasks.submit(owner, request),
                tasks.submit(owner, request),
            ]);
            expect(a.taskId).toBe(b.taskId);
            await checkpoint.promise;
            const events = tasks.observe(owner, a.taskId);
            const initial = await events.next();
            expect(initial.value).toMatchObject({ progress: "部分结果" });
            await events.return(undefined);
            await expect(
                tasks.submit(owner, {
                    ...request,
                    payload: { question: "changed" },
                }),
            ).rejects.toMatchObject({ statusCode: 409 });
            for (const id of [ADMIN_USER.id, SECOND_USER.id]) {
                expect(await tasks.recent(id)).toEqual([]);
                await expect(tasks.cancel(id, a.taskId)).rejects.toMatchObject({
                    statusCode: 404,
                });
            }
            gate.resolve();
            const done = await tasks.wait(owner, a.taskId);
            expect(done.status).toBe("succeeded");
            expect(done.seq).toBeGreaterThan(initial.value!.seq);
            const restart = new AiTaskService({ store, now: () => now });
            register(restart, async () => {
                throw new Error("禁止重发");
            });
            await restart.recover();
            expect(await restart.submit(owner, request)).toEqual(done);
            expect([sent, commits]).toEqual([1, 1]);
            expect((await tasks.usage(owner)).totals).toEqual([
                { currency: "USD", reservedMicros: 0, settledMicros: 75 },
            ]);
            now += retentionMs;
            expect(await tasks.recent(owner)).toEqual([]);
            await expect(tasks.submit(owner, request)).rejects.toMatchObject({
                statusCode: 409,
            });
        }));
    it.each([
        "before reserve",
        "prepared",
        "dispatching",
        "accepted",
        "response",
        "receipt",
    ])("断电：%s", (when) =>
        withAiTestStore(async (store) => {
            const stopped = Promise.withResolvers<void>();
            const gate = Promise.withResolvers<void>();
            const old = new AiTaskService({ store });
            let sent = 0;
            let first = "";
            register(old, async (ctx) => {
                const stop = async (point: string) => {
                    if (point === when) {
                        stopped.resolve();
                        await gate.promise;
                    }
                };
                await stop("before reserve");
                first = await ctx.reserve(quote);
                await stop("prepared");
                await ctx.dispatch(first);
                await stop("dispatching");
                sent++;
                await ctx.accepted(first, "upstream-1");
                await stop("accepted");
                await stop("response");
                if (when === "receipt") {
                    await ctx.settle(first, { costMicros: 90 });
                    await stop("receipt");
                    return {};
                }
                return {
                    finalAttempt: {
                        attemptId: first,
                        usage: { costMicros: 90 },
                    },
                };
            });
            const { taskId } = await old.submit(owner, request);
            await stopped.promise;
            const next = new AiTaskService({ store });
            register(next, async (ctx) => {
                const id = await ctx.reserve(quote);
                await ctx.dispatch(id);
                sent++;
                return {
                    finalAttempt: { attemptId: id, usage: { costMicros: 70 } },
                };
            });
            await next.recover();
            const result = await next.wait(owner, taskId);
            const safe = when === "before reserve" || when === "prepared";
            expect(result.status).toBe(safe ? "succeeded" : when === "receipt" ? "partial" : "unknown");
            expect(result.attempts).toHaveLength(1);
            if (when === "prepared")
                expect(result.attempts[0].attemptId).toBe(first);
            expect(sent).toBe(when === "dispatching" ? 0 : 1);
            if (when === "receipt") {
                expect(result.attempts[0].costMicros).toBe(90);
                await expect(next.reconcile(owner, taskId, first, 80, "重复申报"))
                    .rejects.toMatchObject({ statusCode: 409 });
            } else if (!safe) {
                expect((await next.usage(owner)).totals[0].reservedMicros).toBe(
                    100,
                );
                await expect(
                    next.reconcile(SECOND_USER.id, taskId, first, 0, "未收费"),
                ).rejects.toMatchObject({ statusCode: 404 });
                const report = await next.reconcile(
                    owner,
                    taskId,
                    first,
                    80,
                    "账单 1",
                );
                expect(report.totals[0]).toMatchObject({
                    reservedMicros: 0,
                    settledMicros: 80,
                });
            }
            gate.resolve();
            await new Promise<void>((resolve) => setImmediate(resolve));
            expect((await next.get(owner, taskId)).status).toBe(
                safe ? "succeeded" : "partial",
            );
        }),
    );
    it.each(["account", "provider"])("余额只够一个调用：%s", (scope) =>
        withAiTestStore(async (store) => {
            const tasks = new AiTaskService({ store });
            const settings = (await tasks.usage(owner)).limits;
            await tasks.setLimits(
                scope === "account" ? `user:${owner}` : "provider:shared",
                { ...settings, maxCostMicros: 100 },
                0,
            );
            let sent = 0;
            register(tasks, async (ctx) => {
                const id = await ctx.reserve(quote);
                await ctx.dispatch(id);
                sent++;
                return {
                    finalAttempt: { attemptId: id, usage: { costMicros: 100 } },
                };
            });
            const results = await Promise.all(
                Array.from({ length: 5 }, async (_, i) => {
                    const userId =
                        scope === "provider" && i % 2 ? SECOND_USER.id : owner;
                    const a = await tasks.submit(userId, {
                        ...request,
                        requestKey: String(i),
                    });
                    return tasks.wait(userId, a.taskId);
                }),
            );
            expect(sent).toBe(1);
            expect(
                results.filter((x) => x.status === "succeeded"),
            ).toHaveLength(1);
            expect(results.filter((x) => x.status === "failed")).toHaveLength(
                4,
            );
        }),
    );
    it("取消后迟到结果只核账，不写正文", () =>
        withAiTestStore(async (store) => {
            const tasks = new AiTaskService({ store });
            const started = Promise.withResolvers<void>();
            const gate = Promise.withResolvers<void>();
            let committed = false;
            let interrupted = false;
            register(tasks, async (ctx) => {
                const id = await ctx.reserve();
                await ctx.dispatch(id);
                started.resolve();
                await gate.promise;
                return {
                    commit() {
                        committed = true;
                    },
                    commitCancelled() {
                        interrupted = true;
                    },
                    finalAttempt: { attemptId: id, usage: { costMicros: 88 } },
                };
            });
            const { taskId } = await tasks.submit(owner, request);
            await started.promise;
            expect((await tasks.cancel(owner, taskId)).status).toBe(
                "cancel_requested",
            );
            gate.resolve();
            const done = await tasks.wait(owner, taskId);
            expect(done.status).toBe("cancelled");
            expect([committed, interrupted]).toEqual([false, true]);
            expect(done.attempts[0].costMicros).toBe(88);
        }));
    it("硬金额、未知费用确认、存储与派发前撤权分别阻断", () =>
        withAiTestStore(async (store) => {
            const tasks = new AiTaskService({ store });
            let sent = 0;
            let version = "v1";
            tasks.register("test", {
                async authorize() {
                    return { ...target, authorizationVersion: version };
                },
                async execute(ctx) {
                    const id = await ctx.reserve();
                    if (ctx.payload === "revoked") version = "v2";
                    await ctx.dispatch(id);
                    sent++;
                    return {};
                },
            });
            for (const [i, params] of [
                { confirmUnknownCost: false },
                { budget: { maxCostMicros: 1 } },
                { payload: "revoked" },
            ].entries()) {
                const item = await tasks.submit(owner, {
                    ...request,
                    ...params,
                    requestKey: String(i),
                });
                expect((await tasks.wait(owner, item.taskId)).status).toBe(
                    "failed",
                );
            }
            expect(sent).toBe(0);
            expect((await tasks.usage(owner)).calls).toBe(0);
            const limits = (await tasks.usage(owner)).limits;
            await tasks.setLimits(
                `user:${owner}`,
                { ...limits, maxStorageBytes: 12 },
                0,
            );
            await expect(
                store.nativeTransaction((db) =>
                    assertStorageCapacity(db, owner, 13),
                ),
            ).rejects.toThrow("账户存储");
        }));
});

it("串行前驱未推进，禁止下一轮发出；退出时拒绝领取", () =>
    withAiTestStore(async (store) => {
        await store.nativeTransaction((db) =>
            db
                .prepare(
                    "insert into ai_conversations(id,user_id,title,created_at,updated_at) values('conv',?,'test',1,1)",
                )
                .run(owner),
        );
        const tasks = new AiTaskService({ store });
        const start = Promise.withResolvers<void>();
        const release = Promise.withResolvers<void>();
        const ids: string[] = [];
        tasks.register("test", {
            async authorize() {
                return { ...target, conversationId: "conv" };
            },
            async execute(ctx) {
                ids.push(ctx.taskId);
                start.resolve();
                await release.promise;
                return { resultId: "not-advanced" };
            },
        });
        const first = await tasks.submit(owner, request);
        await start.promise;
        const second = await tasks.submit(owner, {
            ...request,
            requestKey: "next",
            predecessorId: first.taskId,
        });
        release.resolve();
        const paused = await tasks.wait(owner, second.taskId);
        expect(paused.reason).toContain("上轮未推进");
        expect(ids).toEqual([first.taskId]);
        let pending = "";
        const session = await tasks.submit(
            owner,
            { ...request, requestKey: "logout" },
            (id) => {
                pending = id;
                void tasks.revokeUser(owner);
            },
        );
        expect(pending).toBe(session.taskId);
        expect((await tasks.wait(owner, pending)).status).toBe("cancelled");
        expect(ids).toEqual([first.taskId]);
    }));
it("按 ID 重读返回临时快照对应租约的最新到期时间", () =>
    withAiTestStore(async (store) => {
        let now = 100;
        const tasks = new AiTaskService({ store, now: () => now });
        await store.nativeTransaction((db) => {
            db.prepare(
                "insert into ai_conversations(id,user_id,title,history_enabled,created_at,updated_at) values('temp',?,'test',0,1,1)",
            ).run(owner);
            db.prepare(
                "insert into ai_temporary_leases(id,conversation_id,user_id,expires_at) values('lease','temp',?,200)",
            ).run(owner);
        });
        tasks.register("chat", {
            async authorize() { return { ...target, conversationId: "temp" }; },
            async execute(ctx) {
                await ctx.checkpoint({ meta: { conversationId: "temp", temporaryLease: { id: "lease", expiresAt: 200 } } });
                return {};
            },
        });
        const { taskId } = await tasks.submit(owner, { ...request, kind: "chat" });
        await tasks.wait(owner, taskId);
        await store.nativeTransaction((db) => db.prepare(
            "update ai_temporary_leases set expires_at=400 where id='lease'",
        ).run());
        now = 200;
        expect((await tasks.get(owner, taskId)).progress).toMatchObject({
            meta: { temporaryLease: { id: "lease", expiresAt: 400 } },
        });
    }));
it("预占后下调限额和临时租约失效都不能派发", () =>
    withAiTestStore(async (store) => {
        let now = 100;
        const tasks = new AiTaskService({ store, now: () => now });
        let sent = 0;
        const limits = (await tasks.usage(owner)).limits;
        register(tasks, async (ctx) => {
            const a = await ctx.reserve(quote);
            await tasks.setLimits(
                "provider:shared",
                { ...limits, maxCostMicros: 50 },
                0,
            );
            await ctx.dispatch(a);
            sent++;
            return {};
        });
        const item = await tasks.submit(owner, request);
        expect((await tasks.wait(owner, item.taskId)).status).toBe("failed");
        expect((await tasks.usage(owner)).reservedMs).toBe(0);
        await store.nativeTransaction((db) => {
            db.prepare(
                "insert into ai_conversations(id,user_id,title,history_enabled,created_at,updated_at) values('temp',?,'test',0,1,1)",
            ).run(owner);
            db.prepare(
                "insert into ai_temporary_leases(id,conversation_id,user_id,expires_at) values('lease','temp',?,200)",
            ).run(owner);
        });
        const ended = Promise.withResolvers<void>();
        tasks.register("temp", {
            async authorize() {
                return {
                    ...target,
                    providerId: "temp",
                    conversationId: "temp",
                };
            },
            async execute(ctx) {
                const a = await ctx.reserve();
                now = 201;
                try {
                    await ctx.dispatch(a);
                    sent++;
                } finally {
                    ended.resolve();
                }
                return {};
            },
        });
        const temp = await tasks.submit(owner, {
            ...request,
            kind: "temp",
            requestKey: "lease",
        });
        await ended.promise;
        await tasks.shutdown();
        await expect(tasks.get(owner, temp.taskId)).rejects.toMatchObject({
            statusCode: 404,
        });
        expect(sent).toBe(0);
    }));
it("时长按并发尝试预占，预算只够一个时只发一次", () =>
    withAiTestStore(async (store) => {
        const tasks = new AiTaskService({ store });
        const limits = (await tasks.usage(owner)).limits;
        await tasks.setLimits(
            "provider:shared",
            { ...limits, maxDurationMs: 20000 },
            0,
        );
        const locked = Promise.withResolvers<void>();
        const finish = Promise.withResolvers<void>();
        let sent = 0;
        register(tasks, async (ctx) => {
            const id = await ctx.reserve();
            await ctx.dispatch(id);
            sent++;
            locked.resolve();
            await finish.promise;
            return { finalAttempt: { attemptId: id, usage: {} } };
        });
        const first = await tasks.submit(owner, request);
        await locked.promise;
        expect((await tasks.usage(owner)).reservedMs).toBe(20000);
        const second = await tasks.submit(SECOND_USER.id, request);
        const denied = await tasks.wait(SECOND_USER.id, second.taskId);
        expect(denied.reason).toContain("时长");
        finish.resolve();
        await tasks.wait(owner, first.taskId);
        expect(sent).toBe(1);
    }));

it("已派发未结算时仅提交中断内容，不把未知回答标成成功", () =>
    withAiTestStore(async (store) => {
        const tasks = new AiTaskService({ store });
        let completed = 0;
        let interrupted = 0;
        register(tasks, async (ctx) => {
            const id = await ctx.reserve();
            await ctx.dispatch(id);
            return {
                commit() {
                    completed++;
                },
                commitCancelled() {
                    interrupted++;
                },
            };
        });
        const item = await tasks.submit(owner, request);
        expect((await tasks.wait(owner, item.taskId)).status).toBe("unknown");
        expect([completed, interrupted]).toEqual([0, 1]);
    }));

it.each(["commit", "disconnect"])("在线回执与断流区分：%s", (phase) =>
    withAiTestStore(async (store) => {
        const tasks = new AiTaskService({ store });
        register(tasks, async (ctx) => {
            const attemptId = await ctx.reserve(quote);
            await ctx.dispatch(attemptId);
            if (phase === "disconnect") throw new Error("stream interrupted");
            return {
                finalAttempt: { attemptId, usage: { costMicros: 75 } },
                commit() { throw new Error("commit failed"); },
            };
        });
        const task = await tasks.submit(owner, request);
        const done = await tasks.wait(owner, task.taskId);
        expect(done.status).toBe(phase === "commit" ? "failed" : "unknown");
        expect(done.attempts[0].costMicros).toBe(phase === "commit" ? 75 : null);
    }));

it.each(["reserve", "dispatch", "result"])(
    "注入 SQLite 事务提交故障：%s",
    (point) =>
        withAiTestStore(async (store) => {
            const tasks = new AiTaskService({ store });
            let calls = 0;
            await store.nativeTransaction((db) => {
                const hook =
                    point === "reserve"
                        ? "after insert on ai_task_attempts"
                        : point === "dispatch"
                          ? "after update on ai_task_attempts when new.status='dispatching'"
                          : "after update on ai_tasks when new.status='succeeded'";
                db.exec(
                    `create temp trigger fail_commit ${hook} begin select raise(abort,'injected failure');end;`,
                );
            });
            register(tasks, async (ctx) => {
                const id = await ctx.reserve(quote);
                await ctx.dispatch(id);
                calls++;
                return {
                    finalAttempt: { attemptId: id, usage: { costMicros: 70 } },
                    commit(db) {
                        db.prepare(
                            "insert into ai_conversations(id,user_id,title,created_at,updated_at) values('effect',?,'rolled back',1,1)",
                        ).run(owner);
                    },
                };
            });
            const item = await tasks.submit(owner, request);
            const done = await tasks.wait(owner, item.taskId);
            expect(done.status).toBe("failed");
            if (point === "result") expect(done.attempts[0].costMicros).toBe(70);
            expect(calls).toBe(point === "result" ? 1 : 0);
            expect((await tasks.usage(owner)).calls).toBe(calls);
            expect(
                await store.nativeTransaction((db) =>
                    db
                        .prepare(
                            "select id from ai_conversations where id='effect'",
                        )
                        .get(),
                ),
            ).toBeUndefined();
            expect((await tasks.submit(owner, request)).status).toBe("failed");
            expect(calls).toBe(point === "result" ? 1 : 0);
        }),
);

it("费用未报告时同键仍返回原任务；核账后到期仅保留不可复用的键", () =>
    withAiTestStore(async (store) => {
        let now = 1000;
        let calls = 0;
        const tasks = new AiTaskService({ store, now: () => now });
        register(tasks, async (ctx) => {
            const attemptId = await ctx.reserve(quote);
            await ctx.dispatch(attemptId);
            calls++;
            return {
                resultId: "reply",
                finalAttempt: { attemptId, usage: { inputTokens: 3 } },
            };
        });
        const item = await tasks.submit(owner, request);
        const done = await tasks.wait(owner, item.taskId);
        expect(done.status).toBe("succeeded");
        now += retentionMs + 1;
        expect(await tasks.submit(owner, request)).toEqual(done);
        const report = await tasks.reconcile(
            owner,
            item.taskId,
            done.attempts[0].attemptId,
            70,
            "local receipt",
        );
        expect(report.totals[0]).toMatchObject({
            reservedMicros: 0,
            settledMicros: 70,
        });
        now += retentionMs + 1;
        await expect(tasks.submit(owner, request)).rejects.toMatchObject({
            statusCode: 409,
        });
        expect(await tasks.recent(owner)).toEqual([]);
        expect(calls).toBe(1);
    }));

it.each(["provider:shared", "system"])(
    "个人申报不释放或扩大共享预占：%s",
    (scope) => withAiTestStore(async (store) => {
        const tasks = new AiTaskService({ store });
        const { limits } = await tasks.limits(scope);
        const cap = { ...limits, maxCostMicros: 100 };
        await tasks.setLimits(scope, cap, 0);
        register(tasks, async (ctx) => {
            const attemptId = await ctx.reserve(quote);
            await ctx.dispatch(attemptId);
            return ctx.userId === owner
                ? {}
                : { finalAttempt: { attemptId, usage: { costMicros: 80 } } };
        });
        const declare = async (cost: number) => {
            const { taskId } = await tasks.submit(owner, {
                ...request, requestKey: String(cost),
            });
            const task = await tasks.wait(owner, taskId);
            expect(task.status).toBe("unknown");
            const attempt = task.attempts[0].attemptId;
            const report = await tasks.reconcile(owner, taskId, attempt, cost, "账单");
            expect(report.pending).toEqual([]);
            expect(report.totals[0].settledMicros).toBe(cost);
            await expect(tasks.reconcile(owner, taskId, attempt, 1, "重复")).rejects.toMatchObject({ statusCode: 409 });
        };
        await declare(0);
        const blocked = await tasks.submit(SECOND_USER.id, request);
        expect((await tasks.wait(SECOND_USER.id, blocked.taskId)).status).toBe("failed");
        await tasks.setLimits(scope, { ...cap, maxCostMicros: 300 }, 1);
        await declare(1e12);
        const allowed = await tasks.submit(SECOND_USER.id, { ...request, requestKey: "next" });
        expect((await tasks.wait(SECOND_USER.id, allowed.taskId)).status).toBe("succeeded");
    }),
);

it.each([-1, 0.5, 1e12 + 1])("非法回执 %s 保留待核对并释放并发", (inputTokens) =>
    withAiTestStore(async (store) => {
        const tasks = new AiTaskService({ store });
        const scope = "user:" + owner;
        const { limits } = await tasks.limits(scope);
        await tasks.setLimits(scope, { ...limits, maxConcurrent: 1 }, 0);
        const commit = vi.fn();
        let first = true;
        register(tasks, async (ctx) => {
            if (!first) return {};
            first = false;
            const attemptId = await ctx.reserve(quote);
            await ctx.dispatch(attemptId);
            return { commit, finalAttempt: { attemptId, usage: { inputTokens } } };
        });
        const bad = await tasks.submit(owner, request);
        const next = await tasks.submit(owner, { ...request, requestKey: "next" });
        expect((await tasks.wait(owner, bad.taskId)).status).toBe("unknown");
        expect((await tasks.wait(owner, next.taskId)).status).toBe("succeeded");
        expect((await tasks.usage(owner)).pending[0].taskId).toBe(bad.taskId);
        expect(commit).not.toHaveBeenCalled();
    }));

it.each(["authorize", "commit"])("中间结果失败仍独立核账：%s", (phase) =>
    withAiTestStore(async (store) => {
        const tasks = new AiTaskService({ store });
        tasks.register("test", {
            async authorize(_, stage) {
                if (stage === "result" && phase === "authorize") throw new Error("revoked");
                return target;
            },
            async execute(ctx) {
                const id = await ctx.reserve(quote);
                await ctx.dispatch(id);
                try {
                    await ctx.settle(id, { costMicros: 71 }, (db) => {
                        db.prepare("update ai_tasks set result_id='forbidden' where id=?").run(ctx.taskId);
                        throw new Error("rollback");
                    });
                } finally {
                    await ctx.settle(id, { costMicros: 99 });
                }
                return {};
            },
        });
        const { taskId } = await tasks.submit(owner, request);
        const done = await tasks.wait(owner, taskId);
        expect(done).toMatchObject({ status: "partial", resultId: null });
        expect(done.attempts[0]).toMatchObject({ status: "settled", costMicros: 71 });
        expect((await tasks.usage(owner)).totals[0].settledMicros).toBe(71);
    }));

it.each([false, true])("停止后迟到回执取代预占或个人申报，不再提交正文：已申报=%s", (declared) =>
    withAiTestStore(async (store) => {
        const tasks = new AiTaskService({ store });
        const ready = Promise.withResolvers<void>();
        const gate = Promise.withResolvers<void>();
        const commit = vi.fn();
        await store.nativeTransaction((db) => db.prepare(
            "insert into ai_conversations(id,user_id,title,created_at,updated_at) values('c',?,'pending',1,1)",
        ).run(owner));
        register(tasks, async (ctx) => {
            await ctx.bindConversation("c");
            const attemptId = await ctx.reserve(quote);
            await ctx.dispatch(attemptId);
            ready.resolve();
            await gate.promise;
            return {
                commit, commitCancelled: commit, resultId: "late",
                finalAttempt: { attemptId, usage: { costMicros: 85 } },
            };
        });
        const { taskId } = await tasks.submit(owner, request);
        await ready.promise;
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        try {
            await tasks.cancel(owner, taskId);
            await vi.advanceTimersByTimeAsync(2001);
        } finally {
            vi.useRealTimers();
        }
        const stopped = await tasks.wait(owner, taskId);
        expect(stopped.attempts[0].status).toBe("unknown");
        const conversations = new AiConversationService({
            store, now: Date.now,
            getAiBlobs() { throw new Error("no attachments"); },
        });
        const convert = () => conversations.updateConversation(owner, "c", {
            expectedRevision: 0, historyEnabled: false, confirmTemporary: true,
        });
        await expect(convert()).rejects.toThrow("待对账调用");
        await expect(conversations.updateConversation(owner, "c", {
            expectedRevision: 0, spaceId: "space",
        })).rejects.toThrow("待对账调用");
        if (declared) {
            await tasks.reconcile(owner, taskId, stopped.attempts[0].attemptId, 0, "申报");
            await expect(convert()).resolves.toMatchObject({ historyEnabled: false });
        } else {
            expect((await tasks.usage(owner)).totals[0].reservedMicros).toBe(100);
        }
        gate.resolve();
        await vi.waitFor(async () => {
            const report = await tasks.usage(owner);
            expect(report.totals[0]).toMatchObject({ settledMicros: 85, reservedMicros: 0 });
        });
        if (!declared) await expect(convert()).resolves.toMatchObject({ historyEnabled: false });
        expect(await tasks.get(owner, taskId)).toMatchObject({ status: "cancelled", resultId: null });
        expect(commit).not.toHaveBeenCalled();
    }));

it("重连保留全部活动任务，可取消最早的排队项", () =>
    withAiTestStore(async (store) => {
        let now = 1;
        const tasks = new AiTaskService({ store, now: () => now++ });
        const gate = Promise.withResolvers<void>();
        register(tasks, async () => {
            await gate.promise;
            return {};
        });
        const ids = [];
        for (let i = 0; i < 54; i++) {
            const task = await tasks.submit(owner, { ...request, requestKey: String(i) });
            ids.push(task.taskId);
        }
        try {
            const rows = await tasks.recent(owner);
            expect(rows.map((t) => t.taskId).sort()).toEqual(ids.slice().sort());
            expect((await tasks.cancel(owner, ids[2])).status).toBe("cancelled");
        } finally {
            gate.resolve();
            await tasks.shutdown();
        }
    }));
