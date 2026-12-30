import { expect, test } from "vitest";
import type { AiCostConfirmation } from "../../shared/ai/confirmation.ts";
import type { ContextPreview } from "../../shared/ai/context.ts";
import type { TaskSnapshot } from "../../shared/ai/tasks.ts";
import { createTestStore, expectOk, withTestApp } from "../../testing/helpers.ts";
import { managePrice } from "./pricing.ts";
import { stageSource } from "./source-service.ts";
import { indexKind } from "./source-index.ts";
import type { SourceImport } from "../../shared/ai/sources.ts";
import { AiService } from "./service.ts";
import { AiSpaceService } from "./space-service.ts";
import { saveBackground } from "./context-references.ts";
import { createOpenAIMockFetch, createTestProvider, PNG_1X1_DATA_URL, SSE_DONE, sseContent, sseResponse, TEST_KEY, withDeadline } from "./test-helpers.ts";

async function challenge(response: Response): Promise<AiCostConfirmation> {
    expect(response.status).toBe(428);
    expect(response.headers.get("Cache-Control")).toContain("no-store");
    const { data } = await response.json();
    expect(data.kind).toBe("ai-cost-confirmation");
    expect(data.token).toBeTruthy();
    return data;
}

const sse = "/api/ai/chat/stream";
const queue = "/api/ai/tasks";
const costHeader = (approval?: AiCostConfirmation) => approval ? { "X-AI-Confirmation": approval.token } : undefined;

test("继承工具在费用确认期间关闭，原确认不能重新授权", async () => {
    const store = await createTestStore();
    let calls = 0;
    const ai = new AiService({ store, encryptionKey: TEST_KEY,
        fetchFn: createOpenAIMockFetch({
            models: [{ id: "tool-model", supports_text: true, supports_streaming: true, supports_tools: true }],
            onChat() { calls++; return sseResponse([sseContent("回答"), SSE_DONE]); },
        }),
    });
    await withTestApp(async ({ seedUser, request }) => {
        try {
            const { user, token } = await seedUser("inherited_owner");
            await createTestProvider(ai, user.id);
            const setDefault = async (apps: boolean) => expectOk(await request("/api/preferences", {
                method: "PATCH", token, body: { aiGenerationDefaults: { tools: { apps } } },
            }));
            const send = (approval?: AiCostConfirmation) => request(sse, {
                method: "POST", token, headers: costHeader(approval),
                body: { requestKey: "inherited", message: "提问", tools: { apps: true }, inheritedTools: ["apps"] },
            });
            await setDefault(true);
            const approval = await challenge(await send());
            await setDefault(false);
            expect((await send(approval)).status).toBe(409);
            expect(await ai.tasks.recent(user.id)).toEqual([]);
            expect(calls).toBe(0);
        } finally { await ai.tasks.shutdown(); }
    }, { store, ai });
});

test("旧 SSE、首页、编辑器和队列绑定真实接收方与范围；仅普通同风险可复用，缺键与伪确认不派发", async () => {
    const store = await createTestStore();
    let now = Date.now();
    let calls = 0;
    const ai = new AiService({ store, now: () => now, encryptionKey: TEST_KEY,
        fetchFn: createOpenAIMockFetch({ models: ["one", "two"], onChat() {
            calls++;
            return sseResponse([sseContent("result"), SSE_DONE]);
        } }),
    });
    await withTestApp(async ({ seedUser, request }) => {
        const owner = await seedUser("cost_owner");
        const another = await seedUser("cost_another");
        const provider = await createTestProvider(ai, owner.user.id, { scope: "system" });
        const body = { requestKey: "first", message: "private input", providerId: provider.id, modelId: "one", confirmUnknownCost: true };
        const send = (params: object, approval?: AiCostConfirmation, token = owner.token, path = sse) =>
            request(path, { method: "POST", token, headers: costHeader(approval), body: params });
        try {
            expect((await send({ ...body, requestKey: undefined })).status).toBe(400);
            const first = await challenge(await send(body));
            expect(first).toMatchObject({ requestKey: "first", eachTime: false, recipients: [{ model: "one", provider: expect.stringContaining("https://api.example.com") }] });
            expect(JSON.stringify(first)).not.toMatch(/private input|sk-test-key/);
            for (const edit of [{ message: "different" }, { modelId: "two" }, { entry: "inline" }, { requestKey: "other" }])
                expect((await send({ ...body, ...edit }, first)).status).toBe(409);
            expect((await send(body, first, another.token)).status).toBe(409);
            expect(await ai.tasks.recent(owner.user.id)).toEqual([]);
            expect(calls).toBe(0);
            now += 5 * 60_000;
            expect((await send(body, first)).status).toBe(409);
            const renewed = await challenge(await send(body));
            expect(await (await send(body, renewed)).text()).toContain("result");
            expect(await (await send({ ...body, message: "again", requestKey: "again" })).text()).toContain("result");
            expect(calls).toBe(2);
            await challenge(await send(body, undefined, another.token));
            await challenge(await send({ ...body, modelId: "two", requestKey: "changed" }));
            const inline = { ...body, entry: "inline", requestKey: "inline" };
            const firstInline = await challenge(await send(inline));
            expect(firstInline.scope).toContain("首页");
            expect(await (await send(inline, firstInline)).text()).toContain("result");
            const editor = await challenge(await send({ ...body, entry: "editor", requestKey: "editor" }));
            expect(editor.scope).toContain("文档");
            const queued = { kind: "chat", requestKey: "queue", payload: { ...body, entry: "editor" }, confirmUnknownCost: true };
            expect((await send(queued, editor, owner.token, queue)).status).toBe(409);
            await challenge(await send(queued, undefined, owner.token, queue));
            expect(calls).toBe(3);

            await store.nativeTransaction((db) => {
                const pk = String(db.prepare("SELECT id FROM ai_models WHERE provider_id=? AND model_id='one'").get(provider.id)!.id);
                const admin = { id: owner.user.id, role: "admin" };
                const { revision } = managePrice(db, admin, pk, now);
                managePrice(db, admin, pk, now, { revision, manual: { kind: "metered", unit: "1K", prices: { input: "0.5", output: "0.8" }, currency: "CNY" } });
            });
            const price = await challenge(await send({ ...body, requestKey: "changed-rate" }));
            expect(price.recipients[0].price).toMatch(/手动费率.*估算.*CNY/);
            const preview = await expectOk<ContextPreview>(await send(body, undefined, owner.token, "/api/ai/context/preview"));
            expect(preview.price).toBe(price.recipients[0].price);
            expect(calls).toBe(3);
        } finally { await ai.tasks.shutdown(); }
    }, { store, ai });
});

test("严格重答及另存的回答跨商需逐次确认；未命中的生成版本不计入转发", async () => {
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
            const submit = (requestKey: string, payload: object, approval?: AiCostConfirmation) => request(queue, {
                token, method: "POST", headers: costHeader(approval), body: { kind: "chat", requestKey, payload },
            });
            const run = async (key: string, payload: object, approval?: AiCostConfirmation) => {
                const task = await expectOk<TaskSnapshot>(await submit(key, payload, approval));
                const result = await ai.tasks.wait(user.id, task.taskId);
                expect(result.status).toBe("succeeded");
                return result;
            };
            const personal = { providerId: a.id, modelId: "one", message: "另存的回答" };
            const original = await run("personal", personal, await challenge(await submit("personal", personal)));
            const text = await index({ kind: "text", title: "原始资料", text: "publicterm" });
            const context = { mode: "strict", reading: "full", sources: [text], expectedSpaceRevision: 1 };
            const strict = { ...personal, spaceId: space.id, context, message: "originalquestion" };
            const first = await run("first", strict, await challenge(await submit("first", strict)));
            const ordinary = { ...strict, providerId: b.id, message: "publicterm" };
            const grant = await challenge(await submit("ordinary", ordinary));
            expect(grant.eachTime).toBe(false);
            await run("ordinary", ordinary, grant);
            const replay = { ...ordinary, conversationId: first.conversationId, regenerateMessageId: first.resultId,
                expectedRevision: 0, expectedBranchRevision: 1, expectedActiveLeafMessageId: first.resultId };
            const reask = await challenge(await submit("reask", replay));
            expect(reask.eachTime).toBe(true);
            expect(reask.scope).toContain("跨服务商转发历史消息");
            await run("reask", replay, reask);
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
            const analyze = { ...generatedOnly, context: { ...generatedOnly.context, reading: "analyze" } };
            const preview = await expectOk<ContextPreview>(await request("/api/ai/context/preview", {
                token, method: "POST", body: analyze,
            }));
            const consent = await challenge(await submit("batch", { ...analyze, previewId: preview.previewId }));
            expect(consent.eachTime).toBe(true);
            expect(consent.scope).toContain("跨服务商转发历史消息");
            expect(sent).toHaveLength(beforeRefusal);
            const mixed = { ...ordinary, context: { ...context, sources: [text, saved] } };
            await run("miss", { ...mixed, context: { ...mixed.context, reading: "relevant" } });
            expect(sent.at(-1)).not.toContain("privategenerated");
            const cross = await challenge(await submit("full", mixed));
            expect(cross.eachTime).toBe(true);
            expect(cross.scope).toContain("跨服务商转发历史消息");
            await run("full", mixed, cross);
            expect(sent.at(-1)).toContain("privategenerated");
            expect((await challenge(await submit("again", mixed))).eachTime).toBe(true);
        } finally { await ai.tasks.shutdown(); }
    }, { store, ai });
});

test("同名服务商切换后逐次确认真实历史及文本附件，拒绝不派发", async () => {
    const store = await createTestStore();
    let calls = 0;
    const ai = new AiService({ store, encryptionKey: TEST_KEY,
        fetchFn: createOpenAIMockFetch({ models: ["one"], onChat() {
            calls++;
            return sseResponse([sseContent("result"), SSE_DONE]);
        } }),
    });
    await withTestApp(async ({ seedUser, request }) => {
        const { user, token } = await seedUser("cost_cross");
        const a = await createTestProvider(ai, user.id);
        const b = await createTestProvider(ai, user.id, { baseUrl: "https://second.example.com/v1" });
        const submit = (requestKey: string, payload: object, approval?: AiCostConfirmation) => request(queue, {
            token, method: "POST", headers: costHeader(approval), body: { kind: "chat", requestKey, payload },
        });
        const run = async (key: string, payload: object) => {
            const approval = await challenge(await submit(key, payload));
            const task = await expectOk<TaskSnapshot>(await submit(key, payload, approval));
            const result = await ai.tasks.wait(user.id, task.taskId);
            expect(result.status).toBe("succeeded");
            return result;
        };
        try {
            const plain = { providerId: b.id, modelId: "one", message: "普通问题" };
            const ordinary = await run("ordinary", plain);
            const first = await run("origin", { ...plain, providerId: a.id, attachments: [
                { id: "txt", name: "one.txt", type: "text", mimeType: "text/plain", data: "附件正文" },
            ] });
            const follow = { ...plain, conversationId: first.conversationId, expectedRevision: 0,
                expectedBranchRevision: 1, expectedActiveLeafMessageId: first.resultId };
            const approval = await challenge(await submit("cross", follow));
            expect(approval.eachTime).toBe(true);
            expect(approval.scope).toContain("跨服务商转发历史消息");
            expect(approval.scope).toContain("历史文本附件");
            expect(approval.scope).not.toContain("附件正文");
            expect(calls).toBe(2);

            const cite = (type: string, id: string | null | undefined) => ({
                ...plain, context: { references: [{ type, id }] },
            });
            await run("same-reference", cite("conversation", ordinary.conversationId));
            const same = await expectOk<TaskSnapshot>(await submit("reuse-reference", cite("message", ordinary.resultId)));
            expect((await ai.tasks.wait(user.id, same.taskId)).status).toBe("succeeded");
            for (const [type, id] of [["message", first.resultId], ["conversation", first.conversationId]] as const) {
                const cross = await challenge(await submit(type, cite(type, id)));
                expect(cross.eachTime).toBe(true);
                expect(cross.scope).toContain("跨服务商转发历史消息");
            }
            expect(calls).toBe(4);

            const spoofed = await submit("spoofed", { ...plain, providerId: a.id, attachments: [
                { id: "png", name: "one.png", type: "text", mimeType: "image/png", data: PNG_1X1_DATA_URL },
            ] });
            expect(spoofed.status).toBe(400);
            expect(await spoofed.text()).toContain("MIME");
            expect(calls).toBe(4);

            const spaces = new AiSpaceService(store);
            const space = await spaces.create(user.id, { name: "项目" });
            await spaces.update(user.id, space.id, 1, { historySearch: true });
            const inSpace = { ...plain, spaceId: space.id, message: "uniquehistory", context: { expectedSpaceRevision: 2 } };
            await run("seed-history", { ...inSpace, providerId: a.id });
            const history = await challenge(await submit("history", inSpace));
            expect(history.scope).toContain("空间历史消息");
            expect(history.scope).toContain("跨服务商转发历史消息");
            expect(history.eachTime).toBe(true);
            expect(calls).toBe(5);

            // Same-class consent already exists for ordinary references, summaries and memories.
            const rendered = { ...plain, context: { excerptBackground: "res", excerptMessageIds: [first.resultId] } };
            const excerpt = await challenge(await submit("rendered", rendered));
            expect(excerpt.eachTime).toBe(true);
            expect(excerpt.scope).toContain("跨服务商转发历史消息");
            const summarize = async (origin: TaskSnapshot) => {
                await store.nativeTransaction((db) => saveBackground(db, user.id, origin.conversationId!, {
                    expectedRevision: 0, expectedBranchRevision: 1,
                    summary: { throughId: origin.resultId!, text: "摘要 SUMMARY-7281" },
                }, Date.now()));
                return { ...plain, conversationId: origin.conversationId, expectedRevision: 1,
                    expectedBranchRevision: 1, expectedActiveLeafMessageId: origin.resultId };
            };
            await run("same-summary", await summarize(ordinary));
            const summary = await challenge(await submit("other-summary", await summarize(first)));
            expect(summary.scope).toContain("阶段摘要");
            expect(summary.scope).toContain("跨服务商转发历史消息");
            expect(summary.eachTime).toBe(true);
            expect(summary.scope).not.toContain("SUMMARY-7281");
            await spaces.remember(user.id, { scope: "global", topic: "偏好", content: "简短", sourceMessageId: ordinary.resultId });
            await run("same-memory", plain);
            await spaces.remember(user.id, { scope: "global", topic: "补充", content: "MEMORY-6214", sourceMessageId: first.resultId });
            const memory = await challenge(await submit("other-memory", plain));
            expect(memory.scope).toContain("记忆");
            expect(memory.scope).toContain("跨服务商转发历史消息");
            expect(memory.scope).not.toContain("MEMORY-6214");
            expect(memory.eachTime).toBe(true);
            const fresh = await challenge(await submit("revoke-rendered", rendered));
            await store.nativeTransaction((db) => {
                db.prepare("UPDATE ai_messages SET excluded=1 WHERE id=?").run(first.resultId!);
            });
            expect((await submit("revoke-rendered", rendered, fresh)).status).toBe(409);
            expect(calls).toBe(7);
        } finally { await ai.tasks.shutdown(); }
    }, { store, ai });
});

test.each(["price", "connection", "period"])("逐次确认绑定参数；排队后变更 %s 不再派发或占额", async (change) => {
    const store = await createTestStore();
    let now = Date.parse("2026-12-30T00:59:59Z");
    const ai = new AiService({ store, now: () => now, encryptionKey: TEST_KEY, fetchFn: createOpenAIMockFetch({ models: ["one"] }) });
    const reserved = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    let calls = 0;
    await withTestApp(async ({ seedUser, request }) => {
        const { user, token } = await seedUser("cost_queue");
        const provider = await createTestProvider(ai, user.id);
        if (change === "period") await store.nativeTransaction((db) => {
            const pk = String(db.prepare("SELECT id FROM ai_models WHERE provider_id=?").get(provider.id)!.id);
            const { revision } = managePrice(db, user, pk, now);
            managePrice(db, user, pk, now, { revision, manual: { kind: "metered", currency: "USD", unit: "1K",
                prices: { input: "1" }, rules: [{ start: 60, end: 120, prices: { input: "3" } }] } });
        });
        const kind = "metered-test";
        ai.tasks.register(kind, {
            async authorize() { return { providerId: provider.id, modelId: "one", authorizationVersion: "fixed" }; },
            guard(_db, _input, phase) {
                if (change === "period" && phase === "dispatch") now += 1000;
            },
            async execute(ctx) {
                const attemptId = await ctx.reserve();
                reserved.resolve();
                await release.promise;
                await ctx.dispatch(attemptId);
                calls++;
                return { finalAttempt: { attemptId, usage: {} } };
            },
        });
        const submit = (requestKey: string, approval?: AiCostConfirmation) => request(queue, {
            token, method: "POST", headers: costHeader(approval), body: { kind, requestKey, payload: {}, confirmUnknownCost: true },
        });
        try {
            const approval = await challenge(await submit("paid"));
            expect(approval.eachTime).toBe(true);
            expect((await submit("fresh", approval)).status).toBe(409);
            const task = await expectOk<TaskSnapshot>(await submit("paid", approval));
            await withDeadline(reserved.promise, "未到达预占");
            expect((await expectOk<TaskSnapshot>(await submit("paid", approval))).taskId).toBe(task.taskId);
            await challenge(await submit("fresh"));
            await store.nativeTransaction((db) => {
                if (change === "connection") {
                    db.prepare("UPDATE ai_providers SET base_url='http://new.example:8080/private/v1' WHERE id=?").run(provider.id);
                } else if (change === "price") {
                    const pk = String(db.prepare("SELECT id FROM ai_models WHERE provider_id=?").get(provider.id)!.id);
                    const { revision } = managePrice(db, user, pk, Date.now());
                    managePrice(db, user, pk, Date.now(), { revision, manual: { kind: "subscription", currency: "USD" } });
                }
            });
            release.resolve();
            const result = await ai.tasks.wait(user.id, task.taskId);
            expect(result.status).toBe("failed");
            expect(result.reason).toContain("重新确认");
            if (change === "connection") {
                const renewed = await challenge(await submit("new-origin"));
                expect(renewed.recipients[0].provider).toContain("http://new.example:8080（HTTP 明文）");
                expect(renewed.recipients[0].provider).not.toContain("private");
            }
            expect(calls).toBe(0);
            const usage = await ai.tasks.usage(user.id);
            expect([usage.calls, usage.possibleCalls, usage.outstanding]).toEqual([0, 0, 0]);
        } finally { release.resolve(); await ai.tasks.shutdown(); }
    }, { store, ai });
});
