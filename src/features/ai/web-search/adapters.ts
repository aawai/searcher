import type { SourceCitation, WebSearchProviderType } from "../types.ts";
import { redactSensitiveData } from "../provider-adapter.ts";
import type {
    ResolvedExternalWebSearchConfig,
    WebSearchAdapter,
    WebSearchAdapterOptions,
    WebSearchExecutionResult,
} from "./types.ts";

export const WEB_SEARCH_DEFAULT_MAX_RESULTS = 8;
export const WEB_SEARCH_DEFAULT_TIMEOUT_MS = 10_000;

const BRAVE_SEARCH_ENDPOINT = "https://api.search.brave.com/res/v1/web/search";
const SERPER_SEARCH_ENDPOINT = "https://google.serper.dev/search";
const GOOGLE_CSE_ENDPOINT = "https://www.googleapis.com/customsearch/v1";

function isRecord(value: unknown): value is Record<string, unknown> {
    return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function sanitizeErrorText(text: string, secret?: string): string {
    let cleaned = redactSensitiveData(text, secret);
    if (secret && secret.trim().length > 0) {
        const trimmed = secret.trim();
        cleaned = cleaned
            .replaceAll(encodeURIComponent(trimmed), "[REDACTED]")
            .replaceAll(trimmed, "[REDACTED]");
    }
    return cleaned.replace(/([?&]key=)[^&\s]+/gi, "$1[REDACTED]");
}

/**
 * Validate admin-configured SearXNG base URL.
 * Allows http(s) including Docker/LAN hosts and subpath prefixes,
 * while rejecting credentials, query strings, and hash fragments.
 */
export function validateSearxngBaseUrl(rawUrl: string): string {
    const trimmed = rawUrl.trim();
    if (!trimmed) {
        throw new Error("SearXNG 服务地址不能为空");
    }
    let parsed: URL;
    try {
        parsed = new URL(trimmed);
    } catch {
        throw new Error("SearXNG 服务地址必须是合法的 HTTP(S) 链接");
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        throw new Error("SearXNG 服务地址仅支持 HTTP 或 HTTPS 协议");
    }
    if (parsed.username || parsed.password || parsed.search || parsed.hash) {
        throw new Error(
            "SearXNG 服务地址不能包含账号密码、查询参数或锚点",
        );
    }
    return parsed.href.replace(/\/+$/, "");
}

/**
 * Build SearXNG JSON search URL while preserving any subpath prefix on baseUrl.
 */
export function buildSearxngSearchUrl(baseUrl: string, query: string): string {
    const normalized = baseUrl.trim().replace(/\/+$/, "");
    const endpoint = normalized.endsWith("/search")
        ? normalized
        : `${normalized}/search`;
    const url = new URL(endpoint);
    url.searchParams.set("q", query);
    url.searchParams.set("format", "json");
    return url.toString();
}

function createCombinedSignal(
    timeoutMs: number,
    outerSignal?: AbortSignal,
): { signal: AbortSignal; cleanup: () => void } {
    const controller = new AbortController();
    const timer = setTimeout(() => {
        controller.abort(new DOMException("联网搜索请求超时", "TimeoutError"));
    }, timeoutMs);

    const onOuterAbort = () => {
        controller.abort(outerSignal?.reason);
    };
    if (outerSignal) {
        if (outerSignal.aborted) {
            clearTimeout(timer);
            controller.abort(outerSignal.reason);
        } else {
            outerSignal.addEventListener("abort", onOuterAbort, { once: true });
        }
    }

    return {
        signal: controller.signal,
        cleanup: () => {
            clearTimeout(timer);
            if (outerSignal) {
                outerSignal.removeEventListener("abort", onOuterAbort);
            }
        },
    };
}

async function fetchJsonSafely(
    url: string,
    init: RequestInit,
    options: WebSearchAdapterOptions,
    secret?: string,
): Promise<{ status: number; ok: boolean; data: unknown; rawText: string }> {
    const { signal, cleanup } = createCombinedSignal(
        options.timeoutMs,
        options.signal,
    );
    try {
        const resp = await options.fetchFn(url, {
            ...init,
            redirect: "error",
            signal,
        });
        const rawText = await resp.text().catch(() => "");
        if (resp.status >= 300 && resp.status < 400) {
            throw new Error(
                "搜索服务返回重定向，已拒绝重定向以保护凭据安全",
            );
        }
        let data: unknown = null;
        if (rawText) {
            try {
                data = JSON.parse(rawText);
            } catch {
                data = null;
            }
        }
        return { status: resp.status, ok: resp.ok, data, rawText };
    } catch (err: unknown) {
        if (err instanceof TypeError && /redirect/i.test(err.message)) {
            throw new Error(
                "搜索服务返回重定向，已拒绝重定向以保护凭据安全",
            );
        }
        if (
            (err instanceof DOMException && err.name === "TimeoutError") ||
            (signal.aborted &&
                signal.reason instanceof DOMException &&
                signal.reason.name === "TimeoutError")
        ) {
            throw new Error("联网搜索请求超时，请检查搜索服务网络与响应速度");
        }
        if (options.signal?.aborted) {
            throw new Error("联网搜索请求已取消");
        }
        const message = err instanceof Error ? err.message : String(err);
        throw new Error(sanitizeErrorText(message, secret));
    } finally {
        cleanup();
    }
}

function formatHttpError(
    providerLabel: string,
    status: number,
    rawText: string,
    secret?: string,
    extraHint?: string,
): Error {
    if (extraHint) {
        return new Error(extraHint);
    }
    if (status === 401 || status === 403) {
        return new Error(
            `${providerLabel} 认证失败（状态码 ${status}），请检查 API Key 或权限配置`,
        );
    }
    if (status === 429) {
        return new Error(
            `${providerLabel} 请求过于频繁或额度不足（状态码 429）`,
        );
    }
    const detail = sanitizeErrorText(rawText.slice(0, 160).trim(), secret);
    return new Error(
        detail
            ? `${providerLabel} 请求失败（状态码 ${status}）：${detail}`
            : `${providerLabel} 请求失败（状态码 ${status}）`,
    );
}

const searxngAdapter: WebSearchAdapter = {
    providerType: "searxng",
    async search(query, config, options) {
        if (!config.baseUrl) {
            throw new Error("未配置 SearXNG 服务地址");
        }
        const searchUrl = buildSearxngSearchUrl(config.baseUrl, query);
        const headers: Record<string, string> = {
            "Accept": "application/json",
            "User-Agent": "Searcher-AI/1.0",
        };
        if (config.apiKey && config.apiKey.trim().length > 0) {
            headers["Authorization"] = `Bearer ${config.apiKey.trim()}`;
        }

        const resp = await fetchJsonSafely(
            searchUrl,
            { method: "GET", headers },
            options,
            config.apiKey,
        );
        if (!resp.ok) {
            if (resp.status === 403) {
                throw new Error(
                    "SearXNG 拒绝 JSON 请求（403），请确认实例 settings.yml 已启用 json 输出格式",
                );
            }
            throw formatHttpError("SearXNG", resp.status, resp.rawText, config.apiKey);
        }

        const rawResults = isRecord(resp.data) && Array.isArray(resp.data.results)
            ? resp.data.results
            : [];
        return rawResults.slice(0, options.maxResults).map((item) => {
            const record = isRecord(item) ? item : {};
            return {
                title: typeof record.title === "string" && record.title.trim()
                    ? record.title.trim()
                    : "无标题网页",
                url: typeof record.url === "string" ? record.url.trim() : "",
                content: typeof record.content === "string"
                    ? record.content.trim()
                    : typeof record.snippet === "string"
                    ? record.snippet.trim()
                    : "",
            };
        });
    },
};

const braveAdapter: WebSearchAdapter = {
    providerType: "brave",
    async search(query, config, options) {
        if (!config.apiKey || !config.apiKey.trim()) {
            throw new Error("未配置 Brave Search API Key");
        }
        const url = new URL(BRAVE_SEARCH_ENDPOINT);
        url.searchParams.set("q", query);
        url.searchParams.set("count", String(options.maxResults));

        const resp = await fetchJsonSafely(
            url.toString(),
            {
                method: "GET",
                headers: {
                    "Accept": "application/json",
                    "X-Subscription-Token": config.apiKey.trim(),
                },
            },
            options,
            config.apiKey,
        );
        if (!resp.ok) {
            throw formatHttpError(
                "Brave Search",
                resp.status,
                resp.rawText,
                config.apiKey,
            );
        }

        const web = isRecord(resp.data) && isRecord(resp.data.web)
            ? resp.data.web
            : null;
        const rawResults = web && Array.isArray(web.results) ? web.results : [];
        return rawResults.slice(0, options.maxResults).map((item) => {
            const record = isRecord(item) ? item : {};
            return {
                title: typeof record.title === "string" && record.title.trim()
                    ? record.title.trim()
                    : "无标题网页",
                url: typeof record.url === "string" ? record.url.trim() : "",
                content: typeof record.description === "string"
                    ? record.description.trim()
                    : "",
            };
        });
    },
};

const serperAdapter: WebSearchAdapter = {
    providerType: "serper",
    async search(query, config, options) {
        if (!config.apiKey || !config.apiKey.trim()) {
            throw new Error("未配置 Serper API Key");
        }
        const resp = await fetchJsonSafely(
            SERPER_SEARCH_ENDPOINT,
            {
                method: "POST",
                headers: {
                    "Accept": "application/json",
                    "Content-Type": "application/json",
                    "X-API-KEY": config.apiKey.trim(),
                },
                body: JSON.stringify({ q: query, num: options.maxResults }),
            },
            options,
            config.apiKey,
        );
        if (!resp.ok) {
            throw formatHttpError(
                "Serper",
                resp.status,
                resp.rawText,
                config.apiKey,
            );
        }

        const rawResults = isRecord(resp.data) && Array.isArray(resp.data.organic)
            ? resp.data.organic
            : [];
        return rawResults.slice(0, options.maxResults).map((item) => {
            const record = isRecord(item) ? item : {};
            return {
                title: typeof record.title === "string" && record.title.trim()
                    ? record.title.trim()
                    : "无标题网页",
                url: typeof record.link === "string" ? record.link.trim() : "",
                content: typeof record.snippet === "string"
                    ? record.snippet.trim()
                    : "",
            };
        });
    },
};

const googleCseAdapter: WebSearchAdapter = {
    providerType: "google_cse",
    async search(query, config, options) {
        if (!config.apiKey || !config.apiKey.trim()) {
            throw new Error("未配置 Google Custom Search API Key");
        }
        if (!config.googleCseCx || !config.googleCseCx.trim()) {
            throw new Error("未配置 Google Custom Search 搜索引擎 ID（CX）");
        }
        const url = new URL(GOOGLE_CSE_ENDPOINT);
        url.searchParams.set("key", config.apiKey.trim());
        url.searchParams.set("cx", config.googleCseCx.trim());
        url.searchParams.set("q", query);
        url.searchParams.set("num", String(Math.min(options.maxResults, 10)));

        const resp = await fetchJsonSafely(
            url.toString(),
            {
                method: "GET",
                headers: {
                    "Accept": "application/json",
                },
            },
            options,
            config.apiKey,
        );
        if (!resp.ok) {
            throw formatHttpError(
                "Google Custom Search",
                resp.status,
                resp.rawText,
                config.apiKey,
            );
        }

        const rawResults = isRecord(resp.data) && Array.isArray(resp.data.items)
            ? resp.data.items
            : [];
        return rawResults.slice(0, options.maxResults).map((item) => {
            const record = isRecord(item) ? item : {};
            return {
                title: typeof record.title === "string" && record.title.trim()
                    ? record.title.trim()
                    : "无标题网页",
                url: typeof record.link === "string" ? record.link.trim() : "",
                content: typeof record.snippet === "string"
                    ? record.snippet.trim()
                    : "",
            };
        });
    },
};

const ADAPTERS: Readonly<Record<WebSearchProviderType, WebSearchAdapter>> = {
    searxng: searxngAdapter,
    brave: braveAdapter,
    serper: serperAdapter,
    google_cse: googleCseAdapter,
};

export function getWebSearchAdapter(
    providerType: WebSearchProviderType,
): WebSearchAdapter {
    return ADAPTERS[providerType];
}

export async function executeExternalWebSearch(
    config: ResolvedExternalWebSearchConfig,
    query: string,
    options?: {
        fetchFn?: typeof fetch;
        signal?: AbortSignal;
        maxResults?: number;
        timeoutMs?: number;
    },
): Promise<WebSearchExecutionResult> {
    const trimmedQuery = query.trim();
    if (!trimmedQuery) {
        return { results: [], sources: [] };
    }
    const adapter = getWebSearchAdapter(config.providerType);
    const maxResults = options?.maxResults ?? WEB_SEARCH_DEFAULT_MAX_RESULTS;
    const rawItems = await adapter.search(trimmedQuery, config, {
        maxResults,
        timeoutMs: options?.timeoutMs ?? WEB_SEARCH_DEFAULT_TIMEOUT_MS,
        fetchFn: options?.fetchFn ?? fetch,
        signal: options?.signal,
    });
    const results = rawItems
        .filter((item) => item.url.length > 0)
        .slice(0, maxResults);
    const sources: SourceCitation[] = results.map((r) => ({
        type: "web",
        title: r.title,
        url: r.url,
        snippet: r.content.slice(0, 200),
    }));
    return { results, sources };
}
