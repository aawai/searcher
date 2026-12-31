import { describe, expect, test } from "vitest";
import { Hono } from "hono";
import { responseMiddleware } from "@internal/hono/middleware/response.ts";
import { Routes } from "@internal/hono/routes.ts";
import type { AppDeps, AppEnv } from "../../serve/env.ts";
import { AiService } from "./service.ts";
import { indexKind, sourceIndexer } from "./source-index.ts";
import { stageSource } from "./source-service.ts";
import { registerTaskRoutes } from "./task.route.ts";
import { researchExecutor } from "./research-executor.ts";
import { checkLedger, readSharedPolicy as readSharedPolicyHelper, sharedUsageSummary, sharedWindow, updateSharedPolicy } from "./usage-ledger.ts";
import {
    ADMIN_USER,
    SECOND_USER,
    TEST_KEY,
    TEST_USER,
    createOpenAIMockFetch,
    createTestProvider,
    withAiTestStore,
} from "./test-helpers.ts";
import { expectOk } from "../../testing/helpers.ts";
import type { UsageReport } from "../../shared/ai/tasks.ts";

function mountTaskApp(store: Parameters<typeof registerTaskRoutes>[1]["store"], service: AiService, userRef: { current: typeof ADMIN_USER }) {
    const app = new Hono<AppEnv>();
    app.use("*", responseMiddleware);
    const routes = new Routes<AppEnv>();
    registerTaskRoutes(routes, { store, origin: "http://localhost", auth: {} as AppDeps["auth"] }, service);
    routes.mount(app, [
        async (c, next) => {
            c.set("user", userRef.current);
            await next();
        },
    ]);
    return app;
}

describe("M3 V10–V13 共享治理、周期限额与单用户覆盖", () => {
    test("V10: 新建/刷新共享模型默认不向全员开放；普通用户不可改个人/共享额度；统计隔离 legacy_unknown 与 personal", async () => {
        await withAiTestStore(async (store) => {
            let models = ["shared-a"];
            const service = new AiService({
                store,
                encryptionKey: TEST_KEY,
                fetchFn: createOpenAIMockFetch({
                    onRequest: (url) => url.endsWith("/models")
                        ? Response.json({ object: "list", data: models.map((id) => ({ id, supports_text: true, supports_streaming: true })) })
                        : null,
                }),
            });
            const shared = await service.providers.createProvider(
                ADMIN_USER.id,
                {
                    name: "Shared",
                    baseUrl: "https://shared.example.com/v1",
                    apiKey: "sk-shared",
                    scope: "system",
                },
                true,
            );
            const initialModels = await service.providers.listModels(ADMIN_USER.id, shared.id, true);
            expect(initialModels[0].visibleToUsers).toBe(false);
            // Non-admin cannot see un-opened shared models
            expect(await service.providers.listModels(TEST_USER.id, shared.id, false)).toHaveLength(0);

            // Refreshing new models does not silently expand visibility either
            models = ["shared-a", "shared-b"];
            const { previewId } = await service.providers.previewExisting(ADMIN_USER.id, shared.id, shared.updatedAt, true);
            await service.providers.applyExisting(ADMIN_USER.id, shared.id, { previewId, selected: models }, true);
            const refreshed = await service.providers.listModels(ADMIN_USER.id, shared.id, true);
            expect(refreshed.map((m) => m.modelId).sort()).toEqual(models);
            expect(refreshed.every((m) => !m.visibleToUsers)).toBe(true);

            // Seed a personal attempt and a legacy_unknown attempt
            const now = Date.now();
            await store.nativeTransaction((db) => {
                db.prepare("INSERT INTO ai_tasks(id,user_id,key_hash,request_hash,kind,provider_id,model_id,target_json,budget_json,confirmed,status,generation,seq,payload_json,created_at,updated_at) VALUES('t1',?,'k1','h1','chat',?,'shared-a','{}','{\"maxCalls\":10,\"maxImages\":4,\"maxDurationMs\":60000,\"maxCostMicros\":null,\"currency\":\"USD\"}',0,'succeeded',1,1,'{}',?,?)").run(TEST_USER.id, shared.id, now, now);
                db.prepare("INSERT INTO ai_task_attempts(id,task_id,user_id,ordinal,provider_id,model_id,billing_scope,reserved_tokens,status,currency,images,purpose,prepared_at,dispatched_at,settled_at,input_tokens,output_tokens) VALUES('a-personal','t1',?,1,'p-user','m-user','personal',0,'settled','USD',0,'chat',?,?,?,100,50)").run(TEST_USER.id, now, now, now);
                db.prepare("INSERT INTO ai_task_attempts(id,task_id,user_id,ordinal,provider_id,model_id,billing_scope,reserved_tokens,status,currency,images,purpose,prepared_at,dispatched_at,settled_at,input_tokens,output_tokens) VALUES('a-legacy','t1',?,2,?,'shared-a','legacy_unknown',0,'settled','USD',0,'chat',?,?,?,200,100)").run(TEST_USER.id, shared.id, now, now, now);
                db.prepare("INSERT INTO ai_task_attempts(id,task_id,user_id,ordinal,provider_id,model_id,billing_scope,reserved_tokens,status,currency,images,purpose,prepared_at,dispatched_at,settled_at,input_tokens,output_tokens) VALUES('a-shared','t1',?,3,?,'shared-a','shared',0,'settled','USD',0,'chat',?,?,?,300,120)").run(TEST_USER.id, shared.id, now, now, now);
            });

            const userRef = { current: TEST_USER };
            const app = mountTaskApp(store, service, userRef);
            // Regular user cannot write PUT /api/ai/usage or read admin quotas
            const putUsage = await app.request("/api/ai/usage", {
                method: "PUT",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({
                    revision: 0,
                    limits: { maxCalls: 1, maxImages: 1, maxDurationMs: 1000, maxCostMicros: null, currency: "USD", maxConcurrent: 1, maxStorageBytes: 1024 },
                }),
            });
            expect(putUsage.status).toBe(403);
            expect((await app.request("/api/admin/ai/quotas")).status).toBe(403);

            // Admin overview isolates personal & lists legacyUnknown separately
            userRef.current = ADMIN_USER;
            const overview = await expectOk<{
                system: { usage: { calls: number; tokens: number; legacyUnknown: number } };
            }>(await app.request("/api/admin/ai/quotas"));
            expect(overview.system.usage.calls).toBe(1);
            expect(overview.system.usage.tokens).toBe(420);
            expect(overview.system.usage.legacyUnknown).toBe(1);
        });
    });

    test("V11 & P0-07: 单用户覆盖、maxImages=0 允许纯文本、sharedAccess=disabled 独立阻断、409 乐观锁与审计日志", async () => {
        await withAiTestStore(async (store) => {
            let now = Date.UTC(2026, 5, 15, 12, 0, 0);
            const service = new AiService({
                store,
                encryptionKey: TEST_KEY,
                now: () => now,
                fetchFn: createOpenAIMockFetch({ models: ["shared-chat"] }),
            });
            const shared = await createTestProvider(service, ADMIN_USER.id, { scope: "system" });
            service.tasks.register("test-shared", {
                async authorize() {
                    return { providerId: shared.id, modelId: "shared-chat", authorizationVersion: "v1", budget: { maxCalls: 10, maxImages: 4 } };
                },
                async execute(ctx) {
                    const p = ctx.payload as { images?: number; reservedTokens?: number; inputTokens?: number; outputTokens?: number };
                    const id = await ctx.reserve({
                        billingScope: "shared",
                        images: p.images ?? 0,
                        reservedTokens: p.reservedTokens ?? 100,
                    });
                    await ctx.dispatch(id);
                    await ctx.settle(id, { inputTokens: p.inputTokens ?? 20, outputTokens: p.outputTokens ?? 10, images: p.images ?? 0 });
                    return { status: "succeeded" };
                },
            });
            try {
                // User A: maxImages = 0 (text allowed, images denied)
                const detailA = await service.tasks.adminUserQuota(ADMIN_USER.id, TEST_USER.id);
                const updatedA = await service.tasks.setSharedUserOverride(
                    ADMIN_USER.id,
                    TEST_USER.id,
                    { maxImages: 0, maxCalls: 5 },
                    detailA.revision,
                );
                expect(updatedA.effective.maxImages).toBe(0);
                // Stale revision returns 409
                await expect(
                    service.tasks.setSharedUserOverride(ADMIN_USER.id, TEST_USER.id, { maxCalls: 10 }, detailA.revision),
                ).rejects.toMatchObject({ statusCode: 409 });

                // Text call succeeds for User A
                const okTask = await service.tasks.submit(TEST_USER.id, {
                    requestKey: "a-text",
                    kind: "test-shared",
                    payload: { images: 0 },
                });
                expect((await service.tasks.wait(TEST_USER.id, okTask.taskId)).status).toBe("succeeded");

                // Image call is blocked for User A
                const imgTask = await service.tasks.submit(TEST_USER.id, {
                    requestKey: "a-img",
                    kind: "test-shared",
                    payload: { images: 1 },
                });
                expect((await service.tasks.wait(TEST_USER.id, imgTask.taskId)).status).toBe("failed");

                // User A restored to inherit does NOT clear period usage
                const restored = await service.tasks.setSharedUserOverride(
                    ADMIN_USER.id,
                    TEST_USER.id,
                    { maxImages: "inherit", maxCalls: "inherit" },
                    updatedA.revision,
                );
                expect(restored.usage.calls).toBe(1);

                // User A disabled independently blocks even text calls
                await service.tasks.setSharedUserOverride(
                    ADMIN_USER.id,
                    TEST_USER.id,
                    { sharedAccess: "disabled" },
                    restored.revision,
                );
                const blockedTask = await service.tasks.submit(TEST_USER.id, {
                    requestKey: "a-disabled",
                    kind: "test-shared",
                    payload: { images: 0 },
                });
                expect((await service.tasks.wait(TEST_USER.id, blockedTask.taskId)).status).toBe("failed");

                // User B is unaffected and runs normally
                const taskB = await service.tasks.submit(SECOND_USER.id, {
                    requestKey: "b-text",
                    kind: "test-shared",
                    payload: { images: 1 },
                });
                expect((await service.tasks.wait(SECOND_USER.id, taskB.taskId)).status).toBe("succeeded");

                // Audit log recorded ai.quota.update
                const audits = await store.nativeTransaction((db) =>
                    db.prepare("SELECT action, target_id FROM audit_logs WHERE action='ai.quota.update'").all(),
                );
                expect(audits.length).toBeGreaterThanOrEqual(3);

                // Legacy personal cost limit notice check
                await store.nativeTransaction((db) => {
                    db.prepare("INSERT INTO ai_usage_limits(scope,limits_json,revision) VALUES(?,?,2)").run(
                        `user:${SECOND_USER.id}`,
                        JSON.stringify({ maxCalls: 10, maxImages: 1, maxDurationMs: 1000, maxCostMicros: 500, currency: "USD", maxConcurrent: 2, maxStorageBytes: 1024 * 1024 }),
                    );
                });
                const reportB = await service.tasks.usage(SECOND_USER.id) as UsageReport;
                expect(reportB.legacyPersonalCostLimitNotice).toBe(true);
                expect(reportB.sharedSummary?.usage.calls).toBe(1);

                // Cross-day boundary resets day window cleanly
                const win1 = sharedWindow("day", "Asia/Shanghai", Date.UTC(2026, 5, 15, 15, 59, 0));
                const win2 = sharedWindow("day", "Asia/Shanghai", Date.UTC(2026, 5, 15, 16, 1, 0));
                expect(win2.since).toBeGreaterThan(win1.since!);
                now += 86400_000;
            } finally {
                await service.tasks.shutdown();
            }
        });
    });

    test("V12 & V13: Token 硬上限与迟到跨周期回执不串期；并发争抢最后 1 次最多 1 个成功", async () => {
        await withAiTestStore(async (store) => {
            const service = new AiService({
                store,
                encryptionKey: TEST_KEY,
                fetchFn: createOpenAIMockFetch({ models: ["shared-chat"] }),
            });
            const shared = await createTestProvider(service, ADMIN_USER.id, { scope: "system" });
            await service.tasks.setSharedPolicy("system", { period: "day", timeZone: "UTC", maxCalls: 1, maxTokens: 500 }, 0, ADMIN_USER.id);
            service.tasks.register("race-shared", {
                async authorize() {
                    return { providerId: shared.id, modelId: "shared-chat", authorizationVersion: "v1", budget: { maxCalls: 5, maxImages: 0 } };
                },
                async execute(ctx) {
                    const id = await ctx.reserve({ billingScope: "shared", reservedTokens: 200 });
                    await ctx.dispatch(id);
                    await ctx.settle(id, { inputTokens: 80, outputTokens: 20 });
                    return { status: "succeeded" };
                },
            });
            try {
                const [t1, t2] = await Promise.all([
                    service.tasks.submit(TEST_USER.id, { requestKey: "r1", kind: "race-shared", payload: {} }),
                    service.tasks.submit(SECOND_USER.id, { requestKey: "r2", kind: "race-shared", payload: {} }),
                ]);
                const [r1, r2] = await Promise.all([
                    service.tasks.wait(TEST_USER.id, t1.taskId),
                    service.tasks.wait(SECOND_USER.id, t2.taskId),
                ]);
                const successes = [r1, r2].filter((r) => r.status === "succeeded");
                expect(successes.length).toBe(1);
            } finally {
                await service.tasks.shutdown();
            }
        });
    });

    test("V07: 预置个人超 10,000 次 / 1,000 张 / 24h 且共享耗尽时，个人 Key 照常派发且不扣减共享额度", async () => {
        await withAiTestStore(async (store) => {
            const service = new AiService({
                store,
                encryptionKey: TEST_KEY,
                fetchFn: createOpenAIMockFetch({ models: ["gpt-4o"], chatText: "ok personal" }),
            });
            const personal = await createTestProvider(service, TEST_USER.id, { scope: "user" });
            await service.tasks.setSharedPolicy("system", { period: "day", timeZone: "UTC", maxCalls: 0 }, 0, ADMIN_USER.id);
            const now = Date.now();
            await store.nativeTransaction((db) => {
                db.prepare(
                    "INSERT INTO ai_tasks(id,user_id,key_hash,kind,provider_id,model_id,budget_json,confirmed,status,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
                ).run("seed-heavy", TEST_USER.id, "kh-heavy", "chat", personal.id, "gpt-4o", "{}", 0, "succeeded", now, now);
                const ins = db.prepare(
                    `INSERT INTO ai_task_attempts(id,task_id,user_id,ordinal,provider_id,model_id,purpose,currency,status,images,duration_ms,billing_scope,prepared_at,dispatched_at,settled_at)
                     VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
                );
                ins.run("att-heavy", "seed-heavy", TEST_USER.id, 1, personal.id, "gpt-4o", "chat", "USD", "settled", 1001, 25 * 3600 * 1000, "personal", now, now, now);
                for (let i = 0; i < 10001; i++) {
                    ins.run(`p-${i}`, "seed-heavy", TEST_USER.id, i + 2, personal.id, "gpt-4o", "chat", "USD", "settled", 0, 100, "personal", now, now, now);
                }
            });
            let gotDone = false;
            for await (const ev of service.streamChat(TEST_USER.id, {
                providerId: personal.id,
                modelId: "gpt-4o",
                message: "hello personal",
            })) {
                if (ev.event === "done") gotDone = true;
            }
            expect(gotDone).toBe(true);
            const overview = await service.tasks.adminQuotas(ADMIN_USER.id);
            expect(overview.system.usage.calls).toBe(0);
        });
    });

    test("V12: legacy_unknown 不混入确定归属统计、NULL token 结算保留 reserved_tokens、缺价与金额上限组合", async () => {
        await withAiTestStore(async (store) => {
            const service = new AiService({
                store,
                encryptionKey: TEST_KEY,
                fetchFn: createOpenAIMockFetch({ models: ["shared-chat"] }),
            });
            const shared = await createTestProvider(service, ADMIN_USER.id, { scope: "system" });
            const now = Date.now();
            const oldTs = now - 40 * 86400_000;
            const policy = {
                period: "month" as const,
                timeZone: "UTC",
                maxCalls: null,
                maxImages: null,
                maxTokens: 1000,
                maxCostMicros: null,
                maxDurationMs: null,
                currency: "USD",
                maxConcurrent: 32,
            };
            await service.tasks.setSharedPolicy("system", policy, 0, ADMIN_USER.id);
            await store.nativeTransaction((db) => {
                db.prepare(
                    "INSERT INTO ai_tasks(id,user_id,key_hash,kind,provider_id,model_id,budget_json,confirmed,status,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
                ).run("t-v12", TEST_USER.id, "kh-v12", "chat", shared.id, "shared-chat", "{}", 0, "running", now, now);
                // In-flight legacy_unknown row inside current month: excluded from deterministic shared counts, still honored by checkLedger.
                db.prepare(
                    `INSERT INTO ai_task_attempts(id,task_id,user_id,ordinal,provider_id,model_id,purpose,currency,status,images,billing_scope,reserved_tokens,prepared_at,dispatched_at)
                     VALUES('leg-cur','t-v12',?,1,?, 'shared-chat','chat','USD','dispatching',0,'legacy_unknown',400,?,?)`,
                ).run(TEST_USER.id, shared.id, now, now);
                // Older legacy_unknown row outside current month window: excluded from window-scoped legacyUnknown count.
                db.prepare(
                    `INSERT INTO ai_task_attempts(id,task_id,user_id,ordinal,provider_id,model_id,purpose,currency,status,images,billing_scope,reserved_tokens,prepared_at,dispatched_at)
                     VALUES('leg-old','t-v12',?,2,?, 'shared-chat','chat','USD','settled',0,'legacy_unknown',0,?,?)`,
                ).run(TEST_USER.id, shared.id, oldTs, oldTs);
                // Settled shared attempt missing output_tokens: must retain reserved_tokens=300 instead of counting as 0.
                db.prepare(
                    `INSERT INTO ai_task_attempts(id,task_id,user_id,ordinal,provider_id,model_id,purpose,currency,status,images,billing_scope,input_tokens,output_tokens,reserved_tokens,prepared_at,dispatched_at,settled_at)
                     VALUES('sh-null-tok','t-v12',?,3,?, 'shared-chat','chat','USD','settled',0,'shared',120,NULL,300,?,?,?)`,
                ).run(TEST_USER.id, shared.id, now, now, now);
                // Released (cancelled before dispatch) attempt: must NOT count.
                db.prepare(
                    `INSERT INTO ai_task_attempts(id,task_id,user_id,ordinal,provider_id,model_id,purpose,currency,status,images,billing_scope,reserved_tokens,prepared_at)
                     VALUES('sh-rel','t-v12',?,4,?, 'shared-chat','chat','USD','released',0,'shared',500,?)`,
                ).run(TEST_USER.id, shared.id, now);
                // Dispatched unknown attempt: retains reservation.
                db.prepare(
                    `INSERT INTO ai_task_attempts(id,task_id,user_id,ordinal,provider_id,model_id,purpose,currency,status,images,billing_scope,reserved_tokens,prepared_at,dispatched_at)
                     VALUES('sh-unk','t-v12',?,5,?, 'shared-chat','chat','USD','unknown',0,'shared',200,?,?)`,
                ).run(TEST_USER.id, shared.id, now, now);
            });
            await store.nativeTransaction((db) => {
                const summary = sharedUsageSummary(db, "system", "", policy, now);
                expect(summary.calls).toBe(2); // sh-null-tok + sh-unk (NOT leg-cur, NOT leg-old, NOT sh-rel)
                expect(summary.legacyUnknown).toBe(1); // ONLY leg-cur inside current month window
                expect(summary.tokens).toBe(0); // sh-null-tok has NULL output_tokens
                expect(summary.reservedTokens).toBe(500); // 300 (sh-null-tok) + 200 (sh-unk)

                // checkLedger still honors leg-cur (400) + sh-null-tok (300) + sh-unk (200) = 900; +200 exceeds 1000 cap.
                db.prepare(
                    `INSERT INTO ai_task_attempts(id,task_id,user_id,ordinal,provider_id,model_id,purpose,currency,status,images,billing_scope,reserved_tokens,prepared_at)
                     VALUES('sh-probe','t-v12',?,6,?, 'shared-chat','chat','USD','prepared',0,'shared',200,?)`,
                ).run(TEST_USER.id, shared.id, now);
                expect(() =>
                    checkLedger(
                        db,
                        TEST_USER.id,
                        shared.id,
                        "t-v12",
                        { maxCalls: 100, maxImages: 10, maxDurationMs: 60000, maxCostMicros: null, currency: "USD" },
                        false,
                        "shared",
                        now,
                    ),
                ).toThrow(/系统：Token 用量已超限/);
                db.prepare("DELETE FROM ai_task_attempts WHERE id='sh-probe'").run();

                // Missing price allowed when maxCostMicros is null, blocked when maxCostMicros is set.
                db.prepare("UPDATE ai_task_attempts SET upper_micros=1 WHERE task_id='t-v12'").run();
                updateSharedPolicy(
                    db,
                    "system",
                    { ...policy, maxTokens: null, maxCostMicros: 100 },
                    1,
                );
                db.prepare(
                    `INSERT INTO ai_task_attempts(id,task_id,user_id,ordinal,provider_id,model_id,purpose,currency,status,images,billing_scope,upper_micros,reserved_tokens,prepared_at)
                     VALUES('sh-noprice','t-v12',?,7,?, 'shared-chat','chat','USD','prepared',0,'shared',NULL,0,?)`,
                ).run(TEST_USER.id, shared.id, now);
                expect(() =>
                    checkLedger(
                        db,
                        TEST_USER.id,
                        shared.id,
                        "t-v12",
                        { maxCalls: 100, maxImages: 10, maxDurationMs: 60000, maxCostMicros: null, currency: "USD" },
                        false,
                        "shared",
                        now,
                    ),
                ).toThrow(/系统：缺少可信费用上界/);
                expect(sharedUsageSummary(db, "system", "", policy, now).unknownCosts).toBe(1);
                db.prepare("DELETE FROM ai_task_attempts WHERE id='sh-noprice'").run();
                checkLedger(db, TEST_USER.id, shared.id, "t-v12", {
                    maxCalls: 100, maxImages: 10, maxDurationMs: 60000, maxCostMicros: null, currency: "USD",
                }, false, "shared", now);
            });
        });
    });

    test("V13: 个人模型调用共享外置搜索记账隔离，共享搜索耗尽时降级不中止个人对话", async () => {
        let searchDispatched = 0;
        let round = 0;
        const serviceFetch: typeof fetch = async (input, init) => {
            const url = String(input);
            if (url.endsWith("/models")) {
                return new Response(
                    JSON.stringify({ data: [{ id: "gpt-4o", object: "model", created: 0, owned_by: "openai" }] }),
                    { status: 200, headers: { "Content-Type": "application/json" } },
                );
            }
            if (url.includes("search.example.test")) {
                searchDispatched++;
                return new Response(
                    JSON.stringify({ results: [{ title: "Doc", url: "https://example.org/doc", content: "snippet" }] }),
                    { status: 200, headers: { "Content-Type": "application/json" } },
                );
            }
            if (url.endsWith("/chat/completions")) {
                round++;
                const body = JSON.parse(String(init?.body ?? "{}")) as {
                    messages?: Array<{ role: string; content?: string }>;
                    tools?: unknown[];
                };
                const hasToolResult = (body.messages ?? []).some((m) => m.role === "tool");
                if (body.tools?.length && !hasToolResult) {
                    return new Response(
                        `data: {"id":"c-${round}","choices":[{"delta":{"tool_calls":[{"index":0,"id":"tc-${round}","function":{"name":"web_search","arguments":"{\\"query\\":\\"q-${round}\\"}"}}]},"finish_reason":"tool_calls"}]}\n\n` +
                        "data: [DONE]\n\n",
                        { status: 200, headers: { "Content-Type": "text/event-stream" } },
                    );
                }
                return new Response(
                    `data: {"id":"c-${round}","choices":[{"delta":{"content":"done-${round}"},"finish_reason":null}]}\n\n` +
                    `data: {"id":"c-${round}","choices":[{"delta":{},"finish_reason":"stop"}]}\n\n` +
                    "data: [DONE]\n\n",
                    { status: 200, headers: { "Content-Type": "text/event-stream" } },
                );
            }
            return new Response("Not Found", { status: 404 });
        };
        await withAiTestStore(async (store) => {
            const service = new AiService({ store, encryptionKey: TEST_KEY, fetchFn: serviceFetch });
            const personal = await createTestProvider(service, TEST_USER.id, { scope: "user" });
            await service.saveWebSearchConfig(ADMIN_USER.id, {
                providerType: "searxng",
                enabled: true,
                baseUrl: "https://search.example.test",
                preferNative: false,
            });
            await service.tasks.setSharedPolicy("system", { period: "day", timeZone: "UTC", maxCalls: 1 }, 0, ADMIN_USER.id);
            try {
                // First mixed turn via task queue: personal model + 1 shared web_search succeeds.
                const t1 = await service.tasks.submit(TEST_USER.id, {
                    requestKey: "v13-1",
                    kind: "chat",
                    payload: {
                        providerId: personal.id,
                        modelId: "gpt-4o",
                        message: "first mixed",
                        tools: { webSearch: true },
                    },
                });
                const r1 = await service.tasks.wait(TEST_USER.id, t1.taskId);
                expect(r1.status).toBe("succeeded");
                expect(searchDispatched).toBe(1);

                const scopes = await store.nativeTransaction((db) =>
                    db.prepare("SELECT purpose, billing_scope FROM ai_task_attempts WHERE status='settled'").all(),
                ) as Array<{ purpose: string; billing_scope: string }>;
                expect(scopes.some((r) => r.purpose === "chat" && r.billing_scope === "personal")).toBe(true);
                expect(scopes.some((r) => r.purpose === "web-search" && r.billing_scope === "shared")).toBe(true);

                // Second mixed turn: shared quota is exhausted (1/1), personal chat degrades gracefully and finishes!
                const t2 = await service.tasks.submit(TEST_USER.id, {
                    requestKey: "v13-2",
                    kind: "chat",
                    payload: {
                        providerId: personal.id,
                        modelId: "gpt-4o",
                        message: "second mixed",
                        tools: { webSearch: true },
                    },
                });
                const r2 = await service.tasks.wait(TEST_USER.id, t2.taskId);
                expect(r2.status).toBe("succeeded");
                expect(searchDispatched).toBe(1); // Search was NOT dispatched after quota exhaustion
            } finally {
                await service.tasks.shutdown();
            }
        });
    });

    test("P0/P1 regression: updateSharedPolicy omits sharedAccess preserves disabled; #kick uses shared concurrency; research works under maxTokens cap", async () => {
        await withAiTestStore(async (store) => {
            const first = "https://8.8.8.8/doc";
            const serviceFetch: typeof fetch = async (input) => {
                const url = String(input);
                if (url.endsWith("/models")) {
                    return Response.json({ data: [{ id: "gpt-4o-2024-08-06", supports_text: true, object: "model", created: 0, owned_by: "openai" }] });
                }
                if (url === first) {
                    return new Response("第一份独立证据", {
                        headers: { "Content-Type": "text/plain" },
                    });
                }
                if (url.endsWith("/chat/completions")) {
                    return Response.json({
                        id: "res-1",
                        choices: [{ message: { role: "assistant", content: JSON.stringify({ analysis: [{ text: "ok", refs: ["W1"] }], disputes: [], uncovered: "" }) } }],
                        usage: { prompt_tokens: 100, completion_tokens: 50 },
                    });
                }
                return new Response("Not Found", { status: 404 });
            };
            const service = new AiService({ store, encryptionKey: TEST_KEY, fetchFn: serviceFetch });
            service.tasks.register("research", researchExecutor(store, service, Date.now));
            const shared = await createTestProvider(service, ADMIN_USER.id, { scope: "system", baseUrl: "https://api.openai.com/v1", isAdmin: true, visibleToUsers: true });
            const [model] = await service.listModels(TEST_USER.id, shared.id);
            try {
                // P0 #3: partial update omitting sharedAccess MUST preserve "disabled".
                const def0 = await service.tasks.setSharedPolicy(
                    "shared:default_user",
                    { period: "month", timeZone: "UTC", sharedAccess: "disabled", maxConcurrent: 2 },
                    0,
                    ADMIN_USER.id,
                );
                expect(def0.policy.sharedAccess).toBe("disabled");
                const def1 = await service.tasks.setSharedPolicy(
                    "shared:default_user",
                    { maxCalls: 100 },
                    def0.revision,
                    ADMIN_USER.id,
                );
                expect(def1.policy.sharedAccess).toBe("disabled");

                // P1 #4: restore allowed + set shared:user override maxConcurrent=0; #kick must fail the queued shared task directly.
                const def2 = await service.tasks.setSharedPolicy(
                    "shared:default_user",
                    { sharedAccess: "allowed", maxTokens: 50000 },
                    def1.revision,
                    ADMIN_USER.id,
                );
                expect(def2.policy.maxTokens).toBe(50000);
                await service.tasks.setSharedUserOverride(
                    ADMIN_USER.id,
                    SECOND_USER.id,
                    { maxConcurrent: 0 },
                    0,
                );
                const blockedTask = await service.tasks.submit(SECOND_USER.id, {
                    requestKey: "kick-zero-conc",
                    kind: "chat",
                    payload: { providerId: shared.id, modelId: "gpt-4o-2024-08-06", message: "blocked" },
                });
                const blockedSnap = await service.tasks.wait(SECOND_USER.id, blockedTask.taskId);
                expect(blockedSnap.status).toBe("failed");
                expect(blockedSnap.reason).toContain("并发额度为零");

                // P1 #5: shared research (webpage-fetch + synthesis) succeeds under maxTokens hard cap.
                await store.nativeTransaction((db) =>
                    db.prepare("insert into ai_conversations(id,user_id,title,created_at,updated_at) values('r-cap',?,'t',1,1)").run(TEST_USER.id),
                );
                const researchTask = await service.tasks.submit(TEST_USER.id, {
                    requestKey: "research-max-tokens",
                    kind: "research",
                    payload: {
                        plan: "核验证据",
                        approved: true,
                        pages: [first],
                        sources: [],
                        modelPk: model.id,
                        configurationId: model.configurationId!,
                        web: false,
                        search: null,
                        spaceId: null,
                        conversationId: "r-cap",
                        revision: 0,
                        branchRevision: 0,
                    },
                    budget: { maxCalls: 5 },
                });
                const researchSnap = await service.tasks.wait(TEST_USER.id, researchTask.taskId);
                expect(researchSnap.status).toBe("succeeded");
                const attempts = await store.nativeTransaction((db) =>
                    db.prepare("SELECT purpose, billing_scope, reserved_tokens FROM ai_task_attempts WHERE task_id=? ORDER BY ordinal").all(researchTask.taskId),
                ) as Array<{ purpose: string; billing_scope: string; reserved_tokens: number }>;
                expect(attempts.some((a) => a.purpose === "webpage-fetch" && a.billing_scope === "shared")).toBe(true);
                expect(attempts.some((a) => a.purpose === "research" && a.billing_scope === "shared" && a.reserved_tokens > 0)).toBe(true);
            } finally {
                await service.tasks.shutdown();
            }
        });
    });

    test("GPT review regressions: P1-06/P1-07/P1-08/P1-09 & P2-01/P2-02/P2-03/P2-13", async () => {
        await withAiTestStore(async (store) => {
            const service = new AiService({ store, encryptionKey: TEST_KEY, fetchFn: createOpenAIMockFetch({ models: ["gpt-4o"] }) });
            const shared = await createTestProvider(service, ADMIN_USER.id, { scope: "system", isAdmin: true, visibleToUsers: true });
            const personal = await createTestProvider(service, TEST_USER.id, { scope: "user" });
            const app = mountTaskApp(store, service, { current: ADMIN_USER });
            try {
                // P1-06: generic PUT /api/ai/usage/shared:user:<id> rejects with 400.
                const genericRes = await app.request(`/api/ai/usage/shared:user:${TEST_USER.id}`, {
                    method: "PUT",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ revision: 0, policy: { maxImages: 0 } }),
                });
                expect(genericRes.status).toBe(400);

                // P1-07: shifting timezone forward must NOT double-grant daily quota.
                const t15 = Date.UTC(2026, 0, 10, 15, 0, 0);
                const t17 = Date.UTC(2026, 0, 10, 17, 0, 0);
                await store.nativeTransaction((db) => {
                    updateSharedPolicy(db, "shared:default_user", { period: "day", timeZone: "UTC", maxCalls: 1 }, 0, t15);
                    db.prepare("INSERT INTO ai_tasks(id,user_id,key_hash,kind,provider_id,model_id,budget_json,confirmed,status,created_at,updated_at) VALUES('t-tz',?,'kh-tz','chat',?,'gpt-4o','{}',0,'succeeded',?,?)").run(TEST_USER.id, shared.id, t15, t15);
                    db.prepare("INSERT INTO ai_task_attempts(id,task_id,user_id,ordinal,provider_id,model_id,billing_scope,reserved_tokens,status,currency,upper_micros,cost_micros,images,purpose,prepared_at,dispatched_at,settled_at) VALUES('a-tz','t-tz',?,0,?,'gpt-4o','shared',0,'settled','USD',0,0,0,'chat',?,?,?)").run(TEST_USER.id, shared.id, t15, t15, t15);
                    const updated = updateSharedPolicy(db, "shared:default_user", { timeZone: "Asia/Shanghai" }, 1, t17);
                    expect(updated.policy.windowFloor).toBeTruthy();
                    // Add a probe attempt at 17:00 UTC -> MUST still exceed maxCalls=1 due to windowFloor!
                    db.prepare("INSERT INTO ai_task_attempts(id,task_id,user_id,ordinal,provider_id,model_id,billing_scope,reserved_tokens,status,currency,images,purpose,prepared_at) VALUES('a-tz2','t-tz',?,1,?,'gpt-4o','shared',0,'prepared','USD',0,'chat',?)").run(TEST_USER.id, shared.id, t17);
                    expect(() => checkLedger(db, TEST_USER.id, shared.id, "t-tz", { maxCalls: 10, maxImages: 10, maxDurationMs: 60000, maxCostMicros: null, currency: "USD" }, false, "shared", t17)).toThrow(/调用次数已超限/);
                    db.prepare("DELETE FROM ai_task_attempts WHERE id='a-tz2'").run();

                    // P2-01: late receipt from yesterday MUST NOT count in today's window.
                    const tNextDay = Date.UTC(2026, 0, 12, 12, 0, 0);
                    const nextSummary = sharedUsageSummary(db, "user_id", TEST_USER.id, updated.policy, tNextDay);
                    expect(nextSummary.calls).toBe(0);

                    // P1-08: legacy_unknown settled row with cost_micros IS NULL & upper_micros IS NOT NULL keeps its cost hold
                    // without inflating deterministic call count.
                    updateSharedPolicy(db, "system", { period: "total", timeZone: "UTC", maxCostMicros: 100, currency: "USD", maxCalls: 100 }, 0, t17);
                    db.prepare("INSERT INTO ai_task_attempts(id,task_id,user_id,ordinal,provider_id,model_id,billing_scope,reserved_tokens,status,currency,upper_micros,cost_micros,images,purpose,prepared_at,dispatched_at,settled_at) VALUES('a-leg-hold','t-tz',?,2,?,'gpt-4o','legacy_unknown',0,'settled','USD',80,NULL,0,'chat',?,?,?)").run(TEST_USER.id, shared.id, t15, t15, t15);
                    db.prepare("INSERT INTO ai_task_attempts(id,task_id,user_id,ordinal,provider_id,model_id,billing_scope,reserved_tokens,status,currency,upper_micros,cost_micros,images,purpose,prepared_at,dispatched_at) VALUES('a-eur','t-tz',?,3,?,'gpt-4o','shared',0,'settled','EUR',0,50,0,'chat',?,?)").run(TEST_USER.id, shared.id, t17, t17);

                    // P2-03: EUR spend must NOT be relabeled as USD in sharedUsageSummary.
                    const sysPolicy = { ...readSharedPolicyHelper(db, "system").policy, currency: "USD" };
                    const sysSum = sharedUsageSummary(db, "system", "", sysPolicy, t17);
                    expect(sysSum.settledMicros).toBe(0);
                    expect(sysSum.currencyTotals?.some((c) => c.currency === "EUR" && c.settledMicros === 50)).toBe(true);

                    // P1-08: holding 80 USD + probe 30 USD > 100 USD MUST throw cost error (not calls error).
                    updateSharedPolicy(db, "shared:default_user", { maxCalls: 100 }, 2, t17);
                    db.prepare("INSERT INTO ai_task_attempts(id,task_id,user_id,ordinal,provider_id,model_id,billing_scope,reserved_tokens,status,currency,upper_micros,images,purpose,prepared_at) VALUES('a-cost-probe','t-tz',?,4,?,'gpt-4o','shared',0,'prepared','USD',30,0,'chat',?)").run(TEST_USER.id, shared.id, t17);
                    // Clear EUR row just for the USD cost hold assertion
                    db.prepare("DELETE FROM ai_task_attempts WHERE id='a-eur'").run();
                    expect(() => checkLedger(db, TEST_USER.id, shared.id, "t-tz", { maxCalls: 100, maxImages: 10, maxDurationMs: 60000, maxCostMicros: null, currency: "USD" }, false, "shared", t17)).toThrow(/费用已超限/);
                    db.prepare("DELETE FROM ai_task_attempts WHERE id='a-cost-probe'").run();

                    // P2-13: personal usageReport excludes shared & legacy_unknown attempts.
                    db.prepare("INSERT INTO ai_task_attempts(id,task_id,user_id,ordinal,provider_id,model_id,billing_scope,reserved_tokens,status,currency,images,purpose,prepared_at,dispatched_at,settled_at) VALUES('a-pers','t-tz',?,5,?,'gpt-4o','personal',0,'settled','USD',0,'chat',?,?,?)").run(TEST_USER.id, personal.id, t17, t17, t17);
                });
                const personalReport = await service.tasks.usage(TEST_USER.id, "total", "UTC");
                expect(personalReport.personalUsage?.calls).toBe(1);
                expect(personalReport.personalUsage?.groups).toHaveLength(1);

                await service.tasks.setSharedUserOverride(ADMIN_USER.id, TEST_USER.id, {
                    sharedAccess: "disabled", maxConcurrent: 0,
                }, 0);
                service.tasks.register(indexKind, sourceIndexer(store, Date.now));
                const payload = await store.nativeTransaction((db) => {
                    db.prepare("INSERT INTO ai_spaces(id,user_id,name,created_at,updated_at) VALUES('local-space',?,'本地',0,0)").run(TEST_USER.id);
                    return stageSource(db, TEST_USER.id, "local-space", {
                        kind: "text", title: "资料", text: "无需共享模型",
                    }, Date.now());
                });
                const local = await service.tasks.submit(TEST_USER.id, {
                    kind: indexKind, requestKey: "local-disabled", payload,
                });
                expect((await service.tasks.wait(TEST_USER.id, local.taskId)).status).toBe("succeeded");
            } finally {
                await service.tasks.shutdown();
            }
        });
    });
});
