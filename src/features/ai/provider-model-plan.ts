import { isDeepStrictEqual } from "node:util";
import type { ModelChoice, ModelFields, PreviewModel } from "@shared/ai/provider-preview.ts";
import type { ProviderProtocol } from "@shared/ai/provider-protocol.ts";
import { priceSummary, type ModelPrice } from "@shared/ai/pricing.ts";
import type { ModelRow } from "./capability-policy.ts";
import { AiServiceError } from "./errors.ts";
import { chatSuggestion } from "./chat-presets.ts";
import {
    capacityFields,
    updateDiscovery,
    parseModelMetadata,
    populateModelDtoCapabilitiesFromMetadata,
    resolveReasoningTransportFromMetadata,
    type ModelMetadata,
} from "./model-capabilities.ts";
import { previewPrice, resolveStoredPrice } from "./pricing.ts";
import type { DiscoveredModelWithCapabilities as Discovery, ProviderCatalog } from "./provider-adapter.ts";
import { RULE_VERSION, retainHomeSupplement } from "./provider-catalog-rules.ts";

function evidence(previous: ModelFields | undefined, values: Record<string, unknown>, now: number, sources?: Record<string, string | undefined>) {
    const fields: ModelFields = {};
    for (const [key, raw] of Object.entries(values)) {
        const source = sources ? sources[key] ?? "unknown" : "manual";
        const value = source === "unknown" ? null : raw && typeof raw === "object"
            ? Object.fromEntries(Object.entries(raw).filter(([, item]) => item !== undefined)) : raw ?? null;
        const old = previous?.[key];
        const version = source === "manual" ? "1" : RULE_VERSION;
        fields[key] = old && old.source === source && old.version === version && isDeepStrictEqual(old.value, value)
            ? old : { value, source, version, updatedAt: now };
    }
    return fields;
}

export function stampOverrides(meta: ModelMetadata, now: number) {
    const overrides = meta.capabilities?.overrides;
    if (overrides && Object.keys(overrides).length) meta.manualFields = evidence(meta.manualFields, overrides, now);
    else {
        delete meta.manualFields;
        if (meta.capabilities) delete meta.capabilities.overrides;
    }
}

export function effectiveFields(meta: ModelMetadata) {
    const fields = { ...meta.fields };
    for (const [key, field] of Object.entries(meta.manualFields ?? {})) {
        const original = fields[key];
        fields[key] = original ? { ...field, automatic: { value: original.value, source: original.source } } : field;
    }
    return fields;
}

export function validateChoice(protocol: ProviderProtocol, choice: Partial<ModelChoice>) {
    if ((choice.imageGeneration || choice.imageEditing || choice.imageProtocol) &&
        (protocol === "anthropic" || protocol === "ollama" ||
            (protocol === "gemini" && choice.imageProtocol === "openai")))
        throw new AiServiceError("当前连接协议不支持所选图片用途或调用协议", 400);
}

export function catalogMetadata(model: Discovery, previous: ModelMetadata, extended: boolean, now: number, manual = false) {
    const rawCapacity = capacityFields(model.rawMetadata);
    const contextWindow = model.contextWindow ?? Object.values(rawCapacity)[0];
    const maxOutputTokens = model.maxOutputTokens ?? (typeof model.rawMetadata?.maxOutputTokens === "number" ? model.rawMetadata.maxOutputTokens : undefined);
    const capacity = contextWindow !== undefined ? { ...rawCapacity, contextWindow } : rawCapacity;
    const metadata: ModelMetadata = { ...previous, capabilities: {
        ...previous.capabilities,
        discovered: { ...previous.capabilities?.discovered },
        ...(previous.capabilities?.overrides && { overrides: { ...previous.capabilities.overrides } }),
    } };
    updateDiscovery(metadata, model.reasoningCapability, {
        discoveryMode: extended ? "cliproxyapi" : "openai-compatible",
        capacity, catalogSource: manual ? "manual" : model.source ?? "unknown",
        suggestedImageGeneration: model.suggestedImageGeneration, imageProtocol: manual ? undefined : model.imageProtocol,
        chat: manual ? false : model.supportsText, tools: model.supportsTools, vision: model.supportsVision,
        imageGeneration: manual ? undefined : model.supportsImageGeneration,
        imageEditing: manual ? undefined : model.supportsImageEditing,
    });
    metadata.homeChat = model.homeChat;
    // Returning to the catalog does not confirm a new automatic chat target.
    if (previous.withdrawn?.isDefault) metadata.pendingChatReselection = true;
    delete metadata.withdrawn;
    delete metadata.catalogPrice;
    if (model.catalogPrice) {
        const { updatedAt, ...previousRate } = previous.catalogPrice ?? {};
        metadata.catalogPrice = { ...model.catalogPrice,
            updatedAt: updatedAt !== undefined && isDeepStrictEqual(previousRate, model.catalogPrice) ? updatedAt : now };
    }
    metadata.deprecated = model.deprecated;
    metadata.fields = evidence(previous.fields, {
        chat: model.supportsText, vision: model.supportsVision, tools: model.supportsTools,
        streaming: model.supportsStreaming, imageGeneration: model.supportsImageGeneration ?? model.suggestedImageGeneration,
        imageEditing: model.supportsImageEditing, imageProtocol: model.imageProtocol,
        nativeWebSearch: model.supportsNativeWebSearch, reasoning: model.reasoningCapability,
        contextWindow, maxOutputTokens,
        ...(model.deprecated !== undefined && { deprecated: model.deprecated }),
    }, now, model.evidence ?? {});
    return metadata;
}

export function planModel(protocol: ProviderProtocol, model: Discovery, catalog: ProviderCatalog, now: number, existing?: ModelRow,
    choice?: Omit<ModelChoice, "id">, manual = false, makeDefault = false, defaultVisibleToUsers = true) {
    const previous = parseModelMetadata(existing?.metadataJson);
    const retain = catalog.extendedComplete === false && previous.discoveryMode === "cliproxyapi";
    const current = retain && existing ? retainHomeSupplement(model, previous, existing.supportsStreaming) : model;
    const meta = catalogMetadata(current, previous, !!(catalog.extended || retain), now, manual);
    if (choice) {
        const { alias, ...edits } = choice;
        if (alias) {
            meta.alias = alias;
            meta.originalName = model.displayName;
        }
        const overrides = ((meta.capabilities ??= {}).overrides ??= {});
        if (edits.acceptChatSuggestions) {
            const suggested = chatSuggestion(model.id, protocol, meta, current.supportsStreaming);
            if (!suggested || edits.chat === false) throw new AiServiceError("此模型没有可采纳的对话能力建议，请重新获取模型", 400);
            Object.assign(overrides, suggested);
            if (suggested.reasoning) overrides.reasoning = {
                ...suggested.reasoning, defaultLevel: suggested.reasoning.defaultLevel ?? null,
            };
        }
        for (const field of ["chat", "imageGeneration", "imageEditing"] as const) {
            if (edits[field] !== undefined) overrides[field] = edits[field];
        }
        if (edits.imageProtocol) overrides.imageProtocol = edits.imageProtocol;
    }
    stampOverrides(meta, now);
    const overrides = meta.capabilities?.overrides;
    const supportsText = overrides?.chat ?? current.supportsText;
    const patch = {
        displayName: meta.alias ?? existing?.displayName ?? model.displayName,
        metadataJson: JSON.stringify(meta), supportsText,
        supportsVision: overrides?.vision ?? current.supportsVision,
        supportsTools: overrides?.tools ?? current.supportsTools,
        supportsStreaming: current.supportsStreaming,
        enabled: previous.withdrawn?.enabled ?? existing?.enabled ?? true,
        visibleToUsers: previous.withdrawn?.visibleToUsers ?? existing?.visibleToUsers ?? defaultVisibleToUsers,
        isDefault: (existing?.isDefault ?? makeDefault) && supportsText && current.supportsStreaming,
    };
    if (existing && Object.entries(patch).every(([key, value]) => key === "metadataJson"
        ? existing.metadataJson === value || isDeepStrictEqual(previous, parseModelMetadata(patch.metadataJson))
        : existing[key as keyof ModelRow] === value)) return;
    return patch;
}

export function withdrawModel(row: ModelRow) {
    const meta = parseModelMetadata(row.metadataJson);
    if (meta.catalogSource === "manual" || meta.withdrawn) return;
    meta.withdrawn = { enabled: row.enabled, visibleToUsers: row.visibleToUsers, isDefault: row.isDefault };
    return { enabled: false, visibleToUsers: false, isDefault: false, metadataJson: JSON.stringify(meta) };
}

export function reviewModel(baseUrl: string, protocol: ProviderProtocol, id: string, row: Pick<ModelRow, "displayName" | "metadataJson" | "supportsText" | "supportsStreaming" | "supportsVision" | "supportsTools">, now: number, rate?: ModelPrice): PreviewModel {
    const meta = parseModelMetadata(row.metadataJson);
    const { effective, warning } = resolveStoredPrice(rate, previewPrice(baseUrl, protocol, id, meta.catalogPrice, now), now, now);
    const overrides = meta.capabilities?.overrides;
    const found = meta.capabilities?.discovered;
    const caps = populateModelDtoCapabilitiesFromMetadata(
        meta,
        id,
        resolveReasoningTransportFromMetadata(meta, protocol),
    );
    return {
        id, displayName: row.displayName, source: meta.catalogSource === "manual" ? "unknown" : meta.catalogSource ?? "unknown",
        manual: meta.catalogSource === "manual", missing: !!meta.withdrawn, fields: effectiveFields(meta),
        chatSuggestion: chatSuggestion(id, protocol, meta, row.supportsStreaming),
        chat: row.supportsText, streaming: row.supportsStreaming, vision: row.supportsVision, tools: row.supportsTools,
        imageGeneration: overrides?.imageGeneration ?? found?.imageGeneration ?? false,
        imageEditing: overrides?.imageEditing ?? found?.imageEditing ?? false,
        imageProtocol: overrides?.imageProtocol ?? found?.imageProtocol ?? (protocol === "gemini" ? "gemini" : "openai"),
        suggestedImageGeneration: overrides?.imageGeneration === undefined && meta.suggestedImageGeneration,
        deprecated: meta.deprecated, reasoning: caps.reasoningEfforts,
        contextWindow: Object.values(capacityFields(meta))[0], outputLimit: typeof meta.fields?.maxOutputTokens?.value === "number" ? meta.fields.maxOutputTokens.value : undefined,
        price: warning ? `${warning} · ${priceSummary(null)}` : priceSummary(effective),
    };
}
