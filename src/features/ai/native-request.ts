import type { ProviderProtocol } from "@shared/ai/provider-protocol.ts";
import { normalizeBaseUrl, type OpenAIChatCompletionRequest, type OpenAIChatMessage } from "./client.ts";
import { AiServiceError } from "./errors.ts";
import type { ToolDefinition } from "./tools.ts";

export type NativeProtocol = Exclude<ProviderProtocol, "openai-compatible">;

export function geminiEndpoint(baseUrl: string, model: string, stream: boolean) {
    const name = model.trim().replace(/^models\//, "");
    if (!name) throw new Error("需要 Gemini 模型 ID");
    return `${normalizeBaseUrl(baseUrl)}/models/${encodeURIComponent(name)}:${
        stream ? "streamGenerateContent?alt=sse" : "generateContent"
    }`;
}

function image(url: string) {
    const match = /^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/]+=*)$/i.exec(url);
    if (!match) throw new Error("原生服务商只支持内嵌图片");
    return { mimeType: match[1], data: match[2] };
}

function textOnly(message: OpenAIChatMessage) {
    if (typeof message.content !== "string") throw new Error("需要纯文本消息");
    return message.content;
}

function messagesFor(protocol: NativeProtocol, messages: OpenAIChatMessage[]) {
    const system: string[] = [];
    const turns: Array<{ role: string; parts: unknown[] }> = [];
    const ollama: unknown[] = [];
    const names = new Map<string, string>();
    for (const message of messages) {
        const { role, content, tool_calls: calls } = message;
        if (role === "system" && protocol !== "ollama") {
            system.push(textOnly(message));
            continue;
        }
        const parts: unknown[] = [];
        if (role === "tool") {
            const id = message.tool_call_id;
            const name = id && names.get(id);
            if (!id || !name) throw new Error("缺少工具调用");
            const result = textOnly(message);
            if (protocol === "ollama") {
                ollama.push({ role, tool_name: name, content: result });
                continue;
            }
            parts.push(protocol === "gemini"
                ? { functionResponse: { name, id: id.startsWith("local-") ? undefined : id, response: { result } } }
                : { type: "tool_result", tool_use_id: id, content: result });
        } else if (protocol === "anthropic" && role === "assistant" && message.anthropicContentBlocks?.length) {
            for (const block of message.anthropicContentBlocks) {
                if (block.type === "tool_use") names.set(block.id, block.name);
                parts.push(block);
            }
        } else {
            const blocks = typeof content === "string" ? [{ type: "text" as const, text: content }] : content;
            if (protocol === "ollama") {
                const images: string[] = [];
                let text = "";
                for (const block of blocks) {
                    if (block.type === "text") text += block.text;
                    else images.push(image(block.image_url.url).data);
                }
                ollama.push({
                    role, content: text, images: images.length ? images : undefined,
                    tool_calls: calls?.map((call) => {
                        names.set(call.id, call.function.name);
                        return { function: { name: call.function.name, arguments: JSON.parse(call.function.arguments) } };
                    }),
                });
                continue;
            }
            for (const block of blocks) {
                if (block.type === "text") {
                    if (block.text) parts.push(protocol === "gemini" ? { text: block.text } : block);
                } else {
                    const inlineData = image(block.image_url.url);
                    parts.push(protocol === "gemini" ? { inlineData } : {
                        type: "image", source: { type: "base64", media_type: inlineData.mimeType, data: inlineData.data },
                    });
                }
            }
            for (const call of calls ?? []) {
                const { id, function: fn, thoughtSignature } = call;
                names.set(id, fn.name);
                const args: unknown = JSON.parse(fn.arguments);
                parts.push(protocol === "gemini" ? {
                    functionCall: { name: fn.name, args, id: id.startsWith("local-") ? undefined : id },
                    thoughtSignature,
                } : { type: "tool_use", id, name: fn.name, input: args });
            }
        }
        if (!parts.length) continue;
        const speaker = role === "tool" ? "user" : role === "assistant" && protocol === "gemini" ? "model" : role;
        const previous = turns.at(-1);
        if (previous?.role === speaker) previous.parts.push(...parts);
        else turns.push({ role: speaker, parts });
    }
    if (protocol === "ollama") return { messages: ollama };
    if (protocol === "gemini") return {
        systemInstruction: system.length ? { parts: system.map((text) => ({ text })) } : undefined,
        contents: turns,
    };
    return {
        system: system.length ? system.join("\n\n") : undefined,
        messages: turns.map(({ role, parts }) => ({ role, content: parts })),
    };
}

export function nativeRequest(protocol: NativeProtocol, baseUrl: string, apiKey: string, request: OpenAIChatCompletionRequest, search: boolean) {
    const root = normalizeBaseUrl(baseUrl);
    const { model, temperature, top_p } = request;
    const messages = messagesFor(protocol, request.messages);
    const tools = request.tools?.length ? request.tools as ToolDefinition[] : undefined;
    const choice = (request.tool_choice as { function?: { name: string } } | undefined)?.function?.name;
    const limit = request.max_completion_tokens ?? request.max_tokens;
    const headers = new Headers({ "Content-Type": "application/json", Accept: "text/event-stream" });
    if (protocol === "gemini") {
        headers.set("x-goog-api-key", apiKey);
        const thinkingConfig = request.thinkingConfig;
        const body = {
            ...messages,
            generationConfig: {
                temperature,
                topP: top_p,
                maxOutputTokens: limit,
                ...(thinkingConfig !== undefined ? { thinkingConfig } : {}),
            },
            tools: search ? [{ google_search: {} }] : tools && [{
                functionDeclarations: tools.map(({ function: fn }) => ({
                    name: fn.name, description: fn.description, parametersJsonSchema: fn.parameters,
                })),
            }],
            toolConfig: choice ? { functionCallingConfig: { mode: "ANY", allowedFunctionNames: [choice] } } : undefined,
        };
        return { url: geminiEndpoint(root, model, true), headers, body };
    }
    if (protocol === "anthropic") {
        headers.set("x-api-key", apiKey);
        headers.set("anthropic-version", "2023-06-01");
        const thinking = request.thinking;
        const thinkingEnabled =
            thinking && typeof thinking === "object" && thinking.type === "enabled";
        const budgetTokens = thinkingEnabled && typeof thinking.budget_tokens === "number"
            ? thinking.budget_tokens
            : 0;
        if (thinkingEnabled && limit !== undefined && limit <= budgetTokens) {
            throw new AiServiceError("输出 Token 上限必须大于当前推理思考预算", 400);
        }
        const maxTokens = thinkingEnabled
            ? (limit ?? Math.max(4096, budgetTokens + 2048))
            : (limit ?? 4096);
        const body = {
            ...messages,
            model,
            stream: true,
            max_tokens: maxTokens,
            ...(thinkingEnabled
                ? { thinking }
                : { temperature, top_p: temperature === undefined ? top_p : undefined }),
            tools: tools?.map(({ function: fn }) => ({
                name: fn.name, description: fn.description, input_schema: fn.parameters,
            })),
            tool_choice: choice ? { type: "tool", name: choice } : undefined,
        };
        return { url: root + "/messages", headers, body };
    }
    if (protocol !== "ollama") throw new Error("未知原生协议");
    if (apiKey) headers.set("Authorization", "Bearer " + apiKey);
    headers.set("Accept", "application/x-ndjson");
    return {
        url: root + (root.endsWith("/api") ? "/chat" : "/api/chat"), headers,
        body: { ...messages, model, tools, stream: true, options: { temperature, top_p, num_predict: limit } },
    };
}
