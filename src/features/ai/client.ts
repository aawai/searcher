import OpenAI from "openai";
import { acceptedResponseId } from "./accepted-response.ts";
import { _iterSSEMessages } from "openai/core/streaming";
import { isPublicProviderIp, providerFetch } from "./provider-fetch.ts";
import type { SourceCitation } from "./types.ts";

// Searcher 的文本聊天边界；SDK 类型仅存在于 adapter 内部。
export type OpenAIChatMessageContent =
    | string
    | Array<
          | { type: "text"; text: string }
          | { type: "image_url"; image_url: { url: string; detail?: string } }
      >;

export type AnthropicContentBlock =
    | { type: "text"; text: string }
    | { type: "tool_use"; id: string; name: string; input: Record<string, unknown> }
    | { type: "thinking"; thinking: string; signature: string }
    | { type: "redacted_thinking"; data: string };

export interface OpenAIChatMessage {
    role: "system" | "user" | "assistant" | "tool";
    content: OpenAIChatMessageContent;
    name?: string;
    tool_call_id?: string;
    anthropicContentBlocks?: AnthropicContentBlock[];
    tool_calls?: Array<{
        id: string;
        type: "function";
        function: { name: string; arguments: string };
        thoughtSignature?: string;
    }>;
}

export interface OpenAIChatCompletionRequest {
    model: string;
    messages: OpenAIChatMessage[];
    stream?: boolean;
    temperature?: number;
    top_p?: number;
    max_tokens?: number;
    max_completion_tokens?: number;
    reasoning_effort?: string;
    thinking?: { type: "enabled"; budget_tokens: number };
    thinkingConfig?: { thinkingBudget: number };
    tools?: unknown[];
    stream_options?: { include_usage?: boolean };
    [key: string]: unknown;
}

export class OpenAIClientError extends Error {
    readonly statusCode?: number;
    readonly responseBody?: string;

    constructor(message: string, statusCode?: number, responseBody?: string) {
        super(message);
        this.name = "OpenAIClientError";
        this.statusCode = statusCode;
        this.responseBody = responseBody;
    }
}

export function normalizeBaseUrl(rawUrl: string): string {
    let url: URL;
    try {
        url = new URL(rawUrl.trim());
    } catch {
        throw new OpenAIClientError("服务地址必须是完整的 HTTP(S) 链接");
    }
    const host = url.hostname.replace(/\.+$/, "");
    const local =
        host === "localhost" ||
        host === "127.0.0.1" ||
        host === "[::1]" ||
        host === "100.78.0.1";
    const restrictedIp =
        host.startsWith("[") ||
        (/^\d+\.\d+\.\d+\.\d+$/.test(host) && !isPublicProviderIp(host));
    const internalHttp =
        url.protocol === "http:" &&
        (!host.includes(".") || host.endsWith(".lan"));
    if (
        (url.protocol !== "https:" && url.protocol !== "http:") ||
        url.username ||
        url.password ||
        url.search ||
        url.hash ||
        (!local && (restrictedIp || internalHttp)) ||
        /\.(local|internal|localhost)$/.test(host)
    ) {
        throw new OpenAIClientError(
            "服务地址仅支持公网或本机的 HTTP/HTTPS，且不能包含账号密码、查询参数或锚点",
        );
    }
    return url.href.replace(/\/+$/, "");
}

function createClient(
    baseUrl: string,
    apiKey: string,
    fetchFn: typeof fetch,
): OpenAI {
    return new OpenAI({
        baseURL: normalizeBaseUrl(baseUrl),
        apiKey: apiKey.trim(),
        fetch: (input, init) => providerFetch(fetchFn, input, init),
        fetchOptions: { redirect: "error" },
        // 原 transport 无请求超时；使用运行时可安全表示的最长 timer。
        timeout: 2 ** 31 - 1,
        organization: null,
        project: null,
        // models 和 chat 均保持单次请求，不继承 SDK 的自动重试。
        maxRetries: 0,
    });
}

export interface StreamUsage {
    inputTokens?: number;
    outputTokens?: number;
    cacheReadTokens?: number;
    cacheWriteTokens?: number;
    tools?: number;
    upstreamId?: string;
}

export function streamUsage(event: StreamUsage, messages?: OpenAIChatMessage[]) {
    const { inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, upstreamId, tools } = event;
    let inputImages = 0;
    if (messages) for (const message of messages) {
        if (typeof message.content === "string") continue;
        for (const block of message.content) if (block.type === "image_url") inputImages++;
    }
    return { inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, upstreamId, tools, inputImages };
}

export interface StreamEvent extends StreamUsage {
    type:
        | "token"
        | "tool_calls"
        | "sources"
        | "native_tool_start"
        | "native_tool_end"
        | "done"
        | "error";
    token?: string;
    error?: string;
    /** Internal sanitized snippet for pre-stream 400/422 optional-parameter detection. */
    upstreamError?: string;
    httpStatus?: number;
    terminalFailure?: boolean;
    finishReason?: string;
    sources?: SourceCitation[];
    callId?: string;
    toolName?: "webSearch";
    args?: Record<string, unknown>;
    result?: unknown;
    toolCalls?: Array<{
        id: string;
        name: string;
        arguments: string;
        thoughtSignature?: string;
    }>;
    anthropicContentBlocks?: AnthropicContentBlock[];
}

/** Transport timeouts and gateway errors do not establish that a billable request was refused. */
export function isProviderRejection({ type, httpStatus }: StreamEvent) {
    return (
        type === "error" &&
        httpStatus !== undefined &&
        httpStatus >= 400 &&
        httpStatus < 500 &&
        httpStatus !== 408
    );
}
export function outputIncomplete(event: StreamEvent) {
    return (
        event.type === "done" &&
        !!event.finishReason &&
        event.finishReason !== "stop"
    );
}

export function tokenCount(value: unknown): number | undefined {
    return typeof value === "number" && Number.isSafeInteger(value) && value >= 0
        ? value
        : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return Boolean(value) && typeof value === "object";
}

export function openAIUsage(chunk: unknown): StreamUsage {
    const result: StreamUsage = {};
    if (!isRecord(chunk)) return result;
    if (typeof chunk.id === "string" && chunk.id.trim()) result.upstreamId = chunk.id.trim().slice(0, 200);
    if (!isRecord(chunk.usage)) return result;
    const u = chunk.usage;
    const details = isRecord(u.input_tokens_details) ? u.input_tokens_details : undefined;
    const prompt = isRecord(u.prompt_tokens_details) ? u.prompt_tokens_details : undefined;
    const input = tokenCount(u.input_tokens) ?? tokenCount(u.prompt_tokens);
    const output = tokenCount(u.output_tokens) ?? tokenCount(u.completion_tokens);
    const cached = tokenCount(details?.cached_tokens) ?? tokenCount(prompt?.cached_tokens) ??
        tokenCount(u.prompt_cache_hit_tokens) ?? tokenCount(u.cache_read_input_tokens);
    const written = tokenCount(details?.cache_write_tokens) ?? tokenCount(prompt?.cache_write_tokens) ??
        tokenCount(details?.cache_creation_tokens) ?? tokenCount(prompt?.cache_creation_tokens) ??
        tokenCount(u.prompt_cache_write_tokens) ?? tokenCount(u.cache_creation_input_tokens) ??
        tokenCount(u.cache_write_input_tokens) ?? tokenCount(u.cache_write_tokens);
    if (input !== undefined) result.inputTokens = input;
    if (output !== undefined) result.outputTokens = output;
    if (cached !== undefined) result.cacheReadTokens = cached;
    if (written !== undefined) result.cacheWriteTokens = written;
    return result;
}

interface ExtractedToolCallDelta {
    index?: number;
    id?: string;
    function?: { name?: string; arguments?: string };
}

function extractChunkContent(chunk: unknown): string | undefined {
    if (!isRecord(chunk) || !Array.isArray(chunk.choices)) return undefined;
    const choice0 = chunk.choices[0];
    if (!isRecord(choice0) || !isRecord(choice0.delta)) return undefined;
    return typeof choice0.delta.content === "string" &&
        choice0.delta.content.length > 0
        ? choice0.delta.content
        : undefined;
}

function extractChunkToolCalls(
    chunk: unknown,
): ExtractedToolCallDelta[] | undefined {
    if (!isRecord(chunk) || !Array.isArray(chunk.choices)) return undefined;
    const choice0 = chunk.choices[0];
    if (!isRecord(choice0) || !isRecord(choice0.delta)) return undefined;
    return Array.isArray(choice0.delta.tool_calls)
        ? (choice0.delta.tool_calls as ExtractedToolCallDelta[])
        : undefined;
}

export async function* streamOpenAIChat(
    baseUrl: string,
    apiKey: string,
    request: OpenAIChatCompletionRequest,
    fetchFn: typeof fetch = fetch,
    signal?: AbortSignal,
): AsyncGenerator<StreamEvent, void, unknown> {
    const client = createClient(baseUrl, apiKey, fetchFn);
    let streaming = false;
    let finishReason: string | undefined;
    const usage: StreamUsage = {};
    const accumulatedToolCalls = new Map<
        number,
        { id: string; name: string; arguments: string }
    >();

    try {
        // Bypass openai@7.82.1 normalizeChatCompletionChunk(), which throws on
        // null entries inside `choices` emitted by some compatible providers.
        const rawResponse = await client.chat.completions
            .create(
                {
                    ...request,
                    stream: true,
                    stream_options: { include_usage: true },
                } as unknown as OpenAI.Chat.ChatCompletionCreateParamsStreaming,
                { signal, headers: { Accept: "text/event-stream" } },
            )
            .asResponse();
        streaming = true;
        if (rawResponse.status === 202) {
            const upstreamId = await acceptedResponseId(rawResponse);
            yield { type: "error", httpStatus: 202, upstreamId, error: "服务商已受理，结果未知" };
            return;
        }
        const streamController = new AbortController();
        const abortStream = () => streamController.abort();
        if (signal?.aborted) {
            streamController.abort();
        } else {
            signal?.addEventListener("abort", abortStream, { once: true });
        }
        // The parsed SDK stream consumes [DONE] and makes truncated EOF indistinguishable.
        let done = false;
        try {
            for await (const message of _iterSSEMessages(rawResponse, streamController)) {
                if (message.data === "[DONE]") {
                    done = true;
                    break;
                }
                const chunk: unknown = JSON.parse(message.data);
                if (message.event === "error" || (isRecord(chunk) && chunk.error)) {
                    yield { type: "error", upstreamId: usage.upstreamId, error: "服务商返回流式错误" };
                    return;
                }
                if (signal?.aborted) {
                    yield { type: "error", upstreamId: usage.upstreamId, error: "请求已中断" };
                    return;
                }

                if (isRecord(chunk) && Array.isArray(chunk.choices)) {
                    const choice = chunk.choices[0];
                    if (
                        isRecord(choice) &&
                        typeof choice.finish_reason === "string"
                    )
                        finishReason = choice.finish_reason;
                }
                if (isRecord(chunk) && (chunk.usage || !usage.upstreamId))
                    Object.assign(usage, openAIUsage(chunk));

                // Handle delta text content
                const content = extractChunkContent(chunk);
                if (content !== undefined) {
                    yield { type: "token", token: content };
                }

                // Handle delta tool calls
                const rawToolCalls = extractChunkToolCalls(chunk);
                if (rawToolCalls) {
                    for (const tc of rawToolCalls) {
                        const idx = typeof tc.index === "number" ? tc.index : 0;
                        const existing = accumulatedToolCalls.get(idx) ?? {
                            id: "",
                            name: "",
                            arguments: "",
                        };
                        if (tc.id) existing.id += tc.id;
                        if (tc.function?.name) {
                            existing.name += tc.function.name;
                        }
                        if (tc.function?.arguments) {
                            existing.arguments += tc.function.arguments;
                        }
                        accumulatedToolCalls.set(idx, existing);
                    }
                }
            }
        } finally {
            signal?.removeEventListener("abort", abortStream);
        }

        if (signal?.aborted) {
            yield { type: "error", upstreamId: usage.upstreamId, error: "请求已中断" };
            return;
        }

        if (!done && !finishReason) {
            yield { type: "error", upstreamId: usage.upstreamId, error: "服务商响应未完整结束" };
            return;
        }

        // If tool calls were accumulated, yield tool_calls event
        if (
            accumulatedToolCalls.size > 0 &&
            (!finishReason ||
                finishReason === "tool_calls" ||
                finishReason === "stop")
        ) {
            const calls = Array.from(accumulatedToolCalls.values()).filter(
                (c) => c.name.length > 0,
            );
            if (calls.length > 0) {
                yield {
                    type: "tool_calls",
                    toolCalls: calls,
                    ...usage,
                };
                return;
            }
        }

        // Standard done event with usage
        yield {
            type: "done",
            ...(finishReason ? { finishReason } : {}),
            ...usage,
        };
    } catch (error: unknown) {
        if (signal?.aborted) {
            yield { type: "error", upstreamId: usage.upstreamId, error: "请求已中断" };
            return;
        }
        if (error instanceof OpenAI.APIError && error.status !== undefined) {
            const guidance =
                error.status === 401 || error.status === 403
                    ? "请检查服务商的认证配置"
                    : error.status === 429
                      ? "请求过于频繁，请稍后再试"
                      : error.status === 404
                        ? "模型或服务地址不可用，请检查配置或选择其他模型"
                        : "请检查服务商状态和模型配置";
            const trimmedKey = apiKey.trim();
            // The SDK prefixes error.message with the status. Preserve structured
            // param/code when present so an unrelated field cannot trigger a retry.
            let rawMessage = "";
            if (error.status === 400 || error.status === 422) {
                if (typeof error.error === "string") rawMessage = error.error;
                else if (error.error != null) rawMessage = JSON.stringify(error.error);
                else rawMessage = error.message.replace(/^\d{3} /, "");
            }
            const sanitizedMessage = rawMessage
                ? (trimmedKey
                      ? rawMessage.replaceAll(trimmedKey, "[REDACTED]")
                      : rawMessage
                  ).slice(0, 512)
                : undefined;
            yield {
                type: "error",
                httpStatus: error.status,
                ...(sanitizedMessage ? { upstreamError: sanitizedMessage } : {}),
                error: `AI 服务商请求失败（HTTP ${error.status}），${guidance}。`,
            };
            return;
        }
        yield {
            type: "error",
            upstreamId: usage.upstreamId,
            error: streaming
                ? "读取 AI 服务商的回答失败，已生成的内容会保留。"
                : "连接 AI 服务商失败，请检查网络和服务商配置。",
        };
    }
}
