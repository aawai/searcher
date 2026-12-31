import type { DatabaseSync } from "node:sqlite";
import * as v from "valibot";
import {
    exactPicos, formatPicos, isTokenPrice, priceLabels, priceSummary, referenceModels, tokenUnits,
    type CatalogPrice, type ManualPrice, type ModelPrice, type PriceBase, type PriceKey,
    type PriceRule, type PriceSnapshot, type UnitPrices,
} from "../../shared/ai/pricing.ts";
import { isLocalOllama } from "../../shared/ai/provider-protocol.ts";
import { digest } from "./task-state.ts";
import { AiServiceError } from "./errors.ts";
import { referencePrices } from "./reference-prices.ts";

const decimal = /^(?:0|[1-9]\d{0,11})(?:\.\d{1,18})?$/;
const amount = v.pipe(v.string(), v.regex(decimal, "请输入非负单价，最多 18 位小数"));
const currency = v.pipe(v.string(), v.regex(/^[A-Z]{3}$/, "请输入三位大写币种代码"));
const keys = Object.keys(priceLabels) as PriceKey[];
const prices = v.pipe(v.strictObject({
    input: v.optional(amount), output: v.optional(amount), read: v.optional(amount), write: v.optional(amount),
    image: v.optional(amount), inputImage: v.optional(amount), call: v.optional(amount), tool: v.optional(amount),
}), v.check((p) => keys.some((key) => p[key] !== undefined), "至少填写一项单价"));
const count = v.pipe(v.number(), v.safeInteger(), v.minValue(0));
const time = v.pipe(count, v.maxValue(1439));
const dimension = v.optional(v.pipe(v.string(), v.regex(/^[a-zA-Z0-9_.:-]{1,48}$/)));
const rule = v.pipe(v.strictObject({
    prices, above: v.optional(count), fromIndex: v.optional(count),
    start: v.optional(time), end: v.optional(time), days: v.optional(v.pipe(v.array(v.pipe(count, v.maxValue(6))), v.minLength(1), v.maxLength(7))),
    size: dimension, quality: dimension,
}), v.check((r) => {
    if (r.fromIndex !== undefined) return Object.keys(r).length === 2 && Object.keys(r.prices).every((k) => isTokenPrice(k as PriceKey));
    if (r.size || r.quality) return Object.keys(r.prices).length === 1 && r.prices.image !== undefined && r.above === undefined && !r.days && r.start === undefined && r.end === undefined;
    return (r.start === undefined) === (r.end === undefined) && (r.above !== undefined || r.start !== undefined || !!r.days);
}, "请核对计费档条件与对应单价"));
const rate = { currency, unit: v.picklist(tokenUnits), prices, rules: v.optional(v.pipe(v.array(rule), v.maxLength(64))) };
export const manualSchema = v.variant("kind", [
    v.strictObject({ kind: v.literal("metered"), ...rate }),
    v.strictObject({ kind: v.literal("multiplier"), base: v.picklist(["automatic", ...referenceModels]), multiplier: v.pipe(amount, v.check((n) => /[1-9]/.test(n), "倍率必须大于零")) }),
    v.strictObject({ kind: v.literal("subscription"), currency }),
    v.strictObject({ kind: v.literal("free"), currency }),
]);
const catalogSchema = v.strictObject({ ...rate, currency: v.literal("USD"), unit: v.literal("token"), provider: v.literal("openrouter"), updatedAt: v.optional(count), partial: v.optional(v.boolean()) });
const router = "https://openrouter.ai/api/v1";
const routerDocs = "https://openrouter.ai/docs/guides/overview/models";
const mapping = {
    prompt: "input", completion: "output", input_cache_read: "read", input_cache_write: "write",
    request: "call", image: "inputImage", web_search: "tool",
} as const;
const weekdays = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
function minutes(n: unknown) {
    return typeof n === "number" && Number.isInteger(n) && n >= 0 && n < 2400 && n % 100 < 60
        ? Math.floor(n / 100) * 60 + n % 100 : NaN;
}
/** OpenRouter rates are per token, not per million. Never accept Home or a lookalike host. */
export function catalogPrice(baseUrl: string, raw: unknown): CatalogPrice | undefined {
    if (baseUrl.replace(/\/+$/, "") !== router || !raw || typeof raw !== "object") return;
    const data = raw as Record<string, unknown>;
    if (data.prompt === "-1" || data.completion === "-1") return;
    let partial = false;
    function pick(values: Record<string, unknown>) {
        const result: UnitPrices = {};
        for (const [field, key] of Object.entries(mapping)) {
            const value = values[field];
            if (typeof value === "string" && decimal.test(value)) result[key] = value;
            else if (value !== undefined) partial = true;
        }
        if (Object.keys(values).some((k) => !Object.hasOwn(mapping, k) && !["overrides", "min_prompt_tokens", "min_unit_index", "utc_days", "utc_start", "utc_end"].includes(k))) partial = true;
        return result;
    }
    const base = pick(data);
    if (!base.input || !base.output) partial = true;
    const rules: PriceRule[] = [];
    if (data.overrides !== undefined) {
        if (!Array.isArray(data.overrides) || data.overrides.length > 64) return;
        for (const entry of data.overrides) {
            if (!entry || typeof entry !== "object") return;
            if (Object.keys(entry).some((k) => !Object.hasOwn(mapping, k) && !["min_prompt_tokens", "min_unit_index", "utc_days", "utc_start", "utc_end"].includes(k))) {
                partial = true;
                continue;
            }
            const parsed = v.safeParse(rule, {
                prices: pick(entry),
                ...("min_prompt_tokens" in entry && { above: entry.min_prompt_tokens }),
                ...("min_unit_index" in entry && { fromIndex: entry.min_unit_index }),
                ...("utc_start" in entry && { start: minutes(entry.utc_start) }),
                ...("utc_end" in entry && { end: minutes(entry.utc_end) }),
                ...("utc_days" in entry && { days: Array.isArray(entry.utc_days) ? entry.utc_days.map((day: string) => weekdays.indexOf(day)) : null }),
            });
            if (!parsed.success) return;
            rules.push(parsed.output);
        }
    }
    if (!Object.keys(base).length) return;
    return { provider: "openrouter", currency: "USD", unit: "token", prices: base, ...(rules.length && { rules }), ...(partial && { partial }) };
}

const edition = "2026-12-30";
function snapshot(data: Omit<PriceSnapshot, "version">): PriceSnapshot {
    const { updatedAt, ...terms } = data;
    return { ...terms, updatedAt, version: `${edition}:${digest(terms).slice(0, 24)}` };
}
function scheduled(r: PriceRule, now: Date) {
    if (r.days && !r.days.includes(now.getUTCDay())) return false;
    if (r.start === undefined || r.end === undefined) return true;
    const t = now.getUTCHours() * 60 + now.getUTCMinutes();
    return r.start < r.end ? t >= r.start && t < r.end : t >= r.start || t < r.end;
}
function timed(data: Omit<PriceSnapshot, "version">, at: number) {
    if (!data.rules?.length) return snapshot(data);
    const date = new Date(at);
    const rules: PriceRule[] = [];
    const base = { ...data.prices };
    const active: number[] = [];
    data.rules.forEach((r, i) => {
        if (!scheduled(r, date)) return;
        if (r.days || r.start !== undefined) active.push(i + 1);
        if (r.above !== undefined || r.fromIndex !== undefined || r.size || r.quality) rules.push(r);
        else Object.assign(base, r.prices);
    });
    return snapshot({ ...data, prices: base, rules, tier: active.length ? `时段 ${active.join("、")}` : undefined });
}
function official(root: string, protocol: string, model: string, at: number): PriceSnapshot | null {
    const common = { source: "official", kind: "metered", currency: "USD", unit: "1M", updatedAt: Date.parse(edition) } as const;
    if (root === "https://api.openai.com/v1" && protocol === "openai-compatible") {
        const mini = model === "gpt-4o-mini" || model === "gpt-4o-mini-2024-07-18";
        if (!mini && model !== "gpt-4.1-mini" && model !== "gpt-4.1-mini-2025-04-14") return null;
        return snapshot({ ...common, reference: model, citation: `https://developers.openai.com/api/docs/models/${mini ? "gpt-4o-mini" : "gpt-4.1-mini"}`,
            prices: mini ? { input: "0.15", read: "0.075", output: "0.6" } : { input: "0.4", read: "0.1", output: "1.6" } });
    }
    const deepseek = "https://api.deepseek.com";
    if (!((root === deepseek || root === `${deepseek}/v1`) && protocol === "openai-compatible") && !(root === `${deepseek}/anthropic` && protocol === "anthropic")) return null;
    const flash = ["deepseek-flash", "deepseek-v4-flash", "deepseek-v4-flash-vision-exp"].includes(model);
    if (!flash && model !== "deepseek-v4-pro") return null;
    // The published Flash-1214 / Pro-0813 tariff excludes Chinese public holidays.
    // https://www.gov.cn/zhengce/zhengceku/202611/content_7085102.htm
    const date = new Date(at);
    const day = date.getUTCFullYear() * 10000 + (date.getUTCMonth() + 1) * 100 + date.getUTCDate();
    if (day < 20261214 || day > 20271231) return null;
    const holiday = [[101, 103], [205, 213], [403, 405], [501, 505], [609, 609], [915, 915], [1001, 1007]]
        .some(([a, b]) => day % 10000 >= a && day % 10000 <= b);
    const hour = date.getUTCHours();
    const peak = !holiday && date.getUTCDay() % 6 !== 0 && ((hour >= 1 && hour < 4) || (hour >= 6 && hour < 10));
    return snapshot({ ...common, citation: "https://api-docs.deepseek.com/quick_start/pricing/", reference: flash ? "DeepSeek-V4.1-Flash-1214" : "DeepSeek-V4-Pro-0813",
        tier: peak ? "高峰" : "低谷", prices: flash
            ? peak ? { input: "0.3", read: "0.006", output: "1.2" } : { input: "0.15", read: "0.003", output: "0.6" }
            : peak ? { input: "1.32", read: "0.044", output: "3.96" } : { input: "0.66", read: "0.022", output: "1.98" } });
}
export function previewPrice(baseUrl: string, protocol: string, modelId: string, catalog?: CatalogPrice, at = Date.now(), updatedAt = at): PriceSnapshot | null {
    const root = baseUrl.replace(/\/+$/, "");
    if (protocol === "ollama" && isLocalOllama(root)) return snapshot({ kind: "local", source: "local", updatedAt, currency: "", prices: {}, unit: "token" });
    if (root === router && protocol === "openai-compatible" && catalog) {
        const parsed = v.safeParse(catalogSchema, catalog);
        if (!parsed.success) return null;
        return timed({ ...parsed.output, kind: "metered", source: "catalog", reference: modelId, citation: routerDocs, updatedAt: parsed.output.updatedAt ?? updatedAt }, at);
    }
    const direct = official(root, protocol, modelId, at);
    if (direct) return direct;
    const reference = referencePrices.lookup(root, modelId);
    return reference ? snapshot(reference) : null;
}
export function resolvePrice(manual: ManualPrice | null, automatic: PriceSnapshot | null, updatedAt: number, at: number): PriceSnapshot | null {
    if (!manual) return automatic;
    if (manual.kind === "multiplier") {
        const base = manual.base === "automatic" ? automatic : official(manual.base.startsWith("deepseek-") ? "https://api.deepseek.com" : "https://api.openai.com/v1", "openai-compatible", manual.base, at);
        if (base?.kind !== "metered") return null;
        const { version, source, reference, ...terms } = base;
        if (!reference) return null;
        return snapshot({ ...terms, source: "manual", updatedAt, multiplier: manual.multiplier, reference, base: { source, reference, version } });
    }
    return timed({ unit: "token", prices: {}, ...manual, source: "manual", updatedAt }, at);
}

export function resolveStoredPrice(rate: Pick<ModelPrice, "manual" | "confirmedBase"> | undefined, automatic: PriceSnapshot | null, updatedAt: number, at: number) {
    const manual = rate?.manual ?? null;
    if (manual?.kind === "multiplier" && manual.base === "automatic") {
        const saved = rate?.confirmedBase;
        // A tariff refresh (including a scheduled tier change) is not a change of origin.
        if (!saved || automatic?.kind !== "metered" || saved.source !== automatic.source || saved.reference !== automatic.reference) {
            const reason = !saved ? "自动基价未经确认" : !automatic ? "自动基价不可用" : "自动基价来源或模型已更改";
            return { effective: null, warning: `${reason}，已暂停估算，请重新确认并保存倍率或指定其他基价` };
        }
    }
    return { effective: resolvePrice(manual, automatic, updatedAt, at) };
}

interface Connection {
    id: string; provider_id: string; model_id: string; base_url: string; protocol: string;
    binding: string; metadata_json: string | null; rate_json: string | null; updated_at: number; changed: number | null;
}
const selection = `SELECT m.id,m.provider_id,m.model_id,p.base_url,p.protocol,p.encrypted_api_key AS binding,
    m.metadata_json,m.updated_at,r.rate_json,r.updated_at AS changed FROM ai_models m
    JOIN ai_providers p ON p.id=m.provider_id LEFT JOIN ai_model_rates r ON r.provider_id=m.provider_id AND r.model_id=m.model_id`;
function parse(raw: string | null) {
    if (!raw) return null;
    try { return JSON.parse(raw); } catch { return null; }
}
function connection(row: Connection) {
    return digest([row.id, row.base_url, row.protocol, row.binding]);
}
function modelPrice(row: Connection, at: number): ModelPrice {
    const stored = parse(row.rate_json);
    const automatic = previewPrice(row.base_url, row.protocol, row.model_id, parse(row.metadata_json)?.catalogPrice, at, row.updated_at);
    const binding = connection(row);
    const manual = stored?.binding === binding ? stored.manual as ManualPrice : null;
    const confirmedBase: PriceBase | undefined = manual?.kind === "multiplier" && manual.base === "automatic" ? stored.confirmedBase : undefined;
    return { manual, automatic, confirmedBase, ...resolveStoredPrice({ manual, confirmedBase }, automatic, row.changed ?? at, at),
        revision: digest([binding, row.rate_json, row.changed, automatic?.version]) };
}
export function snapshotPrice(db: DatabaseSync, providerId: string, modelId: string, at: number): PriceSnapshot | null {
    const row = db.prepare(`${selection} WHERE m.provider_id=? AND m.model_id=?`).get(providerId, modelId) as unknown as Connection | undefined;
    return row ? modelPrice(row, at).effective : null;
}
export function managePrice(db: DatabaseSync, user: { id: string; role: string }, id: string, at: number, change?: { revision: string; manual: ManualPrice | null }): ModelPrice {
    const row = db.prepare(`${selection} WHERE m.id=? AND p.scope='system' AND ?='admin'`).get(id, user.role) as unknown as Connection | undefined;
    if (!row) throw new AiServiceError("模型不存在", 404);
    const current = modelPrice(row, at);
    if (!change) return current;
    if (change.revision !== current.revision) throw new AiServiceError("连接或费率已更改，请重新查看", 409);
    if (!current.warning && digest(current.manual) === digest(change.manual)) return current;
    if (change.manual) {
        const effective = resolvePrice(change.manual, current.automatic, at, at);
        if (!effective) throw new AiServiceError("没有适用的基价，请指定来源或填写单价");
        const confirmedBase = change.manual.kind === "multiplier" && change.manual.base === "automatic" ? effective.base : undefined;
        row.rate_json = JSON.stringify({ binding: connection(row), manual: change.manual, confirmedBase });

        row.changed = Math.max(at, (row.changed ?? 0) + 1);
        db.prepare(`INSERT INTO ai_model_rates(provider_id,model_id,rate_json,updated_at) VALUES(?,?,?,?)
            ON CONFLICT(provider_id,model_id) DO UPDATE SET rate_json=excluded.rate_json,updated_at=excluded.updated_at`)
            .run(row.provider_id, row.model_id, row.rate_json, row.changed);
    } else {
        db.prepare("DELETE FROM ai_model_rates WHERE provider_id=? AND model_id=?").run(row.provider_id, row.model_id);
        row.rate_json = null;
        row.changed = null;
    }
    return modelPrice(row, at);
}

interface Meter {
    /** Inclusive of hits and cache writes. */
    inputTokens?: number;
    outputTokens?: number;
    cacheReadTokens?: number;
    cacheWriteTokens?: number;
    images?: number;
    inputImages?: number;
    calls?: number;
    tools?: number;
    size?: string;
    quality?: string;
}
const scale = 10n ** 18n;
function scaled(value: string) {
    const [whole, fraction = ""] = value.split(".");
    return BigInt(whole + fraction.padEnd(18, "0"));
}
/** List prices and user rates never authorize spending. No estimate is a hard ceiling. */
export function estimatePrice(price: PriceSnapshot, usage: Meter) {
    if (price.kind === "free") return { picos: "0", partial: false, covered: ["免费"], tier: price.tier };
    if (price.kind !== "metered") return null;
    if (price.maxPricedInput !== undefined && (usage.inputTokens === undefined || !Number.isSafeInteger(usage.inputTokens) ||
        usage.inputTokens < 0 || usage.inputTokens > price.maxPricedInput)) return null;
    const rates = { ...price.prices };
    const { inputTokens: input, cacheReadTokens: read, cacheWriteTokens: write } = usage;
    const bands: PriceRule[] = [];
    const tiers: string[] = price.tier ? [price.tier] : [];
    const thresholds: PriceRule[] = [];
    let imageMatch = false;
    let unknownImage = false;
    let partial = !!price.partial;
    for (const r of price.rules ?? []) {
        if (r.fromIndex !== undefined) bands.push(r);
        else if (r.above !== undefined) {
            if (input === undefined) {
                for (const key of keys) if (r.prices[key] !== undefined) delete rates[key];
                partial = true;
            } else if (input > r.above) thresholds.push(r);
        } else if (r.size || r.quality) {
            if ((r.size && usage.size && r.size !== usage.size) || (r.quality && usage.quality && r.quality !== usage.quality)) continue;
            if ((r.size && !usage.size) || (r.quality && !usage.quality)) {
                unknownImage = true;
            } else {
                imageMatch = true;
                rates.image = r.prices.image;
            }
        }
    }
    // A higher output tier must not reset an applicable input rate to base.
    thresholds.sort((a, b) => a.above! - b.above!);
    for (const rule of thresholds) {
        Object.assign(rates, rule.prices);
        const label = `输入 > ${rule.above}`;
        if (tiers.at(-1) !== label) tiers.push(label);
    }
    if (unknownImage) {
        delete rates.image;
        if (usage.images !== 0) partial = true;
    } else if (imageMatch) tiers.push([usage.size, usage.quality].filter(Boolean).join(" / "));
    bands.sort((a, b) => a.fromIndex! - b.fromIndex!);
    const covered: string[] = [];
    const factor = price.unit === "1M" ? 1n : price.unit === "1K" ? 1000n : 1000000n;
    let total = 0n;
    function add(key: PriceKey, quantity?: number, offset = 0, expected = false) {
        const initial = rates[key];
        if (quantity === undefined || !Number.isSafeInteger(quantity) || quantity < 0) {
            if (initial !== undefined || expected) partial = true;
            return;
        }
        if (!quantity && initial === undefined) return;
        let start = offset;
        const end = offset + quantity;
        let value = initial;
        let billed = false;
        function charge(n: number) {
            if (value === undefined) { partial = true; return; }
            total += BigInt(n) * scaled(value) * (isTokenPrice(key) ? factor : 1000000n);
            billed = true;
        }
        for (const band of bands) {
            const index = band.fromIndex!;
            if (index >= end || band.prices[key] === undefined) continue;
            if (index > start) charge(index - start);
            start = Math.max(start, index);
            value = band.prices[key];
            tiers.push(`${priceLabels[key]} > ${index}`);
        }
        charge(end - start);
        if (billed) covered.push(priceLabels[key]);
    }
    const tokenRate = keys.some((key) => isTokenPrice(key) && rates[key] !== undefined) || bands.length > 0;
    if (tokenRate) {
        const cached = (read ?? 0) + (write ?? 0);
        const valid = [input, read, write].every((n) => n === undefined || (Number.isSafeInteger(n) && n >= 0)) && (input === undefined || cached <= input);
        if (!valid) partial = true;
        else {
            // If the counters exhaust the inclusive prompt, missing ones are zero.
            const hits = read ?? (input === cached ? 0 : undefined);
            const writes = write ?? (input === cached ? 0 : undefined);
            const knownSplit = (hits !== undefined || (rates.read === undefined && !bands.some((r) => r.prices.read !== undefined))) &&
                (writes !== undefined || (rates.write === undefined && !bands.some((r) => r.prices.write !== undefined)));
            if (knownSplit && input !== undefined) add("input", input - cached, cached);
            else partial = true;
            add("read", hits);
            // A missing hit count cannot be treated as offset zero for progressive writes.
            if (hits === undefined && writes && bands.some((r) => r.prices.write !== undefined &&
                r.fromIndex! > 0 && (input === undefined || r.fromIndex! < input))) partial = true;
            else add("write", writes, hits);
        }
        add("output", usage.outputTokens, 0, true);
    }
    if (rates.call !== undefined) add("call", usage.calls);
    if (rates.image !== undefined || usage.images) add("image", usage.images);
    if (rates.inputImage !== undefined || usage.inputImages) add("inputImage", usage.inputImages);
    if (rates.tool !== undefined || usage.tools) add("tool", usage.tools);
    if (!covered.length || (partial && total === 0n)) return null;
    const picos = exactPicos(total * (price.multiplier ? scaled(price.multiplier) : scale));
    return { picos, partial, covered, tier: tiers.join(" · ") || undefined };
}
/** Prospective costs never stand in for a receipt or a spending ceiling. */
export function describePrice(rate: PriceSnapshot | null, usage?: Meter) {
    const basis = priceSummary(rate);
    if (!rate || !usage || rate.kind !== "metered") return basis;
    const estimate = estimatePrice(rate, usage);
    return estimate
        ? basis + ` · ${estimate.partial ? "可计部分" : "本次"}估算 ${formatPicos(estimate.picos)} ${rate.currency}`
        : basis;
}

