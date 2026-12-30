import { expect, test } from "vitest";
import type { AiCostConfirmation } from "../../shared/ai/confirmation.ts";
import type { ContextPreview } from "../../shared/ai/context.ts";
import type { TaskSnapshot } from "../../shared/ai/tasks.ts";
import { createTestStore, expectOk, withTestApp } from "../../testing/helpers.ts";
import { managePrice } from "./pricing.ts";
import { AiService } from "./service.ts";
import { AiSpaceService } from "./space-service.ts";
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
