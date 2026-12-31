export const day = 86_400_000;
export const sources = ["modelsDev", "liteLLM"] as const;
export type Source = typeof sources[number];

// Official roots missing from Models.dev, or alternate protocol roots.
const origins: Record<string, string> = {
    "https://api.openai.com/v1": "openai", "https://api.anthropic.com/v1": "anthropic",
    "https://api.deepseek.com": "deepseek", "https://api.deepseek.com/v1": "deepseek",
    "https://api.deepseek.com/anthropic": "deepseek", "https://openrouter.ai/api/v1": "openrouter",
    "https://generativelanguage.googleapis.com/v1beta": "google", "https://generativelanguage.googleapis.com/v1": "google",
    "https://generativelanguage.googleapis.com/v1beta/openai": "google",
};
const publishers = ["openai", "anthropic", "google", "deepseek", "mistral", "xai", "cohere", "zai", "moonshotai", "alibaba"];

export function isPublisher(provider: string, canonical: unknown) {
    const publisher = typeof canonical === "string" && canonical.split("/", 1)[0];
    return publisher ? publisher === provider : publishers.includes(provider);
}

export function put<T>(
    map: Map<string, T | null>,
    key: string,
    value: T,
    same: (a: T, b: T) => boolean = Object.is,
) {
    if (!map.has(key)) map.set(key, value);
    else {
        const existing = map.get(key);
        if (existing !== null && existing !== undefined && !same(existing, value)) map.set(key, null);
    }
}

export class IdentityIndex<T extends { reference: string }> {
    readonly qualified = new Map<string, T | null>();
    readonly bare = new Map<string, T | null>();
    readonly #same: (a: T, b: T) => boolean;

    constructor(same: (a: T, b: T) => boolean = Object.is) {
        this.#same = same;
    }

    add(id: string, publisher: boolean, entry: T) {
        put(this.qualified, entry.reference, entry, this.#same);
        if (publisher) put(this.bare, id, entry, this.#same);
    }
}

interface Snapshot {
    endpoints: Map<string, string | null>;
    updatedAt: number;
}

/** No fuzzy fallback from a known endpoint or a publisher-qualified request. */
export function match<T extends { reference: string }>(catalogs: ReadonlyMap<Source, Snapshot & IdentityIndex<T>>,
    root: string, id: string, now: number) {
    const dev = catalogs.get("modelsDev");
    const provider = Object.hasOwn(origins, root) ? origins[root] : dev && now - dev.updatedAt <= 30 * day ? dev.endpoints.get(root) : undefined;
    if (provider === null) return;
    const qualified = provider ? `${provider}/${id}` : id.includes("/") ? id : undefined;
    let first: T | undefined;
    let second: T | undefined;
    for (const source of sources) {
        const catalog = catalogs.get(source);
        if (!catalog || now - catalog.updatedAt > 30 * day) continue;
        const entry = qualified ? catalog.qualified.get(qualified) : catalog.bare.get(id);
        if (entry === null) return;
        if (!entry) continue;
        if (first && first.reference !== entry.reference) return;
        if (first) second = entry;
        else first = entry;
    }
    if (first) return { first, second };
}
