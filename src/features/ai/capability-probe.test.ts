import sharp from "sharp";
import { expect, test, vi } from "vitest";
import { acceptedResponseId } from "./accepted-response.ts";
import type { DatabaseStore } from "../../db/database.ts";
import { AiProviderService } from "./provider-service.ts";
import { AiTaskService } from "./task-service.ts";
import { AiService } from "./service.ts";
import {
    createOpenAIMockFetch,
    openaiImageResponse,
    sseContent,
    SSE_DONE,
    sseResponse,
    TEST_KEY,
    TEST_USER,
    withAiTestStore,
    type OpenAIMockOptions,
} from "./test-helpers.ts";

async function setup(
    store: DatabaseStore,
    onRequest: OpenAIMockOptions["onRequest"],
    nativeWebSearchMode?: "openai_responses",
    reasoning = false,
) {
    const user = TEST_USER.id;
    const providers = new AiProviderService({
        store, now: Date.now, encryptionKey: TEST_KEY,
        fetchFn: createOpenAIMockFetch({
            models: ["model"],
            onRequest: (url, init) => url.endsWith("/models") ? null : onRequest!(url, init),
        }),
    });
    await providers.createProvider(user, {
        name: "Probe", baseUrl: "https://example.com/v1", apiKey: "fake-test-only-key",
    });
    const [model] = await providers.listModels(user);
    const configured = await providers.updateModel(user, model.id, {
        supportsImageGeneration: true,
        supportsTools: true,
        nativeWebSearchMode,
        reasoningOverride: reasoning ? { enabled: true, levels: ["high"] } : undefined,
    });
    const tasks = new AiTaskService({ store });
    tasks.register("capability.probe", providers.capabilityExecutor());
    return async (purpose: string, requestKey: string) => {
        const task = await tasks.submit(user, {
            kind: "capability.probe", requestKey, confirmUnknownCost: true,
            payload: { purpose, modelPk: model.id, configurationId: configured.configurationId },
        });
        return tasks.wait(user, task.taskId);
    };
}

test.each(["gemini", "anthropic", "ollama"] as const)("saved %s chat and capability checks use the same native recipient and record its usage", (protocol) =>
    withAiTestStore(async (store) => {
        const user = TEST_USER.id;
        const baseUrl = protocol === "ollama" ? "http://localhost:11434" : "https://proxy.example/tenant";
        const urls: string[] = [];
        const payload = protocol === "gemini" ? sseResponse([
            'data: {"candidates":[{"content":{"parts":[{"text":"OK"}]},"finishReason":"STOP"}],"usageMetadata":{"promptTokenCount":8,"candidatesTokenCount":2,"cachedContentTokenCount":3}}\n\n',
        ]) : protocol === "anthropic" ? sseResponse([
            'data: {"type":"message_start","message":{"usage":{"input_tokens":5,"cache_read_input_tokens":3}}}\n\n',
            'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"OK"}}\n\n',
            'data: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":2}}\n\n',
            'data: {"type":"message_stop"}\n\n',
        ]) : Response.json({ done: true, message: { content: "OK" }, prompt_eval_count: 8, eval_count: 2 });
        const service = new AiService({ store, encryptionKey: TEST_KEY, fetchFn: async (url) => {
            urls.push(String(url));
            return payload.clone();
        } });
        const provider = await service.createProvider(user, {
            protocol, baseUrl, name: protocol, requestKey: "add-" + protocol,
            ...(protocol === "ollama" ? { authMode: "none" as const } : { apiKey: "fake-test-only-key" }),
            manualModels: [{ id: "chosen", chat: true }],
        });
        const [model] = await service.listModels(user);
        expect(urls).toEqual([]);
        const events = await Array.fromAsync(service.streamChat(user, { providerId: provider.id, modelId: model.modelId, message: "hello" }));
        expect(events).toContainEqual({ event: "token", data: "OK" });
        const tasks = new AiTaskService({ store });
        tasks.register("capability.probe", service.providers.capabilityExecutor());
        const task = await tasks.submit(user, {
            kind: "capability.probe", requestKey: "check-" + protocol, confirmUnknownCost: true,
            payload: { purpose: "chat", modelPk: model.id, configurationId: model.configurationId },
        });
        const result = await tasks.wait(user, task.taskId);
        expect(result.status).toBe("succeeded");
        expect(result.attempts[0]).toMatchObject({ inputTokens: 8, outputTokens: 2 });
        expect(await store.nativeTransaction((db) => db.prepare(
            "SELECT purpose FROM ai_task_attempts WHERE task_id=?",
        ).get(task.taskId)?.purpose)).toBe("capability.probe");
        if (protocol !== "ollama") expect(await store.nativeTransaction((db) => db.prepare(
            "SELECT cache_read_tokens FROM ai_task_attempts WHERE task_id=?",
        ).get(task.taskId)?.cache_read_tokens)).toBe(3);
        const endpoint = baseUrl + (protocol === "gemini" ? "/models/chosen:streamGenerateContent?alt=sse" : protocol === "anthropic" ? "/messages" : "/api/chat");
        expect(urls).toEqual([endpoint, endpoint]);
    }));

test("tool validation requires a single usable call, not just the function name", () =>
    withAiTestStore(async (store) => {
        let args = "{";
        const run = await setup(store, () => sseResponse([
            'data: ' + JSON.stringify({ choices: [{ delta: { tool_calls: [
                { index: 0, id: "c1", function: { name: "probe", arguments: args } },
            ] } }] }) + "\n\n", SSE_DONE,
        ]));
        expect((await run("tools", "partial-call")).status).toBe("failed");
        args = "{ }";
        expect((await run("tools", "valid-call")).status).toBe("succeeded");
    }));

test.each(["anthropic", "gemini"] as const)("%s reasoning probe allows a bounded answer above the thinking budget", (protocol) =>
    withAiTestStore(async (store) => {
        const user = TEST_USER.id;
        const bodies: unknown[] = [];
        const providers = new AiProviderService({
            store, now: Date.now, encryptionKey: TEST_KEY,
            fetchFn: async (_, init) => {
                bodies.push(JSON.parse(String(init?.body)));
                if (protocol === "gemini") return sseResponse([
                    'data: {"candidates":[{"content":{"parts":[{"text":"1507"}]},"finishReason":"STOP"}],"usageMetadata":{"candidatesTokenCount":37}}\n\n',
                ]);
                return sseResponse([
                    'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"1507"}}\n\n',
                    'data: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":37}}\n\n',
                    'data: {"type":"message_stop"}\n\n',
                ]);
            },
        });
        await providers.createProvider(user, {
            name: "Probe", protocol, baseUrl: "https://example.com/v1", apiKey: "fake-test-only-key",
            requestKey: "add-anthropic", manualModels: [{ id: "chosen", chat: true }],
        });
        const [model] = await providers.listModels(user);
        const configured = await providers.updateModel(user, model.id, {
            reasoningOverride: { enabled: true, levels: ["low"], defaultLevel: "low" },
        });
        const tasks = new AiTaskService({ store });
        tasks.register("capability.probe", providers.capabilityExecutor());
        const task = await tasks.submit(user, {
            kind: "capability.probe", requestKey: "check-thinking", confirmUnknownCost: true,
            payload: { purpose: "reasoning", modelPk: model.id, configurationId: configured.configurationId },
        });
        const result = await tasks.wait(user, task.taskId);
        expect(bodies).toMatchObject([protocol === "gemini"
            ? { generationConfig: { thinkingConfig: { thinkingBudget: 2048 }, maxOutputTokens: 2208 } }
            : { thinking: { type: "enabled", budget_tokens: 2048 }, max_tokens: 2208 }]);
        expect(result.status).toBe("succeeded");
        expect(result.attempts).toMatchObject([{ outputTokens: 37 }]);
    }));
test("reasoning probe checks trailing tokens even after long whitespace", () =>
    withAiTestStore(async (store) => {
        let suffix = "0";
        const run = await setup(store, () => sseResponse([
            sseContent(" ".repeat(508) + "1507"), sseContent(suffix), SSE_DONE,
        ]), undefined, true);
        expect((await run("reasoning", "extra-digit")).status).toBe("failed");
        suffix = " ".repeat(1024) + "0";
        expect((await run("reasoning", "late-digit")).status).toBe("failed");
        suffix = " ".repeat(1024);
        expect((await run("reasoning", "only-space")).status).toBe("succeeded");
    }));

test("reasoning probe requires the complete numeric answer", () =>
    withAiTestStore(async (store) => {
        let answer = "";
        const run = await setup(store, () => sseResponse([sseContent(answer), SSE_DONE]), undefined, true);
        for (answer of ["15070", "11507", "-1507", "1507.1", "1507"]) {
            const result = await run("reasoning", "answer-" + answer);
            expect(result.status).toBe(answer === "1507" ? "succeeded" : "failed");
        }
    }));


test("incomplete Responses probe charges reported tokens without passing validation", () =>
    withAiTestStore(async (store) => {
        const run = await setup(store, () => sseResponse([
            'data: {"type":"response.incomplete","response":{"usage":{"input_tokens":18,"output_tokens":7}}}\n\n',
        ]), "openai_responses");
        const result = await run("nativeWebSearch", "partial");
        expect(result.status).toBe("failed");
        expect(result.reason).toContain("不完整");
        expect(result.attempts[0]).toMatchObject({ inputTokens: 18, outputTokens: 7 });
    }));

test("failed Responses probe settles reported usage without verifying the capability", () =>
    withAiTestStore(async (store) => {
        const run = await setup(store, () => sseResponse([
            'data: {"type":"response.failed","response":{"id":"failed-1","usage":{"input_tokens":18,"output_tokens":7}}}\n\n',
        ]), "openai_responses");
        const result = await run("nativeWebSearch", "failed-usage");
        expect(result.status).toBe("failed");
        expect(result.attempts[0]).toMatchObject({
            status: "settled", upstreamId: "failed-1", inputTokens: 18, outputTokens: 7,
        });
        expect(await store.nativeTransaction((db) => db.prepare(
            "SELECT purpose FROM ai_capability_checks",
        ).all())).toEqual([]);
    }));

test.each([
    ["chat", '{"task_id":"pending-job"}'],
    ["chat", 'data: {\ndata: "task_id":"pending-job"}\n\n'],
    ["nativeWebSearch", ': heartbeat\r\n\r\ndata: {"type":"ping"}\r\n\r\ndata: {\r\ndata: "response":{"id":"pending-job","status":"completed"}}\r\n\r\n'],
])("accepted %s probe retains the job id without settlement or replay: %s", (purpose, body) =>
    withAiTestStore(async (store) => {
        let calls = 0;
        const run = await setup(store, () => {
            calls++;
            return new Response(body, { status: 202, headers: {
                "content-type": body.startsWith("{") ? "application/json" : "text/event-stream",
            } });
        }, "openai_responses");
        const result = await run(purpose, "pending");
        expect(result.status).toBe("unknown");
        expect(result.attempts).toMatchObject([{ status: "unknown", upstreamId: "pending-job" }]);
        expect((await run(purpose, "pending")).taskId).toBe(result.taskId);
        expect(calls).toBe(1);
    }));

test.each(["complete", "oversize", "timeout"])("bounded 202 receipt: %s", async (mode) => {
    vi.useFakeTimers();
    try {
        const cancel = vi.fn();
        const response = new Response(new ReadableStream({
            start(controller) {
                const encoder = new TextEncoder();
                if (mode === "oversize") controller.enqueue(encoder.encode(" ".repeat(65537)));
                controller.enqueue(encoder.encode('data: {\r\ndata: "task_id":"job"}\r\n'));
                if (mode !== "timeout") controller.enqueue(encoder.encode("\r\n"));
            },
            cancel,
        }), { status: 202, headers: { "request-id": "header" } });
        const pending = acceptedResponseId(response);
        await vi.advanceTimersByTimeAsync(mode === "timeout" ? 2000 : 0);
        expect(await pending).toBe(mode === "complete" ? "job" : "header");
        expect(cancel).toHaveBeenCalledOnce();
    } finally {
        vi.useRealTimers();
    }
});

test("probe keeps truncated SSE and gateway failures unresolved without replay", () =>
    withAiTestStore(async (store) => {
        let calls = 0;
        const run = await setup(store, () => {
            calls++;
            if (calls === 1) return sseResponse([sseContent("OK")]);
            if (calls === 2) return new Response(new ReadableStream({
                start(controller) { controller.enqueue(new TextEncoder().encode(sseContent("OK"))); },
                pull(controller) { controller.error(new Error("lost connection")); },
            }), { headers: { "content-type": "text/event-stream" } });
            return new Response(null, { status: 502 });
        });
        for (const key of ["eof", "disconnect", "gateway"]) {
            const result = await run("chat", key);
            expect(result.status).toBe("unknown");
            expect(result.attempts[0].status).toBe("unknown");
            expect((await run("chat", key)).taskId).toBe(result.taskId);
        }
        expect(calls).toBe(3);
    }));

test("image probes use studio sizes and original limits, and only settle definitive refusals", () =>
    withAiTestStore(async (store) => {
        const png = await sharp({
            create: { width: 1024, height: 1024, channels: 3, background: "#2379ab" },
        }).png({ compressionLevel: 0 }).toBuffer();
        let status: number | "declined" = 200;
        let request: unknown;
        const run = await setup(store, (_url, init) => {
            if (typeof init?.body !== "string") throw new Error("expected JSON image request");
            request = JSON.parse(init.body);
            if (status === 200) return openaiImageResponse(1, png.toString("base64"));
            if (status === 202) return Response.json({ task_id: "queued", status: "pending" });
            if (status === "declined") return Response.json({
                status: "failed", jobId: "declined", usageMetadata: { promptTokenCount: 18, candidatesTokenCount: 7 },
            });
            return new Response(null, { status });
        });
        const success = await run("imageGeneration", "original");
        expect(request).toMatchObject({ size: "1024x1024", n: 1 });
        expect(success.status).toBe("succeeded");
        for (status of [401, 403, 429]) {
            const result = await run("imageGeneration", "reject-" + status);
            expect(result.status).toBe("failed");
            expect(result.attempts[0]).toMatchObject({ status: "settled", images: 0 });
        }
        status = "declined";
        const declined = await run("imageGeneration", "declined");
        expect(declined.attempts[0]).toMatchObject({
            status: "settled", images: 0, inputTokens: 18, outputTokens: 7,
        });
        status = 202;
        const pending = await run("imageGeneration", "pending");
        expect(pending.attempts[0]).toMatchObject({ status: "unknown", upstreamId: "queued" });
    }));
