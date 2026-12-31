import type { PriceRule, UnitPrices } from "../../shared/ai/pricing.ts";

type Row = Record<string, unknown>;
export type Rates = { prices: UnitPrices; rules?: PriceRule[]; maxPricedInput?: number; partial?: boolean };
const fields = {
    modelsDev: { input: "input", output: "output", read: "cache_read", write: "cache_write" },
    liteLLM: { input: "input_cost_per_token", output: "output_cost_per_token", read: "cache_read_input_token_cost", write: "cache_creation_input_token_cost" },
};
function record(value: unknown): value is Row {
    return !!value && typeof value === "object" && !Array.isArray(value);
}
function decimal(value: unknown) {
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value >= 1e12) return;
    const [digits, exponent] = String(value).split("e-");
    const text = exponent ? `0.${"0".repeat(Number(exponent) - 1)}${digits.replace(".", "")}` : digits;
    if ((text.split(".")[1]?.length ?? 0) <= 18) return text;
}
function threshold(size: unknown): size is number {
    return typeof size === "number" && Number.isSafeInteger(size) && size > 0;
}

/** Context prices replace the entire request's rates, not just the tokens past the cutoff. */
export function parseReferenceRates(source: keyof typeof fields, cost: Row): Rates | undefined {
    const dev = source === "modelsDev";
    const names = fields[source];
    const tokens = Object.values(names);
    let partial = false;
    let ambiguousRead = false;
    let ambiguousWrite = false;
    function parse(row: Row): UnitPrices | undefined {
        const input = decimal(row[names.input]);
        const output = decimal(row[names.output]);
        if (!input || !output || (input === "0" && output === "0")) return;
        const prices: UnitPrices = { input, output };
        for (const key of ["read", "write"] as const) {
            const value = row[names[key]];
            if (value === undefined) continue;
            const rate = decimal(value);
            if (!rate) return;
            prices[key] = rate;
        }
        return prices;
    }
    let maxPricedInput: number | undefined;
    let base = cost;
    const tiers = new Map<number, Row>();
    if (dev) {
        // The legacy field also mirrors non-200k tiers (e.g. 272k); never apply both.
        if (cost.tiers !== undefined) {
            if (!Array.isArray(cost.tiers) || !cost.tiers.length || cost.tiers.length > 64) return;
            for (const row of cost.tiers) {
                if (!record(row) || !record(row.tier) || row.tier.type !== "context" || !threshold(row.tier.size) ||
                    Object.keys(row.tier).length !== 2 || tiers.has(row.tier.size)) return;
                tiers.set(row.tier.size, row);
            }
        } else if (cost.context_over_200k !== undefined) {
            if (!record(cost.context_over_200k)) return;
            tiers.set(200000, cost.context_over_200k);
        }
    } else {
        if (cost.tiered_pricing !== undefined) {
            if (!Array.isArray(cost.tiered_pricing) || !cost.tiered_pricing.length || cost.tiered_pricing.length > 65) return;
            let end = 0;
            for (const row of cost.tiered_pricing) {
                if (!record(row) || !Array.isArray(row.range) || row.range.length !== 2 || row.range[0] !== end ||
                    !threshold(row.range[1]) || row.range[1] <= end) return;
                if (end === 0) base = row;
                else tiers.set(end, row);
                end = row.range[1];
            }
            if (threshold(cost.max_input_tokens) && cost.max_input_tokens > end) return;
            maxPricedInput = threshold(cost.max_input_tokens) ? cost.max_input_tokens : end;
        }
    }
    function supported(row: Row) {
        for (const key of Object.keys(row)) {
            if (tokens.includes(key)) continue;
            if (dev) {
                if (row === cost ? key === "tiers" || key === "context_over_200k" : key === "tier") continue;
                if (!["reasoning", "input_audio", "output_audio"].includes(key)) return false;
            } else {
                if (key === "range" || key === "tiered_pricing") continue;
                if (!key.includes("cost") && !key.includes("pricing")) continue;
                const match = /^(.+)_above_(\d+)(k?)_tokens$/.exec(key);
                if (match && tokens.includes(match[1])) {
                    const above = Number(match[2]) * (match[3] ? 1000 : 1);
                    if (row !== cost || base !== cost || !threshold(above)) return false;
                    const tier = tiers.get(above) ?? {};
                    if (Object.hasOwn(tier, match[1])) return false;
                    tier[match[1]] = cost[key];
                    tiers.set(above, tier);
                    if (tiers.size > 64) return false;
                    continue;
                }
                // Other service classes do not change the standard synchronous price.
                if (/_(batches|priority|flex|ultrafast|balanced|decisions)$/.test(key)) continue;
                if (key.startsWith("cache_creation_input_token_cost_above_") && /_above_\d+hr/.test(key)) ambiguousWrite = true;
                else if (key === "explicit_cache_read_input_token_cost" || key === "input_cost_per_token_cache_hit") ambiguousRead = true;
                else if (key.includes("pricing") || tokens.some((name) => key.startsWith(`${name}_`))) return false;
            }
            partial = true;
        }
        return true;
    }
    const prices = parse(base);
    if (!prices || !supported(cost) || (base !== cost && !supported(base))) return;
    const rules: PriceRule[] = [];
    for (const [above, row] of tiers) {
        const rates = parse(row);
        if (!rates || !supported(row)) return;
        if (!!rates.read !== !!prices.read) ambiguousRead = true;
        if (!!rates.write !== !!prices.write) ambiguousWrite = true;
        rules.push({ above, prices: rates });
    }
    // PriceRule overlays inherit unspecified keys. Never carry a cache price across a gap.
    if (ambiguousRead || ambiguousWrite) {
        partial = true;
        for (const rates of [prices, ...rules.map((r) => r.prices)]) {
            if (ambiguousRead) delete rates.read;
            if (ambiguousWrite) delete rates.write;
        }
    }
    rules.sort((a, b) => a.above! - b.above!);
    return { prices, ...(rules.length && { rules }), ...(maxPricedInput !== undefined && { maxPricedInput }), ...(partial && { partial }) };
}
