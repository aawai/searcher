import { expect, test } from "vitest";
import { assertEquals, assertStringIncludes } from "@std/assert";
import {
    resolveResponsesEndpoint,
    streamOpenAIResponses,
} from "./responses-client.ts";
import {
    resolveGeminiStreamEndpoint,
    streamGeminiSearch,
} from "./gemini-search-client.ts";
import { ADMIN_USER, TEST_KEY, withAiTestStore } from "./test-helpers.ts";
import { AiService } from "./service.ts";

function sseResponse(events: string[]): Response {
    const payload = events.join("\n\n") + "\n\n";
    return new Response(
        new ReadableStream({
            start(controller) {
                controller.enqueue(new TextEncoder().encode(payload));
                controller.close();
            },
        }),
        { status: 200, headers: { "Content-Type": "text/event-stream" } },
    );
}

test("Responses preserves multiline events, proxy prefix and final usage without waiting for EOF", async () => {
    let cancelled = false;
    const urls: string[] = [];
    const events = await Array.fromAsync(streamOpenAIResponses(
        "https://proxy.example/tenant/v1", "key", { model: "model", messages: [] },
        async (url) => {
            urls.push(String(url));
            return new Response(new ReadableStream({
                start(c) { c.enqueue(new TextEncoder().encode(
                    'event: response.output_text.delta\ndata: {\ndata: "delta":"result"}\n\n' +
                    'data: {"type":"response.completed","response":{"id":"r1","usage":{"output_tokens":4}}}\n\n',
                )); },
                cancel() { cancelled = true; },
            }));
        },
    ));
    expect(urls).toEqual(["https://proxy.example/tenant/v1/responses"]);
    expect(events).toMatchObject([{ type: "token", token: "result" }, { type: "done", upstreamId: "r1", outputTokens: 4 }]);
    expect(cancelled).toBe(true);
});

test("aborting a stalled Responses stream cancels the reader and retains the accepted ID", async () => {
    const controller = new AbortController();
    let cancelled = false;
    const stream = streamOpenAIResponses("https://proxy.example/v1", "key", { model: "model", messages: [] },
        async () => new Response(new ReadableStream({
            start(c) { c.enqueue(new TextEncoder().encode(
                'data: {"type":"response.created","response":{"id":"r1"}}\n\n' +
                'data: {"type":"response.output_text.delta","delta":"partial"}\n\n',
            )); },
            cancel() { cancelled = true; },
        })), controller.signal);
    expect((await stream.next()).value).toMatchObject({ type: "token", token: "partial" });
    const next = stream.next();
    controller.abort();
    expect((await next).value).toMatchObject({ type: "error", upstreamId: "r1", error: "请求已中断" });
    expect(cancelled).toBe(true);
});

test("Responses and Gemini gateway receipts never become completed answers", async () => {
    for (const stream of [streamOpenAIResponses, streamGeminiSearch]) {
        const events = await Array.fromAsync(stream(
            "https://proxy.example/v1", "key", { model: "model", messages: [] },
            async () => Response.json({ data: { job_id: "pending" } }, { status: 202 }),
        ));
        expect(events).toMatchObject([{ type: "error", httpStatus: 202, upstreamId: "pending" }]);
    }
});

test("chat settles a failed Responses turn without accepting a later success frame", () =>
    withAiTestStore(async (store) => {
        const service = new AiService({
            store, encryptionKey: TEST_KEY,
            fetchFn: async () => sseResponse([
                'data: {"type":"response.failed","response":{"id":"r1","usage":{"input_tokens":18,"output_tokens":7}}}',
                'data: {"type":"response.completed","response":{"id":"r1"}}',
            ]),
        });
        const user = ADMIN_USER.id;
        const provider = await service.createProvider(user, {
            name: "Responses", requestKey: "add-responses", baseUrl: "https://proxy.example/v1", apiKey: "test-key",
            manualModels: [{ id: "chosen", chat: true }],
        });
        const [model] = await service.listModels(user);
        await service.updateModel(user, model.id, { nativeWebSearchMode: "openai_responses" });
        const task = await service.tasks.submit(user, {
            kind: "chat", requestKey: "responses-failed", confirmUnknownCost: true,
            payload: { providerId: provider.id, modelId: model.modelId, message: "search", tools: { webSearch: true } },
        });
        expect(await service.tasks.wait(user, task.taskId)).toMatchObject({
            status: "failed",
            attempts: [{ status: "settled", inputTokens: 18, outputTokens: 7, upstreamId: "r1" }],
        });
        expect(await store.nativeTransaction((db) => db.prepare(
            "SELECT purpose FROM ai_task_attempts WHERE task_id=?",
        ).get(task.taskId)?.purpose)).toBe("chat");
    }));

test("Responses incomplete keeps usage without reporting success", async () => {
    const events = await Array.fromAsync(streamOpenAIResponses(
        "http://127.0.0.1:8317/v1", "cli-key",
        { model: "model", messages: [{ role: "user", content: "Search" }] },
        async () => sseResponse(['data: {"type":"response.incomplete","response":{"usage":{"input_tokens":12,"output_tokens":4}}}']),
    ));
    expect(events.at(-1)).toMatchObject({
        type: "done", finishReason: "incomplete", inputTokens: 12, outputTokens: 4,
    });
});

test("Native Web Search: EOF alone is not a terminal provider event", async () => {
    for (const stream of [streamOpenAIResponses, streamGeminiSearch]) {
        const events = await Array.fromAsync(stream(
            "http://127.0.0.1:8317/v1", "cli-key",
            { model: "model", messages: [{ role: "user", content: "Search" }] },
            async () => sseResponse(['data: {"type":"response.output_text.delta","delta":"partial","candidates":[{"content":{"parts":[{"text":"partial"}]}}]}']),
        ));
        expect(events.at(-1)?.type).toBe("error");
    }
});

test("Native Web Search: endpoint resolvers support CLIProxyAPI and official base URLs", () => {
    assertEquals(
        resolveResponsesEndpoint("http://127.0.0.1:8317/v1"),
        "http://127.0.0.1:8317/v1/responses",
    );
    assertEquals(
        resolveResponsesEndpoint("https://api.openai.com/v1/chat/completions"),
        "https://api.openai.com/v1/responses",
    );
    assertEquals(
        resolveGeminiStreamEndpoint(
            "http://127.0.0.1:8317/v1",
            "gemini-2.5-pro",
        ),
        "http://127.0.0.1:8317/v1beta/models/gemini-2.5-pro:streamGenerateContent?alt=sse",
    );
    assertEquals(
        resolveGeminiStreamEndpoint(
            "https://generativelanguage.googleapis.com/v1beta/openai",
            "models/gemini-2.5-flash",
        ),
        "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:streamGenerateContent?alt=sse",
    );
});

test("Native Web Search: streamOpenAIResponses parses tokens, web_search_call, url_citation, and function_call", async () => {
    let capturedBody = "";
    const fakeFetch: typeof fetch = (_input, init) => {
        capturedBody = String(init?.body ?? "");
        return Promise.resolve(
            sseResponse([
                `event: response.output_item.added\ndata: ${JSON.stringify({
                    type: "response.output_item.added",
                    item: { id: "ws_1", type: "web_search_call" },
                })}`,
                `event: response.web_search_call.completed\ndata: ${JSON.stringify(
                    {
                        type: "response.web_search_call.completed",
                        item_id: "ws_1",
                    },
                )}`,
                `event: response.output_text.delta\ndata: ${JSON.stringify({
                    type: "response.output_text.delta",
                    delta: "Deno 2 is fast.",
                })}`,
                `event: response.output_text.annotation.added\ndata: ${JSON.stringify(
                    {
                        type: "response.output_text.annotation.added",
                        annotation: {
                            type: "url_citation",
                            title: "Deno Official",
                            url: "https://deno.com",
                        },
                    },
                )}`,
                `event: response.completed\ndata: ${JSON.stringify({
                    type: "response.completed",
                    response: {
                        usage: { input_tokens: 12, output_tokens: 6 },
                        output: [
                            {
                                type: "message",
                                content: [
                                    {
                                        type: "output_text",
                                        annotations: [
                                            {
                                                type: "url_citation",
                                                title: "Deno Official",
                                                url: "https://deno.com",
                                            },
                                        ],
                                    },
                                ],
                            },
                        ],
                    },
                })}`,
            ]),
        );
    };

    const collected = [];
    for await (const evt of streamOpenAIResponses(
        "http://127.0.0.1:8317/v1",
        "cli-key",
        {
            model: "gpt-5",
            max_completion_tokens: 350,
            max_tokens: 120,
            messages: [{ role: "user", content: "What is Deno?" }],
        },
        fakeFetch,
    )) {
        collected.push(evt);
    }

    assertEquals(JSON.parse(capturedBody).max_output_tokens, 350);
    assertStringIncludes(capturedBody, '"type":"web_search"');
    assertEquals(
        collected.some((e) => e.type === "native_tool_start"),
        true,
    );
    assertEquals(
        collected.some((e) => e.type === "native_tool_end"),
        true,
    );
    assertEquals(
        collected
            .filter((e) => e.type === "token")
            .map((e) => e.token)
            .join(""),
        "Deno 2 is fast.",
    );
    const sourceEvents = collected.filter((e) => e.type === "sources");
    assertEquals(sourceEvents.length, 1);
    assertEquals(sourceEvents[0].sources?.[0].title, "Deno Official");
    const done = collected.find((e) => e.type === "done");
    assertEquals(done?.inputTokens, 12);
    assertEquals(done?.outputTokens, 6);
});

test("Native Web Search: streamGeminiSearch parses groundingChunks and usageMetadata", async () => {
    let capturedUrl = "";
    let capturedBody = "";
    const fakeFetch: typeof fetch = (input, init) => {
        capturedUrl = String(input);
        capturedBody = String(init?.body ?? "");
        return Promise.resolve(
            sseResponse([
                `data: ${JSON.stringify({
                    candidates: [
                        {
                            finishReason: "STOP",
                            content: {
                                parts: [{ text: "Gemini grounded answer." }],
                            },
                            groundingMetadata: {
                                groundingChunks: [
                                    {
                                        web: {
                                            uri: "https://ai.google.dev",
                                            title: "Google AI",
                                        },
                                    },
                                ],
                            },
                        },
                    ],
                    usageMetadata: {
                        promptTokenCount: 20,
                        candidatesTokenCount: 10,
                    },
                })}`,
            ]),
        );
    };

    const collected = [];
    for await (const evt of streamGeminiSearch(
        "http://127.0.0.1:8317/v1",
        "cli-key",
        {
            model: "gemini-2.5-pro",
            max_completion_tokens: 350,
            messages: [{ role: "user", content: "Latest Gemini?" }],
        },
        fakeFetch,
    )) {
        collected.push(evt);
    }

    assertStringIncludes(
        capturedUrl,
        "/v1beta/models/gemini-2.5-pro:streamGenerateContent?alt=sse",
    );
    assertEquals(JSON.parse(capturedBody).generationConfig.maxOutputTokens, 350);
    assertStringIncludes(capturedBody, '"google_search":{}');
    assertEquals(
        collected
            .filter((e) => e.type === "token")
            .map((e) => e.token)
            .join(""),
        "Gemini grounded answer.",
    );
    const sourceEvt = collected.find((e) => e.type === "sources");
    assertEquals(sourceEvt?.sources?.[0].title, "Google AI");
    const done = collected.find((e) => e.type === "done");
    assertEquals(done?.inputTokens, 20);
    assertEquals(done?.outputTokens, 10);
});

test("AiChatStreamOrchestrator: routes to native OpenAI Responses and falls back to external when Gemini conflicts with local tools", async () => {
    const calledUrls: string[] = [];
    const fakeFetch: typeof fetch = (input) => {
        const url = String(input);
        calledUrls.push(url);
        if (url.endsWith("/models")) {
            return Promise.resolve(
                new Response(
                    JSON.stringify({
                        data: [{ id: "gemini-2.5-pro", supports_tools: true }],
                    }),
                    { status: 200 },
                ),
            );
        }
        if (url.includes("/v1/responses")) {
            return Promise.resolve(
                sseResponse([
                    `event: response.output_text.delta\ndata: ${JSON.stringify({
                        type: "response.output_text.delta",
                        delta: "From responses",
                    })}`,
                    `event: response.completed\ndata: ${JSON.stringify({
                        type: "response.completed",
                        response: {
                            usage: { input_tokens: 5, output_tokens: 3 },
                        },
                    })}`,
                ]),
            );
        }
        if (url.includes("/chat/completions")) {
            return Promise.resolve(
                sseResponse([
                    `data: ${JSON.stringify({
                        choices: [{ delta: { content: "From chat" } }],
                    })}`,
                    "data: [DONE]",
                ]),
            );
        }
        return Promise.resolve(new Response("{}", { status: 200 }));
    };

    await withAiTestStore(async (store) => {
        const service = new AiService({
            store,
            encryptionKey: TEST_KEY,
            fetchFn: fakeFetch,
        });
        const provider = await service.createProvider(
            ADMIN_USER.id,
            {
                name: "CLIProxy",
                baseUrl: "http://127.0.0.1:8317/v1",
                apiKey: "proxy-key",
                scope: "system",
                discoveryMode: "cliproxyapi",
            },
            true,
        );
        const models = await service.listModels(
            ADMIN_USER.id,
            provider.id,
            true,
        );
        const model = models[0];

        // Configure model to openai_responses and stream with webSearch
        await service.updateModel(
            ADMIN_USER.id,
            model.id,
            { nativeWebSearchMode: "openai_responses" },
            true,
        );

        const native = await service.chat.preview(ADMIN_USER.id, {
            providerId: provider.id,
            modelId: model.modelId,
            message: "hello",
            tools: { webSearch: true },
        });
        expect(native.permitted).toContain("原生联网搜索 · " + provider.name);
        const events1 = [];
        for await (const ev of service.streamChat(ADMIN_USER.id, {
            providerId: provider.id,
            modelId: model.modelId,
            message: "hello",
            tools: { webSearch: true },
        })) {
            events1.push(ev);
        }
        assertEquals(
            calledUrls.some((u) => u.includes("/v1/responses")),
            true,
        );
        assertEquals(
            events1.some(
                (e) => e.event === "token" && e.data === "From responses",
            ),
            true,
        );

        await service.updateModel(
            ADMIN_USER.id,
            model.id,
            { nativeWebSearchMode: "gemini_native" },
            true,
        );
        await service.saveWebSearchConfig(ADMIN_USER.id, {
            providerType: "serper",
            enabled: false,
            apiKey: "disabled",
            preferNative: true,
        });
        const mixed = {
            providerId: provider.id,
            modelId: model.modelId,
            message: "核对资料",
            tools: { images: true, webSearch: true },
        };
        calledUrls.length = 0;
        const invalid = await service.chat.preview(ADMIN_USER.id, mixed);
        expect(invalid.problems.join(" ")).toContain("联网");
        await expect(
            service.tasks.submit(ADMIN_USER.id, {
                kind: "chat",
                requestKey: "mixed",
                confirmUnknownCost: true,
                payload: mixed,
            }),
        ).rejects.toMatchObject({ statusCode: 409 });
        expect(calledUrls).toEqual([]);
        // Configure external Serper + Gemini native; with documents+webSearch it should prefer external chat/completions to avoid Gemini conflict
        await service.saveWebSearchConfig(ADMIN_USER.id, {
            providerType: "serper",
            enabled: true,
            apiKey: "serper-key",
            preferNative: true,
        });
        await service.updateModel(
            ADMIN_USER.id,
            model.id,
            { nativeWebSearchMode: "gemini_native" },
            true,
        );

        calledUrls.length = 0;
        const before = await service.chat.preview(ADMIN_USER.id, mixed);
        expect(before.permitted).toContain("外部联网搜索 · serper");
        await service.saveWebSearchConfig(ADMIN_USER.id, {
            providerType: "serper",
            enabled: true,
            apiKey: "rotated-key",
            preferNative: true,
        });
        await expect(
            service.tasks.submit(ADMIN_USER.id, {
                kind: "chat",
                requestKey: "rotated",
                confirmUnknownCost: true,
                payload: { ...mixed, previewId: before.previewId },
            }),
        ).rejects.toMatchObject({ statusCode: 409 });
        expect(calledUrls).toEqual([]);
        const events2 = [];
        for await (const ev of service.streamChat(ADMIN_USER.id, {
            providerId: provider.id,
            modelId: model.modelId,
            message: "search docs and web",
            tools: { documents: true, webSearch: true },
        })) {
            events2.push(ev);
        }
        assertEquals(
            calledUrls.some((u) => u.includes("/chat/completions")),
            true,
        );
        assertEquals(
            events2.some((e) => e.event === "token" && e.data === "From chat"),
            true,
        );

        const user = ADMIN_USER.id;
        await service.providers.setPurposeDefault(user, "nativeWebSearch", model.id);
        await service.updateModel(user, model.id, { nativeWebSearchMode: "disabled" }, true);
        calledUrls.length = 0;
        const search = { message: "查找", tools: { webSearch: true } };
        const resolved = { ...search, providerId: provider.id, modelId: model.modelId };
        for (const payload of [search, { ...resolved, entry: "inline" }, { ...resolved, automaticModel: true }]) {
            await expect(service.tasks.submit(user, {
                kind: "chat", requestKey: crypto.randomUUID(), confirmUnknownCost: true, payload,
            })).rejects.toMatchObject({ statusCode: 409, message: expect.stringContaining("原生联网") });
        }
        expect((await service.chat.preview(user, resolved)).permitted).toContain("外部联网搜索 · serper");
        await service.providers.setPurposeDefault(user, "nativeWebSearch", null);
        // The proxy only declared tools. A resolved ID is not consent to use it as the chat default.
        await expect(service.chat.preview(user, { ...resolved, automaticModel: true }))
            .rejects.toMatchObject({ statusCode: 400, message: expect.stringContaining("未配置可用模型") });
        await service.providers.setPurposeDefault(user, "chat", model.id);
        expect((await service.chat.preview(user, { ...resolved, automaticModel: true })).permitted)
            .toContain("外部联网搜索 · serper");
        expect(calledUrls).toEqual([]);
    });
});
