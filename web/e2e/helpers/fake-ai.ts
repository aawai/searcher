import type { BrowserContext, Page } from "playwright";
import { startHttpServer } from "../../../src/internal/fs/runtime.ts";

export interface FakeAiChatBody {
    messages: { role: string; content?: unknown }[];
    tools?: { function: { name: string } }[];
    stream?: boolean;
}

export interface FakeAiToolCall {
    id: string;
    name: string;
    arguments: Record<string, unknown>;
}

export interface FakeAiProviderOptions {
    /** Tenant-specific API root, including the version segment. */
    apiRoot?: string;
    onChat?: (body: FakeAiChatBody) => void | Promise<void>;
    images?: (request: Request) => Response | Promise<Response>;
    firstWords?: string | ((body: FakeAiChatBody) => string);
    lastWords?: string;
    modelId?: string;
    /** Optional list of models served from `/v1/models` (defaults to `[modelId]`). */
    models?: readonly (string | Record<string, unknown>)[];
    /** Optional HTTP status for `/v1/models` (e.g., 404 to test manual model ID fallback). */
    modelsStatus?: number;
    titleReply?: string;
    /** When set, the first turn emits these tool calls before streaming the answer on the follow-up turn. */
    toolCalls?: readonly FakeAiToolCall[];
    /** Optional SearXNG `/search` results served from the same fake origin. */
    searchResults?: readonly { title: string; url: string; content: string }[];
}

export interface FakeAiProvider extends AsyncDisposable {
    readonly origin: string;
    readonly chatBodies: FakeAiChatBody[];
    abortCount(): number;
    hold(): () => void;
    release(): void;
    abortedSince(since: number): Promise<void>;
    close(): Promise<void>;
}

/**
 * OpenAI-compatible SSE provider (and optional SearXNG `/search` mock) that
 * streams `firstWords` immediately and holds `lastWords` until `release()`.
 */
export async function startFakeAiProvider(
    options: FakeAiProviderOptions = {},
): Promise<FakeAiProvider> {
    const firstWords = options.firstWords ?? "你好，";
    const lastWords = options.lastWords ?? "世界。";
    const modelId = options.modelId ?? "fake-model";
    const root = options.apiRoot ?? "/v1";
    const titleReply = options.titleReply ?? "标题";
    const encoder = new TextEncoder();
    let gate = Promise.withResolvers<void>();
    gate.resolve();
    const chatBodies: FakeAiChatBody[] = [];
    let aborts = 0;
    let abortWaiters: (() => void)[] = [];

    const frame = (value: unknown) =>
        encoder.encode(
            `data: ${
                typeof value === "string" ? value : JSON.stringify(value)
            }\n\n`,
        );
    const chunk = (
        delta: Record<string, unknown>,
        finish: string | null = null,
    ) => ({
        id: "chatcmpl-fake",
        object: "chat.completion.chunk",
        created: 0,
        model: modelId,
        choices: [{ index: 0, delta, finish_reason: finish }],
    });

    function toolRound(delivered: () => void): ReadableStream<Uint8Array> {
        return new ReadableStream({
            start(controller) {
                controller.enqueue(frame(chunk({
                    role: "assistant",
                    tool_calls: (options.toolCalls ?? []).map((
                        call,
                        index,
                    ) => ({
                        index,
                        id: call.id,
                        type: "function",
                        function: {
                            name: call.name,
                            arguments: JSON.stringify(call.arguments),
                        },
                    })),
                })));
                controller.enqueue(frame(chunk({}, "tool_calls")));
                controller.enqueue(frame("[DONE]"));
                delivered();
                controller.close();
            },
        });
    }

    function answerRound(
        body: FakeAiChatBody,
        signal: AbortSignal,
        delivered: () => void,
    ): ReadableStream<Uint8Array> {
        return new ReadableStream({
            start(controller) {
                controller.enqueue(
                    frame(chunk({
                        role: "assistant",
                        content: typeof firstWords === "function" ? firstWords(body) : firstWords,
                    })),
                );
                void (async () => {
                    const aborted = new Promise<void>((resolve) =>
                        signal.addEventListener("abort", () => resolve(), {
                            once: true,
                        })
                    );
                    await Promise.race([gate.promise, aborted]);
                    try {
                        if (signal.aborted) {
                            controller.close();
                            return;
                        }
                        controller.enqueue(
                            frame(chunk({ content: lastWords })),
                        );
                        controller.enqueue(frame(chunk({}, "stop")));
                        controller.enqueue(frame("[DONE]"));
                        delivered();
                        controller.close();
                    } catch {
                        // The client already left.
                    }
                })();
            },
        });
    }

    const server = await startHttpServer(
        async (request) => {
            const url = new URL(request.url);
            if (url.pathname === root + "/models") {
                if (options.modelsStatus && options.modelsStatus !== 200) {
                    return new Response("Not Found", { status: options.modelsStatus });
                }
                const list = options.models ?? [modelId];
                return Response.json({
                    object: "list",
                    data: list.map((entry) =>
                        typeof entry === "string"
                            ? { id: entry, object: "model", supports_text: true, supports_streaming: true }
                            : entry,
                    ),
                });
            }
            if (url.pathname === "/search" && options.searchResults) {
                return Response.json({ results: options.searchResults });
            }
            if (
                options.images && request.method === "POST" &&
                (url.pathname === root + "/images/generations" || url.pathname === root + "/images/edits")
            ) return options.images(request);
            if (
                url.pathname !== root + "/chat/completions" ||
                request.method !== "POST"
            ) return new Response("not found", { status: 404 });

            const body = await request.json() as FakeAiChatBody;
            chatBodies.push(body);
            await options.onChat?.(body);
            if (body.stream !== true) {
                return Response.json({
                    choices: [{
                        index: 0,
                        message: { role: "assistant", content: titleReply },
                        finish_reason: "stop",
                    }],
                });
            }
            let complete = false;
            request.signal.addEventListener("abort", () => {
                if (complete) return;
                aborts++;
                const waiters = abortWaiters;
                abortWaiters = [];
                for (const waiter of waiters) waiter();
            }, { once: true });
            const delivered = () => {
                complete = true;
            };
            const needsTools = Boolean(options.toolCalls?.length) &&
                !body.messages.some((message) => message.role === "tool");
            return new Response(
                needsTools
                    ? toolRound(delivered)
                    : answerRound(body, request.signal, delivered),
                { headers: { "content-type": "text/event-stream" } },
            );
        },
        { hostname: "127.0.0.1", port: 0 },
    );

    const close = () => server.shutdown();
    return {
        origin: `http://127.0.0.1:${server.port}`,
        chatBodies,
        abortCount: () => aborts,
        hold(): () => void {
            gate.resolve();
            gate = Promise.withResolvers<void>();
            return gate.resolve;
        },
        release: () => gate.resolve(),
        async abortedSince(since: number): Promise<void> {
            if (aborts > since) return;
            const { promise, resolve } = Promise.withResolvers<void>();
            abortWaiters.push(resolve);
            const expired = Promise.withResolvers<never>();
            AbortSignal.timeout(10_000).addEventListener(
                "abort",
                () =>
                    expired.reject(
                        new Error("the provider saw no dropped request"),
                    ),
                { once: true },
            );
            await Promise.race([promise, expired.promise]);
        },
        close,
        [Symbol.asyncDispose]: close,
    };
}

export const SUGGESTIONS_ROUTE = /\/api\/search\/suggestions\?/;

/** Mocks `/api/search/suggestions` (and optionally Bing navigation) on a context or page. */
export async function mockWebSearch(
    target: BrowserContext | Page,
    options: {
        suggestions?: readonly { text: string; source: string }[];
        mockBing?: boolean;
    } = {},
): Promise<void> {
    const items = options.suggestions ?? [
        { text: "灵感网页", source: "engine" },
    ];
    await target.route(SUGGESTIONS_ROUTE, (route) => {
        return route.fulfill({
            contentType: "application/json",
            body: JSON.stringify({ status: true, data: items }),
        });
    });
    if (options.mockBing !== false) {
        await target.route(
            /https:\/\/www\.bing\.com\//,
            (route) => route.fulfill({ status: 200, body: "search" }),
        );
    }
}

/** Temporarily sets `envKey` (if unset or forced) and restores it on dispose. */
export function scopedEnv(
    envKey: string,
    value: string,
    options: { keepExisting?: boolean } = {},
): Disposable {
    const previous = process.env[envKey];
    if (!options.keepExisting || previous === undefined) {
        process.env[envKey] = value;
    }
    return {
        [Symbol.dispose]() {
            if (previous === undefined) delete process.env[envKey];
            else process.env[envKey] = previous;
        },
    };
}
