import { expect, it } from "vitest";
import { parseModelMetadata, populateModelDtoCapabilities } from "./model-capabilities.ts";
import { classifyCatalogModel, pickRecommendedDefaultModel, retainHomeSupplement } from "./provider-catalog-rules.ts";
import { catalogMetadata } from "./provider-model-plan.ts";

const primary = { supported_parameters: ["reasoning"] };

it.each([
    { home: { reasoning: false }, status: "unsupported", levels: [] },
    { home: { reasoning_efforts: ["high"] }, status: "supported", levels: ["high"] },
])("prefers Home reasoning details over a support flag and preset: $status", ({ home, status, levels }) => {
    const model = classifyCatalogModel("o3", primary, undefined, home);
    expect(model.reasoningCapability).toMatchObject({ status, levels });
    expect(model.reasoningCapability.defaultLevel).toBeUndefined();
    const saved = parseModelMetadata(JSON.stringify(catalogMetadata(model, {}, true, 1)));
    const retained = retainHomeSupplement(classifyCatalogModel("o3", primary), saved, true);
    expect(retained.reasoningCapability).toMatchObject({ status, levels });
    const fresh = classifyCatalogModel("o3", { reasoning_efforts: ["low"] });
    expect(retainHomeSupplement(fresh, saved, true).reasoningCapability.levels).toEqual(["low"]);
});

it("restores a primary model explicitly marked active during a Home outage", () => {
    const old = classifyCatalogModel("o3", {}, undefined, { deprecated: true });
    const saved = catalogMetadata(old, {}, true, 1);
    const active = retainHomeSupplement(classifyCatalogModel("o3", { deprecated: false }), saved, true);
    expect(pickRecommendedDefaultModel([active])?.id).toBe("o3");
    const refreshed = parseModelMetadata(JSON.stringify(catalogMetadata(active, saved, true, 2)));
    expect(refreshed.deprecated).toBe(false);
    expect(refreshed.fields?.deprecated).toMatchObject({ value: false, source: "provider" });
});

it.each(["gpt-5", "gpt-5-mini", "gpt-5-nano"])("offers original reasoning levels for %s and its snapshot", id => {
    for (const modelId of [id, `${id}-2025-08-07`]) {
        const model = classifyCatalogModel(modelId, primary);
        const metadataJson = JSON.stringify(catalogMetadata(model, {}, false, 1));
        expect(populateModelDtoCapabilities({ id: "row", modelId, metadataJson }).reasoningEfforts)
            .toEqual(["minimal", "low", "medium", "high"]);
    }
});

it.each(["gpt-5.4", "gpt-5.5"])("keeps newer reasoning levels for %s", id => {
    expect(classifyCatalogModel(id, {}).reasoningCapability.levels).toEqual(["none", "low", "medium", "high", "xhigh"]);
});

it("keeps Home deprecation across failed refreshes until a complete catalog clears it", () => {
    const model = classifyCatalogModel("o3", {}, undefined, { status: "deprecated" });
    const fresh = classifyCatalogModel("o3", {});
    const alternative = classifyCatalogModel("other", { supports_text: true });
    let saved = catalogMetadata(model, {}, true, 1);
    for (const now of [2, 3]) {
        const retained = retainHomeSupplement(fresh, parseModelMetadata(JSON.stringify(saved)), true);
        expect(pickRecommendedDefaultModel([retained, alternative])?.id).toBe("other");
        saved = catalogMetadata(retained, saved, true, now);
    }
    expect(catalogMetadata(fresh, saved, true, 4).deprecated).toBeUndefined();
});

it.each(["o3-textonly", "o1-mini-private", "o3.preview"])("does not infer strict reasoning for %s", modelId => {
    const model = classifyCatalogModel(modelId, {});
    const metadataJson = JSON.stringify(catalogMetadata(model, {}, false, 1));
    expect(populateModelDtoCapabilities({ id: "row", modelId, metadataJson })).toMatchObject({
        supportsReasoning: false, isReasoningStrict: false, reasoningEfforts: [],
    });
});

it.each([['gemini-2.5-pro', false], ['google/gemini-2.5-pro-preview-06-05', false], ['gemini-2.5-flash', true]] as const)(
    "offers explicit thinking disablement only on supported Gemini 2.5 variants: %s", (id, canDisable) => {
        const model = classifyCatalogModel(id, primary, undefined, undefined, "gemini");
        expect(model.reasoningCapability.levels).toContain("high");
        expect(model.reasoningCapability.levels.includes("none")).toBe(canDisable);
    },
);
