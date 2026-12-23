// src/features/search/adapters.ts
import type { EngineId } from "@shared/engines.ts";

export const SUGGESTION_TIMEOUT_MS = 2500;
export const SUGGESTION_CACHE_TTL_MS = 60_000;
export const SUGGESTION_CACHE_MAX_ENTRIES = 512;

export interface SuggestionCacheOptions {
    ttlMs?: number;
    maxEntries?: number;
    now?: () => number;
}

export class SuggestionCache {
    readonly #entries = new Map<
        string,
        { value: string[]; expiresAt: number }
    >();
    readonly #ttlMs: number;
    readonly #maxEntries: number;
    readonly #now: () => number;

    constructor(options: SuggestionCacheOptions = {}) {
        this.#ttlMs = options.ttlMs ?? SUGGESTION_CACHE_TTL_MS;
        this.#maxEntries = options.maxEntries ?? SUGGESTION_CACHE_MAX_ENTRIES;
        this.#now = options.now ?? (() => Date.now());
    }

    get(key: string): string[] | undefined {
        const entry = this.#entries.get(key);
        if (!entry) return undefined;
        if (this.#now() >= entry.expiresAt) {
            this.#entries.delete(key);
            return undefined;
        }
        this.#entries.delete(key);
        this.#entries.set(key, entry);
        return [...entry.value];
    }

    set(key: string, value: string[]): void {
        if (this.#maxEntries <= 0 || this.#ttlMs <= 0) return;
        this.#entries.delete(key);
        while (this.#entries.size >= this.#maxEntries) {
            const oldest = this.#entries.keys().next().value;
            if (oldest === undefined) break;
            this.#entries.delete(oldest);
        }
        this.#entries.set(key, {
            value: [...value],
            expiresAt: this.#now() + this.#ttlMs,
        });
    }
}

export interface SuggestionAdapterOptions {
    cache?: SuggestionCache;
    timeoutMs?: number;
}

function buildCacheKey(
    engine: EngineId,
    language: string,
    query: string,
): string {
    return `${engine}\0${language}\0${query.trim().toLowerCase()}`;
}

function buildRequestSignal(
    signal: AbortSignal | undefined,
    timeoutMs: number,
): AbortSignal {
    const timeoutSignal = AbortSignal.timeout(timeoutMs);
    return signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
}

export interface SuggestionAdapter {
    fetchSuggestions(
        query: string,
        signal?: AbortSignal,
        language?: string,
    ): Promise<string[]>;
}

export class GoogleSuggestionAdapter implements SuggestionAdapter {
    readonly #cache: SuggestionCache;
    readonly #timeoutMs: number;

    constructor(options: SuggestionAdapterOptions = {}) {
        this.#cache = options.cache ?? new SuggestionCache();
        this.#timeoutMs = options.timeoutMs ?? SUGGESTION_TIMEOUT_MS;
    }

    async fetchSuggestions(
        query: string,
        signal?: AbortSignal,
        language = "zh-CN",
    ): Promise<string[]> {
        const trimmed = query.trim();
        if (!trimmed) return [];
        const cacheKey = buildCacheKey("google", language, trimmed);
        const cached = this.#cache.get(cacheKey);
        if (cached !== undefined) return cached;
        try {
            const url =
                `https://suggestqueries.google.com/complete/search?client=firefox&q=${
                    encodeURIComponent(trimmed)
                }&hl=${encodeURIComponent(language)}`;
            const response = await fetch(url, {
                signal: buildRequestSignal(signal, this.#timeoutMs),
                headers: {
                    "User-Agent":
                        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
                    "Accept": "application/json, text/javascript, */*",
                    "Accept-Language": language,
                },
            });
            if (!response.ok) return [];
            const data = await response.json();
            if (Array.isArray(data) && Array.isArray(data[1])) {
                const items = (data[1] as unknown[])
                    .filter((item): item is string => typeof item === "string");
                this.#cache.set(cacheKey, items);
                return items;
            }
            return [];
        } catch {
            // Silently degrade on network error, abort, or parse error
            return [];
        }
    }
}

export class BingSuggestionAdapter implements SuggestionAdapter {
    readonly #cache: SuggestionCache;
    readonly #timeoutMs: number;

    constructor(options: SuggestionAdapterOptions = {}) {
        this.#cache = options.cache ?? new SuggestionCache();
        this.#timeoutMs = options.timeoutMs ?? SUGGESTION_TIMEOUT_MS;
    }

    async fetchSuggestions(
        query: string,
        signal?: AbortSignal,
        language = "zh-CN",
    ): Promise<string[]> {
        const trimmed = query.trim();
        if (!trimmed) return [];
        const cacheKey = buildCacheKey("bing", language, trimmed);
        const cached = this.#cache.get(cacheKey);
        if (cached !== undefined) return cached;
        try {
            const url = `https://api.bing.com/osjson.aspx?query=${
                encodeURIComponent(trimmed)
            }&mkt=${encodeURIComponent(language)}`;
            const response = await fetch(url, {
                signal: buildRequestSignal(signal, this.#timeoutMs),
                headers: {
                    "User-Agent":
                        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
                    "Accept": "application/json, text/javascript, */*",
                    "Accept-Language": language,
                },
            });
            if (!response.ok) return [];
            const data = await response.json();
            if (Array.isArray(data) && Array.isArray(data[1])) {
                const items = (data[1] as unknown[])
                    .filter((item): item is string => typeof item === "string");
                this.#cache.set(cacheKey, items);
                return items;
            }
            return [];
        } catch {
            // Silently degrade on network error, abort, or parse error
            return [];
        }
    }
}

export function getSuggestionAdapter(
    engine: EngineId,
): SuggestionAdapter | null {
    switch (engine) {
        case "google":
            return new GoogleSuggestionAdapter();
        case "bing":
            return new BingSuggestionAdapter();
        default:
            return null;
    }
}
