import { test } from "vitest";
import { assertEquals, assertRejects, assertThrows } from "@std/assert";
import { jsonResponse } from "../../testing/helpers.ts";
import {
    normalizeBaseUrl,
    OpenAIClientError,
    streamOpenAIChat,
} from "./client.ts";
import { discoverProviderModels } from "./provider-adapter.ts";

const BASE_URL = "https://compatible.example/custom/v1";
const REQUEST = {
    model: "custom-model",
    messages: [{ role: "user" as const, content: "hello" }],
};

function sseBodyFetch(body: BodyInit): typeof fetch {
    return () =>
        Promise.resolve(
            new Response(body, {
                headers: { "Content-Type": "text/event-stream" },
            }),
        );
}

function collectClientEvents(fetchFn: typeof fetch, baseUrl = BASE_URL) {
    return Array.fromAsync(
        streamOpenAIChat(baseUrl, "test-key", REQUEST, fetchFn),
    );
}

test("AI Client: interrupted streams retain acceptance; a 202 cannot complete a tool round", async () => {
    const partial = 'data: {"id":"chat-1","choices":[]}\n\n';
    assertEquals((await collectClientEvents(sseBodyFetch(partial))).at(-1)?.upstreamId, "chat-1");
    const queued = await collectClientEvents(async () => new Response(partial + "data: [DONE]\n\n", { status: 202 }));
    assertEquals(queued.map((event) => event.type), ["error"]);
    assertEquals(queued[0].upstreamId, "chat-1");
});

test("AI Client: compatible cache counts fall back independently without replacing explicit zero", async () => {
    const usage = {
        prompt_tokens: 100, completion_tokens: 10, prompt_tokens_details: {},
        prompt_cache_hit_tokens: 40, cache_creation_input_tokens: 6,
    };
    const last = async () => (await collectClientEvents(sseBodyFetch(
        `data: ${JSON.stringify({ usage, choices: [] })}\n\ndata: [DONE]\n\n`,
    ))).at(-1);
    assertEquals(await last(), {
        type: "done", inputTokens: 100, outputTokens: 10,
        cacheReadTokens: 40, cacheWriteTokens: 6,
    });
    usage.prompt_tokens_details = { cached_tokens: 0, cache_write_tokens: 0 };
    assertEquals((await last())?.cacheReadTokens, 0);
    assertEquals((await last())?.cacheWriteTokens, 0);
});

test("AI Client: EOF needs a finish reason or a sentinel", async () => {
    const partial = 'data: {"choices":[{"delta":{"content":"OK"}}]}\n\n';
    const stop = 'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n';
    assertEquals((await collectClientEvents(sseBodyFetch(partial))).at(-1)?.type, "error");
    assertEquals((await collectClientEvents(sseBodyFetch(partial + stop))).at(-1), {
        type: "done", finishReason: "stop",
    });
});

test("AI Client: SSE errors and malformed chunks terminate with error after partial output", async () => {
    for (
        const payload of [
            'data: {"choices":[{"delta":{"content":"partial"}}]}\n\n' +
            'data: {"error":{"message":"provider overloaded","type":"server_error"}}\n\n',
            'data: {"choices":[{"delta":{"content":"partial"}}]}\n\n' +
            "data: {not json}\n\n",
        ]
    ) {
        const events = await collectClientEvents(sseBodyFetch(payload));
        assertEquals(events[0], { type: "token", token: "partial" });
        assertEquals(events.map((event) => event.type), ["token", "error"]);
    }
});

test("AI Client: fragmented UTF-8, CRLF, and unexpected JSON chunks are handled safely", async () => {
    const bytes = new TextEncoder().encode(
        ": heartbeat\r\n\r\n" +
            'data: {"choices":[{"delta":{"role":"assistant"}}]}\r\n\r\n' +
            'data: {"choices":[{"delta":{"content":"你好🌏"}}]}\r\n\r\n' +
            'data: {"choices":[],"usage":{"total_tokens":2}}\r\n\r\n' +
            "data: [DONE]\r\n\r\n",
    );
    let offset = 0;
    const fragmented = new ReadableStream<Uint8Array>({
        pull(controller) {
            if (offset === bytes.length) controller.close();
            else controller.enqueue(bytes.subarray(offset, ++offset));
        },
    });
    assertEquals(await collectClientEvents(sseBodyFetch(fragmented)), [
        { type: "token", token: "你好🌏" },
        { type: "done" },
    ]);

    const noisySse =
        'data: null\n\ndata: {"choices":[null]}\n\ndata: {"choices":[{"delta":{"content":42}}]}\n\n' +
        'data: {"choices":[{"delta":{"content":"valid"}}]}\n\ndata: [DONE]\n\n';
    assertEquals(await collectClientEvents(sseBodyFetch(noisySse)), [
        { type: "token", token: "valid" },
        { type: "done" },
    ]);
});

test("AI Client: SDK rejections preserve plain text and conflicting field metadata", async () => {
    const message = "Unsupported parameter: temperature";
    const structured = { message, param: "messages", code: "unsupported_parameter" };
    for (const error of [message, structured]) {
        const [event] = await collectClientEvents(async () => jsonResponse({ error }, 422));
        assertEquals(event.httpStatus, 422);
        assertEquals(event.upstreamError, typeof error === "string" ? message : JSON.stringify(error));
    }
});

test("AI Client: models and chat never retry provider HTTP failures", async () => {
    for (const status of [401, 429, 503]) {
        const urls: string[] = [];
        const fetchFn: typeof fetch = (input) => {
            urls.push(String(input));
            return Promise.resolve(
                jsonResponse(
                    { error: { message: "provider unavailable: test-key" } },
                    status,
                ),
            );
        };
        const error = await assertRejects(
            () =>
                discoverProviderModels(`${BASE_URL}/`, "test-key", { fetchFn }),
            Error,
        );
        assertEquals(error.message.includes(`HTTP ${status}`), true);
        assertEquals(urls, [`${BASE_URL}/models`]);

        urls.length = 0;
        const events = await collectClientEvents(fetchFn, `${BASE_URL}/`);
        assertEquals(events.map((event) => event.type), ["error"]);
        const failure = events[0];
        if (failure.type !== "error" || !failure.error) {
            throw new Error("Expected error event with a message");
        }
        assertEquals(failure.error.includes(`HTTP ${status}`), true);
        assertEquals(failure.error.includes("test-key"), false);
        if (status === 401) assertEquals(failure.error.includes("认证"), true);
        if (status === 429) assertEquals(failure.error.includes("稍后"), true);
        assertEquals(urls, [`${BASE_URL}/chat/completions`]);
    }
});

test("AI Client: invalid models responses remain Searcher errors", async () => {
    for (const body of ["{not json}", "{}", '{"data":null}', '{"data":[]}']) {
        const fetchFn: typeof fetch = () =>
            Promise.resolve(
                new Response(body, {
                    headers: { "Content-Type": "application/json" },
                }),
            );
        await assertRejects(
            () =>
                discoverProviderModels(
                    "https://compatible.example/v1",
                    "test-key",
                    { fetchFn },
                ),
            Error,
        );
    }
});

test("AI Client: discovery and chat preserve HTTP origin, port and base path", async () => {
    for (const base of ["http://8.8.8.8:8888/tenant/v1", "http://api.example.com/v1"]) {
        const urls: string[] = [];
        const fetchFn: typeof fetch = (input) => {
            const url = String(input);
            urls.push(url);
            return url.endsWith("/models")
                ? Promise.resolve(jsonResponse({ data: [{ id: "custom-model" }] }))
                : sseBodyFetch("data: [DONE]\n\n")(input);
        };
        await discoverProviderModels(base + "/", "test-key", { fetchFn });
        assertEquals(await collectClientEvents(fetchFn, base + "/"), [{ type: "done" }]);
        assertEquals(urls, [base + "/models", base + "/chat/completions"]);
    }
});

test("AI Client: endpoint policy rejects credentials, query, hash and restricted hosts", () => {
    for (
        const url of [
            "https://user:password@example.com/v1",
            "https://example.com/v1?key=value",
            "https://example.com/v1#fragment",
            "https://192.168.1.1/v1",
            "https://[fe80::1]/v1",
            "https://provider.local/v1",
            "https://provider.internal/v1",
            "https://provider.localhost/v1",
            "http://provider.internal./v1",
            "http://provider.lan/v1",
            "http://metadata/v1",
            "http://169.254.169.254/v1",
            "http://10.0.0.1/v1",
            "http://198.18.0.1/v1",
            "http://[::ffff:192.168.1.1]/v1",
            "http://127.1.0.1/v1",
            "ftp://localhost/v1",
        ]
    ) {
        assertThrows(() => normalizeBaseUrl(url), OpenAIClientError);
    }
    assertEquals(
        normalizeBaseUrl("http://[::1]:11434/v1/"),
        "http://[::1]:11434/v1",
    );
});
