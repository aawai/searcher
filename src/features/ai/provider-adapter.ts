/**
 * Provider Capability Adapters.
 * Resolves endpoints, normalizes raw provider models, and handles provider-specific
 * capabilities such as CLIProxyAPIHome extended catalog with graceful fallback.
 */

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
        "imageProtocol" | "reasoning" | "nativeWebSearch" | "contextWindow" | "maxOutputTokens" | "deprecated", CatalogSource | "home">>;
    primaryReasoningSupportOnly?: boolean;
    primaryChat?: ChatSignals;
    homeChat?: ChatSignals;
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
export const DEFAULT_EXTENDED_TIMEOUT_MS = 5000;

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

/** Strip only the known catalog suffix, never the deployment's tenant prefix. */
export function resolveOriginEndpoint(baseUrl: string, endpointPath: string): string {
    const base = normalizeBaseUrl(baseUrl).replace(/\/models$/, "").replace(/\/v1$/, "");
    return base + (endpointPath.startsWith("/") ? endpointPath : "/" + endpointPath);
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
        const model = classifyCatalogModel(id, item, endpoint, undefined, protocol);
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


/** Generic capabilities and URL substrings are not evidence of a Home deployment. */
export function hasCLIProxyDiscriminator(
    _baseUrl: string,
    observedModels?: DiscoveredModelWithCapabilities[],
): boolean {
    return observedModels?.some(({ rawMetadata: raw }) => raw?.cliproxy === true ||
        [raw?.provider, raw?._provider, raw?.service].some(value =>
            typeof value === "string" && /^cliproxyapi(?:home)?$/i.test(value))) ?? false;
}


/**
 * Standard OpenAI-compatible Provider Adapter.
 * Does NOT call /user/models by default; preserves and normalizes raw model metadata.
 * Denies credential-bearing redirects (redirect: "error") to prevent API key leaks.
 */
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

/** Public Home metadata supplements only IDs already visible to this key. */
export class CLIProxyAPIHomeAdapter implements ProviderCapabilityAdapter {
    readonly id = "cliproxyapi";

    async enrichWithUserModels(
        baseUrl: string,
        _apiKey: string,
        standardModels: DiscoveredModelWithCapabilities[],
        fetchFn: typeof fetch = fetch,
    ): Promise<ProviderCatalog> {
        const fallback = { models: standardModels, complete: true, extendedComplete: false };
        let extra: Map<string, Record<string, unknown>>;
        try {
            const result = await readCatalog(resolveOriginEndpoint(baseUrl, "/user/models"), "openai-compatible",
                catalogReader(fetchFn, { Accept: "application/json" }, DEFAULT_EXTENDED_TIMEOUT_MS));
            if (!result.complete) return fallback;
            extra = result.models;
        } catch {
            return fallback;
        }
        const endpoint = normalizeModelsEndpoint(baseUrl);
        const models = standardModels.map(model => {
            const home = extra.get(model.id);
            return home && model.rawMetadata
                ? { ...classifyCatalogModel(model.id, model.rawMetadata, endpoint, home), catalogPrice: model.catalogPrice } : model;
        });
        return { models, complete: true, extended: true, extendedComplete: true };
    }

    async discoverModels(
        baseUrl: string,
        apiKey: string,
        fetchFn: typeof fetch = fetch,
    ): Promise<DiscoveredModelWithCapabilities[]> {
        const catalog = await discoverProviderCatalog(baseUrl, apiKey, {
            discoveryMode: "cliproxyapi", protocol: "openai-compatible", fetchFn,
        });
        return catalog.models;
    }
}

/** Explicit mode or a deployment discriminator, never a URL hint. */
export function resolveProviderAdapter(
    discoveryMode?: DiscoveryMode,
    baseUrl?: string,
    observedModels?: DiscoveredModelWithCapabilities[],
): ProviderCapabilityAdapter {
    if (discoveryMode === "cliproxyapi") {
        return new CLIProxyAPIHomeAdapter();
    }
    if (discoveryMode === "openai-compatible") {
        return new OpenAICompatibleAdapter();
    }

    if (baseUrl && hasCLIProxyDiscriminator(baseUrl, observedModels)) {
        return new CLIProxyAPIHomeAdapter();
    }

    return new OpenAICompatibleAdapter();
}

export interface ProviderCatalog {
    /** Omitted unless Home was attempted. Only the main catalog controls membership. */
    extendedComplete?: boolean;
    extended?: boolean;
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
    const mode = options?.discoveryMode ?? "auto";
    const protocol = resolveProviderProtocol(normalizeBaseUrl(baseUrl), options?.protocol);
    const standard = await discoverMain(baseUrl, apiKey, protocol, options?.fetchFn ?? fetch, options?.authMode);
    if (protocol !== "openai-compatible") return standard;
    if (!standard.complete) return mode === "openai-compatible" ? standard : { ...standard, extendedComplete: false };
    const standardModels = standard.models;
    if (
        mode === "cliproxyapi" ||
        (mode === "auto" && hasCLIProxyDiscriminator(baseUrl, standardModels))
    ) {
        return new CLIProxyAPIHomeAdapter().enrichWithUserModels(
            baseUrl,
            apiKey,
            standardModels,
            options?.fetchFn,
        );
    }

    return standard;
}

export async function discoverProviderModels(
    ...args: Parameters<typeof discoverProviderCatalog>
) {
    return (await discoverProviderCatalog(...args)).models;
}
