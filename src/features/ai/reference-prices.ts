import { readFile, rename, rm, writeFile } from "node:fs/promises";
import { logger } from "@logger";
import type { PriceSnapshot } from "@shared/ai/pricing.ts";
import { catalogReader } from "./provider-catalog-pages.ts";
import { parseReferenceRates } from "./reference-rates.ts";

const urls = {
    modelsDev: "https://models.dev/api.json?type=all",
    liteLLM: "https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json",
};
const sources = ["modelsDev", "liteLLM"] as const;
type Source = keyof typeof urls;
type Quote = Omit<PriceSnapshot, "version">;
const day = 86_400_000;
// Official roots missing from Models.dev, or alternate protocol roots.
const origins: Record<string, string> = {
    "https://api.openai.com/v1": "openai", "https://api.anthropic.com/v1": "anthropic",
    "https://api.deepseek.com": "deepseek", "https://api.deepseek.com/v1": "deepseek",
    "https://api.deepseek.com/anthropic": "deepseek", "https://openrouter.ai/api/v1": "openrouter",
    "https://generativelanguage.googleapis.com/v1beta": "google", "https://generativelanguage.googleapis.com/v1": "google",
    "https://generativelanguage.googleapis.com/v1beta/openai": "google",
};
// Fallback for catalogs without canonical publisher metadata. Never promote a reseller by name alone.
const publishers = ["openai", "anthropic", "google", "deepseek", "mistral", "xai", "cohere", "zai", "moonshotai", "alibaba"];
interface Catalog {
    qualified: Map<string, Quote | null>;
    bare: Map<string, Quote | null>;
    endpoints: Map<string, string | null>;
    updatedAt: number;
}
type Fields = Record<string, unknown>;
function record(value: unknown) {
    return value && typeof value === "object" && !Array.isArray(value) ? value as Fields : undefined;
}
function put<T>(map: Map<string, T | null>, key: string, value: T) {
    if (!map.has(key)) map.set(key, value);
    else if (map.get(key) !== value) map.set(key, null);
}

// Keep the source fields needed to revalidate and reprice on restart, not model descriptions or capabilities.
function index(source: Source, data: unknown, updatedAt: number, compact = false) {
    const catalog: Catalog = { qualified: new Map(), bare: new Map(), endpoints: new Map(), updatedAt };
    const saved: Fields = Object.create(null);
    const dev = source === "modelsDev";
    function add(provider: string, id: string, cost: Fields, canonical?: string) {
        const rates = parseReferenceRates(source, cost);
        if (!rates) return false;
        const reference = `${provider}/${id}`;
        const quote: Quote = { source, kind: "metered", currency: "USD", unit: dev ? "1M" : "token",
            updatedAt, citation: urls[source], reference, ...rates };
        put(catalog.qualified, reference, quote);
        const publisher = canonical?.split("/", 1)[0];
        if (publisher ? publisher === provider : publishers.includes(provider)) put(catalog.bare, id, quote);
        return true;
    }
    for (const [key, value] of Object.entries(record(data) ?? {})) {
        const row = record(value);
        if (!key || !row) continue;
        if (dev) {
            const api = typeof row.api === "string" && row.api.startsWith("https://") ? row.api.replace(/\/+$/, "") : undefined;
            if (api) put(catalog.endpoints, api, key);
            const models: Fields = Object.create(null);
            for (const [id, value] of Object.entries(record(row.models) ?? {})) {
                const model = record(value);
                const cost = record(model?.cost);
                const canonical = typeof model?.canonical_model_id === "string" ? model.canonical_model_id : undefined;
                if (id && cost && add(key, id, cost, canonical) && compact) models[id] = { cost, canonical_model_id: canonical };
            }
            if (compact) saved[key] = { api, models };
        } else if (typeof row.litellm_provider === "string" && row.litellm_provider) {
            const name = row.litellm_provider;
            const id = key.startsWith(`${name}/`) ? key.slice(name.length + 1) : key;
            if (id && add(name === "gemini" ? "google" : name, id, row) && compact) {
                saved[key] = Object.fromEntries(Object.entries(row).filter(([field]) => field === "litellm_provider" || field === "max_input_tokens" || field.includes("pricing") || field.includes("cost")));
            }
        }
    }
    if (!catalog.qualified.size) throw new Error("Empty pricing catalog");
    return { catalog, saved };
}

export class ReferencePrices {
    private readonly catalogs = new Map<Source, Catalog>();

    lookup(root: string, id: string) {
        const now = Date.now();
        const dev = this.catalogs.get("modelsDev");
        const provider = origins[root] ?? (dev && now - dev.updatedAt <= 30 * day ? dev.endpoints.get(root) : undefined);
        if (provider === null) return;
        let selected: Quote | undefined;
        for (const source of sources) {
            const catalog = this.catalogs.get(source);
            if (!catalog || now - catalog.updatedAt > 30 * day) continue;
            const quote = provider ? catalog.qualified.get(`${provider}/${id}`)
                : id.includes("/") ? catalog.qualified.get(id) : catalog.bare.get(id);
            if (quote === null) return;
            if (!quote) continue;
            if (selected && selected.reference !== quote.reference) return;
            selected ??= quote;
        }
        return selected && now - selected.updatedAt > 7 * day ? { ...selected, stale: true } : selected;
    }

    async load(dbPath: string) {
        if (dbPath === ":memory:") return;
        await Promise.all(sources.map(async (source) => {
            try {
                const saved = JSON.parse(await readFile(`${dbPath}.${source}.json`, "utf8"));
                if (Number.isSafeInteger(saved.updatedAt) && saved.updatedAt > 0 && saved.updatedAt <= Date.now())
                    this.catalogs.set(source, index(source, saved.data, saved.updatedAt).catalog);
            } catch (error) {
                if ((error as NodeJS.ErrnoException).code !== "ENOENT") logger.warn({ source }, "AI 参考价缓存不可用");
            }
        }));
    }

    async refresh(dbPath: string, fetchFn = fetch) {
        const changes = await Promise.all(sources.map(async (source) => {
            const previous = this.catalogs.get(source);
            if (previous && Date.now() - previous.updatedAt < day) return;
            const file = dbPath === ":memory:" ? null : `${dbPath}.${source}.json`;
            try {
                const { data } = await catalogReader(fetchFn, {}, 20_000)(urls[source]);
                const updatedAt = Date.now();
                const { catalog, saved } = index(source, data, updatedAt, !!file);
                // A syntactically valid but truncated publication must not evict a healthy catalog.
                if (previous && catalog.qualified.size * 2 < previous.qualified.size) throw new Error("Incomplete pricing catalog");
                if (file) {
                    const temp = `${file}.${process.pid}.tmp`;
                    try {
                        await writeFile(temp, JSON.stringify({ updatedAt, data: saved }));
                        await rename(temp, file);
                    } catch {
                        await rm(temp, { force: true }).catch(() => logger.warn({ source }, "AI 参考价临时文件清理失败"));
                        logger.warn({ source }, "AI 参考价缓存写入失败，仅更新内存");
                    }
                }
                return { source, catalog };
            } catch {
                logger.warn({ source }, "AI 参考价同步失败，保留已有数据");
            }
        }));
        // Publish together so requests cannot observe a half-refreshed conflict check.
        for (const change of changes) if (change) this.catalogs.set(change.source, change.catalog);
    }
}
export const referencePrices = new ReferencePrices();
