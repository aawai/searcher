import { readFile, rename, rm, writeFile } from "node:fs/promises";
import { isDeepStrictEqual } from "node:util";
import * as v from "valibot";
import { logger } from "@logger";
import { CANONICAL_REASONING_EFFORTS } from "../../shared/ai/model-capabilities.ts";
import type { PriceSnapshot } from "../../shared/ai/pricing.ts";
import { catalogReader } from "./provider-catalog-pages.ts";
import { parseCapabilities, type Profile } from "./reference-capabilities.ts";
import { day, IdentityIndex, isPublisher, put, sources, type Source } from "./reference-matching.ts";
import { parseReferenceRates, type Rates } from "./reference-rates.ts";

const urls = {
    modelsDev: "https://models.dev/api.json?type=all",
    liteLLM: "https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json",
};
type Quote = Omit<PriceSnapshot, "version"> & { reference: string };
type Row = Record<string, unknown>;
function record(value: unknown): value is Row {
    return !!value && typeof value === "object" && !Array.isArray(value);
}

// Only normalized prices and capabilities are persisted. Never pass arbitrary source fields through to disk.
const positive = v.pipe(v.number(), v.safeInteger(), v.minValue(1));
const decimal = v.pipe(v.string(), v.regex(/^\d{1,12}(?:\.\d{1,18})?$/));
const prices = v.pipe(v.object({ input: decimal, output: decimal, read: v.optional(decimal), write: v.optional(decimal) }),
    v.check(p => Number(p.input) > 0 || Number(p.output) > 0));
const rates = v.object({ prices, rules: v.optional(v.pipe(v.array(v.object({ above: positive, prices })), v.maxLength(64))),
    maxPricedInput: v.optional(positive), partial: v.optional(v.boolean()) });
const flag = v.optional(v.boolean());
const values = v.object({ chat: flag, vision: flag, tools: flag, reasoning: flag,
    levels: v.optional(v.array(v.picklist(CANONICAL_REASONING_EFFORTS))), contextWindow: v.optional(positive),
    maxInputTokens: v.optional(positive), maxOutputTokens: v.optional(positive) });
const identity = v.pipe(v.string(), v.nonEmpty());
const metadata = { updatedAt: positive,
    endpoints: v.array(v.tuple([identity, v.nullable(identity)])) };
const keyFields = { provider: identity, id: identity, publisher: v.boolean() };
const priceSnapshot = v.object({ ...metadata, rows: v.array(v.object({ ...keyFields, rates: v.optional(rates) })) });
const profileSnapshot = v.object({ ...metadata, rows: v.array(v.object({ ...keyFields, rawId: v.optional(identity), values })) });

interface Entry {
    provider: string;
    id: string;
    rawId?: string;
    publisher: boolean;
    rates?: Rates;
    values: Profile["values"];
}

class Catalog<T extends { reference: string }> extends IdentityIndex<T> {
    readonly updatedAt: number;
    readonly endpoints: Map<string, string | null>;
    readonly rows: Entry[];
    evidenceCount = 0;

    constructor(updatedAt: number, endpoints: Map<string, string | null>, rows: Entry[], same?: (a: T, b: T) => boolean) {
        super(same);
        this.updatedAt = updatedAt;
        this.endpoints = endpoints;
        this.rows = rows;
    }
}

const sameQuote = (a: Quote, b: Quote) => a.reference === b.reference && isDeepStrictEqual(a, b);
const sameProfile = (a: Profile, b: Profile) => a.reference === b.reference && isDeepStrictEqual(a.values, b.values);

function addPrice(catalog: Catalog<Quote>, source: Source, { provider, id, publisher, rates }: Omit<Entry, "values">) {
    if (rates) catalog.add(id, publisher, { source, kind: "metered", currency: "USD", unit: source === "modelsDev" ? "1M" : "token",
        updatedAt: catalog.updatedAt, citation: urls[source], reference: `${provider}/${id}`, ...rates });
}

function addProfile(catalog: Catalog<Profile>, source: Source, { provider, id, publisher, rawId, values }: Entry) {
    // Even rows with no usable fields can make a bare ID ambiguous.
    catalog.add(id, publisher, { source, updatedAt: catalog.updatedAt, reference: `${provider}/${id}`, rawId: rawId ?? id, values });
    if (Object.keys(values).length) catalog.evidenceCount++;
}

function index(source: Source, data: unknown, updatedAt: number, legacy = false, save = false) {
    if (!record(data)) throw new Error("Invalid catalog");
    const endpoints = new Map<string, string | null>();
    const rows: Entry[] = [];
    const quotes = new Catalog<Quote>(updatedAt, endpoints, rows, sameQuote);
    const profiles = new Catalog<Profile>(updatedAt, endpoints, rows, sameProfile);
    const dev = source === "modelsDev";
    function add(provider: string, id: string, row: Row, rawId = id) {
        const cost = dev ? row.cost : row;
        const entry: Entry = { provider, id, publisher: isPublisher(provider, dev ? row.canonical_model_id : undefined),
            rates: record(cost) ? parseReferenceRates(source, cost) : undefined,
            values: legacy ? {} : parseCapabilities(source, row) };
        if (rawId !== id) entry.rawId = rawId;
        addPrice(quotes, source, entry);
        if (!legacy) addProfile(profiles, source, entry);
        if (save) rows.push(entry);
    }
    for (const [key, row] of Object.entries(data)) {
        if (!key || !record(row)) continue;
        if (dev) {
            if (typeof row.api === "string" && row.api.startsWith("https://")) put(endpoints, row.api.replace(/\/+$/, ""), key);
            if (record(row.models)) for (const [id, model] of Object.entries(row.models)) {
                if (id && record(model)) add(key, id, model);
            }
        } else if (typeof row.litellm_provider === "string" && row.litellm_provider) {
            const name = row.litellm_provider;
            const id = key.startsWith(`${name}/`) ? key.slice(name.length + 1) : key;
            if (id) add(name === "gemini" ? "google" : name, id, row, key);
        }
    }
    return { quotes, profiles };
}

function restore(source: Source, saved: Row) {
    if (saved.version === undefined) {
        const updatedAt = v.parse(positive, saved.updatedAt);
        if (updatedAt > Date.now()) throw new Error("Invalid timestamp");
        const { quotes } = index(source, saved.data, updatedAt, true, true);
        return { quotes, profiles: undefined };
    }
    if (saved.source !== source || (saved.version !== 2 && saved.version !== 3)) throw new Error("Invalid cache format");
    // Parse each projection separately so a damaged field cannot invalidate the other side.
    const price = v.safeParse(priceSnapshot, saved.version === 2 ? saved : saved.quotes);
    const profile = v.safeParse(profileSnapshot, saved.version === 2 ? saved : saved.profiles);
    let quotes: Catalog<Quote> | undefined;
    let profiles: Catalog<Profile> | undefined;
    if (price.success && price.output.updatedAt <= Date.now()) {
        const { updatedAt, endpoints, rows } = price.output;
        quotes = new Catalog<Quote>(updatedAt, new Map(endpoints), [], sameQuote);
        for (const row of rows) if (row.rates) {
            addPrice(quotes, source, row);
            quotes.rows.push({ ...row, values: {} });
        }
    }
    if (profile.success && profile.output.updatedAt <= Date.now()) {
        const { updatedAt, endpoints, rows } = profile.output;
        profiles = new Catalog<Profile>(updatedAt, new Map(endpoints), rows, sameProfile);
        for (const row of rows) addProfile(profiles, source, row);
    }
    return { quotes, profiles };
}

function serialize(source: Source, quotes?: Catalog<Quote>, profiles?: Catalog<Profile>) {
    // Normal publications share identities. Only split generations need two snapshots.
    if (profiles && (!quotes || quotes.rows === profiles.rows)) {
        return JSON.stringify({ version: 2, source, updatedAt: profiles.updatedAt, endpoints: [...profiles.endpoints], rows: profiles.rows });
    }
    return JSON.stringify({ version: 3, source,
        quotes: quotes && { updatedAt: quotes.updatedAt, endpoints: [...quotes.endpoints],
            rows: quotes.rows.filter(row => row.rates).map(({ provider, id, publisher, rates }) => ({ provider, id, publisher, rates })) },
        profiles: profiles && { updatedAt: profiles.updatedAt, endpoints: [...profiles.endpoints],
            rows: profiles.rows.map(({ provider, id, publisher, rawId, values }) => ({ provider, id, publisher, rawId, values })) },
    });
}

export class ReferenceCatalog {
    protected readonly priceCatalogs = new Map<Source, Catalog<Quote>>();
    protected readonly profileCatalogs = new Map<Source, Catalog<Profile>>();
    private pending?: Promise<void>;

    async load(dbPath: string) {
        if (dbPath === ":memory:") return;
        await Promise.all(sources.map(async source => {
            try {
                const saved = JSON.parse(await readFile(`${dbPath}.${source}.json`, "utf8"));
                const { quotes, profiles } = restore(source, saved);
                if (quotes?.qualified.size) this.priceCatalogs.set(source, quotes);
                if (profiles?.qualified.size && (profiles.evidenceCount || quotes?.qualified.size)) this.profileCatalogs.set(source, profiles);
                if (!quotes?.qualified.size && !profiles?.evidenceCount) throw new Error("Incomplete cache");
            } catch (error) {
                if ((error as NodeJS.ErrnoException).code !== "ENOENT") logger.warn({ source }, "AI 参考目录缓存不可用");
            }
        }));
    }

    refresh(dbPath: string, fetchFn = fetch) {
        this.pending ??= this.synchronize(dbPath, fetchFn).finally(() => { this.pending = undefined; });
        return this.pending;
    }

    private async synchronize(dbPath: string, fetchFn: typeof fetch) {
        const changes = await Promise.all(sources.map(async source => {
            const oldQuotes = this.priceCatalogs.get(source);
            const oldProfiles = this.profileCatalogs.get(source);
            const now = Date.now();
            if (oldProfiles && oldQuotes && now - oldProfiles.updatedAt < day && now - oldQuotes.updatedAt < day) return;
            const file = dbPath === ":memory:" ? null : `${dbPath}.${source}.json`;
            try {
                const { data } = await catalogReader(fetchFn, {}, 20_000)(urls[source]);
                const updatedAt = Date.now();
                const next = index(source, data, updatedAt, false, !!file);
                const count = next.quotes.qualified.size;
                const quotes = count && count * 2 >= (oldQuotes?.qualified.size ?? 0) ? next.quotes : oldQuotes;
                const profiles = (next.profiles.evidenceCount || quotes === next.quotes) &&
                    next.profiles.evidenceCount * 2 >= (oldProfiles?.evidenceCount ?? 0) ? next.profiles : oldProfiles;
                if (quotes === oldQuotes && profiles === oldProfiles) throw new Error("Incomplete catalog");
                if (file) {
                    const temp = `${file}.${process.pid}.tmp`;
                    try {
                        await writeFile(temp, serialize(source, quotes, profiles));
                        await rename(temp, file);
                    } catch {
                        await rm(temp, { force: true }).catch(() => logger.warn({ source }, "AI 参考目录临时文件清理失败"));
                        logger.warn({ source }, "AI 参考目录缓存写入失败，仅更新内存");
                    }
                }
                return { source, quotes, profiles };
            } catch {
                logger.warn({ source }, "AI 参考目录同步失败，保留已有数据");
            }
        }));
        // Publish together so requests cannot observe a half-refreshed conflict check.
        for (const change of changes) if (change) {
            if (change.quotes) this.priceCatalogs.set(change.source, change.quotes);
            if (change.profiles) this.profileCatalogs.set(change.source, change.profiles);
        }
    }
}
