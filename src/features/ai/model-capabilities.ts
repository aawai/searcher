export * from "@shared/ai/model-capabilities.ts";
import type { ProviderProtocol } from "@shared/ai/provider-protocol.ts";
import {
    BUILTIN_MODEL_PRESETS,
    resolveReasoningTransportFromMetadata,
    getTransportSupportedLevels,
    inferReasoningCapabilityFromName,
    isStrictReasoningModel,
    isValidNativeWebSearchMode,
    isValidReasoningEffort,
    type ModelMetadata,
    type NativeWebSearchMode,
    type ReasoningCapability,
    type ReasoningCapabilitySource,
    type ReasoningEffort,
    type ReasoningTransport,
} from "@shared/ai/model-capabilities.ts";

function filterValidLevels(raw: unknown): ReasoningEffort[] {
    return Array.isArray(raw) ? raw.filter(isValidReasoningEffort) : [];
}

function resolveValidDefault(
    raw: unknown,
    levels: readonly ReasoningEffort[],
): ReasoningEffort | undefined {
    return isValidReasoningEffort(raw) && levels.includes(raw)
        ? raw
        : undefined;
}

export function resolveEffectiveCapabilityFromMetadata(
    metadata: ModelMetadata,
    modelId: string,
): ReasoningCapability {
    const override = metadata.capabilities?.overrides?.reasoning;
    if (override && typeof override === "object") {
        if (!override.enabled) {
            return { status: "unsupported", levels: [], source: "manual" };
        }
        const levels: ReasoningEffort[] = Array.isArray(override.levels)
            ? filterValidLevels(override.levels)
            : ["low", "medium", "high"];
        const defaultLevel = override.defaultLevel === null ? undefined :
            resolveValidDefault(override.defaultLevel, levels) ??
            (levels.includes("medium") ? "medium" : levels[0]);
        return { status: "supported", levels, defaultLevel, source: "manual" };
    }

    const discovered = metadata.capabilities?.discovered?.reasoning;
    if (
        discovered &&
        typeof discovered === "object" &&
        (discovered.status === "supported" ||
            discovered.status === "unsupported")
    ) {
        return {
            status: discovered.status,
            levels: filterValidLevels(discovered.levels),
            defaultLevel: isValidReasoningEffort(discovered.defaultLevel)
                ? discovered.defaultLevel
                : undefined,
            source: discovered.source === "preset" ? "preset" : "provider",
        };
    }

    const key = modelId.toLowerCase();
    const preset = Object.hasOwn(BUILTIN_MODEL_PRESETS, key)
        ? BUILTIN_MODEL_PRESETS[key]
        : undefined;
    if (preset) {
        return {
            status: preset.status,
            levels: [...preset.levels],
            defaultLevel: preset.defaultLevel,
            source: "preset",
        };
    }

    return inferReasoningCapabilityFromName(modelId) ??
        { status: "unknown", levels: [], source: "unknown" };
}

export function resolveNativeWebSearchModeFromMetadata(
    metadata: ModelMetadata,
    protocol?: ProviderProtocol,
): NativeWebSearchMode {
    const mode = metadata.capabilities?.overrides?.nativeWebSearch?.mode;
    if (isValidNativeWebSearchMode(mode)) return mode;
    const discovered = metadata.fields?.nativeWebSearch;
    if (
        discovered?.value === true &&
        (discovered.source === "provider" ||
            discovered.source === "home" ||
            discovered.source === "preset")
    ) {
        if (protocol === "gemini") return "gemini_native";
        if (protocol === "openai-compatible") return "openai_responses";
    }
    return "disabled";
}

export function populateModelDtoCapabilitiesFromMetadata(
    metadata: ModelMetadata,
    modelId: string,
    transport?: ReasoningTransport,
): {
    supportsReasoning: boolean;
    reasoningEfforts: ReasoningEffort[];
    defaultReasoningEffort: ReasoningEffort | null;
    reasoningCapabilitySource: ReasoningCapabilitySource;
    isReasoningStrict: boolean;
} {
    const cap = resolveEffectiveCapabilityFromMetadata(metadata, modelId);
    const actualTransport = transport ??
        resolveReasoningTransportFromMetadata(metadata);
    const isStrict = isStrictReasoningModel(modelId, metadata);

    const canReason = cap.status === "supported" &&
        actualTransport.type !== "unsupported";
    const effectiveLevels = canReason
        ? getTransportSupportedLevels(actualTransport, cap)
        : [];
    const supportsReasoning = canReason &&
        (cap.levels.length === 0 || effectiveLevels.length > 0);

    return {
        supportsReasoning,
        reasoningEfforts: supportsReasoning ? effectiveLevels : [],
        defaultReasoningEffort: supportsReasoning && cap.defaultLevel &&
                effectiveLevels.includes(cap.defaultLevel)
            ? cap.defaultLevel
            : null,
        reasoningCapabilitySource: cap.source,
        isReasoningStrict: isStrict,
    };
}
