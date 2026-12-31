import { test } from "vitest";
import { assertEquals, assertRejects } from "@std/assert";
import { jsonResponse } from "../../testing/helpers.ts";
import { OpenAIClientError } from "./client.ts";
import { discoverProviderCatalog } from "./provider-adapter.ts";
import { retainHomeSupplement } from "./provider-catalog-rules.ts";

function upstream(...responses: unknown[]) {
    const requests: { url: string; headers: Headers; method?: string; body?: BodyInit | null; signal?: AbortSignal | null; redirect?: RequestRedirect }[] = [];
    const fetchFn: typeof fetch = async (url, init) => {
        requests.push({ ...init, url: String(url), headers: new Headers(init?.headers) });
        const value = responses.shift();
        if (value instanceof Error) throw value;
        return value instanceof Response ? value : jsonResponse(value);
    };
    return { requests, fetchFn };
}

const google = "https://generativelanguage.googleapis.com/v1beta";
const anthropic = "https://api.anthropic.com/v1";
const proxy = "https://proxy.example.org/tenant/v1";

test("header-only pagination cannot prove that later models disappeared", async () => {
    for (const [header, value] of [["X-Next-Page", "2"], ["X-Total-Count", "2"], ["X-Total-Pages", "2"]]) {
        const response = jsonResponse({ data: [{ id: "first" }] });
        response.headers.set(header, value);
        const { fetchFn, requests } = upstream(response);
        assertEquals((await discoverProviderCatalog(proxy, "opaque", { fetchFn })).complete, false);
        assertEquals(requests.length, 1);
    }
});

test("V03 Gemini: only native root uses header and opaque pageToken, preserves limits and exact image ID", async () => {
    const { requests, fetchFn } = upstream({ models: [
        { name: "models/gemini-2.5-flash-image", supportedGenerationMethods: ["generateContent"], supports_image_editing: false },
        { name: "models/encoder", supportedGenerationMethods: ["embedContent"] },
    ], nextPageToken: "abc?&=+" }, { models: [
        { name: "models/gemini-flash", displayName: "Flash", inputTokenLimit: 1000, outputTokenLimit: 200,
            supportedGenerationMethods: ["generateContent", "countTokens"] },
    ] });
    const { models, complete } = await discoverProviderCatalog(google, "opaque", { fetchFn });
    assertEquals(requests.map(r => [r.url, r.headers.get("x-goog-api-key"), r.headers.get("authorization"), r.redirect]), [
        [google + "/models", "opaque", null, "error"], [google + "/models?pageToken=abc%3F%26%3D%2B", "opaque", null, "error"],
    ]);
    assertEquals(requests[0].signal === requests[1].signal, true);
    assertEquals(complete, true);
    assertEquals(models.map(m => [m.id, m.supportsText]), [["gemini-2.5-flash-image", false], ["encoder", false], ["gemini-flash", true]]);
    assertEquals([models[0].imageProtocol, models[0].supportsImageGeneration, models[0].supportsImageEditing,
        models[0].evidence?.imageGeneration, models[0].evidence?.imageEditing], ["gemini", true, false, "preset", "provider"]);
    assertEquals([models[2].displayName, models[2].rawMetadata?.contextWindow, models[2].rawMetadata?.maxOutputTokens], ["Flash", 1000, 200]);
});

test("V03 same /models route defaults to compatible on a custom host; no retry with guessed headers", async () => {
    for (const root of [google + "/openai", proxy, "https://api.anthropic.com/tenant/v1"]) {
        const { fetchFn, requests } = upstream(new Response("echo opaque", { status: 401 }));
        const error = await assertRejects(() => discoverProviderCatalog(root, "opaque", { fetchFn }), OpenAIClientError);
        assertEquals([error.statusCode, error.message.includes("opaque")], [401, false]);
        assertEquals(requests.map(r => [r.url, r.headers.get("authorization"), r.headers.get("x-api-key")]), [[root + "/models", "Bearer opaque", null]]);
    }
});

test("V03 Anthropic uses after_id and native capabilities on official and explicitly selected proxy roots", async () => {
    for (const root of [anthropic, proxy]) {
        const { fetchFn, requests } = upstream({ data: [{ id: "one", capabilities: { image_input: { supported: true }, thinking: { supported: true } } }],
            has_more: true, last_id: "one" }, { data: [{ id: "two" }], has_more: false });
        const result = await discoverProviderCatalog(root, "opaque", { protocol: root === proxy ? "anthropic" : "auto", fetchFn });
        assertEquals(result.complete, true);
        assertEquals(requests.map(r => [r.url, r.headers.get("x-api-key"), r.headers.get("anthropic-version"), r.headers.get("authorization")]), [
            [root + "/models", "opaque", "2023-06-01", null], [root + "/models?after_id=one", "opaque", "2023-06-01", null],
        ]);
        const [model] = result.models;
        assertEquals([model.supportsVision, model.supportsStreaming, model.reasoningCapability.status, model.reasoningCapability.levels], [true, true, "supported", []]);
    }
});

test("V03 Ollama uses keyless tags and scoped show only on an explicitly selected local server", async () => {
    const root = "http://localhost:11434/tenant/api";
    const { requests, fetchFn } = upstream({ models: [{ name: "foo:latest" }, { model: "encoder", capabilities: ["embedding"] }] },
        { capabilities: ["completion", "vision", "tools"], model_info: { "general.architecture": "foo", "foo.context_length": 4096 } });
    await assertRejects(() => discoverProviderCatalog(root, "", { protocol: "ollama", fetchFn }), OpenAIClientError);
    await assertRejects(() => discoverProviderCatalog(proxy, "", { protocol: "ollama", authMode: "none", fetchFn }), OpenAIClientError);
    await assertRejects(() => discoverProviderCatalog(root, "", { authMode: "none", fetchFn }), OpenAIClientError);
    const result = await discoverProviderCatalog(root, "", { protocol: "ollama", authMode: "none", fetchFn });
    assertEquals(requests.map(r => [r.url, r.method, r.headers.get("authorization"), r.body]), [
        [root + "/tags", "GET", null, undefined], [root + "/show", "POST", null, '{"model":"foo:latest"}'],
    ]);
    assertEquals(result.models.map(m => [m.supportsText, m.supportsVision, m.supportsTools, m.rawMetadata?.contextWindow]),
        [[true, true, true, 4096], [false, false, false, undefined]]);
});

test("V03,V18 credential scope is incomplete on partial pages, bad IDs, duplicate/loop, timeout or untrusted links", async () => {
    for (const last of [
        { data: [] }, { data: [{ id: "one" }] }, { data: [null, { id: "two" }] }, { data: [{ id: "two" }], next_cursor: "same" },
        { data: [{ id: "two" }], links: { next: "https://other.example.org" } }, new DOMException("late", "TimeoutError"),
        { data: [{ id: "two" }], total: 3, pagination: { total: 2 } },
        { data: [{ id: "two" }], total_pages: 3, meta: { totalPages: 2 } },
        { data: [{ id: "two" }], has_more: false, hasMore: true },
        { data: [{ id: "two" }], pagination: { has_next: true } },
        { data: [{ id: "two" }], page_info: { hasNext: true } },
        { data: [{ id: "two" }], meta: { pagination: { hasNextPage: true } } },
        { data: [{ id: "two" }], has_next: false, hasNext: true, next_cursor: "new" },
        { data: [{ id: "two" }], hasNext: false, next_cursor: "new" },
        { data: [{ id: "two" }], has_next: "false" },
        { data: [{ id: "two" }], next_page_url: "https://other.example.org" },
        { data: [{ id: "two" }], continuationToken: "unknown" },
        new Response('{"data":[{"id":"two"}]}', { status: 206 }), new Response("bad json"),
    ]) {
        const { fetchFn, requests } = upstream({ data: [{ id: "one" }], next_cursor: "same" }, last);
        const result = await discoverProviderCatalog(proxy, "opaque", { fetchFn });
        assertEquals([result.complete, result.models[0].id], [false, "one"]);
        assertEquals(requests.map(r => r.url), [proxy + "/models", proxy + "/models?cursor=same"]);
    }
    const { fetchFn } = upstream({ data: [] });
    await assertRejects(() => discoverProviderCatalog(proxy, "opaque", { fetchFn }), OpenAIClientError);
});

test("V03 consistent next flags allow a supported opaque cursor", async () => {
    const page = upstream({ data: [{ id: "one" }], pagination: { has_next: true, next_cursor: "a+b" } },
        { data: [{ id: "two" }], hasNext: false });
    const result = await discoverProviderCatalog(proxy, "opaque", page);
    assertEquals([result.complete, result.models.map(m => m.id)], [true, ["one", "two"]]);
    assertEquals(page.requests[1].url, proxy + "/models?cursor=a%2Bb");
});

test("V03 bounded changing cursors and consistent totals across pages", async () => {
    const { fetchFn, requests } = upstream(...Array.from({ length: 40 }, (_, i) => ({ data: [{ id: `id${i}` }], next_cursor: `cursor${i}` })));
    assertEquals((await discoverProviderCatalog(proxy, "opaque", { fetchFn })).complete, false);
    assertEquals(requests.length, 32);
    for (const total of [2, 3]) {
        const page = upstream({ data: [{ id: "one" }], total, has_more: true, last_id: "one" }, { data: [{ id: "two" }], has_more: false });
        assertEquals((await discoverProviderCatalog(proxy, "opaque", page)).complete, total === 2);
        assertEquals(page.requests[1].url, proxy + "/models?after=one");
    }
});

test("V04 only the exact authenticated OpenRouter catalog supplies applicable prices", async () => {
    for (const root of [proxy, "https://openrouter.ai/api/v1"]) {
        const { fetchFn } = upstream({ data: [{ id: "x", pricing: { prompt: "0.000002", completion: "0.000004" } }] });
        const { models } = await discoverProviderCatalog(root, "opaque", { fetchFn });
        assertEquals(models[0].catalogPrice?.prices.input, root === proxy ? undefined : "0.000002");
    }
});

test("V04,V05,V18 explicit denials and per-field Home evidence survive extension outages independently", async () => {
    const { fetchFn } = upstream({ data: [{ id: "x", supports_tools: false, context_window: 900 }] },
        { models: [{ id: "x", supports_tools: true, supports_vision: true, max_output_tokens: 200 }, { id: "not-authorized" }] });
    const result = await discoverProviderCatalog(proxy, "opaque", { discoveryMode: "cliproxyapi", fetchFn });
    assertEquals(result.models.map(m => m.id), ["x"]);
    const { evidence } = result.models[0];
    assertEquals([evidence?.tools, evidence?.vision, evidence?.chat, evidence?.contextWindow, evidence?.maxOutputTokens],
        ["provider", "home", "unknown", "provider", "home"]);
    const next = upstream({ data: [{ id: "x", supports_tools: false }] }, new Response(null, { status: 503 }));
    const partial = await discoverProviderCatalog(proxy, "opaque", { discoveryMode: "cliproxyapi", fetchFn: next.fetchFn });
    assertEquals([partial.complete, partial.extendedComplete], [true, false]);
    const retained = retainHomeSupplement(partial.models[0], { capabilities: { discovered: { tools: true, vision: true } },
        fields: { vision: { source: "home", value: true, updatedAt: 1, version: "old" } } }, true);
    assertEquals([retained.supportsTools, retained.supportsVision, retained.evidence.vision], [false, true, "home"]);
});
