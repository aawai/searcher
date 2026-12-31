import { isDeepStrictEqual } from "node:util";
import { eligibleChat } from "@shared/ai/capability.ts";
import type { ModelChoice, ModelFields, PreviewModel } from "@shared/ai/provider-preview.ts";
import type { ProviderProtocol } from "@shared/ai/provider-protocol.ts";
import { priceSummary, type ModelPrice } from "@shared/ai/pricing.ts";
import type { ModelRow } from "./capability-policy.ts";
import { AiServiceError } from "./errors.ts";
import { chatSuggestion } from "./chat-presets.ts";
import {
    capacityFields,
    connectionDenies,
    resolveNativeWebSearchModeFromMetadata,
    updateDiscovery,
    parseModelMetadata,
    populateModelDtoCapabilitiesFromMetadata,
    resolveReasoningTransportFromMetadata,
    type ModelMetadata,
} from "./model-capabilities.ts";
import { previewPrice, resolveStoredPrice } from "./pricing.ts";
import type { DiscoveredModelWithCapabilities as Discovery, ProviderCatalog } from "./provider-adapter.ts";
import { RULE_VERSION, mergeConnectionEvidence } from "./provider-catalog-rules.ts";

function evidence(previous: ModelFields | undefined, values: Record<string, unknown>, now: number, sources?: Record<string, string | undefined>) {
    const fields: ModelFields = {};
    for (const [key, raw] of Object.entries(values)) {
        const source = sources ? sources[key] ?? "unknown" : "manual";
        const value = source === "unknown" ? null : raw && typeof raw === "object"
            ? Object.fromEntries(Object.entries(raw).filter(([, item]) => item !== undefined)) : raw ?? null;
        const old = previous?.[key];
        const version = source === "manual" ? "1" : RULE_VERSION;
        fields[key] = old && old.conflictingSupportAt === undefined && old.source === source && old.version === version && isDeepStrictEqual(old.value, value)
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
        fields[key] = original ? { ...field, conflictingSupportAt: original.conflictingSupportAt, automatic: { value: original.value, source: original.source } } : field;
    }
    return fields;
}

export function validateChoice(protocol: ProviderProtocol, choice: Partial<ModelChoice>) {
    if ((choice.imageGeneration || choice.imageEditing || choice.imageProtocol) &&
        (protocol === "anthropic" || protocol === "ollama" ||
            (protocol === "gemini" && choice.imageProtocol === "openai")))
        throw new AiServiceError("当前连接协议不支持所选图片用途或调用协议", 400);
}

export function catalogMetadata(model: Discovery, previous: ModelMetadata, now: number, manual = false) {
    const { contextWindow, maxInputTokens, maxOutputTokens } = model;
    const metadata: ModelMetadata = { ...previous, capabilities: {
        ...previous.capabilities,
        discovered: { ...previous.capabilities?.discovered },
        ...(previous.capabilities?.overrides && { overrides: { ...previous.capabilities.overrides } }),
    } };
    updateDiscovery(metadata, model.reasoningCapability, {
        discoveryMode: "openai-compatible",
        capacity: { ...capacityFields(model.retained?.contextWindow ? previous : model.rawMetadata), contextWindow, maxInputTokens }, catalogSource: manual ? "manual" : model.source ?? "unknown",
        suggestedImageGeneration: model.suggestedImageGeneration, imageProtocol: manual ? undefined : model.imageProtocol,
        chat: manual ? false : model.supportsText, tools: model.supportsTools, vision: model.supportsVision,
        imageGeneration: manual ? undefined : model.supportsImageGeneration,
        imageEditing: manual ? undefined : model.supportsImageEditing,
    });
    metadata.legacyChat = model.legacyChat;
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
        contextWindow, maxInputTokens, maxOutputTokens,
        ...(model.deprecated !== undefined && { deprecated: model.deprecated }),
    }, now, model.evidence ?? {});
    if (model.implicitChat) {
        const old = previous.fields?.chat;
        const version = RULE_VERSION + ":protocol";
        if (old?.version === version && old.value === metadata.fields.chat.value) metadata.fields.chat = old;
        else metadata.fields.chat.version = version;
    }
    for (const [key, field] of Object.entries(model.reference?.fields ?? {})) {
        if (metadata.fields[key]?.source === field.source) metadata.fields[key] = field;
    }
    Object.assign(metadata.fields, model.retained);
    for (const key of model.conflictingFlags ?? []) {
        metadata.fields[key] = { ...metadata.fields[key], conflictingSupportAt: now };
    }
    return metadata;
}

function candidate(meta: ModelMetadata, chat: boolean, streaming: boolean, explicit = false) {
    return eligibleChat({ chat, streaming, explicit, deprecated: meta.deprecated, unverified: meta.legacyUnverified,
        source: meta.capabilities?.overrides?.chat === true ? "manual" : meta.fields?.chat?.source });
}

function expandsEvidence(protocol: ProviderProtocol, id: string, previous: ModelMetadata, next: ModelMetadata) {
    if (previous.deprecated && !next.deprecated) return true;
    for (const key of ["chat", "tools", "vision", "streaming", "nativeWebSearch", "imageGeneration", "imageEditing"]) {
        if (connectionDenies(previous, key) && !connectionDenies(next, key)) return true;
        const before = previous.fields?.[key];
        const after = next.fields?.[key];
        if (after?.value === true && after.source !== "suggestion" && (before?.value !== true || before.source === "suggestion")) return true;
    }
    for (const key of ["contextWindow", "maxInputTokens", "maxOutputTokens"]) {
        const before = previous.fields?.[key]?.value;
        const after = next.fields?.[key]?.value;
        if (typeof before === "number" && (typeof after !== "number" || after > before)) return true;
    }
    const search = resolveNativeWebSearchModeFromMetadata(next, protocol);
    if (search !== "disabled" && search !== resolveNativeWebSearchModeFromMetadata(previous, protocol)) return true;
    if (previous.capabilities?.discovered?.reasoning?.status === "unsupported" && next.capabilities?.discovered?.reasoning?.status !== "unsupported") return true;
    const reasoning = (meta: ModelMetadata) => populateModelDtoCapabilitiesFromMetadata(meta, id, resolveReasoningTransportFromMetadata(meta, protocol));
    const before = reasoning(previous);
    const after = reasoning(next);
    return (after.supportsReasoning && !before.supportsReasoning) || after.reasoningEfforts.some(level => !before.reasoningEfforts.includes(level)) ||
        (after.defaultReasoningEffort !== null && after.defaultReasoningEffort !== before.defaultReasoningEffort);
}

export function planModel(protocol: ProviderProtocol, model: Discovery, catalog: ProviderCatalog, now: number, existing?: ModelRow,
    choice?: Omit<ModelChoice, "id">, manual = false, makeDefault = false, defaultVisibleToUsers = true,
    allowExpansion = true, connectionChange: "same" | "key" | "transport" = "same", observedAt = now) {
    const stored = parseModelMetadata(existing?.metadataJson);
    const previous: ModelMetadata = connectionChange === "same" ? stored : {
        alias: stored.alias, originalName: stored.originalName, manualFields: stored.manualFields,
        catalogPrice: stored.catalogPrice,
        capabilities: { overrides: stored.capabilities?.overrides }, withdrawn: stored.withdrawn,
        pendingChatReselection: stored.pendingChatReselection,
        ...(connectionChange === "key" && stored.legacyUnverified && { legacyUnverified: true }),
    };
    const current = existing && connectionChange !== "transport"
        ? mergeConnectionEvidence(model, stored, observedAt, existing, connectionChange === "key")
        : model;
    const meta = catalogMetadata(current, previous, observedAt, manual || previous.catalogSource === "manual");
    // An ordinary refresh can narrow capabilities without changing the reviewed tariff.
    if (!allowExpansion && connectionChange !== "transport") {
        if (stored.catalogPrice) meta.catalogPrice = stored.catalogPrice;
        else delete meta.catalogPrice;
    }
    if (allowExpansion && catalog.complete) delete meta.legacyUnverified;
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
            if (edits[field] === true && connectionDenies(meta, field)) {
                throw new AiServiceError("当前连接声明不支持该能力，无法手动开启", 400);
            }
            if (edits[field] !== undefined) overrides[field] = edits[field];
        }
        if (edits.imageProtocol) overrides.imageProtocol = edits.imageProtocol;
    }
    stampOverrides(meta, now);
    const overrides = meta.capabilities?.overrides;
    const supportsText = !connectionDenies(meta, "chat") && (overrides?.chat ?? current.supportsText);
    const supportsVision = !connectionDenies(meta, "vision") && (overrides?.vision ?? current.supportsVision);
    const supportsTools = !connectionDenies(meta, "tools") && (overrides?.tools ?? current.supportsTools);
    const enabled = previous.withdrawn?.enabled ?? existing?.enabled ?? true;
    const requestedDefault = existing?.isDefault ?? makeDefault;
    const isDefault = requestedDefault && enabled && candidate(meta, supportsText, current.supportsStreaming, !!existing?.isDefault);
    if (existing?.isDefault && !isDefault) meta.pendingChatReselection = true;
    if (existing && !allowExpansion && (stored.withdrawn ||
        (connectionChange === "transport" && !isDeepStrictEqual(stored.catalogPrice, meta.catalogPrice)) ||
        (supportsText && !existing.supportsText) ||
        (supportsVision && !existing.supportsVision) || (supportsTools && !existing.supportsTools) ||
        (current.supportsStreaming && !existing.supportsStreaming) ||
        (candidate(meta, supportsText, current.supportsStreaming) && !candidate(stored, existing.supportsText, existing.supportsStreaming)) ||
        expandsEvidence(protocol, model.id, stored, meta))) {
        throw new AiServiceError("模型目录变化需确认，请先检查模型更新并应用", 409);
    }
    const patch = {
        displayName: meta.alias ?? existing?.displayName ?? model.displayName,
        metadataJson: JSON.stringify(meta), supportsText, supportsVision, supportsTools,
        supportsStreaming: current.supportsStreaming, enabled,
        visibleToUsers: previous.withdrawn?.visibleToUsers ?? existing?.visibleToUsers ?? defaultVisibleToUsers,
        isDefault,
    };
    if (existing && Object.entries(patch).every(([key, value]) => key === "metadataJson"
        ? existing.metadataJson === value || isDeepStrictEqual(stored, parseModelMetadata(patch.metadataJson))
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
        imageGeneration: !connectionDenies(meta, "imageGeneration") && (overrides?.imageGeneration ?? found?.imageGeneration ?? false),
        imageEditing: !connectionDenies(meta, "imageEditing") && (overrides?.imageEditing ?? found?.imageEditing ?? false),
        imageProtocol: overrides?.imageProtocol ?? found?.imageProtocol ?? (protocol === "gemini" ? "gemini" : "openai"),
        suggestedImageGeneration: overrides?.imageGeneration === undefined && meta.suggestedImageGeneration,
        deprecated: meta.deprecated, reasoning: caps.reasoningEfforts,
        contextWindow: meta.contextWindow ?? meta.context_length ?? meta.contextLength, outputLimit: typeof meta.fields?.maxOutputTokens?.value === "number" ? meta.fields.maxOutputTokens.value : undefined,
        price: warning ? `${warning} · ${priceSummary(null)}` : priceSummary(effective),
    };
}
