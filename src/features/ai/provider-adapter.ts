/**
 * Provider Capability Adapters.
 * Resolves endpoints, normalizes raw provider models, and handles provider-specific
 * capabilities such as CLIProxyAPIHome extended catalog with graceful fallback.
 */

import { providerFetch } from "./provider-fetch.ts";
import {
    type DiscoveryMode,
    normalizeRawModelCapabilities,
    type ReasoningCapability,
} from "./model-capabilities.ts";
import { normalizeBaseUrl, OpenAIClientError } from "./client.ts";

export interface DiscoveredModelWithCapabilities {
    id: string;
    displayName: string;
    supportsText: boolean;
    supportsVision: boolean;
    supportsTools: boolean;
    supportsStreaming: boolean;
    supportsImageGeneration?: boolean;
    supportsImageEditing?: boolean;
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

/**
 * Resolve endpoint against the origin root of the baseUrl rather than appending to subpaths.
 * Preserves standard URL normalization and security validation (no credentials, queries, or fragments).
 * For example:
 *   "https://api.example.com/v1" + "/user/models" -> "https://api.example.com/user/models"
 *   "http://localhost:8080/v1/chat" + "/user/models" -> "http://localhost:8080/user/models"
 */
export function resolveOriginEndpoint(
    baseUrl: string,
    endpointPath: string,
): string {
    const normalized = normalizeBaseUrl(baseUrl);
    const url = new URL(normalized);
    const path = endpointPath.startsWith("/")
        ? endpointPath
        : `/${endpointPath}`;
    return `${url.origin}${path}`;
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

function buildAuthHeaders(apiKey: string): Record<string, string> {
    const headers: Record<string, string> = { Accept: "application/json" };
    if (apiKey.trim().length > 0) {
        headers.Authorization = `Bearer ${apiKey.trim()}`;
    }
    return headers;
}

/**
 * Extract an explicit boolean capability flag if declared by provider at top level
 * or under a capabilities object. Returns undefined if not specified.
 */
function extractExplicitBoolean(
    record: Record<string, unknown>,
    ...keys: string[]
): boolean | undefined {
    const sources: Record<string, unknown>[] = [record];
    if (
        record.capabilities &&
        typeof record.capabilities === "object" &&
        !Array.isArray(record.capabilities)
    ) {
        sources.push(record.capabilities as Record<string, unknown>);
    }
    for (const source of sources) {
        for (const key of keys) {
            if (typeof source[key] === "boolean") {
                return source[key] as boolean;
            }
        }
    }
    return undefined;
}

function modelFlags(raw: Record<string, unknown>, fallback?: DiscoveredModelWithCapabilities) {
    return {
        supportsText: extractExplicitBoolean(raw, "supports_text", "supportsText", "text")
            ?? fallback?.supportsText ?? true,
        supportsVision: extractExplicitBoolean(raw, "supports_vision", "supportsVision", "vision")
            ?? fallback?.supportsVision ?? false,
        supportsTools: extractExplicitBoolean(raw, "supports_tools", "supportsTools", "tools")
            ?? fallback?.supportsTools ?? false,
        supportsStreaming: extractExplicitBoolean(raw, "supports_streaming", "supportsStreaming", "streaming")
            ?? fallback?.supportsStreaming ?? true,
    };
}

/**
 * Robustly extract and normalize model list and capabilities from any raw provider payload.
 * Honors explicit false from provider before falling back to conservative inference,
 * so models do not claim capabilities the provider explicitly denies.
 */
export function normalizeRawModels(
    raw: unknown,
): DiscoveredModelWithCapabilities[] {
    return normalizeCatalog(raw).models;
}

function normalizeCatalog(raw: unknown) {
    const models: (DiscoveredModelWithCapabilities & { rawMetadata: Record<string, unknown> })[] = [];
    if (!raw || typeof raw !== "object") return { models, valid: false };
    const json = raw as Record<string, unknown>;
    const list = Array.isArray(json.data)
        ? json.data
        : Array.isArray(json.models)
          ? json.models
          : Array.isArray(raw)
            ? raw
            : null;

    if (!list) return { models, valid: false };
    let valid = true;
    const seen = new Set<string>();
    for (const item of list) {
        const modelId = item && typeof item === "object" && "id" in item && typeof item.id === "string"
            ? item.id.trim() : "";
        if (!modelId) {
            valid = false;
            continue;
        }
        if (seen.has(modelId)) continue;
        seen.add(modelId);
        const rawRecord = item as Record<string, unknown>;
        const reasoningCap = normalizeRawModelCapabilities(rawRecord, modelId);
        const rawName = typeof rawRecord.name === "string" ? rawRecord.name.trim() : "";

        models.push({
            id: modelId,
            displayName: rawName || modelId,
            ...modelFlags(rawRecord),
            supportsImageGeneration: extractExplicitBoolean(
                rawRecord,
                "supports_image_generation",
                "supportsImageGeneration",
                "imageGeneration",
            ),
            supportsImageEditing: extractExplicitBoolean(
                rawRecord,
                "supports_image_editing",
                "supportsImageEditing",
                "imageEditing",
            ),
            reasoningCapability: reasoningCap,
            rawMetadata: rawRecord,
        });
    }

    return { models, valid };
}

/**
 * Check whether a provider or observed models explicitly indicate CLIProxyAPIHome.
 * Generic capabilities.reasoning is NOT considered CLIProxy evidence because many standard
 * providers also return capabilities. Only explicit discriminator metadata or URL hints match.
 */
export function hasCLIProxyDiscriminator(
    baseUrl: string,
    observedModels?: DiscoveredModelWithCapabilities[],
): boolean {
    if (/cliproxy/i.test(baseUrl)) return true;
    return Boolean(
        observedModels?.some((m) => {
            const raw = m.rawMetadata;
            if (!raw || typeof raw !== "object") return false;
            if ("cliproxy" in raw) return true;
            return ["provider", "_provider", "service"].some(
                (key) =>
                    typeof raw[key] === "string" && /cliproxy/i.test(raw[key]),
            );
        }),
    );
}

function completeCatalog(response: Response, payload: unknown): boolean {
    if (response.status === 206 || /\brel\s*=\s*"?next\b/i.test(response.headers.get("link") ?? ""))
        return false;
    if (!payload || typeof payload !== "object") return false;
    const data = payload as Record<string, unknown>;
    const list = Array.isArray(data.data) ? data.data : data.models;
    for (const page of [data, data.pagination, data.meta, data.links, data.pageInfo]) {
        if (!page || typeof page !== "object") continue;
        const fields = page as Record<string, unknown>;
        if (fields.has_more || fields.hasMore || fields.hasNextPage || fields.has_next_page ||
            fields.next || fields.next_page ||
            fields.nextPage || fields.next_cursor || fields.nextCursor ||
            fields.next_page_token || fields.nextPageToken) return false;
        const total = fields.total ?? fields.total_count ?? fields.totalCount;
        if (Array.isArray(list) && typeof total === "number" && total > list.length)
            return false;
        const totalPages = fields.total_pages ?? fields.totalPages;
        if (typeof totalPages === "number" && totalPages > 1) return false;
    }
    return true;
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
        const endpoint = normalizeModelsEndpoint(baseUrl);
        const headers = buildAuthHeaders(apiKey);

        let res: Response;
        try {
            res = await providerFetch(fetchFn, endpoint, {
                method: "GET",
                headers,
                redirect: "error", // Deny credential-bearing redirects
                signal: AbortSignal.timeout(DEFAULT_MODELS_TIMEOUT_MS),
            });
        } catch (error: unknown) {
            if (error instanceof TypeError && /redirect/i.test(error.message)) {
                throw new OpenAIClientError(
                    "服务商地址发生重定向，已拒绝重定向以防止 API Key 泄露",
                );
            }
            if (
                error instanceof DOMException &&
                error.name === "TimeoutError"
            ) {
                throw new OpenAIClientError("获取模型列表超时");
            }
            throw new OpenAIClientError(
                redactSensitiveData(
                    `无法连接服务商，请检查地址与网络：${
                        error instanceof Error ? error.message : String(error)
                    }`,
                    apiKey,
                ),
            );
        }

        if (res.status >= 300 && res.status < 400) {
            throw new OpenAIClientError(
                "服务商返回重定向状态码，已拒绝重定向以防止 API Key 泄露",
            );
        }

        if (!res.ok) {
            const body = await res.text().catch(() => "");
            const sanitizedBody = redactSensitiveData(body, apiKey);
            throw new OpenAIClientError(
                redactSensitiveData(
                    `获取模型列表失败（HTTP ${res.status}）${
                        sanitizedBody ? `：${sanitizedBody}` : ""
                    }`,
                    apiKey,
                ),
                res.status,
                sanitizedBody,
            );
        }

        let json: unknown;
        try {
            json = await res.json();
        } catch {
            throw new OpenAIClientError("模型列表返回结果不是合法的 JSON");
        }

        const { models, valid } = normalizeCatalog(json);
        if (models.length === 0) {
            throw new OpenAIClientError("服务商未返回可用的模型列表");
        }

        return { models, complete: valid && completeCatalog(res, json) };
    }
}

/**
 * CLIProxyAPIHome Provider Adapter.
 * Discovers standard /models first, then best-effort attempts origin-root /user/models
 * to MERGE extended reasoning capabilities without replacing the standard list.
 * Denies credential-bearing redirects and enforces bounded timeout on extended probing.
 */
export class CLIProxyAPIHomeAdapter implements ProviderCapabilityAdapter {
    readonly id = "cliproxyapi";

    async enrichWithUserModels(
        baseUrl: string,
        apiKey: string,
        standardModels: DiscoveredModelWithCapabilities[],
        fetchFn: typeof fetch = fetch,
    ): Promise<ProviderCatalog> {
        try {
            const userModelsEndpoint = resolveOriginEndpoint(
                baseUrl,
                "/user/models",
            );
            const res = await providerFetch(fetchFn, userModelsEndpoint, {
                method: "GET",
                headers: buildAuthHeaders(apiKey),
                redirect: "error", // Deny credential-bearing redirects
                signal: AbortSignal.timeout(DEFAULT_EXTENDED_TIMEOUT_MS),
            });

            if (res.status >= 300 && res.status < 400) {
                // Deny redirect
                return { models: standardModels, complete: false };
            }

            if (res.ok) {
                const json = await res.json().catch(() => null);
                const { models: extendedModels, valid } = normalizeCatalog(json);

                // MERGE extended models into standard models rather than replacing
                if (extendedModels.length > 0) {
                    const extendedMap = new Map(
                        extendedModels.map((m) => [m.id, m]),
                    );
                    const mergedResult: DiscoveredModelWithCapabilities[] = [];

                    for (const std of standardModels) {
                        const ext = extendedMap.get(std.id);
                        if (ext) {
                            extendedMap.delete(std.id);
                            mergedResult.push({
                                ...std,
                                ...modelFlags(ext.rawMetadata, std),
                                supportsImageGeneration:
                                    ext.supportsImageGeneration ?? std.supportsImageGeneration,
                                supportsImageEditing:
                                    ext.supportsImageEditing ?? std.supportsImageEditing,
                                displayName:
                                    ext.displayName &&
                                    ext.displayName !== ext.id
                                        ? ext.displayName
                                        : std.displayName,
                                reasoningCapability:
                                    ext.reasoningCapability.status !== "unknown"
                                        ? ext.reasoningCapability
                                        : std.reasoningCapability,
                                rawMetadata: {
                                    ...std.rawMetadata,
                                    ...ext.rawMetadata,
                                },
                            });
                        } else {
                            mergedResult.push(std);
                        }
                    }

                    // Append any additional models unique to the extended catalog
                    for (const remaining of extendedMap.values()) {
                        mergedResult.push(remaining);
                    }

                    return { models: mergedResult, complete: valid && completeCatalog(res, json) };
                }
            }
        } catch {
            // Best effort fallback: ignore /user/models failure and keep standard models
        }

        return { models: standardModels, complete: false };
    }

    async discoverModels(
        baseUrl: string,
        apiKey: string,
        fetchFn: typeof fetch = fetch,
    ): Promise<DiscoveredModelWithCapabilities[]> {
        const standardAdapter = new OpenAICompatibleAdapter();
        const standardModels = await standardAdapter.discoverModels(
            baseUrl,
            apiKey,
            fetchFn,
        );
        const catalog = await this.enrichWithUserModels(
            baseUrl,
            apiKey,
            standardModels,
            fetchFn,
        );
        return catalog.models;
    }
}

/**
 * Resolve provider capability adapter by discovery mode, baseUrl hints,
 * or observed /models metadata with explicit discriminator. Never blind-probes /user/models.
 */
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

    // Auto mode: check baseUrl hint or explicit cliproxy metadata discriminator
    if (baseUrl && hasCLIProxyDiscriminator(baseUrl, observedModels)) {
        return new CLIProxyAPIHomeAdapter();
    }

    return new OpenAICompatibleAdapter();
}

/**
 * High-level model discovery: Auto is /models-first.
 * Only explicit CLIProxy discriminator metadata or URL hint triggers /user/models enrichment.
 * Explicit mode (options.discoveryMode === 'cliproxyapi') serves as fallback for local non-descriptive hosts.
 */
export interface ProviderCatalog {
    extended?: boolean;
    models: DiscoveredModelWithCapabilities[];
    complete: boolean;
}

export async function discoverProviderCatalog(
    baseUrl: string,
    apiKey: string,
    options?: {
        discoveryMode?: DiscoveryMode;
        fetchFn?: typeof fetch;
    },
): Promise<ProviderCatalog> {
    const mode = options?.discoveryMode ?? "auto";
    // Standard /models is fetched first
    const standard = await new OpenAICompatibleAdapter().discoverCatalog(
        baseUrl,
        apiKey,
        options?.fetchFn,
    );

    if (!standard.complete) return standard;
    const standardModels = standard.models;
    if (
        mode === "cliproxyapi" ||
        (mode === "auto" && hasCLIProxyDiscriminator(baseUrl, standardModels))
    ) {
        const catalog = await new CLIProxyAPIHomeAdapter().enrichWithUserModels(
            baseUrl,
            apiKey,
            standardModels,
            options?.fetchFn,
        );
        catalog.extended = true;
        return catalog;
    }

    return standard;
}

export async function discoverProviderModels(
    ...args: Parameters<typeof discoverProviderCatalog>
) {
    return (await discoverProviderCatalog(...args)).models;
}
