import { expect, it, vi } from "vitest";
import { parseModelMetadata, populateModelDtoCapabilities, resolveNativeWebSearchModeFromMetadata } from "./model-capabilities.ts";
import { classifyCatalogModel, pickRecommendedDefaultModel, mergeConnectionEvidence } from "./provider-catalog-rules.ts";
import { referencePrices } from "./reference-prices.ts";
import { catalogMetadata, planModel } from "./provider-model-plan.ts";

const primary = { supported_parameters: ["reasoning"] };

it("a search parameter neither enables Responses nor clears a connection denial", () => {
    const inferred = classifyCatalogModel("custom", { supported_parameters: ["web_search_options"] });
    expect(resolveNativeWebSearchModeFromMetadata(catalogMetadata(inferred, {}, 1), "openai-compatible")).toBe("disabled");
    const denied = catalogMetadata(classifyCatalogModel("custom", { supports_web_search: false }), {}, 1);
    const merged = mergeConnectionEvidence(inferred, denied, 2);
    const saved = parseModelMetadata(JSON.stringify(catalogMetadata(merged, denied, 2)));
    expect(saved.fields?.nativeWebSearch).toMatchObject({ value: false, updatedAt: 1 });
    const direct = mergeConnectionEvidence(classifyCatalogModel("custom", { supports_web_search: true }), saved, 3);
    expect(resolveNativeWebSearchModeFromMetadata(catalogMetadata(direct, saved, 3), "openai-compatible")).toBe("openai_responses");
});

it.each(["gemini", "anthropic"] as const)("input limits survive repeated %s protocol discovery", protocol => {
    const raw = { supportedGenerationMethods: ["generateContent"] };
    const implicit = classifyCatalogModel("custom", raw, undefined, protocol);
    expect(implicit.supportsText).toBe(true);
    let saved = catalogMetadata(implicit, {}, 1);
    const restricted = classifyCatalogModel("custom", { ...raw, input_modalities: ["image"] }, undefined, protocol);
    for (const [index, model] of [restricted, restricted, implicit].entries()) {
        const merged = mergeConnectionEvidence(model, saved, index + 2);
        expect(merged.supportsText).toBe(false);
        saved = parseModelMetadata(JSON.stringify(catalogMetadata(merged, saved, index + 2)));
    }
    const direct = classifyCatalogModel("custom", { supports_text: true }, undefined, protocol);
    expect(mergeConnectionEvidence(direct, saved, 5).supportsText).toBe(true);
});

it("a newly declared image generator displaces earlier implicit Gemini chat support", () => {
    const raw = { supportedGenerationMethods: ["generateContent"] };
    const saved = catalogMetadata(classifyCatalogModel("custom", raw, undefined, "gemini"), {}, 1);
    const generator = classifyCatalogModel("custom", { ...raw, supports_image_generation: true }, undefined, "gemini");
    const merged = mergeConnectionEvidence(generator, saved, 2);
    expect(merged.supportsText).toBe(false);
    expect(catalogMetadata(merged, saved, 2).fields?.chat.value).toBe(false);
});

it("V10 weak evidence cannot release previous denials, even after a second reload", () => {
    let saved = catalogMetadata(classifyCatalogModel("o3", { supports_text: false, streaming: false,
        reasoning: false, deprecated: true, max_input_tokens: 128, max_output_tokens: 64 }), {}, 1);
    for (const field of Object.values(saved.fields!)) if (field.source === "provider") field.source = "legacy";
    saved.legacyChat = { chat: false, textOutput: true };
    for (const now of [2, 3]) {
        const fresh = classifyCatalogModel("o3", { output_modalities: now === 2 ? ["image"] : ["text"], ...primary });
        const model = mergeConnectionEvidence(fresh, parseModelMetadata(JSON.stringify(saved)), now);
        expect(model).toMatchObject({ supportsText: false, supportsStreaming: false, deprecated: true,
            maxInputTokens: 128, maxOutputTokens: 64, reasoningCapability: { status: "unsupported" } });
        expect(pickRecommendedDefaultModel([model], new Map([["o3", { chat: true }]]))).toBeUndefined();
        saved = catalogMetadata(model, saved, now);
        expect(saved.fields?.streaming).toMatchObject({ value: false, source: "legacy", updatedAt: 1 });
        expect(saved.fields?.chat).toMatchObject({ value: false, source: "legacy", updatedAt: 1 });
    }
    const direct = classifyCatalogModel("o3", { streaming: true, supports_text: true, deprecated: false });
    expect(mergeConnectionEvidence(direct, saved, 1).supportsStreaming).toBe(false);
    const active = mergeConnectionEvidence(direct, saved, 4);
    expect(pickRecommendedDefaultModel([active])?.id).toBe("o3");
    const reloaded = parseModelMetadata(JSON.stringify(catalogMetadata(active, saved, 4)));
    expect(mergeConnectionEvidence(classifyCatalogModel("o3", {}), reloaded, 5).supportsText).toBe(true);
});

it.each([0, 10])("V10 preserves the denial and shows opposing support when the old timestamp is %i", updatedAt => {
    const saved = catalogMetadata(classifyCatalogModel("custom", { streaming: false }), {}, updatedAt);
    saved.fields!.streaming.source = "legacy";
    const fresh = classifyCatalogModel("custom", { streaming: true });
    const merged = mergeConnectionEvidence(fresh, saved, 10);
    expect(merged.supportsStreaming).toBe(false);
    const reloaded = parseModelMetadata(JSON.stringify(catalogMetadata(merged, saved, 10)));
    expect(reloaded.fields?.streaming).toMatchObject({ source: "legacy", value: false, updatedAt, conflictingSupportAt: 10 });
    const later = mergeConnectionEvidence(fresh, reloaded, 11);
    expect(later.supportsStreaming).toBe(updatedAt > 0);
    expect(catalogMetadata(later, reloaded, 11).fields?.streaming.conflictingSupportAt).toBe(updatedAt ? undefined : 11);
});

it("same-response conflicts favor explicit denial and input limits are not context sizes", () => {
    const model = classifyCatalogModel("custom", { supports_streaming: true, capabilities: { streaming: false }, max_input_tokens: 123 });
    expect(model.supportsStreaming).toBe(false);
    expect(model.contextWindow).toBeUndefined();
    expect(catalogMetadata(model, {}, 1).maxInputTokens).toBe(123);
    expect(catalogMetadata(model, {}, 1).fields?.streaming).toMatchObject({ value: false, conflictingSupportAt: 1 });
});

it.each(["gpt-5", "gpt-5-mini", "gpt-5-nano"])("offers original reasoning levels for %s and its snapshot", id => {
    for (const modelId of [id, `${id}-2025-08-07`]) {
        const model = classifyCatalogModel(modelId, {});
        const metadataJson = JSON.stringify(catalogMetadata(model, {}, 1));
        expect(populateModelDtoCapabilities({ id: "row", modelId, metadataJson }).reasoningEfforts)
            .toEqual(["minimal", "low", "medium", "high"]);
    }
});

it.each(["gpt-5.4", "gpt-5.5"])("keeps newer reasoning levels for %s", id => {
    expect(classifyCatalogModel(id, {}).reasoningCapability.levels).toEqual(["none", "low", "medium", "high", "xhigh"]);
});

it.each(["o3-textonly", "o1-mini-private", "o3.preview"])("does not infer strict reasoning for %s", modelId => {
    const model = classifyCatalogModel(modelId, {});
    const metadataJson = JSON.stringify(catalogMetadata(model, {}, 1));
    expect(populateModelDtoCapabilities({ id: "row", modelId, metadataJson })).toMatchObject({
        supportsReasoning: false, isReasoningStrict: false, reasoningEfforts: [],
    });
});

it.each([['gemini-2.5-pro', false], ['google/gemini-2.5-pro-preview-06-05', false], ['gemini-2.5-flash', true]] as const)(
    "offers explicit thinking disablement only on supported Gemini 2.5 variants: %s", (id, canDisable) => {
        const model = classifyCatalogModel(id, {}, undefined, "gemini");
        expect(model.reasoningCapability.levels).toContain("high");
        expect(model.reasoningCapability.levels.includes("none")).toBe(canDisable);
    },
);

it("V9 public evidence fills missing fields without overriding connection limits or enabling gateway features", () => {
    const authority = { source: "modelsDev", version: "modelsDev:test/o3@7", updatedAt: 7 };
    const lookup = vi.spyOn(referencePrices, "capabilities").mockReturnValue({ expiresAt: 300, fields: {
        tools: { ...authority, value: true }, vision: { ...authority, value: true },
        reasoning: { ...authority, source: "conflict", value: { status: "unknown", source: "inferred", levels: [] } },
        maxInputTokens: { ...authority, value: 1024 }, contextWindow: { ...authority, value: 8192 },
    } });
    try {
        const model = classifyCatalogModel("o3", { context_window: 4096, supports_tools: false, streaming: false }, "https://proxy.example/v1/models");
        expect(model).toMatchObject({ supportsVision: true, supportsTools: false, supportsStreaming: false,
            maxInputTokens: 1024, contextWindow: 4096, reasoningCapability: { status: "unknown" } });
        expect(model.supportsNativeWebSearch).toBeUndefined();
        const metadataJson = JSON.stringify(catalogMetadata(model, {}, 100));
        expect(parseModelMetadata(metadataJson).fields?.vision).toEqual({ ...authority, value: true });
        expect(populateModelDtoCapabilities({ id: "row", modelId: model.id, metadataJson }).supportsReasoning).toBe(false);
    } finally {
        lookup.mockRestore();
    }
});

it("V14 an unreviewed refresh may disable a default but cannot restore it or relax a limit", () => {
    const active = classifyCatalogModel("custom", { supports_text: true, streaming: true, max_input_tokens: 200 });
    const catalog = { models: [active], complete: true };
    const identity = { id: "row", modelId: active.id, providerId: "p", updatedAt: 1 };
    const existing = { ...identity, ...planModel("openai-compatible", active, catalog, 1, undefined, undefined, false, true)! };
    expect(existing.isDefault).toBe(true);
    const denied = classifyCatalogModel("custom", { streaming: false, max_input_tokens: 100 });
    const restricted = { ...existing, ...planModel("openai-compatible", denied, { ...catalog, models: [denied] }, 2, existing,
        undefined, false, false, true, false) };
    expect(restricted.isDefault).toBe(false);
    expect(parseModelMetadata(restricted.metadataJson).pendingChatReselection).toBe(true);
    expect(() => planModel("openai-compatible", active, catalog, 3, restricted, undefined, false, false, true, false)).toThrow(/确认/);
    expect(planModel("openai-compatible", active, catalog, 3, restricted)).toMatchObject({ supportsStreaming: true, isDefault: false });
});

it("legacyUnverified accepts direct declarations on review while keeping unknown disabled columns across sparse refreshes", () => {
    const existing = {
        id: "row", modelId: "old-model", providerId: "p", updatedAt: 1,
        displayName: "Old", enabled: true, visibleToUsers: true, isDefault: false,
        supportsText: true, supportsStreaming: false, supportsVision: false, supportsTools: false,
        metadataJson: JSON.stringify({ legacyUnverified: true }),
    };
    const sparse = classifyCatalogModel("old-model", {});
    const sparseCatalog = { models: [sparse], complete: true };
    const first = { ...existing, ...planModel("openai-compatible", sparse, sparseCatalog, 2, existing) };
    expect(first.supportsStreaming).toBe(false);
    expect(first.supportsTools).toBe(false);
    const second = { ...first, ...planModel("openai-compatible", sparse, sparseCatalog, 3, first) };
    expect(second.supportsStreaming).toBe(false);
    expect(second.supportsTools).toBe(false);
    const direct = classifyCatalogModel("old-model", { streaming: true, supports_tools: true });
    const directCatalog = { models: [direct], complete: true };
    expect(() => planModel("openai-compatible", direct, directCatalog, 4, existing, undefined, false, false, true, false))
        .toThrow(/确认/);
    const applied = planModel("openai-compatible", direct, directCatalog, 4, existing);
    expect(applied).toMatchObject({ supportsStreaming: true, supportsTools: true });
});

it("anthropic implicit chat does not shadow denials and Models.dev chat=false stays authoritative over suggestions", () => {
    const embed = classifyCatalogModel("text-embedding-3-small", { output_modalities: ["image"] }, undefined, "anthropic");
    expect(embed.supportsText).toBe(false);
    expect(embed.evidence?.chat).toBe("derived");
    const lookup = vi.spyOn(referencePrices, "capabilities").mockReturnValue({ expiresAt: 300, fields: {
        chat: { source: "modelsDev", value: false, version: "modelsDev:test/whisper@1", updatedAt: 1 },
    } });
    try {
        const whisper = classifyCatalogModel("whisper-1", {}, "https://proxy.example/v1/models", "anthropic");
        expect(whisper.supportsText).toBe(false);
        expect(whisper.evidence?.chat).toBe("modelsDev");
    } finally {
        lookup.mockRestore();
    }
});

it("manualCatalog omits unrelated catalog metadata such as deprecated and nativeWebSearch", async () => {
    const { manualCatalog } = await import("./provider-setup.ts");
    const lookup = vi.spyOn(referencePrices, "capabilities").mockReturnValue({ expiresAt: 300, fields: {
        tools: { source: "modelsDev", value: true, version: "modelsDev:openai/gpt-image-2@1", updatedAt: 1 },
        chat: { source: "modelsDev", value: false, version: "modelsDev:openai/gpt-image-2@1", updatedAt: 1 },
    } });
    try {
        const [entry] = manualCatalog([{ id: "gpt-image-2", chat: true }], {
            protocol: "openai-compatible", baseUrl: "https://api.openai.com/v1",
        }).models;
        expect(entry.supportsText).toBe(true);
        expect(entry.supportsStreaming).toBe(true);
        expect(entry.supportsTools).toBe(true);
        expect(entry.deprecated).toBeUndefined();
        expect(entry.suggestedImageGeneration).toBeUndefined();
        expect(entry.supportsNativeWebSearch).toBeUndefined();
        expect(entry.evidence?.chat).toBeUndefined();
        expect(entry.evidence?.streaming).toBeUndefined();
        expect(entry.reference?.fields.chat).toBeUndefined();
    } finally {
        lookup.mockRestore();
    }
});
