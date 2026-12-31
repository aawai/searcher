import { test } from "vitest";
import { assertEquals, assertRejects } from "@std/assert";
import { jsonResponse } from "../../testing/helpers.ts";
import { OpenAIClientError } from "./client.ts";
import {
    discoverProviderCatalog,
    discoverProviderModels,
    normalizeRawModels,
    OpenAICompatibleAdapter,
    redactSensitiveData,
} from "./provider-adapter.ts";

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

test("ProviderAdapter: redactSensitiveData", () => {
    const redacted = redactSensitiveData(
        "Request failed with key sk-secret-123456789 and Bearer sk-another-token-abc",
        "sk-secret-123456789",
    );
    assertEquals(redacted.includes("sk-secret-123456789"), false);
    assertEquals(redacted.includes("sk-another-token-abc"), false);
    assertEquals(redacted.includes("[REDACTED]"), true);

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

test("ProviderAdapter rejects credential-bearing redirects", async () => {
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

});

test("both discovery modes use only the authenticated tenant catalog despite legacy markers", async () => {
    const root = "https://proxy.example.org/tenant/v1";
    for (const discoveryMode of ["auto", "openai-compatible"] as const) {
        const requests: string[] = [];
        const models = await discoverProviderModels(root, "key", {
            discoveryMode,
            fetchFn: makeEndpointFetch({
                "/models": () => jsonResponse({ data: [{ id: "standard", provider: "cliproxyapi", cliproxy: true, streaming: false }] }),
            }, (url, init) => {
                requests.push(url);
                assertEquals(new Headers(init?.headers).get("authorization"), "Bearer key");
                assertEquals(init?.redirect, "error");
            }),
        });
        assertEquals(requests, [root + "/models"]);
        assertEquals(models.map(m => [m.id, m.supportsStreaming]), [["standard", false]]);
    }
});

function catalog(baseUrl: string, data: unknown[]) {
    return discoverProviderCatalog(baseUrl, "key", {
        fetchFn: makeEndpointFetch({ "/models": () => jsonResponse({ data }) }),
    });
}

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
        const { models } = await catalog(base, [
            { id: "gpt-image-2" }, { id: "gpt-image-2.6-flare" }, { id: "voice-tts" },
            { id: "text-embedding-3-small" }, { id: "bge-reranker" }, { id: "omni-moderation-latest" },
            { id: "gpt-6.3-astra" }, { id: "unknown-bare-model" },
        ]);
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
        [false, "suggestion"], [false, "derived"], [false, "derived"], [false, "suggestion"],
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

test("input alone never identifies chat; explicit false blocks suggestions and preset fallbacks", async () => {
    const [image, unknown, mixed] = normalizeRawModels([
        { id: "gpt-image-2", supports_image_generation: false, input_modalities: ["text", "image"] },
        { id: "unnamed", input_modalities: ["text"], capabilities: { tool_calling: { status: "unknown" } } },
        { id: "mixed", supports_text: true, modalities: { status: "known", input: ["text"], output: ["audio"] } },
    ]);
    assertEquals([image.supportsText, image.supportsVision, image.suggestedImageGeneration], [false, true, undefined]);
    assertEquals([unknown.supportsText, unknown.supportsStreaming, unknown.source], [true, true, "unknown"]);
    assertEquals(mixed.supportsText, false);
    const result = await catalog("https://api.openai.com/v1", [
        { id: "gpt-6.3-astra", reasoning: false, supports_streaming: false, supports_vision: false },
        { id: "gpt-image-2", supports_image_generation: false },
    ]);
    const [astra, edit] = result.models;
    assertEquals([astra.supportsTools, astra.supportsStreaming, astra.supportsVision, astra.reasoningCapability.status], [true, false, false, "unsupported"]);
    assertEquals([edit.supportsImageGeneration, edit.supportsImageEditing], [false, true]);
});

test("tenant and lookalike endpoints never inherit the OpenRouter filter", async () => {
    for (const base of ["https://openrouter.ai/tenant/api/v1", "https://openrouter.ai.example.org/api/v1", "https://cliproxy.example.org/v1"]) {
        const urls: string[] = [];
        await discoverProviderCatalog(base, "key", {
            fetchFn: makeEndpointFetch({ "/models": () => jsonResponse({ data: [{ id: "plain", provider: "not-cliproxyapi" }] }) }, url => urls.push(url)),
        });
        assertEquals(urls, [base + "/models"]);
    }
});
