import { providerFetch } from "./provider-fetch.ts";
import {
    normalizeBaseUrl,
    type OpenAIChatCompletionRequest,
    type OpenAIChatMessage,
    type StreamEvent,
} from "./client.ts";
import { redactSensitiveData } from "./provider-adapter.ts";
import type { ToolDefinition } from "./tools.ts";
import type { SourceCitation } from "./types.ts";

function isRecord(value: unknown): value is Record<string, unknown> {
    return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/**
 * Derive OpenAI Responses API endpoint from provider baseUrl.
 * Examples:
 *   https://api.openai.com/v1 -> https://api.openai.com/v1/responses
 *   http://127.0.0.1:8317/v1/chat/completions -> http://127.0.0.1:8317/v1/responses
 */
export function resolveResponsesEndpoint(baseUrl: string): string {
    const normalized = normalizeBaseUrl(baseUrl);
    if (/\/responses$/i.test(normalized)) {
        return normalized;
    }
    if (/\/chat\/completions$/i.test(normalized)) {
        return normalized.replace(/\/chat\/completions$/i, "/responses");
    }
    return `${normalized}/responses`;
}

function convertMessagesToResponsesInput(messages: OpenAIChatMessage[]): {
    instructions?: string;
    input: unknown[];
} {
    const instructionParts: string[] = [];
    const input: unknown[] = [];

    for (const msg of messages) {
        if (msg.role === "system") {
            if (typeof msg.content === "string" && msg.content.trim()) {
                instructionParts.push(msg.content.trim());
            }
            continue;
        }

        if (msg.role === "tool") {
            if (msg.tool_call_id) {
                input.push({
                    type: "function_call_output",
                    call_id: msg.tool_call_id,
                    output:
                        typeof msg.content === "string"
                            ? msg.content
                            : JSON.stringify(msg.content),
                });
            }
            continue;
        }

        if (msg.role === "assistant") {
            if (typeof msg.content === "string" && msg.content.length > 0) {
                input.push({
                    role: "assistant",
                    content: [{ type: "output_text", text: msg.content }],
                });
            }
            if (Array.isArray(msg.tool_calls)) {
                for (const tc of msg.tool_calls) {
                    input.push({
                        type: "function_call",
                        call_id: tc.id,
                        name: tc.function.name,
                        arguments: tc.function.arguments,
                    });
                }
            }
            continue;
        }

        // user message
        if (typeof msg.content === "string") {
            input.push({
                role: "user",
                content: [{ type: "input_text", text: msg.content }],
            });
        } else if (Array.isArray(msg.content)) {
            const parts: unknown[] = [];
            for (const block of msg.content) {
                if (block.type === "text") {
                    parts.push({ type: "input_text", text: block.text });
                } else if (block.type === "image_url" && block.image_url?.url) {
                    parts.push({
                        type: "input_image",
                        image_url: block.image_url.url,
                    });
                }
            }
            if (parts.length > 0) {
                input.push({ role: "user", content: parts });
            }
        }
    }

    return {
        instructions:
            instructionParts.length > 0
                ? instructionParts.join("\n\n")
                : undefined,
        input,
    };
}

function convertFunctionTools(tools?: unknown[]): unknown[] {
    if (!Array.isArray(tools)) return [];
    const converted: unknown[] = [];
    for (const item of tools) {
        if (!isRecord(item)) continue;
        if (item.type === "function" && isRecord(item.function)) {
            const fn = item.function as ToolDefinition["function"];
            if (typeof fn.name === "string" && fn.name.trim()) {
                converted.push({
                    type: "function",
                    name: fn.name,
                    description: fn.description,
                    parameters: fn.parameters,
                });
            }
        }
    }
    return converted;
}

function extractUrlCitationsFromRecord(
    node: unknown,
    seenUrls: Set<string>,
    out: SourceCitation[],
): void {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) {
        for (const item of node) {
            extractUrlCitationsFromRecord(item, seenUrls, out);
        }
        return;
    }
    const rec = node as Record<string, unknown>;
    if (
        (rec.type === "url_citation" || rec.type === "citation") &&
        typeof rec.url === "string" &&
        rec.url.trim().length > 0
    ) {
        const url = rec.url.trim();
        if (!seenUrls.has(url)) {
            seenUrls.add(url);
            const title =
                typeof rec.title === "string" && rec.title.trim()
                    ? rec.title.trim()
                    : url;
            const snippet =
                typeof rec.cited_text === "string"
                    ? rec.cited_text.slice(0, 200)
                    : typeof rec.snippet === "string"
                      ? rec.snippet.slice(0, 200)
                      : undefined;
            out.push({ type: "web", title, url, snippet });
        }
        return;
    }
    if (Array.isArray(rec.annotations)) {
        extractUrlCitationsFromRecord(rec.annotations, seenUrls, out);
    }
    if (Array.isArray(rec.content)) {
        extractUrlCitationsFromRecord(rec.content, seenUrls, out);
    }
    if (Array.isArray(rec.output)) {
        extractUrlCitationsFromRecord(rec.output, seenUrls, out);
    }
    if (isRecord(rec.response)) {
        extractUrlCitationsFromRecord(rec.response, seenUrls, out);
    }
}

function extractResponsesUsage(responseObj: unknown): {
    inputTokens?: number;
    outputTokens?: number;
} {
    if (!isRecord(responseObj) || !isRecord(responseObj.usage)) return {};
    const u = responseObj.usage;
    return {
        inputTokens:
            typeof u.input_tokens === "number"
                ? u.input_tokens
                : typeof u.prompt_tokens === "number"
                  ? u.prompt_tokens
                  : undefined,
        outputTokens:
            typeof u.output_tokens === "number"
                ? u.output_tokens
                : typeof u.completion_tokens === "number"
                  ? u.completion_tokens
                  : undefined,
    };
}

/**
 * Stream OpenAI Responses API with built-in `web_search` tool (and optional local function tools).
 * Compatible with OpenAI Platform and CLIProxyAPI `/v1/responses` endpoints.
 */
export async function* streamOpenAIResponses(
    baseUrl: string,
    apiKey: string,
    request: OpenAIChatCompletionRequest,
    fetchFn: typeof fetch = fetch,
    signal?: AbortSignal,
): AsyncGenerator<StreamEvent, void, unknown> {
    let endpoint: string;
    try {
        endpoint = resolveResponsesEndpoint(baseUrl);
    } catch (err: unknown) {
        yield {
            type: "error",
            error: err instanceof Error ? err.message : String(err),
        };
        return;
    }

    const { instructions, input } = convertMessagesToResponsesInput(
        request.messages,
    );
    const tools: unknown[] = [
        { type: "web_search" },
        ...convertFunctionTools(request.tools),
    ];

    const body: Record<string, unknown> = {
        model: request.model,
        input,
        tools,
        stream: true,
    };
    if (instructions) {
        body.instructions = instructions;
    }
    if (typeof request.temperature === "number") {
        body.temperature = request.temperature;
    }
    if (typeof request.top_p === "number") {
        body.top_p = request.top_p;
    }
    const limit = request.max_completion_tokens ?? request.max_tokens;
    if (typeof limit === "number") body.max_output_tokens = limit;
    if (
        typeof request.reasoning_effort === "string" &&
        request.reasoning_effort.trim()
    ) {
        body.reasoning = { effort: request.reasoning_effort.trim() };
    }

    let streaming = false;
    try {
        const headers: Record<string, string> = {
            Accept: "text/event-stream",
            "Content-Type": "application/json",
        };
        if (apiKey.trim().length > 0) {
            headers["Authorization"] = `Bearer ${apiKey.trim()}`;
        }

        const resp = await providerFetch(fetchFn, endpoint, {
            method: "POST",
            headers,
            body: JSON.stringify(body),
            redirect: "error",
            signal,
        });

        if (!resp.ok) {
            const rawErr = await resp.text().catch(() => "");
            const sanitized = redactSensitiveData(rawErr, apiKey).slice(0, 200);
            const hint =
                resp.status === 401 || resp.status === 403
                    ? "请检查服务商的认证配置"
                    : resp.status === 404 || resp.status === 405
                      ? "当前服务商或代理可能不支持 /v1/responses 原生联网端点"
                      : resp.status === 400
                        ? "当前模型或代理拒绝了原生联网请求参数，可尝试切换协议或改用外置搜索"
                        : resp.status === 429
                          ? "请求过于频繁，请稍后再试"
                          : "请检查服务商状态与原生联网配置";
            yield {
                type: "error",
                httpStatus: resp.status,
                error: `原生联网请求失败（HTTP ${resp.status}），${hint}${
                    sanitized ? `（${sanitized}）` : ""
                }`,
            };
            return;
        }

        if (!resp.body) {
            yield { type: "error", error: "原生联网服务未返回流式响应体" };
            return;
        }

        streaming = true;
        const reader = resp.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        let currentEvent = "";
        let completed = false;
        let finishReason: string | undefined;
        let inputTokens: number | undefined;
        let outputTokens: number | undefined;
        const seenCitationUrls = new Set<string>();
        const startedSearchCalls = new Set<string>();
        const endedSearchCalls = new Set<string>();
        const functionCalls = new Map<
            string,
            { id: string; name: string; arguments: string }
        >();

        const handleSsePayload = (
            eventName: string,
            dataStr: string,
        ): StreamEvent[] => {
            const events: StreamEvent[] = [];
            if (!dataStr || dataStr === "[DONE]") return events;
            let payload: unknown;
            try {
                payload = JSON.parse(dataStr);
            } catch {
                return events;
            }
            if (!isRecord(payload)) return events;

            const type =
                typeof payload.type === "string" ? payload.type : eventName;

            if (
                type === "response.output_text.delta" &&
                typeof payload.delta === "string" &&
                payload.delta.length > 0
            ) {
                events.push({ type: "token", token: payload.delta });
                return events;
            }

            if (
                type === "response.web_search_call.in_progress" ||
                type === "response.web_search_call.searching" ||
                (type === "response.output_item.added" &&
                    isRecord(payload.item) &&
                    payload.item.type === "web_search_call")
            ) {
                const callId =
                    (typeof payload.item_id === "string" && payload.item_id) ||
                    (isRecord(payload.item) &&
                        typeof payload.item.id === "string" &&
                        payload.item.id) ||
                    "native-web-search";
                if (!startedSearchCalls.has(callId)) {
                    startedSearchCalls.add(callId);
                    events.push({
                        type: "native_tool_start",
                        callId,
                        toolName: "webSearch",
                        args: { mode: "openai_responses" },
                    });
                }
                return events;
            }

            if (
                type === "response.web_search_call.completed" ||
                (type === "response.output_item.done" &&
                    isRecord(payload.item) &&
                    payload.item.type === "web_search_call")
            ) {
                const callId =
                    (typeof payload.item_id === "string" && payload.item_id) ||
                    (isRecord(payload.item) &&
                        typeof payload.item.id === "string" &&
                        payload.item.id) ||
                    "native-web-search";
                if (!startedSearchCalls.has(callId)) {
                    startedSearchCalls.add(callId);
                    events.push({
                        type: "native_tool_start",
                        callId,
                        toolName: "webSearch",
                        args: { mode: "openai_responses" },
                    });
                }
                if (!endedSearchCalls.has(callId)) {
                    endedSearchCalls.add(callId);
                    events.push({
                        type: "native_tool_end",
                        callId,
                        toolName: "webSearch",
                        result: {
                            mode: "openai_responses",
                            status: "completed",
                        },
                    });
                }
                return events;
            }

            if (type === "response.output_text.annotation.added") {
                const fresh: SourceCitation[] = [];
                extractUrlCitationsFromRecord(
                    payload.annotation,
                    seenCitationUrls,
                    fresh,
                );
                if (fresh.length > 0) {
                    events.push({ type: "sources", sources: fresh });
                }
                return events;
            }

            if (
                type === "response.output_item.done" &&
                isRecord(payload.item) &&
                payload.item.type === "function_call"
            ) {
                const item = payload.item;
                const callId =
                    typeof item.call_id === "string" && item.call_id
                        ? item.call_id
                        : typeof item.id === "string" && item.id
                          ? item.id
                          : crypto.randomUUID();
                const name = typeof item.name === "string" ? item.name : "";
                const args =
                    typeof item.arguments === "string" ? item.arguments : "{}";
                if (name) {
                    functionCalls.set(callId, {
                        id: callId,
                        name,
                        arguments: args,
                    });
                }
                return events;
            }

            if (type === "response.incomplete" || type === "response.completed") {
                if (type === "response.incomplete") finishReason = "incomplete";
                const usage = extractResponsesUsage(payload.response);
                if (usage.inputTokens !== undefined) {
                    inputTokens = usage.inputTokens;
                }
                if (usage.outputTokens !== undefined) {
                    outputTokens = usage.outputTokens;
                }
                if (type === "response.incomplete") return events;
                completed = true;
                const fresh: SourceCitation[] = [];
                extractUrlCitationsFromRecord(
                    payload.response,
                    seenCitationUrls,
                    fresh,
                );
                if (fresh.length > 0) {
                    events.push({ type: "sources", sources: fresh });
                }
                // Close any still-open native search calls
                for (const callId of startedSearchCalls) {
                    if (!endedSearchCalls.has(callId)) {
                        endedSearchCalls.add(callId);
                        events.push({
                            type: "native_tool_end",
                            callId,
                            toolName: "webSearch",
                            result: {
                                mode: "openai_responses",
                                status: "completed",
                            },
                        });
                    }
                }
                return events;
            }

            if (type === "response.failed" || type === "error") {
                const errMsg =
                    (isRecord(payload.error) &&
                        typeof payload.error.message === "string" &&
                        payload.error.message) ||
                    (isRecord(payload.response) &&
                        isRecord(payload.response.error) &&
                        typeof payload.response.error.message === "string" &&
                        payload.response.error.message) ||
                    "原生联网回答生成失败";
                events.push({
                    type: "error",
                    error: redactSensitiveData(errMsg, apiKey),
                });
            }

            return events;
        };

        try {
            while (true) {
                const { done, value } = await reader.read();
                if (done) break;
                if (signal?.aborted) {
                    yield { type: "error", error: "请求已中断" };
                    return;
                }
                buffer += decoder.decode(value, { stream: true });
                const lines = buffer.split(/\r?\n/);
                buffer = lines.pop() ?? "";

                for (const line of lines) {
                    if (line.startsWith("event:")) {
                        currentEvent = line.slice(6).trim();
                    } else if (line.startsWith("data:")) {
                        const dataStr = line.slice(5).trim();
                        const emitted = handleSsePayload(currentEvent, dataStr);
                        for (const evt of emitted) {
                            yield evt;
                            if (evt.type === "error") return;
                        }
                    } else if (line.trim() === "") {
                        currentEvent = "";
                    }
                }
            }
        } finally {
            reader.releaseLock();
        }

        if (signal?.aborted) {
            yield { type: "error", error: "请求已中断" };
            return;
        }

        if (!completed && !finishReason) {
            yield { type: "error", error: "服务商响应未完整结束" };
            return;
        }
        if (!finishReason && functionCalls.size > 0) {
            yield {
                type: "tool_calls",
                toolCalls: Array.from(functionCalls.values()),
                inputTokens,
                outputTokens,
            };
            return;
        }

        yield {
            type: "done",
            ...(finishReason ? { finishReason } : {}),
            ...(inputTokens !== undefined ? { inputTokens } : {}),
            ...(outputTokens !== undefined ? { outputTokens } : {}),
        };
    } catch (err: unknown) {
        if (signal?.aborted) {
            yield { type: "error", error: "请求已中断" };
            return;
        }
        yield {
            type: "error",
            error: streaming
                ? "读取原生联网回答失败，已生成的内容会保留。"
                : redactSensitiveData(
                      `连接原生联网服务失败：${
                          err instanceof Error ? err.message : String(err)
                      }`,
                      apiKey,
                  ),
        };
    }
}
