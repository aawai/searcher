import { Hono } from "hono";
import { expect, it, vi } from "vitest";
import { Routes } from "@internal/hono/routes.ts";
import { responseMiddleware } from "@internal/hono/middleware/response.ts";
import { formatPicos, priceSummary, type ModelPrice, type PriceSnapshot } from "@shared/ai/pricing.ts";
import type { AppDeps, AppEnv } from "../../serve/env.ts";
import { expectOk } from "../../testing/helpers.ts";
import { AiService } from "./service.ts";
import { ADMIN_USER, SECOND_USER, TEST_USER, TEST_KEY, createOpenAIMockFetch, createTestProvider, withAiTestStore } from "./test-helpers.ts";
import { registerPricingRoutes } from "./pricing.route.ts";
import { catalogPrice, estimatePrice, managePrice, previewPrice, snapshotPrice } from "./pricing.ts";
import { referencePrices } from "./reference-prices.ts";

const at = Date.parse("2026-12-30T01:00:00Z");
const router = "https://openrouter.ai/api/v1";
const protocol = "openai-compatible";
const tariff: PriceSnapshot = {
    unit: "1M", currency: "CNY", kind: "metered", updatedAt: at,
    version: "test", source: "manual", prices: { input: "1", output: "2", read: "0.1", write: "3" },
};

it("requires the exact official connection, protocol and snapshot, not a proxy, alias, or Home catalog", () => {
    const root = "https://api.openai.com/v1";
    const id = "gpt-4o-mini-2024-07-18";
    expect(previewPrice(root, protocol, id)).toMatchObject({ source: "official", currency: "USD", prices: { input: "0.15" } });
    for (const base of [root + "/tenant", "https://api.openai.com.example/v1", "https://proxy.test/v1"]) {
        expect(previewPrice(base, protocol, id)).toBeNull();
        expect(catalogPrice(base, { prompt: "1" })).toBeUndefined();
    }
    expect(previewPrice(root, "gemini", id)).toBeNull();
    expect(previewPrice(root, protocol, id + "-flare")).toBeNull();
    expect(previewPrice("http://localhost:11434", "ollama", "local")?.kind).toBe("local");
    expect(priceSummary(null)).toContain("价格未提供");
    expect(estimatePrice({ ...tariff, kind: "subscription" }, { calls: 1 })).toBeNull();
    expect(estimatePrice({ ...tariff, kind: "free" }, {})).toMatchObject({ picos: "0", partial: false });
});

it("binds official peak risk to UTC boundaries, weekends and public holidays", () => {
    const price = (time: string) => previewPrice("https://api.deepseek.com", protocol, "deepseek-flash", undefined, Date.parse(time));
    const peak = price("2026-12-30T01:00Z");
    expect(peak?.prices.read).toBe("0.006");
    for (const t of ["2026-12-30T04:00Z", "2027-01-01T02:00Z", "2027-01-09T07:00Z"]) {
        expect(price(t)?.version).not.toBe(peak?.version);
        expect(price(t)?.prices.read).toBe("0.003");
    }
});

it("counts hits and writes inside the prompt once, with partial coverage if the split is absent or corrupt", () => {
    const usage = { inputTokens: 100, outputTokens: 10, cacheReadTokens: 50, cacheWriteTokens: 10 };
    expect(estimatePrice(tariff, usage)).toMatchObject({ picos: "95000000", partial: false });
    for (const cacheReadTokens of [101, undefined]) {
        const result = estimatePrice(tariff, { ...usage, cacheReadTokens });
        expect(result?.partial).toBe(true);
        expect(result?.covered).not.toContain("输入");
    }
    expect(estimatePrice(tariff, { inputTokens: 100 })).toBeNull();
    expect(estimatePrice(tariff, {})).toBeNull();
});

it("uses independently applicable context rates regardless of rule ordering", () => {
    const rules = [
        { above: 20, prices: { output: "4" } },
        { above: 10, prices: { input: "3" } },
        { above: 20, prices: { read: "1" } },
    ];
    expect(estimatePrice({ ...tariff, rules }, {
        inputTokens: 25, cacheReadTokens: 5, cacheWriteTokens: 0, outputTokens: 2,
    })).toMatchObject({ picos: "73000000", partial: false });
});

it("does not assume a zero cache offset for progressive writes unless the prompt proves it", () => {
    const price = { ...tariff, rules: [{ fromIndex: 10, prices: { write: "5" } }] };
    const usage = { inputTokens: 20, cacheWriteTokens: 12, outputTokens: 1 };
    expect(estimatePrice(price, usage)).toMatchObject({ picos: "2000000", partial: true, covered: ["输出"] });
    expect(estimatePrice(price, { ...usage, inputTokens: 12 })).toMatchObject({ picos: "42000000", partial: false });
});

it("combines exact decimal inputs, fees and multiplier before rounding without losing large integers", () => {
    const price = { ...tariff, multiplier: "1.5", prices: { call: "0.0000000000004", image: "0.0000000000004", tool: "0.0000000000004" } };
    const estimate = estimatePrice(price, { images: 1, tools: 1, calls: 1 })!;
    expect(estimate.picos).toBe("1.8");
    expect(formatPicos(estimate.picos)).toBe("0.000000000002");
    const tiny = "0.000000000000000001";
    const smallest = estimatePrice({ ...tariff, prices: { input: tiny, output: "0" }, multiplier: tiny }, { inputTokens: 1, outputTokens: 0 })!;
    expect(smallest.picos).toBe("0.000000000000000000000000000001");
    expect(formatPicos(smallest.picos)).toBe("<0.000000000001");
    expect(estimatePrice({ ...tariff, prices: { call: "9008.199009933113" } }, { calls: 1000 })?.picos).toBe("9008199009933113000");
    expect(formatPicos("9008199009933113000")).toBe("9008199.009933113");
    expect(formatPicos("1")).toBe("0.000000000001");
    expect(estimatePrice({ ...tariff, unit: "1K", prices: { input: "1", output: "2" } }, { inputTokens: 1000, outputTokens: 2 })?.picos).toBe("1004000000000");
});

it("prices fixed image variants separately from input images, requests, and tools; missing quality is not a price", () => {
    const price = { ...tariff, prices: { image: "1", inputImage: "0.2", call: "0.1", tool: "0.5" }, rules: [{ size: "1024x1024", quality: "high", prices: { image: "2" } }] };
    const usage = { calls: 1, images: 2, inputImages: 1, tools: 3, size: "1024x1024" };
    expect(estimatePrice(price, { ...usage, quality: "high" })).toMatchObject({ picos: "5800000000000", partial: false });
    expect(estimatePrice(price, usage)).toMatchObject({ picos: "1800000000000", partial: true });
});

it("uses OpenRouter's USD per token, strict context thresholds, midnight wraps and progressive cached-first bands", () => {
    const catalog = catalogPrice(router, {
        prompt: "0.000001", completion: "0.000002", secret: "not persisted",
        overrides: [
            { utc_start: 2300, utc_end: 200, utc_days: ["wednesday"], completion: "0.000003" },
            { min_prompt_tokens: 10, prompt: "0.000005" },
            { min_prompt_tokens: 20, prompt: "0.000007" },
        ],
    });
    const price = previewPrice(router, protocol, "alias", catalog, at)!;
    expect(JSON.stringify(price)).not.toContain("not persisted");
    expect(price.source).toBe("catalog");
    expect(estimatePrice(price, { inputTokens: 10, outputTokens: 2 })?.picos).toBe("16000000");
    expect(estimatePrice(price, { inputTokens: 21, outputTokens: 2 })?.picos).toBe("153000000");
    expect(estimatePrice(price, { outputTokens: 2 })).toMatchObject({ picos: "6000000", partial: true });
    const bands = catalogPrice(router, { prompt: "0.000001", completion: "0.000002", input_cache_read: "0.0000005", overrides: [{ min_unit_index: 10, prompt: "0.000003" }] });
    const result = estimatePrice(previewPrice(router, protocol, "alias", bands, at)!, { inputTokens: 14, cacheReadTokens: 4, outputTokens: 1 });
    expect(result).toMatchObject({ picos: "22000000", partial: false });
    expect(catalogPrice(router, { prompt: "-1", completion: "-1" })).toBeUndefined();
    expect(catalogPrice(router, { prompt: "1", overrides: [{ utc_start: 2361, utc_end: 8, prompt: "2" }] })).toBeUndefined();
});

it("binds automatic multipliers to the confirmed source and model, not the current rate", () =>
    withAiTestStore(async store => {
        const service = new AiService({ store, encryptionKey: TEST_KEY, fetchFn: createOpenAIMockFetch({ models: ["alias"] }) });
        const shared = await createTestProvider(service, ADMIN_USER.id, { scope: "system" });
        const lookup = vi.spyOn(referencePrices, "lookup");
        try {
            await store.nativeTransaction(db => {
                const id = String(db.prepare("SELECT id FROM ai_models WHERE provider_id=?").get(shared.id)!.id);
                const manual = { kind: "multiplier", base: "automatic", multiplier: "2" } as const;
                const read = () => managePrice(db, ADMIN_USER, id, at);
                const confirm = () => managePrice(db, ADMIN_USER, id, at, { revision: read().revision, manual });
                const quote = { kind: "metered", source: "modelsDev", reference: "openai/alias", currency: "USD", unit: "1M", updatedAt: at, prices: { input: "1" } } as const;
                lookup.mockReturnValue(quote);
                const initial = confirm();
                expect(initial.confirmedBase).toEqual({ source: quote.source, reference: quote.reference, version: initial.automatic!.version });
                lookup.mockReturnValue({ ...quote, stale: true, prices: { input: "3" } });
                const refreshed = snapshotPrice(db, shared.id, "alias", at)!;
                expect(refreshed.base?.version).not.toBe(initial.confirmedBase!.version);
                expect(priceSummary(refreshed)).toMatch(/Models.dev 参考价.*输入 3.*基价 × 2.*参考价可能已过期/);
                lookup.mockReturnValue({ ...quote, source: "liteLLM" });
                expect(snapshotPrice(db, shared.id, "alias", at)).toBeNull();
                expect(read().warning).toContain("重新确认");
                expect(confirm().effective?.base?.source).toBe("liteLLM");
                lookup.mockReturnValue({ ...quote, source: "liteLLM", reference: "other/alias" });
                expect(read().effective).toBeNull();
                expect(confirm().effective?.reference).toBe("other/alias");
                db.prepare("UPDATE ai_model_rates SET rate_json=json_remove(rate_json,'$.confirmedBase') WHERE provider_id=?").run(shared.id);
                expect(read()).toMatchObject({ manual, effective: null, warning: expect.stringContaining("重新确认") });
                expect(confirm().effective?.multiplier).toBe("2");
            });
        } finally { lookup.mockRestore(); }
    }));


it("restricts pricing editing to admin + system models, validates evidence, preserves snapshots and rejects stale/revoked writes", () =>
    withAiTestStore(async (store) => {
        const service = new AiService({ store, encryptionKey: TEST_KEY, fetchFn: createOpenAIMockFetch({ models: ["gpt-4o-mini"] }) });
        const personal = await createTestProvider(service);
        const shared = await createTestProvider(service, ADMIN_USER.id, { scope: "system" });
        const app = new Hono<AppEnv>();
        app.use("*", responseMiddleware);
        const routes = new Routes<AppEnv>();
        registerPricingRoutes(routes, { store, now: () => at, origin: "http://localhost", auth: {} as AppDeps["auth"] }, service);
        let account = TEST_USER;
        routes.mount(app, [async (c, next) => { c.set("user", account); await next(); }]);
        const path = async (provider: string) => store.nativeTransaction((db) => `/api/ai/models/${db.prepare("SELECT id FROM ai_models WHERE provider_id=?").get(provider)!.id}/pricing`);
        const userPath = await path(personal.id), sharedPath = await path(shared.id);
        const patch = (url: string, revision: string, manual: unknown) => app.request(url, {
            method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ manual, revision }),
        });
        // Non-admin users are forbidden from pricing endpoints altogether (M3 V10).
        expect((await app.request(userPath)).status).toBe(403);
        expect((await app.request(sharedPath)).status).toBe(403);
        account = SECOND_USER;
        expect((await app.request(userPath)).status).toBe(403);
        // Admin cannot edit personal model rates (404), only system shared models.
        account = ADMIN_USER;
        expect((await app.request(userPath)).status).toBe(404);
        const initial = await expectOk<ModelPrice>(await app.request(sharedPath));
        expect(initial.effective).toBeNull();
        for (const manual of [
            { kind: "multiplier", base: "automatic", multiplier: "2" },
            { kind: "multiplier", base: "gpt-4o-mini", multiplier: "0" },
            { kind: "free", currency: "USD", source: "official" },
            { kind: "metered", unit: "1K", currency: "CNY", prices: { call: "-1" } },
        ]) expect((await patch(sharedPath, initial.revision, manual)).status).toBe(400);
        const updated = await expectOk<ModelPrice>(await patch(sharedPath, initial.revision, { kind: "multiplier", base: "gpt-4o-mini", multiplier: "2" }));
        const old = await store.nativeTransaction((db) => snapshotPrice(db, shared.id, "gpt-4o-mini", at)!);
        expect(old.source).toBe("manual");
        expect(old.citation).toContain("openai.com");
        expect((await patch(sharedPath, initial.revision, null)).status).toBe(409);
        const manual = { kind: "metered", unit: "1M", currency: "CNY", prices: { call: "0.2" } };
        const next = await expectOk<ModelPrice>(await patch(sharedPath, updated.revision, manual));
        expect(next.effective?.currency).toBe("CNY");
        expect(next.effective?.version).not.toBe(old.version);
        expect(estimatePrice(old, { inputTokens: 100, cacheReadTokens: 0, outputTokens: 0 })?.picos).toBe("30000000");
        vi.stubEnv("AI_ROLLOUT", "models=read");
        try { expect((await patch(sharedPath, next.revision, null)).status).toBe(403); }
        finally { vi.unstubAllEnvs(); }
        const cleared = await expectOk<ModelPrice>(await patch(sharedPath, next.revision, null));
        expect(cleared.effective).toBeNull();
    }));
