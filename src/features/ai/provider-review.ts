import type { ManualPrice } from "@shared/ai/pricing.ts";
import type { PurposeDefaults } from "@shared/ai/capability.ts";
import type { ApplyProviderPreview, PreviewModel } from "@shared/ai/provider-preview.ts";
import type { ModelRow, ProviderRow } from "./capability-policy.ts";
import type { ProviderCatalog } from "./provider-adapter.ts";
import { planModel, reviewModel, withdrawModel } from "./provider-model-plan.ts";
import { AiServiceError } from "./errors.ts";

export function compareCatalog(provider: ProviderRow, rows: ModelRow[], defaults: PurposeDefaults,
    catalog: ProviderCatalog, now: number, rates: Map<string, ManualPrice>) {
    const { baseUrl, protocol } = provider;
    const known = new Map(rows.map(row => [row.modelId, row]));
    const results: PreviewModel[] = [];
    function compare(next: PreviewModel, previous: PreviewModel | undefined, row: ModelRow | undefined, changed: boolean) {
        const affected = row ? Object.entries(defaults).filter(([, id]) => id === row.id).map(([purpose]) => purpose) : [];
        if (row?.isDefault && !affected.includes("chat")) affected.push("chat");
        results.push({ ...next, changed, previous, defaults: affected, ...(row && !catalog.complete && { locked: true }) });
    }
    for (const model of catalog.models) {
        const row = known.get(model.id);
        known.delete(model.id);
        const previous = row && reviewModel(baseUrl, protocol, model.id, row, now, rates.get(model.id));
        const patch = row && (!catalog.complete || previous?.manual) ? undefined : planModel(protocol, model, catalog, now, row);
        compare(patch ? reviewModel(baseUrl, protocol, model.id, patch, now, rates.get(model.id)) : previous!, previous, row, !!patch);
    }
    for (const row of known.values()) {
        const previous = reviewModel(baseUrl, protocol, row.modelId, row, now, rates.get(row.modelId));
        const missing = catalog.complete && !!withdrawModel(row);
        compare(missing ? { ...previous, missing: true } : previous, previous, row, missing);
    }
    return results;
}

export function selectedModels(input: ApplyProviderPreview, rows: ModelRow[], catalog: ProviderCatalog) {
    const selected = new Set(input.selected);
    const available = new Set(catalog.models.map(model => model.id));
    const stored = new Set(rows.map(row => row.modelId));
    if (!selected.size || selected.size !== input.selected.length ||
        input.selected.some(id => !available.has(id) && !(catalog.complete && stored.has(id))) ||
        input.changes?.some(choice => !selected.has(choice.id)) ||
        [input.generationDefault, input.editingDefault].some(id => id && !selected.has(id)))
        throw new AiServiceError("请只选择本次预览中的模型和对应变更", 400);
    return selected;
}
