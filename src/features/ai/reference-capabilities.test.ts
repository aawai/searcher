import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { ReferencePrices } from "./reference-prices.ts";

const proxy = "https://proxy.test/v1";
const dev = { type: "chat", modalities: { input: ["text", "image"], output: ["text"] }, tool_call: false,
    reasoning: true, reasoning_options: [{ type: "effort", values: ["low", "high"] }], limit: { context: 8000, output: 3000 } };
const lite = { litellm_provider: "openai", mode: "chat", supports_vision: true, supports_function_calling: true,
    supports_reasoning: true, reasoning_effort_levels: ["medium", "high"], max_input_tokens: 5000, max_output_tokens: 2000 };
const catalogs = (models: unknown, other: unknown): typeof fetch => async url =>
    Response.json(String(url).includes("models.dev") ? { openai: { models } } : other);

it("merges only exact identities, keeps both versions, and never invents a gateway capability or price", async () => {
    const cache = new ReferencePrices();
    await cache.refresh(":memory:", catalogs({ x: dev, disjoint: dev, ambiguous: dev, text: { modalities: { output: ["text"] } } }, {
        x: lite, ambiguous: { ...lite, litellm_provider: "anthropic" }, disjoint: { ...lite, reasoning_effort_levels: ["medium"] },
    }));
    const fields = cache.capabilities(proxy, "x")!.fields;
    expect(fields).toMatchObject({ chat: { value: true }, vision: { value: true }, tools: { source: "conflict", value: false },
        reasoning: { value: { status: "supported", levels: ["high"] } }, contextWindow: { value: 8000, source: "modelsDev" },
        maxInputTokens: { value: 5000, source: "liteLLM" }, maxOutputTokens: { value: 2000 } });
    expect(fields.vision.version).toMatch(/modelsDev.*openai\/x.*liteLLM/);
    expect(fields.reasoning.value).not.toHaveProperty("defaultLevel");
    expect(fields.streaming).toBeUndefined();
    expect(cache.lookup(proxy, "x")).toBeUndefined();
    expect(cache.capabilities(proxy, "disjoint")!.fields.reasoning.source).toBe("conflict");
    for (const id of ["ambiguous", "tenant/x", "x:free", "text"]) expect(cache.capabilities(proxy, id)).toBeUndefined();
    expect(cache.capabilities(proxy, "openai/ambiguous")!.fields.tools.value).toBe(false);
    expect(cache.capabilities("https://api.anthropic.com/v1", "ambiguous")!.fields.tools.value).toBe(true);
});

it("rejects damaged fields independently of rates and does not derive levels from a boolean", async () => {
    const cache = new ReferencePrices();
    await cache.refresh(":memory:", catalogs({ paid: { cost: { input: 1, output: 2 }, tool_call: 1, modalities: { input: [null] }, limit: { output: 2.5 } } }, {
        x: { litellm_provider: "openai", mode: "embedding", supports_reasoning: true, supports_vision: null, max_input_tokens: -1 },
    }));
    expect(cache.lookup(proxy, "paid")?.prices.output).toBe("2");
    expect(cache.capabilities(proxy, "paid")).toBeUndefined();
    const fields = cache.capabilities(proxy, "x")!.fields;
    expect(fields.chat.value).toBe(false);
    expect(fields.reasoning.value).toMatchObject({ levels: [], status: "supported" });
    expect(fields.maxInputTokens).toBeUndefined();
    expect(fields.vision).toBeUndefined();
});

it("backfills fresh legacy caches once, survives a peer outage and expires persisted evidence", async () => {
    const dir = await mkdtemp(join(tmpdir(), "reference-catalog-"));
    const db = join(dir, "db");
    const cost = { input: 1, output: 2 };
    try {
        await writeFile(db + ".modelsDev.json", JSON.stringify({ updatedAt: Date.now(), data: { openai: { models: { x: { cost } } } } }));
        const cache = new ReferencePrices();
        await cache.load(db);
        expect(cache.lookup(proxy, "x")?.prices.input).toBe("1");
        expect(cache.capabilities(proxy, "x")).toBeUndefined();
        const fetcher = vi.fn<typeof fetch>(async (url, init) => {
            if (!String(url).includes("models.dev")) throw new Error("offline");
            return catalogs({ x: { ...dev, cost, description: "ignored" } }, {})(url, init);
        });
        await Promise.all([cache.refresh(db, fetcher), cache.refresh(db, fetcher)]);
        expect(fetcher).toHaveBeenCalledTimes(2);
        expect(await readFile(db + ".modelsDev.json", "utf8")).not.toContain("ignored");
        const restart = new ReferencePrices();
        await restart.load(db);
        const evidence = cache.capabilities(proxy, "x")!;
        expect(restart.capabilities(proxy, "x")).toEqual(evidence);
        vi.useFakeTimers({ toFake: ["Date"] });
        vi.setSystemTime(evidence.fields.chat.updatedAt + 8 * 86_400_000);
        await restart.refresh(db, catalogs({ x: { cost } }, {}));
        expect(restart.capabilities(proxy, "x")!.fields.chat).toMatchObject({ stale: true, value: true });
        vi.setSystemTime(evidence.expiresAt + 1);
        expect(restart.capabilities(proxy, "x")).toBeUndefined();
    } finally {
        vi.useRealTimers();
        await rm(dir, { recursive: true, force: true });
    }
});

it("retains explicit negatives, uses a single set of declared efforts and blocks ambiguous unpriced identities", async () => {
    const cache = new ReferencePrices();
    const bare = { ...lite, reasoning_effort_levels: null, supports_function_calling: false, supports_vision: null };
    await cache.refresh(":memory:", catalogs({ x: dev, y: dev, z: dev, clash: { cost: { input: 1, output: 2 } } }, {
        x: bare, y: { ...bare, supports_reasoning: false, supports_vision: false },
        z: { ...bare, supports_function_calling: null }, clash: { ...lite, litellm_provider: "anthropic" },
    }));
    const x = cache.capabilities(proxy, "x")!.fields;
    expect(x.tools).toMatchObject({ value: false, source: "modelsDev" });
    expect(x.tools.version).toContain("liteLLM");
    expect(x.reasoning.value).toMatchObject({ levels: ["low", "high"] });
    const y = cache.capabilities(proxy, "y")!.fields;
    expect(y.vision).toMatchObject({ source: "conflict", value: false });
    expect(y.reasoning).toMatchObject({ source: "conflict", value: { status: "unknown", levels: [] } });
    expect(cache.capabilities(proxy, "z")!.fields.tools.version).not.toContain("liteLLM");
    expect(cache.capabilities(proxy, "clash")).toBeUndefined();
    expect(cache.lookup(proxy, "clash")?.source).toBe("modelsDev");
});

it("publishes no half-generation while a second source is pending and shares the same request", async () => {
    const cache = new ReferencePrices();
    const slow = Promise.withResolvers<Response>();
    const fetcher = vi.fn<typeof fetch>(async url => String(url).includes("models.dev")
        ? Response.json({ openai: { models: { x: dev } } }) : slow.promise);
    const pending = cache.refresh(":memory:", fetcher);
    expect(cache.refresh(":memory:", fetcher)).toBe(pending);
    await new Promise(resolve => setImmediate(resolve));
    expect(cache.capabilities(proxy, "x")).toBeUndefined();
    slow.resolve(Response.json({ x: lite }));
    await pending;
    expect(cache.capabilities(proxy, "x")!.fields.tools.source).toBe("conflict");
    expect(fetcher).toHaveBeenCalledTimes(2);
    for (const [url, init] of fetcher.mock.calls) {
        expect(["https://models.dev/api.json?type=all", "https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json"]).toContain(url);
        expect(init?.redirect).toBe("error");
        expect(new Headers(init?.headers).has("authorization")).toBe(false);
    }
});

it("deduplicates identical same-identity alias keys and aligns reasoning source labels", async () => {
    const cache = new ReferencePrices();
    await cache.refresh(":memory:", catalogs({ "gpt-4o": { reasoning: true } }, {
        "gpt-4o": { litellm_provider: "openai", supports_reasoning: true, reasoning_effort_levels: ["low", "high"] },
        "openai/gpt-4o": { litellm_provider: "openai", supports_reasoning: true, reasoning_effort_levels: ["low", "high"] },
    }));
    const reasoning = cache.capabilities(proxy, "gpt-4o")!.fields.reasoning;
    expect(reasoning.source).toBe("liteLLM");
    expect(reasoning.value).toMatchObject({ status: "supported", source: "liteLLM", levels: ["low", "high"] });
    const conflicting = new ReferencePrices();
    await conflicting.refresh(":memory:", catalogs({ "gpt-4o": dev }, {
        "gpt-4o": { ...lite, supports_function_calling: true },
        "openai/gpt-4o": { ...lite, supports_function_calling: false },
    }));
    expect(conflicting.capabilities(proxy, "gpt-4o")).toBeUndefined();
});
