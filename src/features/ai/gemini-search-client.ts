import { providerFetch } from "./provider-fetch.ts";
import {
    normalizeBaseUrl,
    type OpenAIChatCompletionRequest,
    type OpenAIChatMessage,
    type StreamEvent,
} from "./client.ts";
import { redactSensitiveData } from "./provider-adapter.ts";
import type { SourceCitation } from "./types.ts";

function isRecord(value: unknown): value is Record<string, unknown> {
    return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/**
 * Derive Gemini native SSE streaming endpoint from provider baseUrl and modelId.
 * Mirrors images.ts derivation so official generativelanguage.googleapis.com,
 * tenant proxies, and CLIProxyAPI base URLs all resolve cleanly.
 */
export function resolveGeminiStreamEndpoint(
    baseUrl: string,
    modelId: string,
): string {
    const url = new URL(normalizeBaseUrl(baseUrl));
    const basePath = url.pathname
        .replace(/\/+$/, "")
        .replace(/\/v1(?:beta)?(?:\/openai)?$/i, "");
    const cleanModel = modelId.trim().replace(/^models\//i, "");
    url.pathname = `${basePath}/v1beta/models/${encodeURIComponent(
        cleanModel,
    )}:streamGenerateContent`;
    url.searchParams.set("alt", "sse");
    return url.toString();
}

function parseDataUrl(
    dataUrl: string,
): { mimeType: string; data: string } | null {
    const match = /^data:([^;,]+);base64,(.+)$/i.exec(dataUrl.trim());
    if (!match) return null;
    return { mimeType: match[1], data: match[2] };
}

function convertMessagesToGeminiPayload(messages: OpenAIChatMessage[]): {
    systemInstruction?: { parts: Array<{ text: string }> };
    contents: Array<{ role: "user" | "model"; parts: unknown[] }>;
} {
    const systemParts: Array<{ text: string }> = [];
    const contents: Array<{ role: "user" | "model"; parts: unknown[] }> = [];

    for (const msg of messages) {
        if (msg.role === "system") {
            if (typeof msg.content === "string" && msg.content.trim()) {
                systemParts.push({ text: msg.content.trim() });
            }
            continue;
        }
        if (msg.role === "tool") continue;

        const role = msg.role === "assistant" ? "model" : "user";
        const parts: unknown[] = [];
        if (typeof msg.content === "string") {
            if (msg.content.length > 0) {
                parts.push({ text: msg.content });
            }
        } else if (Array.isArray(msg.content)) {
            for (const block of msg.content) {
                if (block.type === "text" && block.text) {
                    parts.push({ text: block.text });
                } else if (block.type === "image_url" && block.image_url?.url) {
                    const parsed = parseDataUrl(block.image_url.url);
                    if (parsed) {
                        parts.push({
                            inlineData: {
                                mimeType: parsed.mimeType,
                                data: parsed.data,
                            },
                        });
                    }
                }
            }
        }

        if (parts.length > 0) {
            contents.push({ role, parts });
        }
    }

    return {
        systemInstruction:
            systemParts.length > 0 ? { parts: systemParts } : undefined,
        contents,
    };
}

function extractGroundingSources(
    candidate: unknown,
    seenUrls: Set<string>,
): SourceCitation[] {
    if (!isRecord(candidate) || !isRecord(candidate.groundingMetadata)) {
        return [];
    }
    const gm = candidate.groundingMetadata;
    const chunks = Array.isArray(gm.groundingChunks) ? gm.groundingChunks : [];
    const out: SourceCitation[] = [];
    for (const chunk of chunks) {
        if (!isRecord(chunk) || !isRecord(chunk.web)) continue;
        const web = chunk.web;
        const uri = typeof web.uri === "string" ? web.uri.trim() : "";
        if (!uri || seenUrls.has(uri)) continue;
        seenUrls.add(uri);
        const title =
            typeof web.title === "string" && web.title.trim()
                ? web.title.trim()
                : uri;
        out.push({ type: "web", title, url: uri });
    }
    return out;
}

/**
 * Stream Gemini native `:streamGenerateContent?alt=sse` with `google_search` grounding tool.
 */
export async function* streamGeminiSearch(
    baseUrl: string,
    apiKey: string,
    request: OpenAIChatCompletionRequest,
    fetchFn: typeof fetch = fetch,
    signal?: AbortSignal,
): AsyncGenerator<StreamEvent, void, unknown> {
    let endpoint: string;
    try {
        endpoint = resolveGeminiStreamEndpoint(baseUrl, request.model);
    } catch (err: unknown) {
        yield {
            type: "error",
            error: err instanceof Error ? err.message : String(err),
        };
        return;
    }

    const { systemInstruction, contents } = convertMessagesToGeminiPayload(
        request.messages,
    );
    const generationConfig: Record<string, unknown> = {};
    if (typeof request.temperature === "number") {
        generationConfig.temperature = request.temperature;
    }
    if (typeof request.top_p === "number") {
        generationConfig.topP = request.top_p;
    }
    const limit = request.max_completion_tokens ?? request.max_tokens;
    if (typeof limit === "number") generationConfig.maxOutputTokens = limit;

    const body: Record<string, unknown> = {
        contents,
        tools: [{ google_search: {} }],
    };
    if (systemInstruction) {
        body.systemInstruction = systemInstruction;
    }
    if (Object.keys(generationConfig).length > 0) {
        body.generationConfig = generationConfig;
    }

    const headers: Record<string, string> = {
        Accept: "text/event-stream",
        "Content-Type": "application/json",
    };
    const trimmedKey = apiKey.trim();
    if (trimmedKey.length > 0) {
        const parsedEndpoint = new URL(endpoint);
        if (
            parsedEndpoint.hostname.toLowerCase() ===
            "generativelanguage.googleapis.com"
        ) {
            headers["x-goog-api-key"] = trimmedKey;
        } else {
            headers["Authorization"] = `Bearer ${trimmedKey}`;
            headers["x-goog-api-key"] = trimmedKey;
        }
    }

    let streaming = false;
    const callId = "gemini-google-search";
    let emittedStart = false;
    let emittedEnd = false;

    try {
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
                    : resp.status === 404
                      ? "当前服务商或代理可能不支持 Gemini 原生 /v1beta/models 端点"
                      : resp.status === 400
                        ? "Gemini 原生联网参数被拒绝，可尝试切换为 OpenAI Responses 协议或外置搜索"
                        : resp.status === 429
                          ? "请求过于频繁，请稍后再试"
                          : "请检查服务商状态与模型配置";
            yield {
                type: "error",
                httpStatus: resp.status,
                error: `Gemini 原生联网请求失败（HTTP ${resp.status}），${hint}${
                    sanitized ? `（${sanitized}）` : ""
                }`,
            };
            return;
        }

        if (!resp.body) {
            yield { type: "error", error: "Gemini 原生联网未返回流式响应体" };
            return;
        }

        streaming = true;
        emittedStart = true;
        yield {
            type: "native_tool_start",
            callId,
            toolName: "webSearch",
            args: { mode: "gemini_native" },
        };

        const reader = resp.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        let finishReason: string | undefined;
        let inputTokens: number | undefined;
        let outputTokens: number | undefined;
        const seenUrls = new Set<string>();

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
                    if (!line.startsWith("data:")) continue;
                    const dataStr = line.slice(5).trim();
                    if (!dataStr || dataStr === "[DONE]") continue;
                    let payload: unknown;
                    try {
                        payload = JSON.parse(dataStr);
                    } catch {
                        continue;
                    }
                    if (!isRecord(payload)) continue;

                    if (isRecord(payload.usageMetadata)) {
                        const u = payload.usageMetadata;
                        if (typeof u.promptTokenCount === "number") {
                            inputTokens = u.promptTokenCount;
                        }
                        if (typeof u.candidatesTokenCount === "number") {
                            outputTokens = u.candidatesTokenCount;
                        }
                    }

                    const candidates = Array.isArray(payload.candidates)
                        ? payload.candidates
                        : [];
                    for (const candidate of candidates) {
                        if (!isRecord(candidate)) continue;
                        if (typeof candidate.finishReason === "string")
                            finishReason = candidate.finishReason.toLowerCase();
                        if (
                            isRecord(candidate.content) &&
                            Array.isArray(candidate.content.parts)
                        ) {
                            for (const part of candidate.content.parts) {
                                if (
                                    isRecord(part) &&
                                    typeof part.text === "string" &&
                                    part.text.length > 0
                                ) {
                                    yield { type: "token", token: part.text };
                                }
                            }
                        }

                        const freshSources = extractGroundingSources(
                            candidate,
                            seenUrls,
                        );
                        if (freshSources.length > 0) {
                            if (!emittedEnd) {
                                emittedEnd = true;
                                yield {
                                    type: "native_tool_end",
                                    callId,
                                    toolName: "webSearch",
                                    result: {
                                        mode: "gemini_native",
                                        sourceCount: seenUrls.size,
                                    },
                                };
                            }
                            yield { type: "sources", sources: freshSources };
                        }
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

        if (!finishReason) {
            yield { type: "error", error: "服务商响应未完整结束" };
            return;
        }
        if (emittedStart && !emittedEnd) {
            emittedEnd = true;
            yield {
                type: "native_tool_end",
                callId,
                toolName: "webSearch",
                result: {
                    mode: "gemini_native",
                    sourceCount: seenUrls.size,
                },
            };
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
                ? "读取 Gemini 原生联网回答失败，已生成的内容会保留。"
                : redactSensitiveData(
                      `连接 Gemini 原生联网服务失败：${
                          err instanceof Error ? err.message : String(err)
                      }`,
                      apiKey,
                  ),
        };
    }
}
