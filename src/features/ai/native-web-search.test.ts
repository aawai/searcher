import { expect, test, vi } from "vitest";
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
import { parseChatRequest } from "./chat-request.ts";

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
                discoveryMode: "openai-compatible",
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
            { visibleToUsers: true, nativeWebSearchMode: "openai_responses" },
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
        // The known Gemini profile supplies chat even when the proxy only declares tools.
        expect((await service.chat.preview(user, { ...resolved, automaticModel: true })).permitted)
            .toContain("外部联网搜索 · serper");
        await service.providers.setPurposeDefault(user, "chat", model.id);
        expect((await service.chat.preview(user, { ...resolved, automaticModel: true })).permitted)
            .toContain("外部联网搜索 · serper");
        expect(calledUrls).toEqual([]);
    });
});

test("方案 A: 非工具、非原生联网模型启用外置搜索时自动走前置搜索注入，上游 502 时优雅降级", async () => {
    let searchStatus = 200;
    const chatRequests: Array<{ url: string; body: Record<string, unknown> }> = [];
    let searchCalls = 0;
    const fakeFetch: typeof fetch = (input, init) => {
        const url = String(input);
        if (url.endsWith("/models")) {
            return Promise.resolve(
                new Response(
                    JSON.stringify({
                        data: [{ id: "plain-model", supports_text: true, supports_streaming: true, supports_tools: false }],
                    }),
                    { status: 200 },
                ),
            );
        }
        if (url.includes("google.serper.dev/search")) {
            searchCalls++;
            if (searchStatus !== 200) {
                return Promise.resolve(new Response("bad gateway", { status: searchStatus }));
            }
            return Promise.resolve(
                new Response(
                    JSON.stringify({
                        organic: [
                            { title: "SearXNG Docs", link: "https://docs.searxng.org", snippet: "Self-hosted metasearch engine." },
                        ],
                    }),
                    { status: 200, headers: { "Content-Type": "application/json" } },
                ),
            );
        }
        if (url.includes("/chat/completions")) {
            chatRequests.push({
                url,
                body: JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>,
            });
            return Promise.resolve(
                sseResponse([
                    `data: ${JSON.stringify({
                        choices: [{ delta: { content: "已结合检索结果回答。" } }],
                    })}`,
                    `data: ${JSON.stringify({
                        choices: [{ delta: {}, finish_reason: "stop" }],
                        usage: { prompt_tokens: 15, completion_tokens: 8 },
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
        const user = ADMIN_USER.id;
        const provider = await service.createProvider(
            user,
            {
                name: "PlainProvider",
                baseUrl: "https://plain.example/v1",
                apiKey: "plain-key",
                scope: "system",
            },
            true,
        );
        const [model] = await service.listModels(user, provider.id, true);
        await service.updateModel(user, model.id, { visibleToUsers: true }, true);
        await service.saveWebSearchConfig(user, {
            providerType: "serper",
            enabled: true,
            apiKey: "serper-key",
            preferNative: true,
        });

        const payload = {
            providerId: provider.id,
            modelId: model.modelId,
            message: "什么是 SearXNG",
            tools: { webSearch: true },
        };
        const preview = await service.chat.preview(user, payload);
        expect(preview.problems).toEqual([]);
        expect(preview.permitted).toContain("外部联网搜索 · serper");
        expect(preview.permitted.some((item) => item.includes("公开网页"))).toBe(false);
        expect(preview.expectedCalls).toBe(2);

        const task1 = await service.tasks.submit(user, {
            kind: "chat",
            requestKey: "presearch-ok",
            confirmUnknownCost: true,
            payload,
        });
        const done1 = await service.tasks.wait(user, task1.taskId);
        expect(done1.status).toBe("succeeded");
        expect(searchCalls).toBe(1);
        expect(chatRequests).toHaveLength(1);
        expect(chatRequests[0].body.tools).toBeUndefined();
        const serializedMessages = JSON.stringify(chatRequests[0].body.messages);
        expect(serializedMessages).toContain("SearXNG Docs");
        expect(serializedMessages).toContain("https://docs.searxng.org");
        expect(done1.attempts).toMatchObject([
            { providerId: "search:serper", modelId: "web-search", status: "settled" },
            { providerId: provider.id, modelId: model.modelId, status: "settled" },
        ]);

        // Config change between preview and submit is blocked with 409.
        const beforeRotate = await service.chat.preview(user, payload);
        await service.saveWebSearchConfig(user, {
            providerType: "serper",
            enabled: true,
            apiKey: "rotated-serper-key",
            preferNative: true,
        });
        await expect(
            service.tasks.submit(user, {
                kind: "chat",
                requestKey: "presearch-rotated",
                confirmUnknownCost: true,
                payload: { ...payload, previewId: beforeRotate.previewId },
            }),
        ).rejects.toMatchObject({ statusCode: 409 });

        // Config change AFTER prepareChat (right before executeSearch) triggers WEB_SEARCH_CONFIG_CHANGED
        // and aborts the turn without degrading into a normal tool-result or calling the LLM.
        const originalExecuteSearch = service.webSearch.executeSearch.bind(service.webSearch);
        let caughtExecError: unknown;
        const executeSpy = vi
            .spyOn(service.webSearch, "executeSearch")
            .mockImplementationOnce(async (query, signal, expectedConfiguration, fetchFn) => {
                await service.saveWebSearchConfig(user, {
                    providerType: "serper",
                    enabled: true,
                    apiKey: "rotated-during-exec-key",
                    preferNative: true,
                });
                try {
                    return await originalExecuteSearch(query, signal, expectedConfiguration, fetchFn);
                } catch (err) {
                    caughtExecError = err;
                    throw err;
                }
            });
        const chatCountBeforeRotate = chatRequests.length;
        const searchCountBeforeRotate = searchCalls;
        try {
            const rotatedTask = await service.tasks.submit(user, {
                kind: "chat",
                requestKey: "presearch-exec-rotated",
                confirmUnknownCost: true,
                payload,
            });
            const rotatedDone = await service.tasks.wait(user, rotatedTask.taskId);
            expect(executeSpy).toHaveBeenCalledOnce();
            expect(caughtExecError).toMatchObject({ statusCode: 409, code: "WEB_SEARCH_CONFIG_CHANGED" });
            expect(rotatedDone.status).toBe("failed");
            expect(searchCalls).toBe(searchCountBeforeRotate);
            expect(chatRequests).toHaveLength(chatCountBeforeRotate);
            expect(rotatedDone.attempts).toEqual([]);
        } finally {
            executeSpy.mockRestore();
        }

        // Upstream 502 degrades gracefully: records tool-result error and still completes LLM reply.
        searchStatus = 502;
        const events: Array<{ event: string; data: unknown }> = [];
        for await (const ev of service.streamChat(user, payload)) {
            events.push(ev);
        }
        expect(
            events.some(
                (e) =>
                    e.event === "tool-result" &&
                    typeof (e.data as { error?: unknown })?.error === "string",
            ),
        ).toBe(true);
        expect(events.some((e) => e.event === "token" && e.data === "已结合检索结果回答。")).toBe(true);
        expect(events.some((e) => e.event === "done")).toBe(true);
    });
});

test("方案 A 审核回归: disclosure/recipients、task 429 降级 / 502 unknown、V13 共享配额降级、空提问不泄漏附件、Abort、容量裁剪", async () => {
    let searchStatus = 200;
    let searchResultText = "Self-hosted metasearch engine.";
    const queries: string[] = [];
    let abortOnSearch: AbortController | undefined;
    const chatBodies: Array<Record<string, unknown>> = [];
    const fakeFetch: typeof fetch = (input, init) => {
        const url = String(input);
        if (url.endsWith("/models")) {
            return Promise.resolve(
                new Response(
                    JSON.stringify({
                        data: [
                            {
                                id: "plain-small",
                                supports_text: true,
                                supports_streaming: true,
                                supports_tools: false,
                                context_length: 1024,
                            },
                        ],
                    }),
                    { status: 200 },
                ),
            );
        }
        if (url.includes("google.serper.dev/search")) {
            const parsed = JSON.parse(String(init?.body ?? "{}")) as { q?: string };
            queries.push(parsed.q ?? "");
            if (abortOnSearch) {
                abortOnSearch.abort();
                init?.signal?.throwIfAborted();
            }
            if (searchStatus !== 200) {
                return Promise.resolve(new Response("bad gateway", { status: searchStatus }));
            }
            return Promise.resolve(
                new Response(
                    JSON.stringify({
                        organic: Array.from({ length: 6 }, (_, i) => ({
                            title: `Result ${i + 1}`,
                            link: `https://example.org/${i + 1}`,
                            snippet: searchResultText,
                        })),
                    }),
                    { status: 200, headers: { "Content-Type": "application/json" } },
                ),
            );
        }
        if (url.includes("/chat/completions")) {
            chatBodies.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
            return Promise.resolve(
                sseResponse([
                    `data: ${JSON.stringify({ choices: [{ delta: { content: "回答完成。" } }] })}`,
                    `data: ${JSON.stringify({
                        choices: [{ delta: {}, finish_reason: "stop" }],
                        usage: { prompt_tokens: 10, completion_tokens: 4 },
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
        const admin = ADMIN_USER.id;
        const provider = await service.createProvider(
            admin,
            {
                name: "PersonalPlain",
                baseUrl: "https://plain.example/v1",
                apiKey: "plain-key",
                scope: "user",
            },
            true,
        );
        const [model] = await service.listModels(admin, provider.id, true);
        await service.saveWebSearchConfig(admin, {
            providerType: "serper",
            enabled: true,
            apiKey: "serper-key",
            preferNative: true,
        });
        const basePayload = {
            providerId: provider.id,
            modelId: model.modelId,
            tools: { webSearch: true },
        };

        // 1. Task disclosure & recipients exclude native search label and publicWebRecipient.
        const okTask = await service.tasks.submit(admin, {
            kind: "chat",
            requestKey: "presearch-disclosure",
            payload: { ...basePayload, message: "查询最新动态" },
        });
        const okDone = await service.tasks.wait(admin, okTask.taskId);
        expect(okDone.status).toBe("succeeded");
        const targetRow = await store.nativeTransaction((db) =>
            db.prepare("SELECT target_json FROM ai_tasks WHERE id=?").get(okTask.taskId),
        );
        const target = JSON.parse(String(targetRow?.target_json ?? "{}")) as {
            disclosure?: { scope?: string };
            recipients?: Array<{ providerId: string }>;
        };
        expect(target.disclosure?.scope).toContain("外部联网搜索");
        expect(target.disclosure?.scope).not.toContain("原生联网搜索");
        expect(target.recipients).toEqual([{ providerId: "search:serper", modelId: "web-search" }]);

        // 2. Empty message with private text attachment never leaks attachment text to search.
        const queryCountBeforeAttach = queries.length;
        const attachBodiesBefore = chatBodies.length;
        const attachmentOnly = {
            ...basePayload,
            message: "   ",
            attachments: [
                {
                    id: "att-1",
                    type: "text" as const,
                    name: "secret.txt",
                    mimeType: "text/plain",
                    data: "TOP_SECRET_ATTACHMENT_CONTENT_12345",
                },
            ],
        };
        const normalized = parseChatRequest(attachmentOnly);
        const preview = await service.chat.preview(admin, normalized);
        const withoutSearch = await service.chat.preview(admin, { ...normalized, tools: {} });
        expect(preview.problems).toEqual([]);
        expect(preview.expectedCalls).toBe(1);
        expect(preview.permitted).toEqual(withoutSearch.permitted);
        expect(preview.disclosure).toEqual(withoutSearch.disclosure);
        expect(preview.estimatedTokens).toBe(withoutSearch.estimatedTokens);
        const attachTask = await service.tasks.submit(admin, {
            kind: "chat",
            requestKey: "presearch-attachment-only",
            payload: { ...attachmentOnly, previewId: preview.previewId },
        });
        const attachDone = await service.tasks.wait(admin, attachTask.taskId);
        expect(attachDone.status).toBe("succeeded");
        expect(attachDone.attempts).toMatchObject([{ providerId: provider.id, status: "settled" }]);
        const attachRow = await store.nativeTransaction((db) =>
            db.prepare("SELECT target_json FROM ai_tasks WHERE id=?").get(attachTask.taskId),
        );
        const attachTarget = JSON.parse(String(attachRow?.target_json)) as typeof target;
        expect(attachTarget.recipients).toBeUndefined();
        expect(attachTarget.disclosure?.scope).toContain("本次文本附件");
        expect(attachTarget.disclosure?.scope).not.toContain("联网搜索");
        expect(queries.length).toBe(queryCountBeforeAttach);
        expect(chatBodies.length).toBe(attachBodiesBefore + 1);
        expect(JSON.stringify(chatBodies.at(-1)?.messages)).toContain("TOP_SECRET_ATTACHMENT_CONTENT_12345");

        // 3. The tool receipt reports all hits, but live and saved sources must
        // match the actual model input, even if no result can be injected.
        async function checkSources(padding: number, fit: "full" | "partial" | "none") {
            let conversationId = "";
            let hits: Array<{ url: string }> = [];
            const emitted: Array<{ url?: string; snippet?: string }> = [];
            const before = chatBodies.length;
            for await (const ev of service.streamChat(admin, {
                ...basePayload,
                message: "摘要测试" + "背".repeat(padding),
                maxTokens: 256,
            })) {
                if (ev.event === "meta") {
                    const meta = ev.data as { conversationId: string };
                    conversationId = meta.conversationId;
                }
                if (ev.event === "tool-result") {
                    const receipt = ev.data as { result: typeof hits };
                    hits = receipt.result;
                }
                if (ev.event === "sources") {
                    expect(ev.data.sources.length).toBeGreaterThan(0);
                    emitted.push(...ev.data.sources);
                }
                expect(ev.event).not.toBe("error");
            }
            expect(chatBodies.length).toBe(before + 1);
            const input = JSON.stringify(chatBodies.at(-1)?.messages);
            expect(hits.length).toBeGreaterThan(1);
            const injected = hits.map((hit) => hit.url).filter((url) => input.includes(url));
            if (fit === "full") expect(injected).toHaveLength(hits.length);
            else if (fit === "none") expect(injected).toEqual([]);
            else {
                expect(injected.length).toBeGreaterThan(0);
                expect(injected.length).toBeLessThan(hits.length);
            }
            expect(emitted.map((source) => source.url)).toEqual(injected);
            for (const source of emitted) if (source.snippet) expect(input).toContain(source.snippet);
            const saved = await service.getConversation(admin, conversationId);
            const parts = saved.messages.find((m) => m.role === "assistant")?.parts;
            expect(parts?.find((p) => p.type === "tool-result")?.result).toEqual(hits);
            expect(parts?.filter((p) => p.type === "sources")).toEqual(
                injected.length ? [{ type: "sources", sources: emitted }] : [],
            );
        }
        await checkSources(0, "full");
        searchResultText = "超长搜索摘要内容。".repeat(80);
        await checkSources(520, "partial");
        await checkSources(675, "none");

        // 4. Task-mode definite HTTP 429 degrades gracefully and persists tool-result error.
        searchStatus = 429;
        const task429 = await service.tasks.submit(admin, {
            kind: "chat",
            requestKey: "presearch-task-429",
            payload: { ...basePayload, message: "429 测试" },
        });
        const done429 = await service.tasks.wait(admin, task429.taskId);
        expect(done429.status).toBe("succeeded");
        const conv429 = await service.getConversation(admin, done429.conversationId!);
        const reply429 = conv429.messages.find((m) => m.role === "assistant");
        expect(reply429?.content).toContain("回答完成。");
        expect(reply429?.parts?.some((p) => p.type === "tool-result" && Boolean(p.error))).toBe(true);

        // 4b. Task-mode indeterminate HTTP 502 follows requireFinalResponse ledger invariant -> unknown.
        searchStatus = 502;
        const task502 = await service.tasks.submit(admin, {
            kind: "chat",
            requestKey: "presearch-task-502",
            payload: { ...basePayload, message: "502 测试" },
        });
        const done502 = await service.tasks.wait(admin, task502.taskId);
        expect(done502.status).toBe("unknown");

        // 5. Abort mid-presearch marks interrupted and skips LLM dispatch.
        searchStatus = 200;
        searchResultText = "ok";
        abortOnSearch = new AbortController();
        const llmBeforeAbort = chatBodies.length;
        const abortEvents: Array<{ event: string; data: unknown }> = [];
        for await (const ev of service.streamChat(
            admin,
            { ...basePayload, message: "中断测试" },
            abortOnSearch.signal,
        )) {
            abortEvents.push(ev);
        }
        abortOnSearch = undefined;
        expect(chatBodies.length).toBe(llmBeforeAbort);
        expect(abortEvents.some((e) => e.event === "error" && e.data === "请求已中断")).toBe(true);

        // 6. V13: personal-key turn degrades gracefully when shared search quota is exhausted.
        await service.tasks.setSharedPolicy(
            "system",
            { period: "day", timeZone: "UTC", maxCalls: 0 },
            0,
            admin,
        );
        const quotaTask = await service.tasks.submit(admin, {
            kind: "chat",
            requestKey: "presearch-v13-quota",
            payload: { ...basePayload, message: "配额降级测试" },
        });
        const quotaDone = await service.tasks.wait(admin, quotaTask.taskId);
        expect(quotaDone.status).toBe("succeeded");
        const quotaConv = await service.getConversation(admin, quotaDone.conversationId!);
        const quotaReply = quotaConv.messages.find((m) => m.role === "assistant");
        expect(quotaReply?.content).toContain("回答完成。");
        expect(quotaReply?.parts?.some((p) => p.type === "tool-result" && Boolean(p.error))).toBe(true);

        await service.tasks.shutdown();
    });
});

test("方案 A 审核回归: strict 无匹配原文(!synthesize) expectedCalls=0，分批分析(batchCount>0)不虚报多轮工具调用", async () => {
    const fakeFetch: typeof fetch = (input) => {
        const url = String(input);
        if (url.endsWith("/models")) {
            return Promise.resolve(
                new Response(
                    JSON.stringify({
                        data: [
                            {
                                id: "plain-batch",
                                supports_text: true,
                                supports_streaming: true,
                                supports_tools: false,
                                context_length: 8192,
                            },
                        ],
                    }),
                    { status: 200 },
                ),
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
        const admin = ADMIN_USER.id;
        const provider = await service.createProvider(
            admin,
            {
                name: "PlainBatch",
                baseUrl: "https://plain.example/v1",
                apiKey: "plain-key",
                scope: "system",
            },
            true,
        );
        const [model] = await service.listModels(admin, provider.id, true);
        await service.updateModel(admin, model.id, { visibleToUsers: true }, true);
        await service.saveWebSearchConfig(admin, {
            providerType: "serper",
            enabled: true,
            apiKey: "serper-key",
            preferNative: true,
        });

        await store.nativeTransaction((db) => {
            db.prepare(
                "INSERT INTO ai_spaces(id,user_id,name,created_at,updated_at) VALUES('sp-pre',?,'测试空间',1,1)",
            ).run(admin);
        });
        const { sourceIndexer, indexKind } = await import("./source-index.ts");
        const { stageSource } = await import("./source-service.ts");
        service.tasks.register(indexKind, sourceIndexer(store, Date.now));
        const staged = await store.nativeTransaction((db) =>
            stageSource(
                db,
                admin,
                "sp-pre",
                {
                    kind: "text",
                    title: "说明",
                    text: "这是一段关于保修条款的文本。" + "补充条款说明。".repeat(800),
                },
                1,
            ),
        );
        const idxTask = await service.tasks.submit(admin, {
            kind: indexKind,
            requestKey: "presearch-index",
            payload: staged,
        });
        expect((await service.tasks.wait(admin, idxTask.taskId)).status).toBe("succeeded");
        const sourceRef = {
            sourceId: staged.sourceId,
            versionId: staged.versionId,
            revision: staged.revision + 1,
        };

        // !synthesize: strict mode with unmatched query skips presearch and LLM -> expectedCalls = 0
        const strictPreview = await service.chat.preview(admin, {
            providerId: provider.id,
            modelId: model.modelId,
            spaceId: "sp-pre",
            message: "完全不相关的量子纠缠密码学术语XYZ",
            tools: { webSearch: true },
            context: { sources: [sourceRef], mode: "strict", reading: "auto" },
        });
        expect(strictPreview.problems).toEqual([]);
        expect(strictPreview.expectedCalls).toBe(0);

        // batchCount > 0 with external_presearch: 1 synthesis + 1 presearch + batchCount batches
        const batchPreview = await service.chat.preview(admin, {
            providerId: provider.id,
            modelId: model.modelId,
            spaceId: "sp-pre",
            message: "核对全部条款",
            tools: { webSearch: true },
            context: { sources: [sourceRef], mode: "combined", reading: "analyze" },
        });
        expect(batchPreview.problems).toEqual([]);
        const disclosureText = batchPreview.disclosure.join(" ");
        expect(disclosureText).toContain("前置联网搜索 1 次，综合回答 1 次模型调用");
        expect(disclosureText).not.toContain("工具轮和后续综合");
        const batchMatch = disclosureText.match(/全文核对 (\d+) 次/);
        const batchCount = Number(batchMatch?.[1] ?? "0");
        expect(batchCount).toBeGreaterThan(0);
        expect(batchPreview.expectedCalls).toBe(batchCount + 2);

        await service.tasks.shutdown();
    });
});
