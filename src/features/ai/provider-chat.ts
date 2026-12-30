import { isLocalOllama, type ProviderProtocol } from "@shared/ai/provider-protocol.ts";
import { streamOpenAIChat, type OpenAIChatCompletionRequest, type StreamEvent } from "./client.ts";
import { streamGeminiSearch } from "./gemini-search-client.ts";
import { streamNativeChat } from "./native-client.ts";
import { streamOpenAIResponses } from "./responses-client.ts";

/** Search protocol overrides exist on compatible gateways, never on unrelated native endpoints. */
export async function* streamProviderChat(
    provider: { baseUrl: string; protocol: ProviderProtocol; authMode: string },
    apiKey: string,
    request: OpenAIChatCompletionRequest,
    fetchFn: typeof fetch,
    signal?: AbortSignal,
    search?: "openai_responses" | "gemini_native",
): AsyncGenerator<StreamEvent, void, unknown> {
    const { baseUrl, protocol, authMode } = provider;
    if (signal?.aborted) {
        yield { type: "error", error: "请求已中断" };
        return;
    }
    if (authMode === "none" ? protocol !== "ollama" || !isLocalOllama(baseUrl) || !!apiKey : !apiKey.trim()) {
        yield { type: "error", error: "请检查服务商的认证配置" };
        return;
    }
    if (protocol === "openai-compatible") {
        const stream = search === "gemini_native" ? streamGeminiSearch
            : search === "openai_responses" ? streamOpenAIResponses : streamOpenAIChat;
        yield* stream(baseUrl, apiKey, request, fetchFn, signal);
    } else if (search && !(search === "gemini_native" && protocol === "gemini")) {
        yield { type: "error", error: "联网协议与服务商不匹配，请重新选择" };
    } else {
        yield* streamNativeChat(protocol, baseUrl, apiKey, request, fetchFn, signal, !!search);
    }
}
