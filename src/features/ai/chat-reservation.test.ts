import { managePrice } from "./pricing.ts";
import { expect, test } from "vitest";
import { sharedTokenReservation } from "./chat-plan.ts";
import {
    ADMIN_USER, TEST_USER, createTestProvider, withAiService,
    sseResponse, sseContent, sseChunk, SSE_DONE,
} from "./test-helpers.ts";

const official = { protocol: "openai-compatible", baseUrl: "https://api.openai.com/v1" } as const;
const snapshot = "gpt-4o-mini-2024-07-18";
const text = "𠮷字123456789".repeat(100);
const messages = [{ role: "user" as const, content: text }];

test("共享文本上界覆盖 UTF-8、角色、消息封装及输出，不信任网关别名或图片", () => {
    expect(sharedTokenReservation(official, snapshot, messages, 256))
        .toBe(256 + Buffer.byteLength(text) + 4 + 3 + 3);
    expect(sharedTokenReservation(official, "gpt-4o-mini", messages, 256)).toBe(0);
    expect(sharedTokenReservation({ ...official, baseUrl: "https://relay.example/v1" }, snapshot, messages, 256)).toBe(0);
    expect(sharedTokenReservation({ ...official, protocol: "gemini" }, snapshot, messages, 256)).toBe(0);
    expect(sharedTokenReservation(official, snapshot, [{ role: "user", content: [
        { type: "image_url", image_url: { url: "https://example.org/photo" } },
    ] }], 256)).toBe(0);
});

test("未知网关只有在共享 Token 硬限额下才会在外发前拒绝", async () => {
    let sent = 0;
    await withAiService({ mock: {
        models: [snapshot],
        onChat() {
            sent++;
            return sseResponse([sseContent("回答"), SSE_DONE]);
        },
    } }, async ({ service, providerId }) => {
        const shared = await createTestProvider(service, ADMIN_USER.id, { scope: "system" });
        async function chat(id: string, requestKey: string) {
            const task = await service.tasks.submit(TEST_USER.id, {
                kind: "chat", requestKey, confirmUnknownCost: true,
                payload: { providerId: id, modelId: snapshot, message: text },
            });
            return service.tasks.wait(TEST_USER.id, task.taskId);
        }
        expect((await chat(shared.id, "unlimited-shared")).status).toBe("succeeded");
        await service.tasks.setSharedPolicy("system", { period: "day", timeZone: "UTC", maxTokens: 100000 }, 0, ADMIN_USER.id);
        expect((await chat(shared.id, "bounded-shared")).status).toBe("failed");
        expect(sent).toBe(1);
        expect((await chat(providerId, "personal-chat")).status).toBe("succeeded");
        expect(sent).toBe(2);
    });
});

test("官方参考价和手动免费均不构成可信报价；取消金额限制后可正常派发", async () => {
    let sent = 0;
    await withAiService({ withProvider: false, mock: {
        models: [snapshot],
        onChat() {
            sent++;
            return sseResponse([sseContent("回答"), SSE_DONE]);
        },
    } }, async ({ store, service }) => {
        const provider = await createTestProvider(service, ADMIN_USER.id, { ...official, scope: "system" });
        const [model] = await service.listModels(ADMIN_USER.id, provider.id, true);
        const submit = async (requestKey: string) => {
            const task = await service.tasks.submit(TEST_USER.id, {
                kind: "chat", requestKey,
                payload: { providerId: provider.id, modelId: snapshot, message: "test" },
            });
            return service.tasks.wait(TEST_USER.id, task.taskId);
        };
        const policy = { period: "day", timeZone: "UTC" } as const;
        await service.tasks.setSharedPolicy("system", { ...policy, maxCostMicros: 1_000_000 }, 0, ADMIN_USER.id);
        const blocked = { status: "failed", reason: expect.stringContaining("缺少可信费用上界") };
        expect(await submit("reference")).toMatchObject(blocked);
        await store.nativeTransaction(db => {
            const now = Date.now();
            const current = managePrice(db, ADMIN_USER, model.id, now);
            expect(current.effective?.source).toBe("official");
            managePrice(db, ADMIN_USER, model.id, now, {
                revision: current.revision, manual: { kind: "free", currency: "USD" },
            });
        });
        expect(await submit("manual-free")).toMatchObject(blocked);
        expect(sent).toBe(0);
        await service.tasks.setSharedPolicy("system", { ...policy, maxCostMicros: null }, 1, ADMIN_USER.id);
        expect((await submit("uncapped")).status).toBe("succeeded");
        expect(sent).toBe(1);
    });
});

test("普通联网任务为无工具综合保留最后一次调用", async () => {
    let searches = 0;
    const tools: boolean[] = [];
    await withAiService({ mock: {
        models: [{ id: "tool-model", supports_text: true, supports_streaming: true, supports_tools: true }],
        onRequest(url) {
            if (!url.includes("google.serper.dev")) return null;
            searches++;
            return Response.json({ organic: [{ title: "结果", link: "https://example.org", snippet: "三年" }] });
        },
        onChat({ body }) {
            tools.push(Boolean(body.tools));
            if (!body.tools) return sseResponse([sseContent("保修三年"), SSE_DONE]);
            return sseResponse([sseChunk({ tool_calls: [0, 1, 2].map(index => ({
                index, id: `search-${index}`, type: "function",
                function: { name: "web_search", arguments: JSON.stringify({ query: `保修${index}` }) },
            })) }), SSE_DONE]);
        },
    } }, async ({ service, providerId }) => {
        await service.saveWebSearchConfig(ADMIN_USER.id, {
            providerType: "serper", enabled: true, apiKey: "serper-key",
        });
        const task = await service.tasks.submit(TEST_USER.id, {
            kind: "chat", requestKey: "bounded-search", confirmUnknownCost: true,
            budget: { maxCalls: 4 },
            payload: { providerId, modelId: "tool-model", message: "核对保修", tools: { webSearch: true } },
        });
        const result = await service.tasks.wait(TEST_USER.id, task.taskId);
        expect(result.status).toBe("succeeded");
        expect(searches).toBe(2);
        expect(tools).toEqual([true, false]);
        expect(result.attempts).toHaveLength(4);
    });
});
