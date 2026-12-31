import { expect, test } from "vitest";
import type { TaskSnapshot } from "../../shared/ai/tasks.ts";
import { createTestStore, expectOk, withTestApp } from "../../testing/helpers.ts";
import { managePrice } from "./pricing.ts";
import { stageSource } from "./source-service.ts";
import { indexKind } from "./source-index.ts";
import type { SourceImport } from "../../shared/ai/sources.ts";
import { AiService } from "./service.ts";
import { AiSpaceService } from "./space-service.ts";
import {
    createOpenAIMockFetch,
    createTestProvider,
    PNG_1X1_DATA_URL,
    SSE_DONE,
    sseChunk,
    sseContent,
    sseResponse,
    TEST_KEY,
    withDeadline,
} from "./test-helpers.ts";

const sse = "/api/ai/chat/stream";
const queue = "/api/ai/tasks";

test("普通聊天 SSE、首页、编辑器、队列和跨服务商续写均直接执行（0 次 428），保留请求键与附件安全校验", async () => {
    const store = await createTestStore();
    let now = Date.now();
    let calls = 0;
    const ai = new AiService({
        store,
        now: () => now,
        encryptionKey: TEST_KEY,
        fetchFn: createOpenAIMockFetch({
            models: ["one", "two"],
            onChat() {
                calls++;
                return sseResponse([sseContent("result"), SSE_DONE]);
            },
        }),
    });
    await withTestApp(async ({ seedUser, request }) => {
        const owner = await seedUser("cost_owner");
        const another = await seedUser("cost_another");
        const provider = await createTestProvider(ai, owner.user.id, { scope: "user" });
        const second = await createTestProvider(ai, owner.user.id, {
            baseUrl: "https://second.example.com/v1",
            scope: "user",
        });
        const body = {
            requestKey: "first",
            message: "private input",
            providerId: provider.id,
            modelId: "one",
        };
        const send = (params: object, token = owner.token, path = sse) =>
            request(path, { method: "POST", token, body: params });
        try {
            expect((await send({ ...body, requestKey: undefined })).status).toBe(400);
            const firstRes = await send(body);
            expect(firstRes.status).toBe(200);
            expect(await firstRes.text()).toContain("result");
            expect(calls).toBe(1);

            // Even if a legacy rate row changes on a personal provider, execution never blocks
            await store.nativeTransaction((db) => {
                db.prepare(
                    "INSERT INTO ai_model_rates(provider_id,model_id,rate_json,updated_at) VALUES(?,?,?,?) ON CONFLICT(provider_id,model_id) DO UPDATE SET rate_json=excluded.rate_json,updated_at=excluded.updated_at",
                ).run(
                    provider.id,
                    "one",
                    JSON.stringify({ manual: { kind: "metered", unit: "1K", prices: { input: "0.5", output: "0.8" }, currency: "CNY" } }),
                    now,
                );
            });
            const secondRes = await send({ ...body, requestKey: "after-price", message: "again" });
            expect(secondRes.status).toBe(200);
            expect(await secondRes.text()).toContain("result");

            // Inline & editor & queue run directly without 428
            expect((await send({ ...body, entry: "inline", requestKey: "inline" })).status).toBe(200);
            expect((await send({ ...body, entry: "editor", requestKey: "editor" })).status).toBe(200);
            const queued = await expectOk<TaskSnapshot>(
                await send({ kind: "chat", requestKey: "queue", payload: { ...body, entry: "editor" } }, owner.token, queue),
            );
            const queuedDone = await ai.tasks.wait(owner.user.id, queued.taskId);
            expect(queuedDone.status).toBe("succeeded");

            // Cross-user cannot access owner's personal provider (404)
            expect((await send({ ...body, requestKey: "other-user" }, another.token)).status).toBe(404);

            // Switching to another personal provider directly proceeds without 428
            const crossTask = await expectOk<TaskSnapshot>(
                await send(
                    {
                        kind: "chat",
                        requestKey: "cross",
                        payload: {
                            providerId: second.id,
                            modelId: "one",
                            message: "switch",
                            conversationId: queuedDone.conversationId,
                            expectedRevision: 0,
                            expectedBranchRevision: 1,
                            expectedActiveLeafMessageId: queuedDone.resultId,
                        },
                    },
                    owner.token,
                    queue,
                ),
            );
            expect((await ai.tasks.wait(owner.user.id, crossTask.taskId)).status).toBe("succeeded");

            // Spoofed MIME still rejected
            const spoofed = await send(
                {
                    kind: "chat",
                    requestKey: "spoofed",
                    payload: {
                        ...body,
                        attachments: [{ id: "png", name: "one.png", type: "text", mimeType: "image/png", data: PNG_1X1_DATA_URL }],
                    },
                },
                owner.token,
                queue,
            );
            expect(spoofed.status).toBe(400);
            expect(await spoofed.text()).toContain("MIME");

            // Spaces remain isolated per owner
            const spaces = new AiSpaceService(store);
            const space = await spaces.create(owner.user.id, { name: "项目" });
            await expect(
                spaces.update(another.user.id, space.id, 1, { name: "越权" }),
            ).rejects.toMatchObject({ statusCode: 404 });
            expect(calls).toBe(6);
        } finally {
            await ai.tasks.shutdown();
        }
    }, { store, ai });
});

test("严格重答及另存的回答跨商直接执行；未命中的生成版本不计入转发", async () => {
    const store = await createTestStore();
    const sent: string[] = [];
    const ai = new AiService({ store, encryptionKey: TEST_KEY,
        fetchFn: createOpenAIMockFetch({ models: ["one"], onChat({ body }) {
            sent.push(JSON.stringify(body));
            return sseResponse([sseContent(sent.length === 1 ? "privategenerated" : "结论 [E1]「publicterm」"), SSE_DONE]);
        } }),
    });
    await withTestApp(async ({ seedUser, request }) => {
        try {
            const { user, token } = await seedUser("cost_saved_answer");
            const a = await createTestProvider(ai, user.id);
            const b = await createTestProvider(ai, user.id, { baseUrl: "https://second.example.com/v1" });
            const space = await new AiSpaceService(store).create(user.id, { name: "材料" });
            const index = async (input: SourceImport) => {
                const payload = await store.nativeTransaction((db) => stageSource(db, user.id, space.id, input, Date.now()));
                const task = await ai.tasks.submit(user.id, { kind: indexKind, requestKey: crypto.randomUUID(), payload });
                expect((await ai.tasks.wait(user.id, task.taskId)).status).toBe("succeeded");
                return { sourceId: payload.sourceId, versionId: payload.versionId, revision: payload.revision + 1 };
            };
            const run = async (requestKey: string, payload: object) => {
                const task = await expectOk<TaskSnapshot>(await request(queue, {
                    token, method: "POST", body: { kind: "chat", requestKey, payload },
                }));
                const result = await ai.tasks.wait(user.id, task.taskId);
                expect(result.status).toBe("succeeded");
                return result;
            };
            const personal = { providerId: a.id, modelId: "one", message: "另存的回答" };
            const original = await run("personal", personal);
            const text = await index({ kind: "text", title: "原始资料", text: "publicterm" });
            const context = { mode: "strict", reading: "full", sources: [text], expectedSpaceRevision: 1 };
            const strict = { ...personal, spaceId: space.id, context, message: "originalquestion" };
            const first = await run("first", strict);
            const ordinary = { ...strict, providerId: b.id, message: "publicterm" };
            await run("ordinary", ordinary);
            const replay = { ...ordinary, conversationId: first.conversationId, regenerateMessageId: first.resultId,
                expectedRevision: 0, expectedBranchRevision: 1, expectedActiveLeafMessageId: first.resultId };
            await run("reask", replay);
            expect(sent.at(-1)).toContain("originalquestion");

            await ai.deleteProvider(user.id, a.id);
            const saved = await index({ kind: "answer", title: "回答", messageId: original.resultId!, confirmed: true });
            const versions = await expectOk<{ versionId: string; generated?: { providerId: string } }[]>(
                await request("/api/ai/sources", { token }));
            expect(versions.find((v) => v.versionId === saved.versionId)?.generated?.providerId).toBe(a.id);
            const skipped = { ...ordinary, context: { ...context, excerptMessageIds: [original.resultId] } };
            await run("excluded", skipped);
            expect(sent.at(-1)).not.toContain("privategenerated");
            const beforeRefusal = sent.length;
            const generatedOnly = { ...ordinary, context: { ...context, sources: [saved] } };
            const refused = await run("local", generatedOnly);
            expect(refused.attempts).toEqual([]);
            expect(sent).toHaveLength(beforeRefusal);
            const mixed = { ...ordinary, context: { ...context, sources: [text, saved] } };
            await run("miss", { ...mixed, context: { ...mixed.context, reading: "relevant" } });
            expect(sent.at(-1)).not.toContain("privategenerated");
            await run("full", mixed);
            expect(sent.at(-1)).toContain("privategenerated");
        } finally { await ai.tasks.shutdown(); }
    }, { store, ai });
});

test.each(["price", "connection"] as const)(
    "排队后变更 %s：仅连接/凭据变更阻断派发，价格变化不影响个人调用",
    async (change) => {
        const store = await createTestStore();
        let calls = 0;
        const ai = new AiService({
            store,
            encryptionKey: TEST_KEY,
            fetchFn: createOpenAIMockFetch({ models: ["one"] }),
        });
        const reserved = Promise.withResolvers<void>();
        const release = Promise.withResolvers<void>();
        await withTestApp(async ({ seedUser, request }) => {
            const { user, token } = await seedUser("conn_queue");
            const provider = await createTestProvider(ai, user.id, { scope: "user" });
            const kind = "conn-test";
            ai.tasks.register(kind, {
                async authorize() {
                    return { providerId: provider.id, modelId: "one", authorizationVersion: "fixed" };
                },
                async execute(ctx) {
                    const attemptId = await ctx.reserve({ billingScope: "personal" });
                    reserved.resolve();
                    await release.promise;
                    await ctx.dispatch(attemptId);
                    calls++;
                    return { finalAttempt: { attemptId, usage: {} } };
                },
            });
            try {
                const task = await expectOk<TaskSnapshot>(
                    await request(queue, { token, method: "POST", body: { kind, requestKey: "run-1", payload: {} } }),
                );
                await withDeadline(reserved.promise, "未到达预占");
                await store.nativeTransaction((db) => {
                    if (change === "connection") {
                        db.prepare("UPDATE ai_providers SET base_url='http://new.example:8080/private/v1' WHERE id=?").run(provider.id);
                    } else {
                        db.prepare(
                            "INSERT INTO ai_model_rates(provider_id,model_id,rate_json,updated_at) VALUES(?,?,?,?) ON CONFLICT(provider_id,model_id) DO UPDATE SET rate_json=excluded.rate_json,updated_at=excluded.updated_at",
                        ).run(
                            provider.id,
                            "one",
                            JSON.stringify({ manual: { kind: "subscription", currency: "USD" } }),
                            Date.now(),
                        );
                    }
                });
                release.resolve();
                const result = await ai.tasks.wait(user.id, task.taskId);
                if (change === "connection") {
                    expect(result.status).toBe("failed");
                    expect(result.reason).toContain("连接配置已变化");
                    expect(calls).toBe(0);
                } else {
                    expect(result.status).toBe("succeeded");
                    expect(result.attempts[0].billingScope).toBe("personal");
                    expect(calls).toBe(1);
                }
            } finally {
                release.resolve();
                await ai.tasks.shutdown();
            }
        }, { store, ai });
    },
);

test("V07: 个人 Key 历史累计超 10,000 次 / 1,000 张 / 24h 且全站共享额度为 0 时仍畅通", async () => {
    const store = await createTestStore();
    let calls = 0;
    const ai = new AiService({
        store,
        encryptionKey: TEST_KEY,
        fetchFn: createOpenAIMockFetch({
            models: ["one"],
            onChat() {
                calls++;
                return sseResponse([sseContent("ok"), SSE_DONE]);
            },
        }),
    });
    await withTestApp(async ({ seedUser, request }) => {
        const { user, token } = await seedUser("personal_unbounded");
        const provider = await createTestProvider(ai, user.id, { scope: "user" });
        const sys = await ai.tasks.limits("system");
        await ai.tasks.setLimits("system", {
            ...sys.limits,
            maxCalls: 0,
            maxImages: 0,
            maxDurationMs: 0,
            maxCostMicros: 0,
        }, sys.revision);
        await store.nativeTransaction((db) => {
            db.prepare(
                `INSERT INTO ai_tasks(id,user_id,key_hash,kind,payload_json,target_json,provider_id,model_id,budget_json,confirmed,status,created_at,updated_at)
                 VALUES ('hist-task',?,'hist','chat','{}','{}',?,'one','{}',0,'succeeded',1,1)`,
            ).run(user.id, provider.id);
            const insertHeavy = db.prepare(
                `INSERT INTO ai_task_attempts(id,task_id,user_id,ordinal,provider_id,model_id,billing_scope,status,currency,images,duration_ms,prepared_at,dispatched_at,settled_at)
                 VALUES (?,'hist-task',?,?,?,'one','personal','settled','USD',?,?,1,2,3)`,
            );
            insertHeavy.run("hist-a", user.id, 0, provider.id, 1500, 90000000);
            for (let i = 1; i <= 10000; i++) {
                insertHeavy.run(`hist-${i}`, user.id, i, provider.id, 0, 100);
            }
        });
        try {
            const res = await request(sse, {
                method: "POST",
                token,
                body: { requestKey: "unbounded-1", message: "hello", providerId: provider.id, modelId: "one" },
            });
            expect(res.status).toBe(200);
            expect(await res.text()).toContain("ok");
            expect(calls).toBe(1);
            const attempt = await store.nativeTransaction((db) =>
                db.prepare("SELECT billing_scope FROM ai_task_attempts WHERE task_id!='hist-task'").get(),
            );
            expect(attempt?.billing_scope).toBe("personal");
            const report = await ai.tasks.usage(user.id);
            expect(report.overLimit).toBe(false);
        } finally {
            await ai.tasks.shutdown();
        }
    }, { store, ai });
});

test("V08 & V13: 混合任务单次至少 13 次有效内部调用完成综合，主模型记 personal、外搜记 shared", async () => {
    const store = await createTestStore();
    let modelCalls = 0;
    let searchCalls = 0;
    const ai = new AiService({
        store,
        encryptionKey: TEST_KEY,
        fetchFn: createOpenAIMockFetch({
            models: [{ id: "tool-one", supports_text: true, supports_streaming: true, supports_tools: true }],
            onRequest(url) {
                if (!url.includes("google.serper.dev")) return null;
                searchCalls++;
                return Response.json({
                    organic: [{
                        title: `结果 ${searchCalls}`,
                        link: `https://example.org/r${searchCalls}`,
                        snippet: `独立新证据 ${searchCalls}`,
                    }],
                });
            },
            onChat() {
                modelCalls++;
                if (modelCalls <= 7) {
                    return sseResponse([
                        sseChunk({
                            tool_calls: [{
                                index: 0,
                                id: `call-${modelCalls}`,
                                type: "function",
                                function: {
                                    name: "web_search",
                                    arguments: JSON.stringify({ query: `topic-${modelCalls}` }),
                                },
                            }],
                        }),
                        SSE_DONE,
                    ]);
                }
                return sseResponse([sseContent("综合完成"), SSE_DONE]);
            },
        }),
    });
    await withTestApp(async ({ seedUser, request }) => {
        const admin = await seedUser("search_admin", "admin");
        const owner = await seedUser("mixed_owner");
        await ai.saveWebSearchConfig(admin.user.id, {
            providerType: "serper",
            enabled: true,
            apiKey: "serper-key",
        });
        const provider = await createTestProvider(ai, owner.user.id, { scope: "user" });
        try {
            const submitted = await expectOk<TaskSnapshot>(
                await request(queue, {
                    method: "POST",
                    token: owner.token,
                    body: {
                        kind: "chat",
                        requestKey: "v08-v13",
                        payload: {
                            providerId: provider.id,
                            modelId: "tool-one",
                            message: "深度检索 7 步后综合",
                            tools: { webSearch: true },
                        },
                    },
                }),
            );
            const done = await ai.tasks.wait(owner.user.id, submitted.taskId);
            expect(done.status).toBe("succeeded");
            expect(modelCalls).toBe(8);
            expect(searchCalls).toBe(7);
            expect(done.attempts.length).toBeGreaterThanOrEqual(13);
            expect(done.attempts.filter((a) => a.billingScope === "personal")).toHaveLength(8);
            expect(done.attempts.filter((a) => a.billingScope === "shared")).toHaveLength(7);
        } finally {
            await ai.tasks.shutdown();
        }
    }, { store, ai });
});
