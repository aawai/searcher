import { geminiModelId, type ProviderProtocol } from "@shared/ai/provider-protocol.ts";
import { OpenAIClientError } from "./client.ts";
import { providerFetch } from "./provider-fetch.ts";

type Raw = Record<string, unknown>;
type CatalogReader = (endpoint: string, model?: string) => Promise<{ response: Response; data: unknown }>;
const maxPages = 32;
const maxModels = 5000;
const maxShows = 64;

// One time and decoded-byte budget across pages (including /show). Never put
// upstream-provided URLs, credentials or response bodies in an error message.
export function catalogReader(fetchFn: typeof fetch, headers: Record<string, string>, timeout: number) {
    const signal = AbortSignal.timeout(timeout);
    let remaining = 16 * 1024 * 1024;
    return async (endpoint: string, model?: string) => {
        let response: Response;
        try {
            signal.throwIfAborted();
            response = await providerFetch(fetchFn, endpoint, {
                signal, redirect: "error", credentials: "omit",
                method: model ? "POST" : "GET",
                headers: model ? { ...headers, "Content-Type": "application/json" } : headers,
                body: model ? JSON.stringify({ model }) : undefined,
            });
        } catch (error) {
            if (error instanceof TypeError && /redirect/i.test(error.message))
                throw new OpenAIClientError("已拒绝重定向以防止 API Key 泄露");
            if (signal.aborted || (error instanceof Error && error.name === "TimeoutError"))
                throw new OpenAIClientError("获取模型列表超时");
            throw new OpenAIClientError("无法连接服务商，请检查地址与网络");
        }
        if (!response.ok || !response.body) {
            await response.body?.cancel();
            if (response.status >= 300 && response.status < 400)
                throw new OpenAIClientError("已拒绝重定向以防止 API Key 泄露");
            const reason = [401, 403].includes(response.status) ? "服务商认证或授权失败" : "获取模型列表失败";
            throw new OpenAIClientError(`${reason}（HTTP ${response.status}）`, response.status);
        }
        const decoder = new TextDecoder("utf-8", { fatal: true });
        let text = "";
        try {
            for await (const bytes of response.body) {
                signal.throwIfAborted();
                remaining -= bytes.byteLength;
                if (remaining < 0) throw new OpenAIClientError("模型目录过大");
                text += decoder.decode(bytes, { stream: true });
            }
            return { response, data: JSON.parse(text + decoder.decode()) as unknown };
        } catch (error) {
            if (error instanceof OpenAIClientError) throw error;
            throw new OpenAIClientError(signal.aborted ? "获取模型列表超时" : "模型列表返回结果不是合法的 JSON");
        }
    };
}

function object(value: unknown): Raw | undefined {
    return value && typeof value === "object" && !Array.isArray(value) ? value as Raw : undefined;
}

function modelId(item: Raw, protocol: ProviderProtocol) {
    const value = protocol === "gemini" ? item.name : protocol === "ollama" ? item.name ?? item.model : item.id;
    if (typeof value !== "string" || value.trim() !== value || /\p{Cc}/u.test(value)) return;
    if (protocol !== "gemini") return value;
    return geminiModelId(value);
}

export function normalizeCatalog(raw: unknown, protocol: ProviderProtocol = "openai-compatible", models = new Map<string, Raw>()) {
    const data = object(raw);
    const list = protocol === "openai-compatible" ? data?.data ?? data?.models ?? raw
        : protocol === "anthropic" ? data?.data : data?.models;
    const start = models.size;
    let valid = Array.isArray(list) && list.length > 0 && !data?.error;
    if (Array.isArray(list)) {
        for (const value of list) {
            if (models.size === maxModels) { valid = false; break; }
            const item = object(value);
            const id = item && modelId(item, protocol);
            if (!id || !item || models.has(id)) valid = false;
            else models.set(id, item);
        }
    }
    return { models, valid, added: models.size - start };
}

// Only advance via documented opaque parameters on the original endpoint. A
// link, count mismatch or unfamiliar pagination signal cannot prove absence.
function pageState(response: Response, raw: unknown, protocol: ProviderProtocol) {
    const data = object(raw) ?? {};
    let valid = response.status === 200 && !response.headers.has("content-range") &&
        !/\brel\s*=\s*(?:"[^"]*\bnext\b|next\b)/i.test(response.headers.get("link") ?? "");
    let cursor: string | undefined;
    let total: number | undefined;
    let pages: number | undefined;
    let more: boolean | undefined;
    const headerCount = (name: string) => {
        const value = response.headers.get(name);
        if (value === null) return undefined;
        if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) valid = false;
        return Number(value);
    };
    total = headerCount("x-total-count");
    pages = headerCount("x-total-pages");
    if (response.headers.get("x-next-page") || response.headers.get("x-next-cursor") ||
        response.headers.get("x-next-page-token") || /^(true|1)$/i.test(response.headers.get("x-has-more") ?? "")) valid = false;
    for (const info of [data, data.pagination, data.meta, data.links, data.pageInfo, data.page_info, object(data.meta)?.pagination]) {
        const page = object(info);
        if (!page) continue;
        if (page.next || page.next_page || page.nextPage || page.truncated ||
            page.partial || page.complete === false || page.incomplete || page.next_url || page.nextUrl ||
            page.next_page_url || page.nextPageUrl || page.continuation_token || page.continuationToken || page.next_token || page.nextToken) valid = false;
        for (const count of [page.total, page.total_count, page.totalCount]) {
            if (count === undefined) continue;
            if (typeof count !== "number" || !Number.isSafeInteger(count) || (total !== undefined && total !== count)) valid = false;
            else total = count;
        }
        for (const n of [page.total_pages, page.totalPages]) {
            if (n === undefined) continue;
            if (typeof n !== "number" || !Number.isSafeInteger(n) || (pages !== undefined && pages !== n)) valid = false;
            else pages = n;
        }
        for (const flag of [page.has_more, page.hasMore, page.has_next, page.hasNext, page.has_next_page, page.hasNextPage]) {
            if (flag === undefined) continue;
            if (typeof flag !== "boolean" || (more !== undefined && more !== flag)) valid = false;
            else more = flag;
        }
        for (const [key, param] of [["nextPageToken", "pageToken"], ["next_page_token", "page_token"], ["next_cursor", "cursor"], ["nextCursor", "cursor"]] as const) {
            const token = page[key];
            if (token == null || token === "") continue;
            if (typeof token !== "string" || token.length > 4096 || cursor ||
                (protocol !== "openai-compatible" && !(protocol === "gemini" && key === "nextPageToken"))) valid = false;
            else cursor = `${param}=${encodeURIComponent(token)}`;
        }
    }
    if (more && !cursor && (protocol === "anthropic" || protocol === "openai-compatible") &&
        typeof data.last_id === "string" && data.last_id && data.last_id.length <= 4096)
        cursor = `${protocol === "anthropic" ? "after_id" : "after"}=${encodeURIComponent(data.last_id)}`;
    if (more !== undefined && more !== Boolean(cursor)) valid = false;
    return { valid, cursor, total, pages };
}

export async function readCatalog(endpoint: string, protocol: ProviderProtocol, read: CatalogReader) {
    const models = new Map<string, Raw>();
    const seen = new Set<string>();
    let url = endpoint;
    let complete = false;
    let total: number | undefined;
    let pages: number | undefined;
    for (let page = 1; page <= maxPages; page++) {
        try {
            const { response, data } = await read(url);
            const entries = normalizeCatalog(data, protocol, models);
            if (!entries.added) break;
            if (protocol === "anthropic" && typeof object(data)?.has_more !== "boolean") break;
            const state = pageState(response, data, protocol);
            if (!state.valid || !entries.valid || (state.total !== undefined && total !== undefined && total !== state.total) ||
                (state.pages !== undefined && pages !== undefined && pages !== state.pages)) break;
            total ??= state.total;
            pages ??= state.pages;
            if (!state.cursor) {
                complete = (total === undefined || total === models.size) && (pages === undefined || pages === page);
                break;
            }
            if (seen.has(state.cursor) || models.size >= maxModels) break;
            seen.add(state.cursor);
            url = endpoint + (endpoint.includes("?") ? "&" : "?") + state.cursor;
        } catch (error) {
            if (!models.size || (error instanceof OpenAIClientError && [401, 403].includes(error.statusCode ?? 0))) throw error;
            break;
        }
    }
    if (!models.size) throw new OpenAIClientError("服务商未返回可用的模型列表");
    if (protocol === "ollama") {
        let count = 0;
        for (const [model, item] of models) {
            if (Array.isArray(item.capabilities)) continue;
            if (++count > maxShows) { complete = false; break; }
            try {
                const { data, response } = await read(endpoint.replace(/\/tags$/, "/show"), model);
                const show = object(data);
                if (!Array.isArray(show?.capabilities) || response.status !== 200) { complete = false; continue; }
                item.capabilities = show.capabilities;
                item.model_info ??= show.model_info;
            } catch (error) {
                if (error instanceof OpenAIClientError && [401, 403].includes(error.statusCode ?? 0)) throw error;
                complete = false;
                break;
            }
        }
    }
    return { models, complete };
}
