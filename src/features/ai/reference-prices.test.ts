import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { priceSummary } from "@shared/ai/pricing.ts";
import { catalogPrice, estimatePrice, previewPrice, resolvePrice } from "./pricing.ts";
import { ReferencePrices, referencePrices } from "./reference-prices.ts";

const proxy = "https://proxy.test/v1";

it("keeps independently dated prices and unpriced profiles after partial updates and restarts", async () => {
    const dir = await mkdtemp(join(tmpdir(), "split-reference-"));
    const db = join(dir, "db");
    const day = 86_400_000;
    const start = Date.now();
    const publish = (models: unknown): typeof fetch => async url => Response.json(String(url).includes("models.dev")
        ? { openai: { models } } : {});
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
        vi.setSystemTime(start);
        const initial = new ReferencePrices();
        await initial.refresh(db, publish({ x: { ...model, tool_call: false }, y: { tool_call: true } }));
        vi.setSystemTime(start + 8 * day);
        await initial.refresh(db, publish({ x: { cost: { input: 9, output: 1 } } }));
        const restart = new ReferencePrices();
        await restart.load(db);
        for (const prices of [initial, restart]) {
            expect(prices.lookup(proxy, "x")).toMatchObject({ prices: { input: "9" }, updatedAt: start + 8 * day });
            expect(prices.capabilities(proxy, "y")?.fields.tools).toMatchObject({ value: true, stale: true, updatedAt: start });
        }
        vi.setSystemTime(start + 16 * day);
        await restart.refresh(db, publish({ y: { tool_call: false } }));
        const restored = new ReferencePrices();
        await restored.load(db);
        for (const prices of [restart, restored]) {
            expect(prices.lookup(proxy, "x")).toMatchObject({ prices: { input: "9" }, stale: true, updatedAt: start + 8 * day });
            expect(prices.capabilities(proxy, "y")?.fields.tools).toMatchObject({ value: false, updatedAt: start + 16 * day });
        }
    } finally {
        vi.useRealTimers();
        await rm(dir, { recursive: true, force: true });
    }
});

it("isolates corrupt v2 cache projections and never qualifies prices with capability-only endpoints", async () => {
    const dir = await mkdtemp(join(tmpdir(), "projection-reference-"));
    const db = join(dir, "db");
    const root = "https://lab.test/v1";
    try {
        const initial = new ReferencePrices();
        await initial.refresh(db, async url => Response.json(String(url).includes("models.dev")
            ? { newlab: { api: root, models: { x: { tool_call: true } } } } : { x: { ...lite, litellm_provider: "newlab" } }));
        const restart = new ReferencePrices();
        await restart.load(db);
        for (const prices of [initial, restart]) {
            expect(prices.lookup(root, "x")).toBeUndefined();
            expect(prices.lookup(proxy, "newlab/x")?.source).toBe("liteLLM");
            expect(prices.capabilities(root, "x")?.fields.tools.value).toBe(true);
        }
        const file = db + ".modelsDev.json";
        const saved = { version: 2, source: "modelsDev", updatedAt: Date.now(), endpoints: [[root, "newlab"]] };
        const key = { id: "x", provider: "newlab", publisher: false };
        await writeFile(file, JSON.stringify({ ...saved, rows: [{ ...key, rates: null, values: { tools: true } }] }));
        const profiles = new ReferencePrices();
        await profiles.load(db);
        expect(profiles.lookup(root, "x")).toBeUndefined();
        expect(profiles.capabilities(root, "x")?.fields.tools.value).toBe(true);
        // Missing/corrupt price projection must trigger immediate refresh instead of waiting 24h.
        const backfill = vi.fn<typeof fetch>(async url => Response.json(String(url).includes("models.dev")
            ? { newlab: { api: root, models: { x: { tool_call: true, cost: { input: 3, output: 6 } } } } } : {}));
        await profiles.refresh(db, backfill);
        expect(backfill).toHaveBeenCalled();
        expect(profiles.lookup(root, "x")?.prices.input).toBe("3");
        await writeFile(file, JSON.stringify({ ...saved, rows: [{ ...key, rates: { prices: { input: "4", output: "8" } }, values: null }] }));
        const quotes = new ReferencePrices();
        await quotes.load(db);
        expect(quotes.lookup(root, "x")?.prices.input).toBe("4");
        expect(quotes.capabilities(root, "x")).toBeUndefined();
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});
const router = "https://openrouter.ai/api/v1";
const model = { description: "unused-description", cost: { input: 2, output: 8, cache_read: 0.2 } };
const lite = { description: "unused-description", litellm_provider: "openai", input_cost_per_token: 2.5e-7, output_cost_per_token: 1e-6 };
const request: typeof fetch = async (url) => typeof url === "string" && url.startsWith("https://models.dev/")
    ? Response.json({ openai: { models: { shared: model, clash: model, "gpt-4o-mini": model, invalid: { cost: { input: -1, output: 2 } } } },
        anthropic: { models: { clash: model } }, openrouter: { models: { shared: model } } })
    : Response.json({ shared: lite, clash: lite, invalid: lite, fallback: lite,
        tiered: { litellm_provider: "openai", tiered_pricing: [{ range: [0, 100], input_cost_per_token: 1e-6, output_cost_per_token: 1e-6 },
            { range: [100, 200], input_cost_per_token: 2e-6, output_cost_per_token: 1e-6 }] } });

it("uses exact source-labelled base rates, preserves overrides and converts scientific notation", async () => {
    const prices = new ReferencePrices();
    await prices.refresh(":memory:", request);
    const lookup = vi.spyOn(referencePrices, "lookup").mockImplementation(prices.lookup.bind(prices));
    try {
        const automatic = previewPrice(proxy, "openai-compatible", "shared")!;
        expect(priceSummary(automatic)).toContain("Models.dev 参考价");
        expect(estimatePrice(automatic, { inputTokens: 100, cacheReadTokens: 10, outputTokens: 1 })).toMatchObject({ picos: "190000000", partial: false });
        expect(resolvePrice({ kind: "free", currency: "USD" }, automatic, 1, 1)?.kind).toBe("free");
        expect(previewPrice(router, "openai-compatible", "shared", catalogPrice(router, { prompt: "1", completion: "2" }))?.source).toBe("catalog");
        expect(previewPrice("https://api.openai.com/v1", "openai-compatible", "gpt-4o-mini")?.source).toBe("official");
        expect(previewPrice("http://localhost:11434", "ollama", "shared")?.kind).toBe("local");
        for (const id of ["invalid", "fallback"]) {
            const rate = previewPrice(proxy, "openai-compatible", id)!;
            expect(priceSummary(rate)).toContain("LiteLLM 参考价");
            expect(estimatePrice(rate, { inputTokens: 4, outputTokens: 1 })?.picos).toBe("2000000");
        }
        expect(previewPrice(proxy, "openai-compatible", "clash")).toBeNull();
        expect(previewPrice(proxy, "openai-compatible", "shared-extra")).toBeNull();
        expect(previewPrice(proxy, "openai-compatible", "anthropic/clash")?.reference).toBe("anthropic/clash");
    } finally { lookup.mockRestore(); }
});

it("reuses daily disk cache and retains the last prices when refresh fails", async () => {
    const dir = await mkdtemp(join(tmpdir(), "reference-prices-"));
    const db = join(dir, "db");
    const offline = vi.fn(async () => Response.json({}));
    try {
        await new ReferencePrices().refresh(db, request);
        const restarted = new ReferencePrices();
        await restarted.load(db);
        expect(restarted.lookup(proxy, "shared")?.prices.input).toBe("2");
        expect(restarted.lookup(proxy, "tiered")?.maxPricedInput).toBe(200);
        expect(restarted.lookup(proxy, "tiered")?.rules).toEqual([{ above: 100, prices: { input: "0.000002", output: "0.000001" } }]);
        for (const source of ["modelsDev", "liteLLM"]) {
            expect(await readFile(db + "." + source + ".json", "utf8")).not.toContain("unused-description");
        }
        await restarted.refresh(db, offline);
        expect(offline).not.toHaveBeenCalled();
        vi.useFakeTimers({ toFake: ["Date"] });
        vi.setSystemTime(Date.now() + 86_400_001);
        await restarted.refresh(db, offline);
        expect(offline).toHaveBeenCalledTimes(2);
        expect(restarted.lookup(proxy, "shared")?.prices.output).toBe("8");
        expect(restarted.lookup(proxy, "fallback")?.prices.input).toBe("0.00000025");
        const synced = restarted.lookup(proxy, "fallback")!.updatedAt;
        vi.setSystemTime(synced + 7 * 86_400_000);
        expect(restarted.lookup(proxy, "fallback")?.stale).toBeFalsy();
        vi.setSystemTime(synced + 7 * 86_400_000 + 1);
        expect(restarted.lookup(proxy, "fallback")?.stale).toBe(true);
        vi.setSystemTime(synced + 30 * 86_400_000);
        expect(restarted.lookup(proxy, "fallback")?.stale).toBe(true);
        vi.setSystemTime(synced + 30 * 86_400_000 + 1);
        expect(restarted.lookup(proxy, "fallback")).toBeUndefined();
    } finally {
        vi.useRealTimers();
        await rm(dir, { recursive: true, force: true });
    }
});

it("rejects different publishers across sources but keeps qualified and endpoint-specific prices", async () => {
    const prices = new ReferencePrices();
    await prices.refresh(":memory:", async (url) => Response.json(typeof url === "string" && url.startsWith("https://models.dev/")
        ? { newlab: { api: "https://lab.test/v1/", models: {
            shared: { ...model, canonical_model_id: "newlab/shared" },
            native: { ...model, canonical_model_id: "newlab/native" },
        } }, reseller: { api: "https://reseller.test/v1", models: { alias: { ...model, canonical_model_id: "newlab/native" } } } }
        : { shared: lite }));
    expect(prices.lookup(proxy, "shared")).toBeUndefined();
    expect(prices.lookup(proxy, "newlab/shared")?.prices.input).toBe("2");
    expect(prices.lookup("https://lab.test/v1", "shared")?.source).toBe("modelsDev");
    expect(prices.lookup("https://api.openai.com/v1", "shared")?.source).toBe("liteLLM");
    expect(prices.lookup(proxy, "native")?.reference).toBe("newlab/native");
    expect(prices.lookup(proxy, "alias")).toBeUndefined();
    expect(prices.lookup("https://reseller.test/v1", "alias")?.reference).toBe("reseller/alias");
});

it("does not replace a healthy disk cache with a nonempty but truncated publication", async () => {
    const dir = await mkdtemp(join(tmpdir(), "truncated-prices-"));
    const db = join(dir, "db");
    try {
        const prices = new ReferencePrices();
        await prices.refresh(db, request);
        vi.useFakeTimers({ toFake: ["Date"] });
        vi.setSystemTime(Date.now() + 86_400_001);
        await prices.refresh(db, async (url) => Response.json(typeof url === "string" && url.startsWith("https://models.dev/")
            ? { openai: { models: { only: model } } } : { only: lite }));
        const restored = new ReferencePrices();
        await restored.load(db);
        for (const cache of [prices, restored]) {
            expect(cache.lookup(proxy, "shared")?.source).toBe("modelsDev");
            expect(cache.lookup(proxy, "fallback")?.source).toBe("liteLLM");
            expect(cache.lookup(proxy, "only")).toBeUndefined();
        }
    } finally {
        vi.useRealTimers();
        await rm(dir, { recursive: true, force: true });
    }
});
