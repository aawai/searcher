import type { ReferenceCapabilities } from "./reference-capabilities.ts";
import type { ModelFields } from "@shared/ai/provider-preview.ts";
import { isLocalOllama, resolveProviderProtocol, type AuthMode, type ProtocolChoice, type ProviderProtocol } from "@shared/ai/provider-protocol.ts";
import type { CatalogPrice } from "@shared/ai/pricing.ts";
import { catalogPrice } from "./pricing.ts";
import { catalogReader, normalizeCatalog, readCatalog } from "./provider-catalog-pages.ts";
import type { CatalogSource } from "@shared/ai/provider-preview.ts";
import type { ImageProtocol } from "@shared/ai/types.ts";
import type { ChatSignals, DiscoveryMode, ReasoningCapability } from "./model-capabilities.ts";
import { classifyCatalogModel } from "./provider-catalog-rules.ts";
import { normalizeBaseUrl, OpenAIClientError } from "./client.ts";

export interface DiscoveredModelWithCapabilities {
    id: string;
    displayName: string;
    source?: CatalogSource;
    evidence?: Partial<Record<"chat" | "streaming" | "vision" | "tools" | "imageGeneration" | "imageEditing" |
        "imageProtocol" | "reasoning" | "nativeWebSearch" | "contextWindow" | "maxInputTokens" | "maxOutputTokens" | "deprecated", CatalogSource | "legacy" | "modelsDev" | "liteLLM" | "conflict" | "derived">>;
    reference?: ReferenceCapabilities;
    retained?: ModelFields;
    conflictingFlags?: string[];
    primaryChat?: ChatSignals;
    implicitChat?: boolean;
    legacyChat?: ChatSignals;
    supportsNativeWebSearch?: boolean;
    catalogPrice?: CatalogPrice;
    suggestedImageGeneration?: boolean;
    imageProtocol?: ImageProtocol;
    deprecated?: boolean;
    supportsText: boolean;
    supportsVision: boolean;
    supportsTools: boolean;
    supportsStreaming: boolean;
    supportsImageGeneration?: boolean;
    supportsImageEditing?: boolean;
    contextWindow?: number;
    maxInputTokens?: number;
    maxOutputTokens?: number;
    reasoningCapability: ReasoningCapability;
    rawMetadata?: Record<string, unknown>;
}

export interface ProviderCapabilityAdapter {
    readonly id: string;
    discoverModels(
        baseUrl: string,
        apiKey: string,
        fetchFn?: typeof fetch,
    ): Promise<DiscoveredModelWithCapabilities[]>;
}

export const DEFAULT_MODELS_TIMEOUT_MS = 15000;

/**
 * Redact sensitive credentials (API keys, Bearer tokens, URL credentials) from error text and response bodies.
 */
export function redactSensitiveData(text: string, apiKey?: string): string {
    let result = text;
    if (apiKey && apiKey.trim().length > 0) {
        result = result.replaceAll(apiKey.trim(), "[REDACTED]");
    }
    result = result.replace(
        /(Bearer\s+)[A-Za-z0-9\-._~+/]+=*/gi,
        "$1[REDACTED]",
    );
    result = result.replace(/:\/\/[^:]+:[^@]+@/g, "://[REDACTED]:[REDACTED]@");
    return result;
}

/**
 * Normalize baseUrl into the standard /models endpoint.
 */
export function normalizeModelsEndpoint(baseUrl: string): string {
    const normalized = normalizeBaseUrl(baseUrl);
    if (normalized.endsWith("/models")) {
        return normalized;
    }
    return `${normalized}/models`;
}

async function discoverMain(baseUrl: string, key: string, protocol: ProviderProtocol, fetchFn: typeof fetch, authMode: AuthMode = "key") {
    const base = normalizeBaseUrl(baseUrl);
    if (authMode === "none") {
        if (protocol !== "ollama" || !isLocalOllama(base) || key)
            throw new OpenAIClientError("仅本机 Ollama 可以免认证");
    } else if (!key.trim()) throw new OpenAIClientError("请填写 API Key");

    const headers: Record<string, string> = { Accept: "application/json" };
    if (protocol === "gemini") headers["x-goog-api-key"] = key.trim();
    else if (protocol === "anthropic") {
        headers["x-api-key"] = key.trim();
        headers["anthropic-version"] = "2023-06-01";
    } else if (key) headers.Authorization = `Bearer ${key.trim()}`;

    const endpoint = protocol === "ollama"
        ? base.replace(/\/api(?:\/tags)?$/, "") + "/api/tags"
        : normalizeModelsEndpoint(base);
    const routerRoot = "https://openrouter.ai/api/v1";
    const router = protocol === "openai-compatible" && endpoint === `${routerRoot}/models`;
    const result = await readCatalog(router ? endpoint + "?output_modalities=text,image" : endpoint,
        protocol, catalogReader(fetchFn, headers, DEFAULT_MODELS_TIMEOUT_MS));
    const models = Array.from(result.models, ([id, item]) => {
        const model = classifyCatalogModel(id, item, endpoint, protocol);
        if (router) model.catalogPrice = catalogPrice(routerRoot, item.pricing);
        return model;
    });
    return { models, complete: result.complete };
}

/**
 * Robustly extract and normalize model list and capabilities from any raw provider payload.
 * Honors explicit false from provider before falling back to conservative inference,
 * so models do not claim capabilities the provider explicitly denies.
 */
export function normalizeRawModels(
    raw: unknown,
): DiscoveredModelWithCapabilities[] {
    return Array.from(normalizeCatalog(raw).models, ([id, item]) => classifyCatalogModel(id, item));
}


export class OpenAICompatibleAdapter implements ProviderCapabilityAdapter {
    readonly id = "openai-compatible";

    async discoverModels(
        baseUrl: string,
        apiKey: string,
        fetchFn: typeof fetch = fetch,
    ): Promise<DiscoveredModelWithCapabilities[]> {
        return (await this.discoverCatalog(baseUrl, apiKey, fetchFn)).models;
    }

    async discoverCatalog(
        baseUrl: string,
        apiKey: string,
        fetchFn: typeof fetch = fetch,
    ): Promise<ProviderCatalog> {
        return discoverMain(baseUrl, apiKey, "openai-compatible", fetchFn);
    }
}

export interface ProviderCatalog {
    models: DiscoveredModelWithCapabilities[];
    complete: boolean;
}

export async function discoverProviderCatalog(
    baseUrl: string,
    apiKey: string,
    options?: {
        discoveryMode?: DiscoveryMode;
        protocol?: ProtocolChoice;
        authMode?: AuthMode;
        fetchFn?: typeof fetch;
    },
): Promise<ProviderCatalog> {
    const protocol = resolveProviderProtocol(normalizeBaseUrl(baseUrl), options?.protocol);
    return discoverMain(baseUrl, apiKey, protocol, options?.fetchFn ?? fetch, options?.authMode);
}

export async function discoverProviderModels(
    ...args: Parameters<typeof discoverProviderCatalog>
) {
    return (await discoverProviderCatalog(...args)).models;
}
