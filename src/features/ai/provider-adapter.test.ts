import { test } from "vitest";
import { assertEquals, assertRejects } from "@std/assert";
import { jsonResponse } from "../../testing/helpers.ts";
import { OpenAIClientError } from "./client.ts";
import {
    CLIProxyAPIHomeAdapter,
    type DiscoveredModelWithCapabilities,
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
            "http://localhost:8080/v1/chat",
            "/user/models",
            "http://localhost:8080/user/models",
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
            ["claude-sonnet-4-5", false],
            ["gpt-4.1-mini", false],
            ["o3-mini", false],
            ["grok-3", false],
            ["llama-4-scout", false],
            ["deepseek-chat", false],
        ],
    );
});

test("ProviderAdapter: hasCLIProxyDiscriminator distinguishes cliproxy from generic capabilities", () => {
    assertEquals(
        hasCLIProxyDiscriminator("https://cliproxy.example.com/v1"),
        true,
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

test("ProviderAdapter: Auto mode is /models-first and enriches cliproxy URLs via /user/models", async () => {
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
                            data: [{ id: "model-std", name: "Standard Model" }],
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
    assertEquals(merged.map((m) => m.id).sort(), [
        "standard-model",
        "user-model",
    ]);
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
        [true, true, true, true], [false, false, false, false], [true, true, true, true],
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
        [true, false], [true, true],
    ]);
});
