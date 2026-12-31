import { test } from "vitest";
import { assertEquals, assertRejects } from "@std/assert";
import { jsonResponse } from "../../testing/helpers.ts";
import { OpenAIClientError } from "./client.ts";
import {
    CLIProxyAPIHomeAdapter,
    type DiscoveredModelWithCapabilities,
    discoverProviderCatalog,
    discoverProviderModels,
    hasCLIProxyDiscriminator,
    normalizeRawModels,
    OpenAICompatibleAdapter,
    redactSensitiveData,
    resolveOriginEndpoint,
} from "./provider-adapter.ts";

function makeDiscovered(
    id: string,
    rawMetadata: Record<string, unknown>,
    levels: Array<"low"> = [],
): DiscoveredModelWithCapabilities {
    return {
        id,
        displayName: id,
        supportsText: true,
        supportsVision: false,
        supportsTools: false,
        supportsStreaming: true,
        reasoningCapability: {
            status: "supported",
            levels,
            source: "provider",
        },
        rawMetadata,
    };
}

function makeEndpointFetch(
    routes: Record<string, () => Response | Promise<Response>>,
    onCall?: (url: string, init?: RequestInit) => void,
): typeof fetch {
    return (input, init) => {
        const url = String(input);
        onCall?.(url, init);
        for (const [suffix, respond] of Object.entries(routes)) {
            if (url.includes(suffix)) return Promise.resolve(respond());
        }
        return Promise.resolve(new Response("Not Found", { status: 404 }));
    };
}

test("ProviderAdapter: redactSensitiveData and resolveOriginEndpoint", () => {
    const redacted = redactSensitiveData(
        "Request failed with key sk-secret-123456789 and Bearer sk-another-token-abc",
        "sk-secret-123456789",
    );
    assertEquals(redacted.includes("sk-secret-123456789"), false);
    assertEquals(redacted.includes("sk-another-token-abc"), false);
    assertEquals(redacted.includes("[REDACTED]"), true);

    for (const [base, path, expected] of [
        [
            "https://api.example.com/v1",
            "/user/models",
            "https://api.example.com/user/models",
        ],
        [
            "https://api.example.com/v1/",
            "user/models",
            "https://api.example.com/user/models",
        ],
        [
            "http://localhost:8080/tenant/v1/models",
            "/user/models",
            "http://localhost:8080/tenant/user/models",
        ],
    ] as const) {
        assertEquals(resolveOriginEndpoint(base, path), expected);
    }
});

test("ProviderAdapter: normalizeRawModels requires explicit tool and vision declarations", () => {
    const models = normalizeRawModels({
        data: [
            {
                id: "gpt-4o-novision",
                name: "GPT-4o No Vision",
                supports_vision: false,
                supports_tools: false,
            },
            {
                id: "gemini-flash",
                capabilities: { vision: false, streaming: false },
            },
            { id: "standard-4o" },
        ],
    });
    assertEquals(models.length, 3);
    assertEquals(
        [models[0].supportsVision, models[0].supportsTools],
        [false, false],
    );
    assertEquals(
        [models[1].supportsVision, models[1].supportsStreaming],
        [false, false],
    );
    assertEquals(
        [
            models[2].supportsVision,
            models[2].supportsTools,
            models[2].supportsStreaming,
        ],
        [false, false, true],
    );

    const undeclared = normalizeRawModels({
        data: [
            { id: "claude-sonnet-4-5" },
            { id: "gpt-4.1-mini" },
            { id: "o3-mini" },
            { id: "grok-3" },
            { id: "llama-4-scout" },
            { id: "deepseek-chat" },
        ],
    });
    assertEquals(
        undeclared.map((m) => [m.id, m.supportsVision]),
        [
            ["claude-sonnet-4-5", true],
            ["gpt-4.1-mini", true],
            ["o3-mini", false],
            ["grok-3", false],
            ["llama-4-scout", false],
            ["deepseek-chat", false],
        ],
    );
    assertEquals(undeclared.every((m) => m.catalogPrice === undefined && m.supportsNativeWebSearch === undefined), true);
});

test("ProviderAdapter: hasCLIProxyDiscriminator distinguishes cliproxy from generic capabilities", () => {
    assertEquals(
        hasCLIProxyDiscriminator("https://cliproxy.example.com/v1"),
        false,
    );
    assertEquals(hasCLIProxyDiscriminator("https://api.openai.com/v1"), false);
    assertEquals(
        hasCLIProxyDiscriminator("https://api.example.com/v1", [
            makeDiscovered("m1", { provider: "cliproxyapi" }),
        ]),
        true,
    );
    assertEquals(
        hasCLIProxyDiscriminator("https://api.example.com/v1", [
            makeDiscovered(
                "m2",
                {
                    capabilities: {
                        reasoning: { status: "supported", levels: ["low"] },
                    },
                },
                ["low"],
            ),
        ]),
        false,
    );
});

test("ProviderAdapter: adapters deny credential-bearing redirects on /models and /user/models", async () => {
    const openAiErr = await assertRejects(
        () =>
            new OpenAICompatibleAdapter().discoverModels(
                "https://api.openai.com/v1",
                "secret-key",
                (_input, init) => {
                    assertEquals(init?.redirect, "error");
                    return Promise.reject(
                        new TypeError(
                            "Failed to fetch: redirect mode is set to error: unexpected redirect",
                        ),
                    );
                },
            ),
        OpenAIClientError,
    );
    assertEquals(
        openAiErr.message.includes("已拒绝重定向以防止 API Key 泄露"),
        true,
    );

    const models = await new CLIProxyAPIHomeAdapter().discoverModels(
        "https://proxy.example.com/v1",
        "secret-key",
        makeEndpointFetch(
            {
                "/v1/models": () =>
                    jsonResponse({
                        data: [{ id: "model-1", name: "Model 1" }],
                    }),
                "/user/models": () =>
                    Promise.reject(
                        new TypeError("redirect mode is set to error"),
                    ),
            },
            (_u, init) => assertEquals(init?.redirect, "error"),
        ),
    );
    assertEquals(
        models.map((m) => m.id),
        ["model-1"],
    );
});

test("ProviderAdapter: Auto mode requires explicit deployment evidence for Home", async () => {
    const genericUrls: string[] = [];
    const genericModels = await discoverProviderModels(
        "https://api.generic-provider.com/v1",
        "key",
        {
            discoveryMode: "auto",
            fetchFn: makeEndpointFetch(
                {
                    "/models": () =>
                        jsonResponse({
                            data: [
                                {
                                    id: "generic-model",
                                    capabilities: {
                                        reasoning: {
                                            status: "supported",
                                            levels: ["low"],
                                        },
                                    },
                                },
                            ],
                        }),
                },
                (u) => genericUrls.push(u),
            ),
        },
    );
    assertEquals(genericUrls, ["https://api.generic-provider.com/v1/models"]);
    assertEquals(
        genericModels.map((m) => m.id),
        ["generic-model"],
    );

    const proxyUrls: string[] = [];
    const enriched = await discoverProviderModels(
        "https://cliproxy.example.com/v1",
        "key",
        {
            discoveryMode: "auto",
            fetchFn: makeEndpointFetch(
                {
                    "/v1/models": () =>
                        jsonResponse({
                            data: [{ id: "model-std", name: "Standard Model", provider: "cliproxyapi" }],
                        }),
                    "/user/models": () =>
                        jsonResponse({
                            models: [
                                {
                                    id: "model-std",
                                    capabilities: {
                                        reasoning: {
                                            status: "supported",
                                            levels: ["low", "high"],
                                        },
                                    },
                                },
                            ],
                        }),
                },
                (u) => proxyUrls.push(u),
            ),
        },
    );
    assertEquals(proxyUrls, [
        "https://cliproxy.example.com/v1/models",
        "https://cliproxy.example.com/user/models",
    ]);
    assertEquals(enriched.length, 1);
    assertEquals(enriched[0].reasoningCapability.levels, ["low", "high"]);
});

test("ProviderAdapter: CLIProxyAPIHomeAdapter preserves standard models and merges /user/models", async () => {
    const preserved = await new CLIProxyAPIHomeAdapter().discoverModels(
        "https://proxy.example.com/v1",
        "proxy-key",
        makeEndpointFetch({
            "/user/models": () => jsonResponse({ models: [] }),
            "/models": () => jsonResponse({ data: [{ id: "standard-model" }] }),
        }),
    );
    assertEquals(
        preserved.map((m) => m.id),
        ["standard-model"],
    );

    const requested: string[] = [];
    const merged = await discoverProviderModels(
        "https://proxy.example.com/v1",
        "proxy-key",
        {
            discoveryMode: "cliproxyapi",
            fetchFn: makeEndpointFetch(
                {
                    "/user/models": () =>
                        jsonResponse({ models: [{ id: "user-model" }] }),
                    "/models": () =>
                        jsonResponse({ data: [{ id: "standard-model" }] }),
                },
                (u) => requested.push(u),
            ),
        },
    );
    assertEquals(requested.sort(), [
        "https://proxy.example.com/user/models",
        "https://proxy.example.com/v1/models",
    ]);
    assertEquals(merged.map((m) => m.id), ["standard-model"]);
});

test("CLIProxy inherits missing flags and respects explicit true and false", async () => {
    const declared = { supports_tools: true, supports_vision: true };
    const models = await discoverProviderModels("https://proxy.example.com/v1", "key", {
        discoveryMode: "cliproxyapi",
        fetchFn: makeEndpointFetch({
            "/v1/models": () => jsonResponse({ data: [
                { id: "a" }, { id: "b", ...declared }, { id: "c", ...declared },
            ] }),
            "/user/models": () => jsonResponse({ models: [
                { id: "a", ...declared },
                { id: "b", capabilities: { tools: false, vision: false, streaming: false, text: false } },
                { id: "c" },
            ] }),
        }),
    });
    assertEquals(models.map((m) => [m.supportsTools, m.supportsVision, m.supportsStreaming, m.supportsText]), [
        [true, true, true, true], [true, true, false, false], [true, true, true, true],
    ]);
});

test("CLIProxy image declarations include explicit denial and preserve unspecified fields", async () => {
    const models = await discoverProviderModels("https://proxy.example.com/v1", "key", {
        discoveryMode: "cliproxyapi",
        fetchFn: makeEndpointFetch({
            "/v1/models": () => jsonResponse({ data: [
                { id: "a", supports_image_editing: true },
                { id: "b", supports_image_generation: true },
            ] }),
            "/user/models": () => jsonResponse({ models: [
                { id: "a", supports_image_generation: true, supports_image_editing: false },
                { id: "b", supports_image_editing: true },
            ] }),
        }),
    });
    assertEquals(models.map((m) => [m.supportsImageGeneration, m.supportsImageEditing]), [
        [true, true], [true, true],
    ]);
});

function catalog(baseUrl: string, data: unknown[]) {
    return discoverProviderCatalog(baseUrl, "key", {
        fetchFn: makeEndpointFetch({ "/models": () => jsonResponse({ data }) }),
    });
}

test("primary deprecated false overrides Home while an omitted flag accepts Home", async () => {
    const { models } = await discoverProviderCatalog("https://gateway.example.com/v1", "key", {
        discoveryMode: "cliproxyapi",
        fetchFn: makeEndpointFetch({
            "/v1/models": () => jsonResponse({ data: [{ id: "o3", deprecated: false }, { id: "other" }] }),
            "/user/models": () => jsonResponse({ data: [{ id: "o3", deprecated: true }, { id: "other", status: "deprecated" }] }),
        }),
    });
    assertEquals(models.map(m => [m.id, m.deprecated, m.evidence?.deprecated]), [
        ["o3", false, "provider"], ["other", true, "home"],
    ]);
});

test("official presets require the exact route and snapshot; explicit denials win", async () => {
    const { models } = await catalog("https://api.openai.com/v1/", [
        { id: "gpt-image-2" },
        { id: "gpt-image-2-2026-04-21", supports_image_editing: false },
        { id: "gpt-image-2-2026-04-22" },
        { id: "gpt-6.3-astra", supports_tools: false },
        { id: "gpt-image-2.6-flare" },
    ]);
    assertEquals(models.map(m => [m.source, m.supportsText, m.supportsImageGeneration, m.supportsImageEditing, m.deprecated]), [
        ["preset", false, true, true, true],
        ["preset", false, true, false, true],
        ["suggestion", false, undefined, undefined, undefined],
        ["preset", true, undefined, undefined, undefined],
        ["suggestion", false, undefined, undefined, undefined],
    ]);
    assertEquals(models[0].imageProtocol, "openai");
    assertEquals([models[3].supportsVision, models[3].supportsStreaming, models[3].supportsTools], [true, true, false]);
    assertEquals(models[3].reasoningCapability.levels, ["low", "medium", "high", "xhigh", "max"]);
});

test("bare IDs do not grant an Images capability or reliable default chat classification", async () => {
    for (const base of ["https://api.openai.com/tenant/v1", "https://api.openai.com.example.org/v1", "https://cliproxy.example.org/v1"]) {
        const { models, extendedComplete } = await catalog(base, [
            { id: "gpt-image-2" }, { id: "gpt-image-2.6-flare" }, { id: "voice-tts" },
            { id: "text-embedding-3-small" }, { id: "bge-reranker" }, { id: "omni-moderation-latest" },
            { id: "gpt-6.3-astra" }, { id: "unknown-bare-model" },
        ]);
        assertEquals(extendedComplete, undefined);
        assertEquals(models.map(m => m.supportsText), [false, false, false, false, false, false, true, true]);
        assertEquals(models[6].source, "preset");
        assertEquals(models[6].supportsVision, true);
        assertEquals(models[6].supportsNativeWebSearch, undefined);
        assertEquals(models[7].source, "unknown");
        assertEquals(models[7].supportsVision, false);
        assertEquals(models[0].suggestedImageGeneration, true);
        assertEquals(models[0].imageProtocol, "openai");
        assertEquals(models.every(m => !m.supportsImageGeneration && !m.supportsImageEditing && !m.deprecated), true);
    }
});

test("text output does not turn transcription or image recognition into chat", () => {
    const models = normalizeRawModels([
        { id: "whisper-1", output_modalities: ["text"] },
        { id: "reader", architecture: { input_modalities: ["IMAGE"], output_modalities: ["TEXT"] } },
        { id: "opaque", inputModalities: ["audio"], outputModalities: ["text"] },
        { id: "paint", supports_image_generation: true, output_modalities: ["text", "image"] },
        { id: "audio-chat", input_modalities: ["audio"], output_modalities: ["text"], endpoints: ["/v1/chat/completions"] },
        { id: "image-chat", supports_text: true, output_modalities: ["text"] },
    ]);
    assertEquals(models.map(m => [m.supportsText, m.evidence?.chat]), [
        [false, "suggestion"], [false, "suggestion"], [false, "suggestion"], [false, "suggestion"],
        [true, "provider"], [true, "provider"],
    ]);
    assertEquals([models[1].supportsVision, models[3].supportsImageGeneration], [true, true]);
});

test("DeepSeek modalities and declared effort preserve identity and order without inventing defaults", () => {
    const [flash, other, denied] = normalizeRawModels([
        { id: "deepseek-v4.1-flash", name: "DeepSeek-V4.1-Flash", context_window: 1048576, max_output_tokens: 393216,
            input_modalities: ["text", "image"], output_modalities: ["text"],
            effort: { supported_levels: ["low", "high", "max"], default_level: "high" } },
        { id: "other", reasoning: true },
        { id: "denied", reasoning: false, effort: { supported_levels: ["low"] } },
    ]);
    assertEquals([flash.id, flash.displayName, flash.supportsVision, flash.supportsText, flash.supportsImageGeneration],
        ["deepseek-v4.1-flash", "DeepSeek-V4.1-Flash", true, true, false]);
    assertEquals([flash.rawMetadata?.contextWindow, flash.rawMetadata?.max_output_tokens], [1048576, 393216]);
    assertEquals(flash.reasoningCapability, { status: "supported", levels: ["low", "high", "max"], defaultLevel: "high", source: "provider" });
    assertEquals([other.reasoningCapability.levels, other.reasoningCapability.defaultLevel], [[], undefined]);
    assertEquals(denied.reasoningCapability.status, "unsupported");
});

test("OpenRouter queries non-text models and distinguishes chat output from direct Images", async () => {
    const urls: string[] = [];
    const { models } = await discoverProviderCatalog("https://openrouter.ai/api/v1", "key", {
        fetchFn: makeEndpointFetch({ "/models": () => jsonResponse({ data: [
            { id: "chat", architecture: { input_modalities: ["image"], output_modalities: ["text", "image"] },
                supported_parameters: ["tools", "reasoning"], endpoints: ["/api/v1/chat/completions"] },
            { id: "paint", output_modalities: ["image"], endpoints: ["/api/v1/images/generations"] },
            { id: "edit", output_modalities: ["image"], endpoints: ["/api/v1/images/edits"] },
            { id: "unknown-path", output_modalities: ["image"] },
        ] }) }, url => urls.push(url)),
    });
    assertEquals(urls, ["https://openrouter.ai/api/v1/models?output_modalities=text,image"]);
    assertEquals(models.map(m => [m.supportsText, m.supportsImageGeneration, m.supportsImageEditing]), [
        [true, false, false], [false, true, false], [false, false, true], [false, undefined, undefined],
    ]);
    assertEquals([models[0].supportsTools, models[0].supportsVision, models[0].reasoningCapability.levels], [true, true, []]);
});

test("Home never receives credentials, fills only missing fields and cannot add pricing", async () => {
    const requests: [string, string | null, RequestCredentials | undefined][] = [];
    const result = await discoverProviderCatalog("https://proxy.example.org/acme/v1", "key", {
        discoveryMode: "cliproxyapi",
        fetchFn: makeEndpointFetch({
            "/v1/models": () => jsonResponse({ data: [{ id: "gpt-image-2", reasoning: false, supports_image_generation: false, supports_vision: false }] }),
            "/user/models": () => jsonResponse({ models: [{ id: "gpt-image-2", display_name: "Paint", pricing: { prompt: 123 },
                modalities: { status: "known", input: ["image"], output: ["image"] },
                capabilities: { tool_calling: { status: "supported" }, reasoning: { status: "supported" }, imageGeneration: true } }] }),
        }, (url, init) => requests.push([url, new Headers(init?.headers).get("authorization"), init?.credentials])),
    });
    assertEquals(requests[1], ["https://proxy.example.org/acme/user/models", null, "omit"]);
    const [m] = result.models;
    assertEquals([m.displayName, m.supportsTools, m.supportsVision, m.supportsText, m.reasoningCapability.status], ["Paint", true, false, false, "unsupported"]);
    assertEquals([m.supportsImageGeneration, m.suggestedImageGeneration, m.rawMetadata?.pricing], [false, undefined, undefined]);
    assertEquals([result.complete, result.extendedComplete], [true, true]);
});

test("input alone never identifies chat; explicit false blocks suggestions and preset fallbacks", async () => {
    const [image, unknown, home] = normalizeRawModels([
        { id: "gpt-image-2", supports_image_generation: false, input_modalities: ["text", "image"] },
        { id: "unnamed", input_modalities: ["text"], capabilities: { tool_calling: { status: "unknown" } } },
        { id: "mixed", supports_text: true, modalities: { status: "known", input: ["text"], output: ["audio"] } },
    ]);
    assertEquals([image.supportsText, image.supportsVision, image.suggestedImageGeneration], [false, true, undefined]);
    assertEquals([unknown.supportsText, unknown.supportsStreaming, unknown.source], [true, true, "unknown"]);
    assertEquals(home.supportsText, false);
    const result = await catalog("https://api.openai.com/v1", [
        { id: "gpt-6.3-astra", reasoning: false, supports_streaming: false, supports_vision: false },
        { id: "gpt-image-2", supports_image_generation: false },
    ]);
    const [astra, edit] = result.models;
    assertEquals([astra.supportsTools, astra.supportsStreaming, astra.supportsVision, astra.reasoningCapability.status], [true, false, false, "unsupported"]);
    assertEquals([edit.supportsImageGeneration, edit.supportsImageEditing], [false, true]);
});

test("tenant and lookalike endpoints never inherit the OpenRouter filter or probe Home by URL", async () => {
    for (const base of ["https://openrouter.ai/tenant/api/v1", "https://openrouter.ai.example.org/api/v1", "https://cliproxy.example.org/v1"]) {
        const urls: string[] = [];
        await discoverProviderCatalog(base, "key", {
            fetchFn: makeEndpointFetch({ "/models": () => jsonResponse({ data: [{ id: "plain", provider: "not-cliproxyapi" }] }) }, url => urls.push(url)),
        });
        assertEquals(urls, [base + "/models"]);
    }
});

test("a failed or partial Home catalog does not change main completeness", async () => {
    for (const response of [new Response(null, { status: 503 }), jsonResponse({ has_more: true, models: [{ id: "existing" }] })]) {
        const result = await discoverProviderCatalog("https://proxy.example.org/v1", "key", {
            discoveryMode: "cliproxyapi",
            fetchFn: makeEndpointFetch({
                "/v1/models": () => jsonResponse({ data: [{ id: "existing" }] }),
                "/user/models": () => response,
            }),
        });
        assertEquals([result.complete, result.extendedComplete, result.models[0].id], [true, false, "existing"]);
    }
});
