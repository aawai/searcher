import { normalizeBaseUrl, type OpenAIChatCompletionRequest } from "./client.ts";
import { streamNativeChat } from "./native-client.ts";
import { geminiEndpoint } from "./native-request.ts";

// Only for compatible gateways explicitly configured with Gemini native search.
// Native Gemini providers always use their exact saved root instead.
function gatewayRoot(baseUrl: string) {
    return normalizeBaseUrl(baseUrl).replace(/\/v1(?:beta)?(?:\/openai)?$/i, "") + "/v1beta";
}

export function resolveGeminiStreamEndpoint(baseUrl: string, modelId: string): string {
    return geminiEndpoint(gatewayRoot(baseUrl), modelId, true);
}

export async function* streamGeminiSearch(
    baseUrl: string,
    apiKey: string,
    request: OpenAIChatCompletionRequest,
    fetchFn: typeof fetch = fetch,
    signal?: AbortSignal,
) {
    let root: string;
    try {
        root = gatewayRoot(baseUrl);
    } catch {
        yield { type: "error" as const, error: "请检查 Gemini 服务地址" };
        return;
    }
    yield* streamNativeChat("gemini", root, apiKey, request, fetchFn, signal, "gateway");
}
