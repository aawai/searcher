import { expect, it } from "vitest";
import { estimatePrice } from "./pricing.ts";
import { parseReferenceRates } from "./reference-rates.ts";

const dev = { input: 2, output: 8 };
const lite = { input_cost_per_token: 2.5e-7, output_cost_per_token: 1e-6 };
function quote(source: "modelsDev" | "liteLLM", row: Record<string, unknown>) {
    const rates = parseReferenceRates(source, row);
    if (!rates) throw new Error("Expected a usable reference price");
    return { source, kind: "metered", currency: "USD", unit: source === "modelsDev" ? "1M" : "token",
        version: "test", updatedAt: 0, ...rates } as const;
}

it("keeps ordinary token prices exact and complete, ignoring non-pricing metadata", () => {
    expect(parseReferenceRates("modelsDev", dev)).toEqual({ prices: { input: "2", output: "8" } });
    const price = quote("liteLLM", { ...lite, litellm_provider: "openai", max_tokens: 8192, supports_service_tier: true });
    expect(estimatePrice(price, { inputTokens: 4, outputTokens: 1 })).toMatchObject({ picos: "2000000", partial: false });
});

it("uses the actual Models.dev cutoff instead of its duplicate legacy 200k field, including cache rates", () => {
    const high = { input: 5, output: 22, cache_read: 1, cache_write: 6 };
    const price = quote("modelsDev", { ...dev, cache_read: 0.2, cache_write: 3,
        tiers: [{ ...high, tier: { type: "context", size: 272000 } }], context_over_200k: high });
    const usage = { outputTokens: 2, cacheReadTokens: 4, cacheWriteTokens: 2 };
    expect(estimatePrice(price, { ...usage, inputTokens: 272000 })).toMatchObject({ picos: "544010800000", partial: false });
    expect(estimatePrice(price, { ...usage, inputTokens: 272001 })).toMatchObject({ picos: "1360035000000", partial: false });
    const legacy = quote("modelsDev", { ...dev, context_over_200k: { input: 3, output: 9 } });
    expect(estimatePrice(legacy, { inputTokens: 200001, outputTokens: 1 })?.picos).toBe("600012000000");
});

it("groups LiteLLM prices by threshold independently of field order and charges the whole prompt", () => {
    const price = quote("liteLLM", { ...lite, cache_read_input_token_cost: 1e-7,
        output_cost_per_token_above_128k_tokens: 5e-6, input_cost_per_token_above_128k_tokens: 4e-6,
        cache_read_input_token_cost_above_128k_tokens: 2e-6, input_cost_per_token_above_32k_tokens: 2e-6,
        output_cost_per_token_above_32k_tokens: 3e-6, cache_read_input_token_cost_above_32k_tokens: 1e-6 });
    const usage = { cacheReadTokens: 1, outputTokens: 1 };
    expect(estimatePrice(price, { ...usage, inputTokens: 32000 })?.picos).toBe("8000850000");
    expect(estimatePrice(price, { ...usage, inputTokens: 128000 })?.picos).toBe("256002000000");
    expect(estimatePrice(price, { ...usage, inputTokens: 128001 })?.picos).toBe("512007000000");
    expect(estimatePrice(price, { outputTokens: 1 })).toBeNull();
});

it("reads contiguous LiteLLM ranges without top-level rates and rejects gaps or uncovered contexts", () => {
    const tiered_pricing = [{ ...lite, range: [0, 256000] }, { ...lite, range: [256000, 1000000], input_cost_per_token: 1e-6 }];
    const price = quote("liteLLM", { tiered_pricing });
    expect(estimatePrice(price, { inputTokens: 256000, outputTokens: 0 })?.picos).toBe("64000000000");
    expect(estimatePrice(price, { inputTokens: 256001, outputTokens: 0 })?.picos).toBe("256001000000");
    expect(estimatePrice(price, { inputTokens: 1000000, outputTokens: 0 })?.picos).toBe("1000000000000");
    expect(estimatePrice(price, { inputTokens: 1000001, outputTokens: 1 })).toBeNull();
    expect(estimatePrice(price, { outputTokens: 1 })).toBeNull();
    const smaller = quote("liteLLM", { tiered_pricing, max_input_tokens: 512000 });
    expect(estimatePrice(smaller, { inputTokens: 512001, outputTokens: 1 })).toBeNull();
    expect(parseReferenceRates("liteLLM", { ...lite, tiered_pricing, max_input_tokens: 1000001 })).toBeUndefined();
    expect(parseReferenceRates("liteLLM", { ...lite, tiered_pricing: [tiered_pricing[0], { ...lite, range: [256001, 1000000] }] })).toBeUndefined();
});

it("does not inherit an unspecified cache price into a higher tier", () => {
    const price = quote("modelsDev", { ...dev, cache_read: 1, context_over_200k: { input: 3, output: 9 } });
    expect(estimatePrice(price, { inputTokens: 200001, cacheReadTokens: 200000, outputTokens: 1 }))
        .toMatchObject({ picos: "12000000", partial: true });
});

it("rejects unknown, malformed and incomplete conditions rather than quoting base prices", () => {
    for (const tier of [{ type: "time", size: 2 }, { type: "context", size: -1 }, { type: "context", size: 1, region: "us" }]) {
        expect(parseReferenceRates("modelsDev", { ...dev, tiers: [{ ...dev, tier }] })).toBeUndefined();
    }
    expect(parseReferenceRates("modelsDev", { ...dev, context_over_200k: { input: 4 } })).toBeUndefined();
    expect(parseReferenceRates("liteLLM", { ...lite, input_cost_per_token_above_200k_tokens: 1e-6 })).toBeUndefined();
    expect(parseReferenceRates("liteLLM", { ...lite, output_cost_per_token_above_1m_tokens: 2e-6 })).toBeUndefined();
    expect(parseReferenceRates("liteLLM", { ...lite, cache_read_input_token_cost: -1 })).toBeUndefined();
});
