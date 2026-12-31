import { expect, test } from "vitest";
import sharp from "sharp";
import type { ProviderProtocol } from "@shared/ai/provider-protocol.ts";
import type { OpenAIChatCompletionRequest } from "./client.ts";
import { requestOriginal, receiveOriginal } from "./image-protocol.ts";
import { streamProviderChat } from "./provider-chat.ts";
import type { AttemptUsage } from "./task-executor.ts";

const baseUrl = "https://proxy.example/team/tenant";
const request: OpenAIChatCompletionRequest = {
    model: "tenant/a:1",
    max_completion_tokens: 173,
    messages: [
        { role: "system", content: "instructions" },
        { role: "user", content: [
            { type: "text", text: "describe" },
            { type: "image_url", image_url: { url: "data:image/png;base64,YQ==" } },
        ] },
    ],
    tools: [{ type: "function", function: { name: "lookup", description: "Find", parameters: { type: "object", properties: {} } } }],
};
const target = (protocol: ProviderProtocol) => ({ baseUrl, protocol, authMode: "key" });
const sse = (...items: unknown[]) => items.map((value) => `data: ${JSON.stringify(value)}\r\n\r\n`).join("");
const ndjson = (...items: unknown[]) => items.map((item) => JSON.stringify(item)).join("\n");
const fixture = (protocol: ProviderProtocol, payload: string, signal?: AbortSignal) => {
    const sent: { url: string; headers: Headers; body: Record<string, unknown>; redirect?: RequestRedirect }[] = [];
    const fetchFn: typeof fetch = async (url, init) => {
        sent.push({ url: String(url), headers: new Headers(init?.headers), body: JSON.parse(String(init?.body)), redirect: init?.redirect });
        let offset = 0;
        const bytes = new TextEncoder().encode(payload);
        return new Response(new ReadableStream({
            pull(controller) {
                if (offset >= bytes.length) controller.close();
                else controller.enqueue(bytes.subarray(offset, offset += 2));
            },
        }));
    };
    return { sent, events: Array.fromAsync(streamProviderChat(target(protocol), "secret", request, fetchFn, signal)) };
};

test("native streams keep the accepted request header even for malformed 202 bodies", async () => {
    const events = await Array.fromAsync(streamProviderChat(target("anthropic"), "secret", request,
        async () => new Response("{", { status: 202, headers: { "request-id": "queued" } })));
    expect(events).toMatchObject([{ type: "error", httpStatus: 202, upstreamId: "queued" }]);
});

test("Gemini uses the saved tenant, vision and tools, skips thoughts and returns signed calls for the next round", async () => {
    const { sent, events } = fixture("gemini", sse(
        { candidates: [{ content: { parts: [{ thought: true, text: "private" }, { text: "你好" }] } }] },
        { candidates: [{ finishReason: "STOP", content: { parts: [{ functionCall: { name: "lookup", args: { q: "a" }, id: "g1" }, thoughtSignature: "signed" }] } }] },
        { usageMetadata: { promptTokenCount: 40, candidatesTokenCount: 4, thoughtsTokenCount: 3, cachedContentTokenCount: 10 } },
    ));
    const result = await events;
    expect(result).toMatchObject([
        { type: "token", token: "你好" },
        { type: "tool_calls", inputTokens: 40, outputTokens: 7, cacheReadTokens: 10,
            toolCalls: [{ name: "lookup", id: "g1", arguments: '{"q":"a"}', thoughtSignature: "signed" }] },
    ]);
    expect(sent).toHaveLength(1);
    expect(sent[0].url).toBe(baseUrl + "/models/tenant%2Fa%3A1:streamGenerateContent?alt=sse");
    expect(sent[0].redirect).toBe("error");
    expect(sent[0].headers.get("x-goog-api-key")).toBe("secret");
    expect(sent[0].headers.has("Authorization")).toBe(false);
    expect(sent[0].body).toMatchObject({
        contents: [{ role: "user", parts: [{ text: "describe" }, { inlineData: { mimeType: "image/png", data: "YQ==" } }] }],
        systemInstruction: { parts: [{ text: "instructions" }] },
        generationConfig: { maxOutputTokens: 173 },
        tools: [{ functionDeclarations: [{ name: "lookup" }] }],
    });
    const call = result[1].toolCalls![0];
    let body;
    await Array.fromAsync(streamProviderChat(target("gemini"), "secret", {
        ...request, messages: [...request.messages,
            { role: "assistant", content: "", tool_calls: [{ id: call.id, type: "function", function: call, thoughtSignature: call.thoughtSignature }] },
            { role: "tool", content: "found", tool_call_id: call.id },
        ],
    }, async (_, init) => {
        body = JSON.parse(String(init?.body));
        return new Response(sse({ candidates: [{ finishReason: "STOP" }] }));
    }));
    expect(body).toMatchObject({ contents: [{ role: "user" },
        { role: "model", parts: [{ thoughtSignature: "signed", functionCall: { name: "lookup", id: "g1", args: { q: "a" } } }] },
        { role: "user", parts: [{ functionResponse: { name: "lookup", id: "g1", response: { result: "found" } } }] },
    ] });
});

test("Messages decodes split tool JSON and merges cumulative token counts including cache", async () => {
    const { sent, events } = fixture("anthropic", sse(
        { type: "message_start", message: { id: "msg_1", usage: { input_tokens: 4, cache_read_input_tokens: 11, cache_creation_input_tokens: 12, output_tokens: 1 } } },
        { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "searching" } },
        { type: "content_block_start", index: 1, content_block: { type: "tool_use", id: "a1", name: "lookup", input: {} } },
        { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: '{"q":' } },
        { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: '"a"}' } },
        { type: "content_block_stop", index: 1 },
        { type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 9 } },
        { type: "message_stop" },
    ));
    expect(await events).toMatchObject([{ type: "token", token: "searching" }, {
        type: "tool_calls", inputTokens: 27, cacheReadTokens: 11, cacheWriteTokens: 12, outputTokens: 9, upstreamId: "msg_1",
        toolCalls: [{ name: "lookup", id: "a1", arguments: '{"q":"a"}' }],
    }]);
    expect(sent[0].url).toBe(baseUrl + "/messages");
    expect(sent[0].headers.get("x-api-key")).toBe("secret");
    expect(sent[0].headers.get("anthropic-version")).toBe("2023-06-01");
    expect(sent[0].headers.has("authorization")).toBe(false);
    expect(sent[0].body).toMatchObject({
        model: request.model, stream: true, max_tokens: 173, system: "instructions",
        messages: [{ role: "user", content: [{ text: "describe" }, { type: "image", source: { media_type: "image/png", data: "YQ==" } }] }],
        tools: [{ name: "lookup", input_schema: { type: "object" } }],
    });
});

test("Messages replays signed and redacted reasoning between text and tool blocks in stream order", async () => {
    const start = (index: number, content_block: unknown) => ({ type: "content_block_start", index, content_block });
    const delta = (index: number, delta: unknown) => ({ type: "content_block_delta", index, delta });
    const stop = (index: number) => ({ type: "content_block_stop", index });
    const redacted = { type: "redacted_thinking", data: "opaque" };
    const tool = { type: "tool_use", id: "a1", name: "lookup", input: {} };
    const first = await fixture("anthropic", sse(
        start(0, { type: "text", text: "A" }), delta(0, { type: "text_delta", text: "B" }), stop(0),
        start(1, { type: "thinking", thinking: "one" }),
        delta(1, { type: "thinking_delta", thinking: " two" }),
        delta(1, { type: "signature_delta", signature: "sig" }),
        delta(1, { type: "signature_delta", signature: "ned" }), stop(1),
        start(2, tool), delta(2, { type: "input_json_delta", partial_json: '{"q":"a"}' }), stop(2),
        start(3, redacted), stop(3),
        start(4, { type: "text", text: "C" }), stop(4),
        { type: "message_delta", delta: { stop_reason: "tool_use" } }, { type: "message_stop" },
    )).events;
    expect(first.filter(e => e.type === "token").map(e => e.token)).toEqual(["A", "B", "C"]);
    const event = first.at(-1)!;
    const call = event.toolCalls![0];
    let body;
    const final = await Array.fromAsync(streamProviderChat(target("anthropic"), "secret", {
        ...request, messages: [...request.messages,
            { role: "assistant", content: "ABC", anthropicContentBlocks: event.anthropicContentBlocks,
                tool_calls: [{ id: call.id, type: "function", function: call }] },
            { role: "tool", content: "found", tool_call_id: call.id },
        ],
    }, async (_, init) => {
        body = JSON.parse(String(init?.body));
        return new Response(sse(start(0, { type: "text", text: "answer" }), stop(0),
            { type: "message_delta", delta: { stop_reason: "end_turn" } }, { type: "message_stop" }));
    }));
    expect(body).toMatchObject({ messages: [{ role: "user" },
        { role: "assistant", content: [
            { type: "text", text: "AB" },
            { type: "thinking", thinking: "one two", signature: "signed" },
            { ...tool, input: { q: "a" } }, redacted, { type: "text", text: "C" },
        ] },
        { role: "user", content: [{ type: "tool_result", tool_use_id: "a1", content: "found" }] },
    ] });
    expect(final).toMatchObject([{ type: "token", token: "answer" }, { type: "done", finishReason: "stop" }]);
});
test("Ollama keyless local chat respects /api, NDJSON final line, counts and structured tools", async () => {
    let headers, body, url;
    const result = await Array.fromAsync(streamProviderChat({ ...target("ollama"), baseUrl: "http://localhost:11434/api", authMode: "none" }, "", request, async (input, init) => {
        url = String(input);
        headers = new Headers(init?.headers);
        body = JSON.parse(String(init?.body));
        return new Response(ndjson(
            { message: { content: "searching", tool_calls: [{ function: { name: "lookup", arguments: { q: "a" } } }] }, done: false },
            { done: true, prompt_eval_count: 10, eval_count: 5 },
        ));
    }));
    expect(url).toBe("http://localhost:11434/api/chat");
    expect(new Headers(headers).has("authorization")).toBe(false);
    expect(body).toMatchObject({ messages: [{ role: "system" }, { role: "user", content: "describe", images: ["YQ=="] }], options: { num_predict: 173 }, stream: true });
    expect(result).toMatchObject([{ type: "token", token: "searching" }, { type: "tool_calls", inputTokens: 10, outputTokens: 5, toolCalls: [{ name: "lookup", arguments: '{"q":"a"}' }] }]);
});

for (const protocol of ["gemini", "anthropic", "ollama"] as const) {
    const partial = protocol === "gemini" ? sse({ candidates: [{ content: { parts: [{ text: "first" }] } }] })
        : protocol === "anthropic" ? sse({ type: "content_block_delta", delta: { type: "text_delta", text: "first" } })
        : ndjson({ message: { content: "first" }, done: false }) + "\n";
    test(`${protocol}: incomplete EOF, upstream errors and HTTP failures are never retried or treated as success`, async () => {
        const error = { error: "secret" };
        for (const payload of [partial, partial + (protocol === "ollama" ? ndjson(error) : sse(error))]) {
            const { events, sent } = fixture(protocol, payload);
            const result = await events;
            expect(result).toMatchObject([{ type: "token", token: "first" }, { type: "error" }]);
            expect(JSON.stringify(result)).not.toContain("secret");
            expect(sent).toHaveLength(1);
        }
        let calls = 0;
        const result = await Array.fromAsync(streamProviderChat(target(protocol), "secret", request, async () => {
            calls++;
            return new Response("secret", { status: 401 });
        }));
        expect(calls).toBe(1);
        expect(result).toMatchObject([{ type: "error", httpStatus: 401 }]);
        expect(result[0].error).not.toContain("secret");
    });
    test(`${protocol}: abort releases a stalled stream without another request`, async () => {
        let cancelled = false;
        const controller = new AbortController();
        const stream = streamProviderChat(target(protocol), "secret", request, async () => new Response(new ReadableStream({
            start(c) { c.enqueue(new TextEncoder().encode(partial)); },
            cancel() { cancelled = true; },
        })), controller.signal);
        expect((await stream.next()).value).toMatchObject({ type: "token", token: "first" });
        const pending = stream.next();
        controller.abort();
        expect((await pending).value).toMatchObject({ type: "error", error: "请求已中断" });
        expect(cancelled).toBe(true);
    });
}

test("returning at Gemini search start releases the in-flight stream", async () => {
    let cancelled = false;
    const stream = streamProviderChat(target("gemini"), "secret", { ...request, tools: undefined },
        async () => new Response(new ReadableStream({
            start(c) { c.enqueue(new TextEncoder().encode(sse({ responseId: "r1" }))); },
            cancel() { cancelled = true; },
        })), undefined, "gemini_native");
    expect((await stream.next()).value).toMatchObject({ type: "native_tool_start" });
    await stream.return();
    expect(cancelled).toBe(true);
});

test("native Gemini search keeps a custom /v1 root and uses grounding instead of the compatible search route", async () => {
    let url, body;
    const events = await Array.fromAsync(streamProviderChat({ ...target("gemini"), baseUrl: baseUrl + "/v1" }, "secret", {
        ...request, tools: undefined,
    }, async (input, init) => {
        url = String(input);
        body = JSON.parse(String(init?.body));
        return new Response(sse({ candidates: [{ finishReason: "STOP", content: { parts: [{ text: "grounded" }] },
            groundingMetadata: { groundingChunks: [{ web: { uri: "https://example.com/", title: "Source" } }] } }] }));
    }, undefined, "gemini_native"));
    expect(url).toBe(baseUrl + "/v1/models/tenant%2Fa%3A1:streamGenerateContent?alt=sse");
    expect(body).toMatchObject({ tools: [{ google_search: {} }] });
    expect(events.find((event) => event.type === "sources")?.sources).toEqual([
        { type: "web", title: "Source", url: "https://example.com/" },
    ]);
    expect(events.at(-1)).toMatchObject({ type: "done", finishReason: "stop" });
});

test("interrupted Messages retains acceptance evidence without publishing unfinished tool calls", async () => {
    const { events } = fixture("anthropic", sse(
        { type: "message_start", message: { id: "msg_123", usage: { input_tokens: 4 } } },
        { type: "content_block_start", index: 0, content_block: { type: "tool_use", name: "lookup", id: "a1" } },
        { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: '{"q":' } },
    ));
    expect(await events).toMatchObject([{ type: "error", upstreamId: "msg_123" }]);
});

test("unsupported protocol combinations, remote keyless auth and pre-cancelled streams do not dispatch", async () => {
    let calls = 0;
    const fetchFn: typeof fetch = async () => { calls++; return new Response(""); };
    await Array.fromAsync(streamProviderChat(target("anthropic"), "secret", request, fetchFn, undefined, "openai_responses"));
    await Array.fromAsync(streamProviderChat({ ...target("ollama"), authMode: "none" }, "", request, fetchFn));
    await Array.fromAsync(streamProviderChat(target("gemini"), "secret", request, fetchFn, AbortSignal.abort()));
    expect(calls).toBe(0);
});

test.each([false, true])("native Gemini image edit=%s uses exact tenant root, signed header, confirmed parts and counts only final images", async (edit) => {
    const bytes = new Uint8Array(await sharp({ create: { width: 2, height: 2, channels: 3, background: "red" } }).png().toBuffer());
    const inlineData = { mimeType: "image/png", data: bytes.toBase64() };
    let url, body, headers;
    const fetchFn: typeof fetch = async (input, init) => {
        url = String(input);
        body = JSON.parse(String(init?.body));
        headers = new Headers(init?.headers);
        return Response.json({ candidates: [{ content: { parts: [{ thought: true, inlineData }, { inlineData }] } }],
            usageMetadata: { promptTokenCount: 8, cachedContentTokenCount: 2, candidatesTokenCount: 21 } });
    };
    const response = await requestOriginal({
        baseUrl, apiKey: "secret", modelId: "models/image", protocol: "gemini", providerProtocol: "gemini",
        size: "4:3", prompt: "confirmed", reference: edit ? { bytes, mimeType: "image/png" } : undefined,
        signal: new AbortController().signal, fetchFn,
    });
    expect(url).toBe(baseUrl + "/models/image:generateContent");
    expect(new Headers(headers).get("x-goog-api-key")).toBe("secret");
    expect(new Headers(headers).has("authorization")).toBe(false);
    expect(body).toMatchObject({ contents: [{ role: "user", parts: [...(edit ? [{ inlineData }] : []), { text: "confirmed" }] }], generationConfig: { imageConfig: { aspectRatio: "4:3" } } });
    const usage: AttemptUsage = {};
    const original = await receiveOriginal(response, fetchFn, usage, async () => { throw new Error("unexpected receipt"); });
    expect(original?.bytes).toEqual(bytes);
    expect(usage).toMatchObject({ images: 1, inputTokens: 8, cacheReadTokens: 2, outputTokens: 21 });
});
