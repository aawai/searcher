import { tokenCount, type AnthropicContentBlock, type StreamEvent, type StreamUsage, type OpenAIChatCompletionRequest } from "./client.ts";
import { acceptedResponseId } from "./accepted-response.ts";
import { redactSensitiveData } from "./provider-adapter.ts";
import { providerFetch } from "./provider-fetch.ts";
import { nativeRequest, type NativeProtocol } from "./native-request.ts";
import type { SourceCitation } from "./types.ts";

type Json = Record<string, unknown>;
type Call = NonNullable<StreamEvent["toolCalls"]>[number];
const maxFrame = 4 * 1024 * 1024;

function object(value: unknown): Json {
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("响应格式错误");
    return value as Json;
}
function string(value: unknown): string {
    if (typeof value !== "string" || !value) throw new Error("缺少上游字段");
    return value;
}
function array(value: unknown): unknown[] {
    if (value === undefined) return [];
    if (!Array.isArray(value)) throw new Error("响应格式错误");
    return value;
}

/** Accept fragmented UTF-8, SSE multi-line events and Ollama NDJSON. Cancel even on early iterator return. */
async function* frames(body: ReadableStream<Uint8Array>, ndjson: boolean, signal?: AbortSignal) {
    const reader = body.getReader();
    const decoder = new TextDecoder("utf-8", { fatal: true });
    const cancel = () => { void reader.cancel().catch(() => undefined); };
    signal?.addEventListener("abort", cancel, { once: true });
    let pending = "", data = "";
    try {
        while (true) {
            signal?.throwIfAborted();
            const { done, value } = await reader.read();
            signal?.throwIfAborted();
            pending += decoder.decode(value, { stream: !done });
            if (done) pending += "\n\n";
            let start = 0, end: number;
            while ((end = pending.indexOf("\n", start)) !== -1) {
                const line = pending.slice(start, end).replace(/\r$/, "");
                start = end + 1;
                if (line.length + data.length > maxFrame) throw new Error("响应过长");
                if (ndjson) {
                    if (line.trim()) yield object(JSON.parse(line));
                } else if (line.startsWith("data:")) {
                    data += line.slice(5).trimStart() + "\n";
                } else if (line.trim() === "event: error") {
                    throw new Error("流式错误");
                } else if (!line && data) {
                    if (data.trim() === "[DONE]") return;
                    yield object(JSON.parse(data));
                    data = "";
                }
            }
            pending = pending.slice(start);
            if (pending.length + data.length > maxFrame) throw new Error("响应过长");
            if (done) return;
        }
    } finally {
        signal?.removeEventListener("abort", cancel);
        cancel();
        reader.releaseLock();
    }
}

export function geminiUsage(metadata: unknown): StreamUsage {
    const usage: StreamUsage = {};
    const u = object(metadata);
    const input = tokenCount(u.promptTokenCount);
    const output = tokenCount(u.candidatesTokenCount);
    const cached = tokenCount(u.cachedContentTokenCount);
    if (input !== undefined) usage.inputTokens = input;
    if (output !== undefined) usage.outputTokens = tokenCount(output + (tokenCount(u.thoughtsTokenCount) ?? 0));
    if (cached !== undefined) usage.cacheReadTokens = cached;
    return usage;
}

function grounding(candidate: Json, seen: Set<string>) {
    const sources: SourceCitation[] = [];
    if (!candidate.groundingMetadata) return sources;
    for (const chunk of array(object(candidate.groundingMetadata).groundingChunks)) {
        const web = object(chunk).web;
        if (!web) continue;
        const { uri, title } = object(web);
        if (typeof uri !== "string" || !/^https?:\/\//i.test(uri) || seen.has(uri)) continue;
        seen.add(uri);
        sources.push({ type: "web", title: typeof title === "string" && title ? title : uri, url: uri });
    }
    return sources;
}

function toolCall(fn: Json, args: unknown): Call {
    return {
        id: fn.id === undefined ? "local-" + crypto.randomUUID() : string(fn.id),
        name: string(fn.name),
        arguments: JSON.stringify(object(typeof args === "string" ? JSON.parse(args) : args ?? {})),
    };
}

async function* gemini(events: AsyncIterable<Json>, usage: StreamUsage, search: boolean): AsyncGenerator<StreamEvent> {
    const calls: Call[] = [];
    const seen = new Set<string>();
    const tool = { callId: "gemini-google-search", toolName: "webSearch" as const };
    let started = false;
    let finishReason: string | undefined;
    for await (const event of events) {
        if (event.error) throw new Error("Gemini 流式错误");
        if (event.responseId) usage.upstreamId = string(event.responseId).slice(0, 200);
        // Acquire the body reader before yielding, so early return also releases it.
        if (search && !started) {
            started = true;
            yield { type: "native_tool_start", ...tool, args: { mode: "gemini_native" } };
        }
        if (event.usageMetadata) Object.assign(usage, geminiUsage(event.usageMetadata));
        const first = array(event.candidates)[0];
        if (!first) continue;
        const candidate = object(first);
        if (candidate.finishReason) finishReason = string(candidate.finishReason).toLowerCase();
        if (candidate.content) for (const item of array(object(candidate.content).parts)) {
            const part = object(item);
            if (part.thought === true) continue;
            if (part.text) yield { type: "token", token: string(part.text) };
            if (part.functionCall) {
                const fn = object(part.functionCall);
                const call = toolCall(fn, fn.args);
                if (part.thoughtSignature) call.thoughtSignature = string(part.thoughtSignature);
                calls.push(call);
            }
        }
        if (search) {
            const sources = grounding(candidate, seen);
            if (sources.length) yield { type: "sources", sources };
        }
    }
    if (!finishReason) throw new Error("流未结束");
    if (search) yield { type: "native_tool_end", ...tool, result: { mode: "gemini_native", sourceCount: seen.size } };
    if (calls.length && finishReason === "stop") yield { type: "tool_calls", toolCalls: calls, ...usage };
    else yield { type: "done", finishReason, ...usage };
}

async function* anthropic(events: AsyncIterable<Json>, usage: StreamUsage): AsyncGenerator<StreamEvent> {
    const calls: Call[] = [];
    const blocks = new Map<number, AnthropicContentBlock>();
    const pendingArgs = new Map<number, string>();
    let finishReason: string | undefined;
    const counters: Json = {};
    for await (const event of events) {
        if (event.type === "error" || event.error) throw new Error("Messages 流式错误");
        if (event.type === "message_start") {
            const message = object(event.message);
            if (message.id) usage.upstreamId = string(message.id).slice(0, 200);
            if (message.usage) Object.assign(counters, object(message.usage));
        } else if (event.type === "message_delta") {
            const delta = object(event.delta);
            if (event.usage) Object.assign(counters, object(event.usage));
            if (delta.stop_reason) finishReason = string(delta.stop_reason);
        } else if (event.type === "content_block_start") {
            const block = object(event.content_block);
            const index = tokenCount(event.index);
            if (index === undefined || blocks.has(index)) throw new Error("内容块序号错误");
            if (block.type === "text") {
                const text = block.text ? string(block.text) : "";
                blocks.set(index, { type: "text", text });
                if (text) yield { type: "token", token: text };
            } else if (block.type === "thinking") {
                blocks.set(index, {
                    type: "thinking",
                    thinking: typeof block.thinking === "string" ? block.thinking : "",
                    signature: typeof block.signature === "string" ? block.signature : "",
                });
            } else if (block.type === "redacted_thinking") {
                blocks.set(index, { type: "redacted_thinking", data: string(block.data) });
            } else if (block.type === "tool_use") {
                blocks.set(index, {
                    type: "tool_use", id: string(block.id), name: string(block.name), input: object(block.input ?? {}),
                });
                pendingArgs.set(index, "");
            }
        } else if (event.type === "content_block_delta") {
            const delta = object(event.delta);
            const index = tokenCount(event.index) ?? -1;
            const block = blocks.get(index);
            if (delta.type === "text_delta" && delta.text) {
                const text = string(delta.text);
                if (block?.type === "text") block.text += text;
                else if (!block) blocks.set(index, { type: "text", text });
                yield { type: "token", token: text };
            } else if (delta.type === "thinking_delta" && block?.type === "thinking") {
                if (typeof delta.thinking === "string") block.thinking += delta.thinking;
            } else if (delta.type === "signature_delta" && block?.type === "thinking") {
                if (typeof delta.signature === "string") block.signature += delta.signature;
            } else if (delta.type === "input_json_delta") {
                const args = pendingArgs.get(index);
                if (args === undefined || typeof delta.partial_json !== "string") throw new Error("工具调用不完整");
                if (args.length + delta.partial_json.length > maxFrame) throw new Error("工具调用过长");
                pendingArgs.set(index, args + delta.partial_json);
            }
        } else if (event.type === "content_block_stop") {
            const index = tokenCount(event.index) ?? -1;
            const block = blocks.get(index);
            const args = pendingArgs.get(index);
            if (block?.type === "tool_use" && args !== undefined) {
                if (args) block.input = object(JSON.parse(args));
                calls.push(toolCall(block, block.input));
                pendingArgs.delete(index);
            }
        } else if (event.type === "message_stop") {
            if (!finishReason || pendingArgs.size) break;
            const input = tokenCount(counters.input_tokens);
            usage.cacheReadTokens = tokenCount(counters.cache_read_input_tokens);
            usage.cacheWriteTokens = tokenCount(counters.cache_creation_input_tokens);
            // Messages reports uncached input separately; the ledger counts cache inside total input.
            if (input !== undefined) usage.inputTokens = tokenCount(input + (usage.cacheReadTokens ?? 0) + (usage.cacheWriteTokens ?? 0));
            usage.outputTokens = tokenCount(counters.output_tokens);
            if (finishReason === "tool_use" && calls.length) {
                yield {
                    type: "tool_calls",
                    toolCalls: calls,
                    anthropicContentBlocks: Array.from(blocks.values()),
                    ...usage,
                };
            } else yield { type: "done", finishReason: ["end_turn", "stop_sequence"].includes(finishReason) ? "stop" : finishReason, ...usage };
            return;
        }
    }
    throw new Error("流未结束");
}

async function* ollama(events: AsyncIterable<Json>, usage: StreamUsage): AsyncGenerator<StreamEvent> {
    const calls: Call[] = [];
    for await (const event of events) {
        if (event.error) throw new Error("Ollama 流式错误");
        if (event.message) {
            const message = object(event.message);
            if (message.content) yield { type: "token", token: string(message.content) };
            for (const item of array(message.tool_calls)) {
                const fn = object(object(item).function);
                calls.push(toolCall(fn, fn.arguments));
            }
        }
        if (event.done === true) {
            usage.inputTokens = tokenCount(event.prompt_eval_count);
            usage.outputTokens = tokenCount(event.eval_count);
            const finishReason = event.done_reason ? string(event.done_reason) : "stop";
            if (calls.length && finishReason === "stop") yield { type: "tool_calls", toolCalls: calls, ...usage };
            else yield { type: "done", finishReason, ...usage };
            return;
        }
    }
    throw new Error("流未结束");
}

export async function* streamNativeChat(
    protocol: NativeProtocol, baseUrl: string, apiKey: string, request: OpenAIChatCompletionRequest,
    fetchFn: typeof fetch, signal?: AbortSignal, search: boolean | "gateway" = false,
): AsyncGenerator<StreamEvent, void, unknown> {
    let streaming = false;
    const usage: StreamUsage = {};
    try {
        signal?.throwIfAborted();
        const { url, headers, body } = nativeRequest(protocol, baseUrl, apiKey, request, !!search);
        if (search === "gateway" && new URL(url).hostname !== "generativelanguage.googleapis.com")
            headers.set("Authorization", "Bearer " + apiKey);
        const response = await providerFetch(fetchFn, url, {
            method: "POST", redirect: "error", signal, headers, body: JSON.stringify(body),
        });
        const status = response.status;
        if (status === 202) {
            const upstreamId = await acceptedResponseId(response);
            yield { type: "error", httpStatus: status, upstreamId, error: "服务商已受理，结果未知" };
            return;
        }
        if (status !== 200 || !response.body || signal?.aborted) {
            const rawErr = (status === 400 || status === 422) && response.body
                ? await response.text().catch(() => "")
                : "";
            if (!rawErr) await response.body?.cancel();
            signal?.throwIfAborted();
            const upstreamError = rawErr ? redactSensitiveData(rawErr, apiKey).slice(0, 512) : undefined;
            const hint = status === 401 || status === 403 ? "请检查认证配置" : status === 429 ? "请稍后再试" : "请检查模型和服务地址";
            yield {
                type: "error",
                httpStatus: status,
                ...(upstreamError ? { upstreamError } : {}),
                error: `AI 服务商请求失败（HTTP ${status}），${hint}。`,
            };
            return;
        }
        streaming = true;
        const events = frames(response.body, protocol === "ollama", signal);
        const id = response.headers.get("x-request-id") ?? response.headers.get("request-id");
        if (id?.trim()) usage.upstreamId = id.trim().slice(0, 200);
        const stream = protocol === "gemini" ? gemini(events, usage, !!search)
            : protocol === "anthropic" ? anthropic(events, usage) : ollama(events, usage);
        for await (const event of stream) {
            signal?.throwIfAborted();
            yield event;
        }
    } catch {
        yield { type: "error", upstreamId: usage.upstreamId, error: signal?.aborted ? "请求已中断" : streaming
            ? "服务商响应未完整结束，已生成的内容会保留。" : "连接 AI 服务商失败，请检查网络和服务商配置。" };
    }
}
